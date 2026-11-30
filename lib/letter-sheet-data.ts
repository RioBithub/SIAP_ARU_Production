import type { PoolConnection, RowDataPacket } from "mysql2/promise";
import { numberSourceSettings } from "@/lib/correspondence-settings";
import { db } from "@/lib/db";
import { normalizeSheetUrl } from "@/lib/google-number-register";

export async function letterSpreadsheetId(conn: Pick<PoolConnection, "query"> = db) {
  const { sheetUrl } = await numberSourceSettings(conn);
  return sheetUrl ? normalizeSheetUrl(sheetUrl).split("/")[5] : null;
}

const original = `CASE WHEN nd.letter_id IS NOT NULL THEN nd.source_attachment_id
  ELSE COALESCE(l.active_original_attachment_id,
    IF(d.letter_id IS NULL AND r.letter_id IS NULL,
      (SELECT o.id FROM siap_attachments o WHERE o.letter_id=l.id AND o.disposition_id IS NULL AND o.attachment_kind='ORIGINAL'
       ORDER BY o.created_at DESC,o.id DESC LIMIT 1),NULL)) END`;

export const SHEET_SIGNED_ATTACHMENT = "COALESCE(r.signed_attachment_id,v.signature_attachment_id,s.final_attachment_id,sa.final_attachment_id)";

export const SHEET_ATTACHMENT_JOINS = `
  LEFT JOIN siap_register_acc r ON r.letter_id=l.id
  LEFT JOIN siap_v11_letters v ON v.letter_id=l.id
  LEFT JOIN siap_v11_nota_documents nd ON nd.letter_id=l.id
  LEFT JOIN siap_correspondence_drafts d ON d.letter_id=l.id
  LEFT JOIN siap_v11_signing s ON s.letter_id=l.id AND s.status='COMPLETED'
  LEFT JOIN siap_v11_attachment_signing sa ON sa.source_attachment_id=(${original}) AND sa.status='COMPLETED'
  LEFT JOIN siap_attachments file ON file.id=COALESCE(${SHEET_SIGNED_ATTACHMENT},(${original}))
    AND file.letter_id=l.id AND file.disposition_id IS NULL`;

export type SharedLetterFile = RowDataPacket & { storage_path: string; is_compressed: number; original_name: string };

export async function getSharedLetterFile(token: string) {
  if (!/^[A-Za-z0-9_-]{43}$/.test(token)) return null;
  const [[file]] = await db.query<SharedLetterFile[]>(
    `SELECT file.storage_path,file.is_compressed,file.original_name
     FROM siap_letter_sheet_sync q JOIN siap_letters l ON l.id=q.letter_id
     ${SHEET_ATTACHMENT_JOINS}
     WHERE q.public_token=? AND q.removed_at IS NULL AND l.deleted_at IS NULL AND l.confidentiality<>'RAHASIA'
       AND l.legacy_import_key IS NULL AND file.id IS NOT NULL LIMIT 1`, [token],
  );
  return file ?? null;
}
