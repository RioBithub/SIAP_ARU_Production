import { NextResponse } from "next/server";
import type { RowDataPacket } from "mysql2/promise";
import { auditLog } from "@/lib/audit";
import { getCurrentUser } from "@/lib/auth";
import { BankWriteError, bankWriteStatus } from "@/lib/bank-write";
import { withTransaction } from "@/lib/db";

export const runtime = "nodejs";

export async function PATCH(request: Request, { params }: { params: { id: string } }) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ ok: false, error: "Silakan masuk." }, { status: 401 });
  if (user.role !== "ROOT_ADMIN") {
    return NextResponse.json({ ok: false, error: "Sampah rekening hanya tersedia untuk Root Admin." }, { status: 403 });
  }

  try {
    const body = await request.json().catch(() => null);
    const trash = body?.trash;
    if (typeof trash !== "boolean") throw new BankWriteError("Pilih aksi rekening yang valid.", 400);

    await withTransaction(async conn => {
      const [[account]] = await conn.query<RowDataPacket[]>(
        `SELECT bank_name,account_name,is_active,trashed_at
         FROM siap_bank_accounts WHERE id=? FOR UPDATE`, [params.id],
      );
      if (!account || (!Number(account.is_active) && !account.trashed_at)) {
        throw new BankWriteError("Rekening tidak ditemukan.", 404);
      }
      if (Boolean(account.trashed_at) === trash) return;

      await conn.execute(
        `UPDATE siap_bank_accounts
         SET is_active=?,trashed_at=${trash ? "UTC_TIMESTAMP(6)" : "NULL"},updated_by=?
         WHERE id=?`, [trash ? 0 : 1, user.id, params.id],
      );
      await auditLog({
        user,
        action: trash ? "BANK_ACCOUNT_TRASH" : "BANK_ACCOUNT_RESTORE",
        entityType: "BANK_ACCOUNT",
        entityId: params.id,
        metadata: { bankName: account.bank_name, accountName: account.account_name },
        request,
      }, conn);
    });

    return NextResponse.json({ ok: true, data: { trashed: trash } });
  } catch (error) {
    const message = error instanceof BankWriteError ? error.message : "Status rekening gagal disimpan.";
    return NextResponse.json({ ok: false, error: message }, { status: bankWriteStatus(error) });
  }
}
