import { NextResponse } from "next/server";
import type { RowDataPacket } from "mysql2/promise";
import { auditLog } from "@/lib/audit";
import { getCurrentUser } from "@/lib/auth";
import { db, withTransaction } from "@/lib/db";
import { SHEET_LETTER, suppressLetterSheet } from "@/lib/letter-sheet-queue";
import { letterSheetState } from "@/lib/letter-sheet-status";
import { flushLetterSheets } from "@/lib/letter-sheet-sync";

export const runtime = "nodejs";

export async function DELETE(request: Request, { params }: { params: { id: string } }) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ ok: false, error: "Silakan masuk." }, { status: 401 });
  if (user.role !== "ROOT_ADMIN") return NextResponse.json({ ok: false, error: "Khusus Root Admin." }, { status: 403 });

  try {
    const id = params.id;
    const allowed = await withTransaction(async conn => {
      const [[row]] = await conn.query<RowDataPacket[]>(
        `SELECT q.removed_at FROM siap_letter_sheet_sync q JOIN siap_letters l ON l.id=q.letter_id
         WHERE q.letter_id=? AND ${SHEET_LETTER} FOR UPDATE`, [id],
      );
      if (!row) return false;
      if (row.removed_at) return true;
      await suppressLetterSheet(conn, id);
      await auditLog({ user, action: "LETTER_SHEETS_REMOVE", entityType: "LETTER", entityId: id, request }, conn);
      return true;
    });
    if (!allowed) return NextResponse.json({ ok: false, error: "Baris surat dari SIAP tidak ditemukan." }, { status: 404 });

    await flushLetterSheets({ ids: [id], retry: true });
    const [[row]] = await db.query<RowDataPacket[]>("SELECT revision,synced_revision,removed_at FROM siap_letter_sheet_sync WHERE letter_id=?", [id]);
    return NextResponse.json({ ok: true, data: { state: letterSheetState({
      revision: row.revision, synced_revision: row.synced_revision, removed_at: row.removed_at,
    }) } });
  } catch {
    return NextResponse.json({ ok: false, error: "Baris Google Sheets belum dapat dihapus." }, { status: 500 });
  }
}
