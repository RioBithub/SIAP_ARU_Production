import { createHash, randomUUID } from "node:crypto";
import type { RowDataPacket } from "mysql2/promise";
import { auditLog } from "@/lib/audit";
import { bankImportKind } from "@/lib/bank-import-kind";
import { isBankDetailDate, parseBankDetailWorkbook } from "@/lib/bank-detail-workbook";
import { getBankStatement, getBankStatementTransactions, type BankStatementTransaction } from "@/lib/bank-statement";
import { BankWriteError, withBankAccountWrite } from "@/lib/bank-write";
import { db, withTransaction } from "@/lib/db";
import type { SessionUser } from "@/lib/types";
import { deleteStoredFile, MAX_FILE_BYTES, saveUpload } from "@/lib/upload";

export type BankDetailAccount = {
  id: string;
  bank_name: string;
  account_number: string;
  account_name: string;
  currency: string;
  finance_locked: number;
};

type BookRow = {
  id: string;
  entry_date: string;
  description: string;
  proof_no: string | null;
  debit_amount: number;
  credit_amount: number;
  balance: number;
  original_name: string;
};

export type BankDetailImport = {
  id: string;
  original_name: string;
  document_id: string | null;
  inserted_count: number;
  duplicate_count: number;
  period_from: string;
  period_to: string;
};

const MAX_REPORT_ROWS = 10_000;
const amountKey = (date: string, debit: number, credit: number) =>
  `${date}:${Math.round(debit * 100)}:${Math.round(credit * 100)}`;

type StoredBookRow = BookRow & { gl_debit_increases: number };
type StatementDetailRow = BankStatementTransaction & { balance: number | null };

function detailKey(row: StoredBookRow) {
  return row.gl_debit_increases
    ? amountKey(row.entry_date, row.credit_amount, row.debit_amount)
    : amountKey(row.entry_date, row.debit_amount, row.credit_amount);
}

const transactionKey = (row: BankStatementTransaction) =>
  amountKey(row.transaction_at.slice(0, 10), row.debit_amount, row.credit_amount);

function groupRows<T>(rows: T[], keyOf: (row: T) => string) {
  const groups = new Map<string, T[]>();
  for (const row of rows) {
    const key = keyOf(row);
    const group = groups.get(key);
    if (group) group.push(row);
    else groups.set(key, [row]);
  }
  return groups;
}

const referenceKey = (value: string | null) =>
  (value ?? "").normalize("NFKC").toUpperCase().replace(/[^\p{L}\p{N}]/gu, "");
const descriptionKey = (value: string) =>
  value.normalize("NFKC").toUpperCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();

function reconcile(details: StoredBookRow[], transactions: StatementDetailRow[]) {
  const detailsByAmount = groupRows(details, detailKey);
  const transactionsByAmount = groupRows(transactions, transactionKey);
  const detailByTransaction = new Map<string, StoredBookRow>();
  const transactionByDetail = new Map<string, StatementDetailRow>();

  function link(transaction: StatementDetailRow, detail: StoredBookRow) {
    detailByTransaction.set(transaction.id, detail);
    transactionByDetail.set(detail.id, transaction);
  }

  function linkUnique(
    candidates: StatementDetailRow[], bookRows: StoredBookRow[],
    statementKey: (row: StatementDetailRow) => string, bookKey: (row: StoredBookRow) => string,
  ) {
    const transactionsByKey = groupRows(candidates.filter(row => !detailByTransaction.has(row.id)), statementKey);
    const detailsByKey = groupRows(bookRows.filter(row => !transactionByDetail.has(row.id)), bookKey);
    for (const [key, matches] of transactionsByKey) {
      const bookMatches = detailsByKey.get(key);
      if (key && matches.length === 1 && bookMatches?.length === 1) link(matches[0], bookMatches[0]);
    }
  }

  for (const [key, candidates] of transactionsByAmount) {
    const bookRows = detailsByAmount.get(key);
    if (!bookRows) continue;
    if (candidates.length === 1 && bookRows.length === 1) {
      link(candidates[0], bookRows[0]);
      continue;
    }
    linkUnique(candidates, bookRows, row => referenceKey(row.reference_no), row => referenceKey(row.proof_no));
    linkUnique(candidates, bookRows, row => descriptionKey(row.description), row => descriptionKey(row.description));
  }

  const unlinkedDetailGroups = groupRows(details.filter(row => !transactionByDetail.has(row.id)), detailKey);
  const unlinkedTransactionGroups = groupRows(transactions.filter(row => !detailByTransaction.has(row.id)), transactionKey);

  return {
    rows: details.map(({ gl_debit_increases, ...row }) => {
      const transaction = transactionByDetail.get(row.id);
      return {
        ...row,
        transaction: transaction ? {
          id: transaction.id,
          entry_date: transaction.transaction_at.slice(0, 10),
          description: transaction.description,
          debit_amount: transaction.debit_amount,
          credit_amount: transaction.credit_amount,
          source: transaction.imported ? "Impor PDF" : "Input manual",
        } : null,
        status: transaction ? "LINKED" as const
          : unlinkedTransactionGroups.has(detailKey({ ...row, gl_debit_increases })) ? "AMBIGUOUS" as const : "UNMATCHED" as const,
      };
    }),
    transactions: transactions.map(row => {
      const detail = detailByTransaction.get(row.id);
      return {
        id: row.id,
        transaction_at: row.transaction_at,
        description: row.description,
        reference_no: row.reference_no,
        debit_amount: row.debit_amount,
        credit_amount: row.credit_amount,
        balance: row.balance,
        source: row.imported ? "Impor PDF" : "Input manual",
        detail_id: detail?.id ?? null,
        status: detail ? "LINKED" as const
          : unlinkedDetailGroups.has(transactionKey(row)) ? "AMBIGUOUS" as const : "MISSING" as const,
      };
    }),
  };
}

export async function getBankDetailAccounts() {
  type AccountActivity = {
    latest_statement: string | null;
    latest_detail: string | null;
    latest_candidate: string | null;
  };
  const [rows] = await db.query<(BankDetailAccount & AccountActivity & RowDataPacket)[]>(
    `SELECT a.id,a.bank_name,a.account_number,a.account_name,a.currency,a.finance_locked,
            (SELECT DATE_FORMAT(MAX(t.transaction_at),'%Y-%m-%d')
             FROM siap_bank_transactions t WHERE t.bank_account_id=a.id AND t.status='ACTIVE') latest_statement,
            (SELECT DATE_FORMAT(MAX(d.entry_date),'%Y-%m-%d')
             FROM siap_bank_detail_rows d WHERE d.bank_account_id=a.id) latest_detail,
            (SELECT DATE_FORMAT(d.entry_date,'%Y-%m-%d')
             FROM siap_bank_detail_rows d WHERE d.bank_account_id=a.id AND EXISTS (
               SELECT 1 FROM siap_bank_transactions t
               WHERE t.bank_account_id=a.id AND t.status='ACTIVE'
               AND t.transaction_at>=d.entry_date AND t.transaction_at<DATE_ADD(d.entry_date, INTERVAL 1 DAY)
               AND t.debit_amount=IF(d.gl_debit_increases, d.credit_amount, d.debit_amount)
               AND t.credit_amount=IF(d.gl_debit_increases, d.debit_amount, d.credit_amount)
             ) ORDER BY d.entry_date DESC LIMIT 1) latest_candidate
     FROM siap_bank_accounts a WHERE a.is_active=1 ORDER BY a.bank_name,a.account_name,a.account_number`);
  const activityDate = (row: AccountActivity) => row.latest_candidate ?? row.latest_statement ?? row.latest_detail ?? "";
  const priority = (row: AccountActivity) => row.latest_candidate ? 2 : Number(Boolean(row.latest_statement));
  const today = new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Jakarta" }).format(new Date());
  const monthStart = today.slice(0, 8) + "01";
  const accounts = rows
    .sort((a, b) => priority(b) - priority(a) || activityDate(b).localeCompare(activityDate(a)))
    .map(row => {
      const { latest_statement, latest_detail, latest_candidate, ...account } = row;
      const activeOn = activityDate(row) || today;
      const from = activeOn.slice(0, 8) + "01";
      const monthEnd = new Date(from + "T00:00:00Z");
      monthEnd.setUTCMonth(monthEnd.getUTCMonth() + 1, 0);
      const to = from === monthStart ? (activeOn > today ? activeOn : today) : monthEnd.toISOString().slice(0, 10);
      return { ...account, suggested_period: { from, to } };
    });
  return { accounts, defaultPeriod: { from: monthStart, to: today } };
}

export type BankDetailAccountOption = Awaited<ReturnType<typeof getBankDetailAccounts>>["accounts"][number];
export type BankDetailReport = Awaited<ReturnType<typeof getBankDetails>>;

export async function getBankDetails(accountId: string, from: string, to: string) {
  if (!accountId || !isBankDetailDate(from) || !isBankDetailDate(to) || from > to) {
    throw new BankWriteError("Pilih rekening dan rentang tanggal yang valid.", 400);
  }
  if ((Date.parse(to) - Date.parse(from)) / 86_400_000 > 366) {
    throw new BankWriteError("Tampilkan maksimal satu tahun per laporan.", 400);
  }
  return withTransaction(async conn => {
    const [[accountRow]] = await conn.query<(BankDetailAccount & { first_data_date: string } & RowDataPacket)[]>(
      `SELECT a.id,a.bank_name,a.account_number,a.account_name,a.currency,a.finance_locked,
              DATE_FORMAT(LEAST(a.opening_balance_date, COALESCE(
                (SELECT MIN(b.period_from) FROM siap_bank_import_batches b WHERE b.bank_account_id=a.id AND b.status='ACTIVE'),
                a.opening_balance_date)), '%Y-%m-%d') first_data_date
       FROM siap_bank_accounts a WHERE a.id=? AND a.is_active=1`, [accountId]);
    if (!accountRow) throw new BankWriteError("Pilih rekening yang aktif.", 404);
    const { first_data_date, ...account } = accountRow;

    const [details] = await conn.query<(StoredBookRow & RowDataPacket)[]>(
      `SELECT CAST(d.id AS CHAR) id,DATE_FORMAT(d.entry_date,'%Y-%m-%d') entry_date,d.description,d.proof_no,
              d.debit_amount,d.credit_amount,d.balance,d.gl_debit_increases,b.original_name
       FROM siap_bank_detail_rows d JOIN siap_bank_detail_imports b ON b.id=d.import_id
       WHERE d.bank_account_id=? AND d.entry_date BETWEEN ? AND ? ORDER BY d.entry_date,d.id LIMIT ?`,
      [accountId, from, to, MAX_REPORT_ROWS + 1]);
    if (details.length > MAX_REPORT_ROWS) throw new BankWriteError("Terlalu banyak rincian. Pilih rentang tanggal yang lebih pendek.", 400);

    const transactions: StatementDetailRow[] = [];
    if (from < first_data_date) {
      const dayBeforeOpening = new Date(Date.parse(first_data_date) - 86_400_000).toISOString().slice(0, 10);
      const older = await getBankStatementTransactions(accountId, from, to < first_data_date ? to : dayBeforeOpening,
        { connection: conn, maxRows: MAX_REPORT_ROWS });
      transactions.push(...older.map(row => ({ ...row, balance: null })));
    }
    if (to >= first_data_date) {
      const statementFrom = from < first_data_date ? first_data_date : from;
      const statement = await getBankStatement(accountId, statementFrom, to,
        { connection: conn, maxRows: MAX_REPORT_ROWS - transactions.length });
      transactions.push(...statement.rows);
    }

    const [imports] = await conn.query<(BankDetailImport & RowDataPacket)[]>(
      `SELECT id,original_name,document_id,inserted_count,duplicate_count,
              DATE_FORMAT(period_from,'%Y-%m-%d') period_from,DATE_FORMAT(period_to,'%Y-%m-%d') period_to
       FROM siap_bank_detail_imports WHERE bank_account_id=? AND period_from<=? AND period_to>=?
       ORDER BY created_at DESC,id DESC LIMIT 100`, [accountId, to, from]);

    return { account, period: { from, to }, imports, ...reconcile(details, transactions) };
  });
}

export async function importBankDetails(user: SessionUser, accountId: string, file: File, request: Request) {
  const extension = /\.(xls|xlsx)$/i.exec(file.name)?.[1].toLowerCase();
  if (!extension || !file.size || file.size > MAX_FILE_BYTES) throw new BankWriteError("Pilih berkas .xls atau .xlsx berukuran maksimal 10 MB.", 400);
  const buffer = Buffer.from(await file.arrayBuffer());
  if (extension === "xls" ? !buffer.subarray(0, 8).equals(Buffer.from("d0cf11e0a1b11ae1", "hex"))
    : !buffer.subarray(0, 4).equals(Buffer.from("504b0304", "hex"))) {
    throw new BankWriteError("Isi berkas tidak sesuai dengan format Excel.", 400);
  }
  const parsed = parseBankDetailWorkbook(buffer);
  const fileHash = createHash("sha256").update(buffer).digest("hex");
  const uploadState: { storedPath?: string } = {};

  try {
    return await withBankAccountWrite(user.role, accountId, async (conn, account) => {
      if (bankImportKind(account.bank_name) !== parsed.bank || String(account.account_number).replace(/\D/g, "") !== parsed.accountNumber) {
        throw new BankWriteError("Bank dan nomor rekening di Excel harus sama dengan rekening yang dipilih.", 400);
      }
      const [[previous]] = await conn.query<RowDataPacket[]>(
        "SELECT id FROM siap_bank_detail_imports WHERE bank_account_id=? AND file_hash=?", [accountId, fileHash]);
      if (previous) return { inserted: 0, duplicates: parsed.details.length, from: parsed.from, to: parsed.to };

      const existing = new Set<string>();
      for (let start = 0; start < parsed.details.length; start += 500) {
        const keys = parsed.details.slice(start, start + 500).map(row => row.fingerprint);
        const [rows] = await conn.query<RowDataPacket[]>(
          "SELECT fingerprint FROM siap_bank_detail_rows WHERE bank_account_id=? AND fingerprint IN (?)", [accountId, keys]);
        for (const row of rows) existing.add(row.fingerprint);
      }
      const freshRows = parsed.details.filter(row => !existing.has(row.fingerprint));
      const result = { inserted: freshRows.length, duplicates: existing.size, from: parsed.from, to: parsed.to };
      if (!freshRows.length) return result;

      const upload = await saveUpload(file, "ADDITIONAL");
      uploadState.storedPath = upload.storagePath;
      const documentId = randomUUID();
      const importId = randomUUID();
      await conn.execute(
        `INSERT INTO siap_bank_documents
         (id,bank_account_id,document_date,period_from,period_to,document_kind,description,original_name,stored_name,storage_path,
          mime_type,original_size,stored_size,is_compressed,uploaded_by)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        [documentId, accountId, parsed.to, parsed.from, parsed.to, "RINCIAN_REKENING_KORAN",
         "Laporan Buku Bank " + parsed.bank, upload.originalName, upload.storedName, upload.storagePath,
         upload.mimeType, upload.originalSize, upload.storedSize, Number(upload.isCompressed), user.id]);
      await conn.execute(
        `INSERT INTO siap_bank_detail_imports
         (id,bank_account_id,file_hash,document_id,original_name,period_from,period_to,inserted_count,duplicate_count,created_by)
         VALUES (?,?,?,?,?,?,?,?,?,?)`, [importId, accountId, fileHash, documentId, upload.originalName,
         parsed.from, parsed.to, result.inserted, result.duplicates, user.id]);
      for (let start = 0; start < freshRows.length; start += 500) {
        const values = freshRows.slice(start, start + 500).map(row => [
          accountId, importId, row.fingerprint, row.date, row.description, row.proof,
          row.debit / 100, row.credit / 100, row.balance / 100, Number(parsed.debitIncreases),
        ]);
        await conn.query(`INSERT INTO siap_bank_detail_rows
          (bank_account_id,import_id,fingerprint,entry_date,description,proof_no,debit_amount,credit_amount,balance,gl_debit_increases)
          VALUES ?`, [values]);
      }
      await auditLog({ user, action: "BANK_DETAILS_IMPORT", entityType: "BANK_DETAIL_IMPORT", entityId: importId, request,
        metadata: { accountId, bank: parsed.bank, ...result } }, conn);
      return result;
    });
  } catch (cause) {
    if (uploadState.storedPath) await deleteStoredFile(uploadState.storedPath).catch(() => {});
    throw cause;
  }
}
