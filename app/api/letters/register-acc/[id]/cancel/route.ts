import { NextResponse } from "next/server";
import { cancelRegisterAcc } from "@/lib/register-acc";
import { registerAccErrorResponse, requireRegisterAccUser } from "@/lib/register-acc-api";
import { syncRegisterAcc } from "@/lib/register-acc-sheets";

export const runtime = "nodejs";

export async function POST(request: Request, { params }: { params: { id: string } }) {
  try {
    const user = await requireRegisterAccUser();
    await cancelRegisterAcc(user, params.id, request);
    return NextResponse.json({ ok: true, data: { sync: await syncRegisterAcc(user, [params.id]) } });
  } catch (error) {
    return registerAccErrorResponse(error);
  }
}
