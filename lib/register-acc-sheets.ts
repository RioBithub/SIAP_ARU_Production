import type { RowDataPacket } from "mysql2/promise";
import { db } from "@/lib/db";
import { flushLetterSheets } from "@/lib/letter-sheet-sync";
import { REGISTER_ACC_PATH } from "@/lib/register-acc-types";
import type { SessionUser } from "@/lib/types";

export type RegisterAccSync = { synced: number; state: "SYNCED" | "PENDING" | "UNCONFIGURED"; message?: string };

export function registerAccPublicUrl() {
  return new URL(REGISTER_ACC_PATH, process.env.APP_URL || "https://siap.aruraharja.co.id").href;
}

export async function syncRegisterAcc(user: SessionUser, ids?: string[]): Promise<RegisterAccSync> {
  const userId = user.role === "ROOT_ADMIN" ? undefined : user.id;
  const { synced, configured, busy, failed } = await flushLetterSheets({ ids, userId, retry: !ids });
  if (failed) return { synced, state: "PENDING", message: "Sinkronisasi Google Sheets tertunda. Entri tersimpan di SIAP." };
  if (!configured) return { synced, state: "UNCONFIGURED", message: "Spreadsheet register belum dikonfigurasi." };
  if (busy) return { synced, state: "PENDING" };
  const [[pending]] = await db.query<RowDataPacket[]>(
    `SELECT 1 FROM siap_register_acc r JOIN siap_letters l ON l.id=r.letter_id
     JOIN siap_letter_sheet_sync q ON q.letter_id=l.id
     WHERE l.deleted_at IS NULL AND q.synced_revision<>q.revision AND (l.created_by=? OR ?='ROOT_ADMIN')
       ${ids?.length ? "AND q.letter_id IN (?)" : ""} LIMIT 1`,
    [user.id, user.role, ...(ids?.length ? [ids] : [])],
  );
  return { synced, state: pending ? "PENDING" : "SYNCED" };
}
