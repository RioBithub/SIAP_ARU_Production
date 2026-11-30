import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { RegisterAccError } from "@/lib/register-acc";
import { REGISTER_ACC_ROLES } from "@/lib/register-acc-types";

export async function requireRegisterAccUser() {
  const user = await getCurrentUser();
  if (!user) throw new RegisterAccError("Silakan masuk.", 401);
  if (!REGISTER_ACC_ROLES.includes(user.role)) throw new RegisterAccError("Akses Register ACC tidak tersedia untuk akun ini.", 403);
  return user;
}

export function registerAccErrorResponse(error: unknown) {
  const message = error instanceof Error && !("code" in error) ? error.message : "Register ACC belum dapat diproses.";
  return NextResponse.json({ ok: false, error: message }, { status: error instanceof RegisterAccError ? error.status : 400 });
}
