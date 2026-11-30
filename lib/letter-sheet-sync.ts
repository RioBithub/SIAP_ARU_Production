import { randomBytes } from "node:crypto";
import type { PoolConnection, ResultSetHeader, RowDataPacket } from "mysql2/promise";
import { db } from "@/lib/db";
import { letterSpreadsheetId, SHEET_ATTACHMENT_JOINS, SHEET_SIGNED_ATTACHMENT } from "@/lib/letter-sheet-data";
import { syncLetterSheetRows, type LetterSheetRow } from "@/lib/letter-sheet-google";

type QueueEntry = RowDataPacket & {
  letter_id: string; revision: number; removed_at: Date | null; spreadsheet_id: string | null; public_token: string | null;
  document_type: string | null; direction: string | null; letter_number: string | null; letter_date: string | null;
  seq_base: number | null; variant: number | null; subject: string; recipient: string | null; confidentiality: string;
  status: string | null; sender_alias: string; attachment_id: string | null;
  register_source: string | null; cancelled_at: Date | null; deleted_at: Date | null; sent_date: Date | null;
  signed: number; has_signed_file: number;
};

const STATUS_LABELS: Readonly<Record<string, string>> = {
  DRAFT: "Draf", REGISTERED_ACC: "Terdaftar", CANCELLED: "Dibatalkan", RETURNED_STAFF: "Dikembalikan ke Staff",
  MANAGER_REVIEW: "Menunggu ACC Manager", DIRECTOR_OPS_REVIEW: "Menunggu ACC Dirops", SECRETARIAT_REVIEW: "Cek Sekretariat",
  PRESIDENT_DIRECTOR_REVIEW: "Menunggu ACC Dirut", READY_TO_ISSUE: "Siap diterbitkan", WAITING_SIGNATURE: "Menunggu tanda tangan",
  APPROVED: "Disetujui", REJECTED: "Ditolak", ISSUED: "Diterbitkan", COMPLETED: "Selesai",
};

function cells(entry: QueueEntry): LetterSheetRow | null {
  if (entry.removed_at || !entry.document_type || !entry.letter_date) return null;
  const secret = entry.confidentiality === "RAHASIA";
  const signed = Boolean(entry.signed || entry.has_signed_file);
  const base = process.env.APP_URL || "https://siap.aruraharja.co.id";
  let link = "";
  if (entry.attachment_id && !entry.deleted_at) {
    if (secret) {
      const path = entry.register_source ? "/letters/register-acc" : entry.direction === "INTERNAL" ? "/letters/internal" : "/letters/outgoing";
      const url = new URL(path, base);
      url.searchParams.set("letter_id", entry.letter_id);
      link = url.href;
    } else if (entry.public_token) link = new URL("/api/letters/shared/" + entry.public_token, base).href;
  }
  const status = entry.deleted_at ? "Di Sampah" : entry.cancelled_at ? "Dibatalkan" : entry.sent_date ? "Dikirim"
    : STATUS_LABELS[entry.status ?? ""] ?? entry.status ?? "";
  return {
    id: entry.letter_id, documentType: entry.document_type, number: entry.letter_number ?? "",
    base: entry.seq_base, variant: entry.variant ?? 0, date: entry.letter_date,
    userInput: "SIAP-" + entry.sender_alias, subject: secret ? "Rahasia" : entry.subject,
    recipient: secret ? "" : entry.recipient ?? "", link, status,
    signature: signed ? "Sudah ditandatangani" : "Belum ditandatangani", fromExcel: entry.register_source === "EXCEL",
  };
}

export type LetterSheetFlush = { synced: number; busy: boolean; configured: boolean; failed: boolean };

export async function flushLetterSheets(options: { ids?: string[]; userId?: string; retry?: boolean } = {}): Promise<LetterSheetFlush> {
  const result: LetterSheetFlush = { synced: 0, busy: false, configured: false, failed: false };
  if (!process.env.ARU_SHEETS_SERVICE_ACCOUNT_FILE) return result;

  let conn: PoolConnection | undefined;
  let held = false;
  const lock = "siap:letter-sheets:" + (process.env.DB_NAME || "aru_siap").slice(0, 35);
  try {
    conn = await db.getConnection();
    const configuredId = await letterSpreadsheetId(conn);
    result.configured = Boolean(configuredId);
    const [[acquired]] = await conn.query<RowDataPacket[]>("SELECT GET_LOCK(?,0) AS held", [lock]);
    held = Number(acquired.held) === 1;
    if (!held) return { ...result, busy: true };

    const [entries] = await conn.query<QueueEntry[]>(
      `SELECT q.*,l.document_type,l.direction,l.letter_number,DATE_FORMAT(l.letter_date,'%Y-%m-%d') letter_date,
        n.seq_base,n.variant,l.subject,l.recipient,l.confidentiality,l.status,l.deleted_at,l.sent_date,
        COALESCE(NULLIF(TRIM(u.alias),''),u.name,'SIAP') sender_alias,file.id attachment_id,
        r.source register_source,r.cancelled_at,COALESCE(r.signed,0) signed,
        (${SHEET_SIGNED_ATTACHMENT} IS NOT NULL OR nd.manual_reason IS NOT NULL) has_signed_file
       FROM siap_letter_sheet_sync q LEFT JOIN siap_letters l ON l.id=q.letter_id
       LEFT JOIN siap_users u ON u.id=l.created_by LEFT JOIN siap_number_ledger n ON n.letter_id=l.id
       ${SHEET_ATTACHMENT_JOINS}
       WHERE q.revision<>q.synced_revision AND (q.spreadsheet_id IS NOT NULL OR ? IS NOT NULL)
         AND (?=1 OR q.next_attempt_at<=UTC_TIMESTAMP(6))
         ${options.ids?.length ? "AND q.letter_id IN (?)" : ""}
         ${options.userId ? "AND l.created_by=?" : ""}
       ORDER BY q.removed_at IS NULL,q.next_attempt_at,q.letter_id LIMIT 40`,
      [configuredId, Number(Boolean(options.retry)), ...(options.ids?.length ? [options.ids] : []), ...(options.userId ? [options.userId] : [])],
    );
    const batches = new Map<string, QueueEntry[]>();
    for (const entry of entries) {
      const spreadsheetId = entry.spreadsheet_id ?? configuredId;
      if (!spreadsheetId) continue;
      const token = entry.removed_at ? null : entry.public_token ?? randomBytes(32).toString("base64url");
      const [assigned] = await conn.execute<ResultSetHeader>(
        `UPDATE siap_letter_sheet_sync SET spreadsheet_id=?, public_token=?
         WHERE letter_id=? AND revision=?`, [spreadsheetId, token, entry.letter_id, entry.revision],
      );
      if (assigned.affectedRows !== 1) continue;
      const batch = batches.get(spreadsheetId) ?? [];
      batch.push({ ...entry, public_token: token });
      batches.set(spreadsheetId, batch);
    }
    for (const [book, batch] of batches) {
      try {
        const rows = batch.flatMap(entry => cells(entry) ?? []);
        const deletedIds = batch.filter(entry => entry.removed_at || !entry.document_type).map(entry => entry.letter_id);
        if (rows.length || deletedIds.length) await syncLetterSheetRows(book, rows, deletedIds);
        for (const entry of batch) {
          const [written] = await conn.execute<ResultSetHeader>(
            `UPDATE siap_letter_sheet_sync SET synced_revision=?,attempts=0 WHERE letter_id=? AND revision=?`,
            [entry.revision, entry.letter_id, entry.revision],
          );
          result.synced += written.affectedRows;
        }
      } catch (error) {
        result.failed = true;
        console.warn("Sinkronisasi persuratan Google Sheets tertunda.", error instanceof Error ? error.message : "Google Sheets");
        for (const entry of batch) {
          await conn.execute(`UPDATE siap_letter_sheet_sync
            SET next_attempt_at=DATE_ADD(UTC_TIMESTAMP(6), INTERVAL LEAST(300,15*POW(2,LEAST(attempts,5))) SECOND),attempts=attempts+1
            WHERE letter_id=? AND revision=?`, [entry.letter_id, entry.revision]);
        }
      }
    }
  } catch (error) {
    result.failed = true;
    console.warn("Antrean sinkronisasi persuratan belum bisa diproses.", error instanceof Error && "code" in error ? error.code : "SIAP");
  } finally {
    if (conn && held) {
      const [[released]] = await conn.query<RowDataPacket[]>("SELECT RELEASE_LOCK(?) AS done", [lock]).catch(() => [[{ done: 0 }]]);
      if (Number(released.done) === 1) conn.release();
      else conn.destroy();
    } else conn?.release();
  }
  return result;
}

export function startLetterSheetSync() {
  if (!process.env.ARU_SHEETS_SERVICE_ACCOUNT_FILE) return;
  const run = async () => {
    await flushLetterSheets();
    setTimeout(run, 5_000).unref();
  };
  setTimeout(run, 1_500).unref();
}
