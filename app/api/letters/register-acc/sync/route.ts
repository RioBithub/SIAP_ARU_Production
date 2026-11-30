import { NextResponse } from "next/server";
import { registerAccErrorResponse, requireRegisterAccUser } from "@/lib/register-acc-api";
import { syncRegisterAcc } from "@/lib/register-acc-sheets";

export const runtime = "nodejs";

export async function POST() {
  try {
    const user = await requireRegisterAccUser();
    return NextResponse.json({ ok: true, data: await syncRegisterAcc(user) });
  } catch (error) {
    return registerAccErrorResponse(error);
  }
}
