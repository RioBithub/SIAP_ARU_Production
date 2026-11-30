import { randomUUID } from "node:crypto";
import type { PoolConnection, RowDataPacket } from "mysql2/promise";
import { auditLog } from "@/lib/audit";
import { saveBusinessDocument } from "@/lib/business-document-data";
import { NOTA_NUMBER_CODES } from "@/lib/correspondence-number-source";
import { numberSourceSettings } from "@/lib/correspondence-settings";
import { saveCorrespondencePdf } from "@/lib/correspondence-draft-data";
import { checkedCorrespondenceLayout, senderTitle, signatureAccountName } from "@/lib/correspondence-layout";
import { db, withTransaction } from "@/lib/db";
import { required, str } from "@/lib/http";
import { discardUncommittedFiles, insertLetterAttachment, type StoredLetterFile } from "@/lib/letter-uploads";
import { cancelLedgerForLetter, defaultNotaFormatId, recordRegisteredNumber, reserveLetterNumber } from "@/lib/numbering";
import { REGISTER_ACC_STATUS, type RegisterAccDirection, type RegisterAccEntry, type RegisterAccSource } from "@/lib/register-acc-types";
import type { SessionUser } from "@/lib/types";
import { checkedDate, saveProof } from "@/lib/v11-data";
import { jakartaDate } from "@/lib/v11-workflow";
import { normalizeSheetUrl } from "@/lib/google-number-register";

type Queryable = Pick<PoolConnection, "query">;

export class RegisterAccError extends Error {
  constructor(message: string, readonly status = 400) { super(message); }
}

export type RegisterAccInput = {
  direction: RegisterAccDirection;
  documentType: string;
  formatId: string;
  formatCode: string;
  number: string;
  date: string;
  subject: string;
  recipient: string;
  summary: string;
  confidentiality: string;
  source: RegisterAccSource;
  signed: boolean;
  cancelled: boolean;
  requestKey: string | null;
  externalFileUrl: string | null;
  layout: ReturnType<typeof checkedCorrespondenceLayout> | null;
  business: unknown;
  file: File | null;
};

export function registerAccFileLink(value: unknown) {
  const link = str(value, 2000);
  if (!link) return null;
  try {
    const url = new URL(link);
    return url.protocol === "https:" && !url.username && !url.password ? url.href : null;
  } catch {
    return null;
  }
}

export function registerAccInput(value: unknown, source: RegisterAccSource, file: File | null = null): RegisterAccInput {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new RegisterAccError("Isi data Register ACC.");
  const body = value as Record<string, unknown>;
  const direction = body.direction;
  if (direction !== "OUTGOING" && direction !== "INTERNAL") throw new RegisterAccError("Pilih Surat Keluar atau Nota Dinas.");
  const documentType = direction === "INTERNAL" ? "NOTA_DINAS" : required(body.document_type, "Jenis surat", 80);
  const date = checkedDate(body.letter_date, "Tanggal surat");
  const number = str(body.letter_number, 255).replace(/\s*\/\s*/g, "/");
  if (source === "EXCEL" && !number) throw new RegisterAccError("Isi nomor surat pada Excel.");
  const confidentiality = str(body.confidentiality, 20).toUpperCase() || "BIASA";
  if (!["BIASA", "PENTING", "RAHASIA"].includes(confidentiality)) throw new RegisterAccError("Pilih sifat surat yang valid.");
  const signed = source !== "GENERATED" && body.signed === true;
  const cancelled = source === "EXCEL" && body.cancelled === true;
  const summary = str(body.summary, 5000);
  const layout = source === "GENERATED" ? checkedCorrespondenceLayout(body.document_layout) : null;
  if (source === "UPLOAD" && !file) throw new RegisterAccError("Pilih file PDF surat.");
  if (layout && !summary && !layout.blocks.length) throw new RegisterAccError("Isi surat atau tambahkan paragraf atau tabel.");
  if (layout && direction === "OUTGOING" && !layout.signers.length) throw new RegisterAccError("Isi minimal satu penandatangan Surat Keluar.");

  const key = typeof body.request_key === "string" ? body.request_key : "";
  const requestKey = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(key) ? key : null;
  return {
    direction, documentType, date, number, confidentiality, source, signed, cancelled, requestKey, layout, summary, file,
    formatId: str(body.number_format_id, 36), formatCode: str(body.format_code, 40),
    subject: required(body.subject, "Perihal", 500),
    recipient: source === "EXCEL" ? str(body.recipient, 255) : required(body.recipient, "Tujuan surat", 255),
    externalFileUrl: source === "EXCEL" ? registerAccFileLink(body.external_file_url) : null,
    business: body.business,
  };
}

export async function getRegisterAccSpreadsheet(conn: Queryable = db) {
  const settings = await numberSourceSettings(conn);
  return settings.sheetUrl ? normalizeSheetUrl(settings.sheetUrl).split("/")[5] : null;
}

async function registrationFormat(conn: PoolConnection, input: RegisterAccInput) {
  if (input.direction === "OUTGOING") {
    const [[active]] = await conn.query<RowDataPacket[]>(
      "SELECT id FROM siap_document_types WHERE code=? AND direction='OUTGOING' AND is_active=1", [input.documentType],
    );
    if (!active) throw new RegisterAccError("Jenis Surat Keluar tidak aktif atau tidak ditemukan.");
  }
  if (input.formatId) return input.formatId;
  if (input.direction === "INTERNAL" && !input.formatCode) return defaultNotaFormatId(conn);
  const [formats] = await conn.query<RowDataPacket[]>(
    `SELECT id,code FROM siap_number_formats WHERE is_active=1
      AND (${input.direction === "INTERNAL" ? "code IN (?)" : "document_type=?"}) ORDER BY code,id`,
    [input.direction === "INTERNAL" ? NOTA_NUMBER_CODES : input.documentType],
  );
  const format = input.formatCode ? formats.find(entry => entry.code === input.formatCode) : formats[0];
  if (!format) throw new RegisterAccError("Pilih format nomor yang sesuai dengan jenis surat.");
  return String(format.id);
}

async function priorRequest(user: SessionUser, requestKey: string, conn: Queryable = db) {
  const [[row]] = await conn.query<RowDataPacket[]>(
    `SELECT l.id,l.letter_number FROM siap_register_acc r JOIN siap_letters l ON l.id=r.letter_id
     WHERE r.request_key=? AND l.created_by=? AND l.deleted_at IS NULL`, [requestKey, user.id],
  );
  return row ? { id: String(row.id), number: String(row.letter_number), reused: true } : null;
}

function numberKey(value: string) {
  return value.normalize("NFC").replace(/\s+/g, "").toUpperCase();
}

export async function createRegisterAcc(user: SessionUser, input: RegisterAccInput, request: Request) {
  const staged: StoredLetterFile[] = [];
  try {
    const result = await withTransaction(async conn => {
      if (input.requestKey) {
        const prior = await priorRequest(user, input.requestKey, conn);
        if (prior) return prior;
      }
      const formatId = await registrationFormat(conn, input);
      await conn.query("SELECT id FROM siap_number_formats WHERE id=? FOR UPDATE", [formatId]);
      const id = randomUUID();
      const from = input.direction === "INTERNAL" ? signatureAccountName(user) : null;

      await conn.execute(
        `INSERT INTO siap_letters
         (id,direction,document_type,number_format_id,subject,sender,recipient,letter_date,
          confidentiality,summary,status,is_public,is_backdated,uses_secretariat,secretariat_review_required,
          legacy_file_url,created_by,updated_by)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,0,?,0,0,?,?,?)`,
        [id, input.direction, input.documentType, formatId, input.subject, from, input.recipient, input.date,
          input.confidentiality, input.summary || null, REGISTER_ACC_STATUS, Number(input.date < jakartaDate()),
          input.externalFileUrl, user.id, user.id],
      );

      const numbering = { conn, formatId, letterId: id, letterDate: input.date, userId: user.id, documentType: input.documentType };
      let number = input.number;
      if (number) {
        if (!await recordRegisteredNumber(conn, { ...numbering, number })) {
          throw new RegisterAccError("Nomor surat ini sudah tercatat di SIAP ARU.", 409);
        }
      } else {
        const reservation = await reserveLetterNumber(numbering);
        number = reservation.rendered;
        await conn.execute("UPDATE siap_number_ledger SET status='ISSUED' WHERE id=?", [reservation.ledgerId]);
      }
      await conn.execute("UPDATE siap_letters SET letter_number=? WHERE id=?", [number, id]);

      if (input.business !== undefined) {
        await saveBusinessDocument(conn, user, { id, document_type: input.documentType, direction: input.direction }, input.business, true);
      }

      let signedId: string | null = null;
      if (input.layout) {
        await saveCorrespondencePdf(conn, {
          id, userId: user.id, direction: input.direction, number, date: input.date,
          subject: input.subject, body: input.summary, recipient: input.recipient,
          author: user.name, authorTitle: senderTitle(user), authorSignatureName: signatureAccountName(user),
          confidentiality: input.confidentiality, layout: input.layout,
        }, staged);
      } else if (input.file) {
        const file = await saveProof(input.file, true, "ORIGINAL");
        staged.push(file);
        const fileId = await insertLetterAttachment(conn, id, user.id, file, "ORIGINAL");
        if (input.signed) signedId = fileId;
        else await conn.execute("UPDATE siap_letters SET active_original_attachment_id=? WHERE id=?", [fileId, id]);
      }

      await conn.execute(
        `INSERT INTO siap_register_acc (letter_id,number_key,request_key,source,signed,signed_attachment_id,cancelled_at,cancelled_by)
         VALUES (?,?,?,?,?,?,IF(?,UTC_TIMESTAMP(6),NULL),?)`,
        [id, numberKey(number), input.requestKey, input.source, Number(input.signed), signedId, input.cancelled, input.cancelled ? user.id : null],
      );
      if (input.cancelled) await cancelLedgerForLetter(id, "Dibatalkan pada register Excel.", conn);
      await auditLog({
        user, action: "LETTER_REGISTER_ACC_CREATE", entityType: "LETTER", entityId: id,
        metadata: { number, direction: input.direction, source: input.source, signed: input.signed, cancelled: input.cancelled }, request,
      }, conn);
      return { id, number, reused: false };
    });
    staged.length = 0;
    return result;
  } catch (error) {
    await discardUncommittedFiles(staged);
    if (error instanceof Error && "code" in error && error.code === "ER_DUP_ENTRY") {
      if (input.requestKey) {
        const prior = await priorRequest(user, input.requestKey);
        if (prior) return prior;
      }
      throw new RegisterAccError("Nomor surat ini sudah tercatat di SIAP ARU.", 409);
    }
    throw error;
  }
}

export async function attachRegisterAccPdf(user: SessionUser, id: string, file: File, signed: boolean, request: Request) {
  const staged: StoredLetterFile[] = [];
  try {
    await withTransaction(async conn => {
      const [[entry]] = await conn.query<RowDataPacket[]>(
        `SELECT r.signed_attachment_id,r.cancelled_at,l.active_original_attachment_id
         FROM siap_letters l JOIN siap_register_acc r ON r.letter_id=l.id
         WHERE l.id=? AND l.deleted_at IS NULL AND (l.created_by=? OR ?='ROOT_ADMIN') FOR UPDATE`,
        [id, user.id, user.role],
      );
      if (!entry) throw new RegisterAccError("Surat register tidak ditemukan.", 404);
      if (entry.cancelled_at) throw new RegisterAccError("Surat ini sudah dibatalkan.", 409);
      const saved = await saveProof(file, true, signed ? "ADDITIONAL" : "ORIGINAL");
      staged.push(saved);
      const fileId = await insertLetterAttachment(conn, id, user.id, saved, signed ? "PROCESS" : "ORIGINAL");
      const sql = signed
        ? "UPDATE siap_register_acc SET signed=1,signed_attachment_id=?,sheet_revision=sheet_revision+1 WHERE letter_id=?"
        : "UPDATE siap_letters SET active_original_attachment_id=? WHERE id=?";
      await conn.execute(sql, [fileId, id]);
      if (!signed) await conn.execute("UPDATE siap_register_acc SET sheet_revision=sheet_revision+1 WHERE letter_id=?", [id]);
      await conn.execute("UPDATE siap_letters SET updated_by=?,updated_at=CURRENT_TIMESTAMP WHERE id=?", [user.id, id]);
      await auditLog({
        user, action: "LETTER_REGISTER_ACC_UPLOAD_PDF", entityType: "LETTER", entityId: id,
        metadata: { signed, attachmentId: fileId, previousAttachmentId: signed ? entry.signed_attachment_id : entry.active_original_attachment_id }, request,
      }, conn);
    });
    staged.length = 0;
  } catch (error) {
    await discardUncommittedFiles(staged);
    throw error;
  }
}

export async function cancelRegisterAcc(user: SessionUser, id: string, request: Request) {
  return withTransaction(async conn => {
    const [[entry]] = await conn.query<RowDataPacket[]>(
      `SELECT r.cancelled_at,l.letter_number
       FROM siap_letters l JOIN siap_register_acc r ON r.letter_id=l.id
       WHERE l.id=? AND l.deleted_at IS NULL AND (l.created_by=? OR ?='ROOT_ADMIN') FOR UPDATE`,
      [id, user.id, user.role],
    );
    if (!entry) throw new RegisterAccError("Surat register tidak ditemukan.", 404);
    if (entry.cancelled_at) return;
    await conn.execute(
      "UPDATE siap_register_acc SET cancelled_at=UTC_TIMESTAMP(6),cancelled_by=?,sheet_revision=sheet_revision+1 WHERE letter_id=?",
      [user.id, id],
    );
    await cancelLedgerForLetter(id, "Dibatalkan melalui Register ACC.", conn);
    await conn.execute("UPDATE siap_letters SET updated_by=?,updated_at=CURRENT_TIMESTAMP WHERE id=?", [user.id, id]);
    await auditLog({
      user, action: "LETTER_REGISTER_ACC_CANCEL", entityType: "LETTER", entityId: id,
      metadata: { number: entry.letter_number }, request,
    }, conn);
  });
}

type RegisterRow = RowDataPacket & Omit<RegisterAccEntry, "signed" | "cancelled" | "draft_pdf" | "signed_pdf" | "generated" | "sheets"> & {
  signed: number; draft_id: string | null; draft_name: string | null; signed_id: string | null; signed_name: string | null;
  cancelled: number;
  generated: number; sheet_revision: number; sheet_synced_revision: number; sheet_spreadsheet_id: string | null;
};

export async function listRegisterAcc(user: SessionUser, options: { id?: string; query?: string; limit: number }) {
  const sheetId = await getRegisterAccSpreadsheet();
  const q = (options.query ?? "").trim().slice(0, 100);
  const like = "%" + q + "%";
  const [rows] = await db.query<RegisterRow[]>(
    `SELECT l.id,l.direction,l.document_type,IF(l.direction='INTERNAL','Nota Dinas',COALESCE(t.name,l.document_type)) document_type_name,
       f.code format_code,l.letter_number,DATE_FORMAT(l.letter_date,'%Y-%m-%d') letter_date,l.subject,l.recipient,l.summary,l.confidentiality,
       u.name creator,r.source,r.signed,a.id draft_id,a.original_name draft_name,s.id signed_id,s.original_name signed_name,
       r.cancelled_at IS NOT NULL cancelled,
       (d.generated_attachment_id=a.id AND a.id IS NOT NULL) generated,l.legacy_file_url external_file_url,
       r.sheet_revision,r.sheet_synced_revision,r.sheet_spreadsheet_id
     FROM siap_register_acc r JOIN siap_letters l ON l.id=r.letter_id
     JOIN siap_users u ON u.id=l.created_by JOIN siap_number_formats f ON f.id=l.number_format_id
     LEFT JOIN siap_document_types t ON t.code=l.document_type AND t.direction=l.direction
     LEFT JOIN siap_attachments a ON a.id=l.active_original_attachment_id AND a.letter_id=l.id
     LEFT JOIN siap_attachments s ON s.id=r.signed_attachment_id AND s.letter_id=l.id
     LEFT JOIN siap_correspondence_drafts d ON d.letter_id=l.id
     WHERE l.deleted_at IS NULL AND (l.created_by=? OR ?='ROOT_ADMIN')
       AND (? IS NULL OR l.id=?) AND (?='' OR l.letter_number LIKE ? OR l.subject LIKE ? OR l.recipient LIKE ?)
     ORDER BY l.letter_date DESC,l.created_at DESC,l.id LIMIT ?`,
    [user.id, user.role, options.id ?? null, options.id ?? null, q, like, like, like, options.limit],
  );
  return rows.map((row): RegisterAccEntry => {
    const { draft_id, draft_name, signed_id, signed_name, sheet_revision, sheet_synced_revision, sheet_spreadsheet_id, ...data } = row;
    return {
      ...data,
      signed: Boolean(row.signed), cancelled: Boolean(row.cancelled), generated: Boolean(row.generated),
      draft_pdf: draft_id && draft_name ? { id: draft_id, name: draft_name } : null,
      signed_pdf: signed_id && signed_name ? { id: signed_id, name: signed_name } : null,
      external_file_url: registerAccFileLink(data.external_file_url),
      sheets: !sheetId ? "UNCONFIGURED" : sheet_spreadsheet_id === sheetId && sheet_revision === sheet_synced_revision ? "SYNCED" : "PENDING",
    };
  });
}
