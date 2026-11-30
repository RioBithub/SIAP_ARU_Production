import type { PoolConnection } from "mysql2/promise";

export const SHEET_LETTER = `l.legacy_import_key IS NULL
  AND (l.direction='OUTGOING' OR (l.direction='INTERNAL' AND l.document_type='NOTA_DINAS'))`;

const trackedLetterActions = new Set([
  "LETTER_CREATE", "LETTER_UPDATE", "LETTER_TRASH", "LETTER_RESTORE", "LETTER_SUBMIT", "LETTER_HANDOFF_NOTA_DRAFT",
  "LETTER_SEND_NOTA_REPLY", "LETTER_SEND_NOTA_DIRECT", "LETTER_APPROVE", "LETTER_APPROVE_FINAL", "LETTER_UNDO_APPROVAL",
  "LETTER_RETURN", "LETTER_RETURN_PREVIOUS", "LETTER_REJECT", "LETTER_CANCEL", "LETTER_PREPARE_ISSUE", "LETTER_ISSUE",
  "LETTER_MARK_SENT", "LETTER_COMPLETE", "LETTER_GENERATE_OUTGOING_PDF", "LETTER_GENERATE_NOTA_PDF",
  "LETTER_DECLARE_NOTA_SIGNED", "LETTER_RESET_NOTA_SIGNATURE", "LETTER_NOTA_SANDBOX_SIGNED", "LETTER_MEKARI_STATUS",
  "LETTER_UPLOAD_NOTA_SIGNATURE", "LETTER_UPLOAD_OUTGOING_SIGNATURE", "LETTER_REGISTER_ACC_CREATE",
  "LETTER_REGISTER_ACC_UPLOAD_PDF", "LETTER_REGISTER_ACC_CANCEL",
]);

export async function suppressLetterSheet(conn: Pick<PoolConnection, "execute">, id: string) {
  await conn.execute(`UPDATE siap_letter_sheet_sync SET
    synced_revision=IF(spreadsheet_id IS NULL,revision+1,synced_revision),
    removed_at=UTC_TIMESTAMP(6),public_token=NULL,revision=revision+1,attempts=0,next_attempt_at=UTC_TIMESTAMP(6)
    WHERE letter_id=? AND removed_at IS NULL`, [id]);
}

export async function queueLetterSheetChange(conn: Pick<PoolConnection, "execute">, entityType: string, action: string, id: string) {
  if (entityType === "LETTER" && action === "LETTER_PURGE") {
    await suppressLetterSheet(conn, id);
    return;
  }
  const attachment = entityType === "ATTACHMENT" && action === "ATTACHMENT_UPLOAD";
  if (!attachment && (entityType !== "LETTER" || !trackedLetterActions.has(action))) return;
  await conn.execute(
    `INSERT INTO siap_letter_sheet_sync (letter_id,next_attempt_at)
     SELECT l.id,UTC_TIMESTAMP(6) FROM siap_letters l WHERE ${SHEET_LETTER} AND l.id=${attachment
       ? "(SELECT a.letter_id FROM siap_attachments a WHERE a.id=? AND a.disposition_id IS NULL AND a.attachment_kind='ORIGINAL')"
       : "?"}
     ON DUPLICATE KEY UPDATE revision=revision+IF(removed_at IS NULL,1,0),
       attempts=IF(removed_at IS NULL,0,attempts),next_attempt_at=IF(removed_at IS NULL,UTC_TIMESTAMP(6),next_attempt_at)`, [id],
  );
}
