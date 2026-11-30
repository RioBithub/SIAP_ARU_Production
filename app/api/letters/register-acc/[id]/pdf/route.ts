import { NextResponse } from "next/server";
import { attachRegisterAccPdf, RegisterAccError } from "@/lib/register-acc";
import { registerAccErrorResponse, requireRegisterAccUser } from "@/lib/register-acc-api";
import { syncRegisterAcc } from "@/lib/register-acc-sheets";
import { takeFile } from "@/lib/v11-data";

export const runtime = "nodejs";

export async function POST(request: Request, { params }: { params: { id: string } }) {
  try {
    const user = await requireRegisterAccUser();
    const form = await request.formData();
    const file = takeFile(form.get("file"));
    if (!file) throw new RegisterAccError("Pilih file PDF surat.");
    await attachRegisterAccPdf(user, params.id, file, form.get("signed") === "1", request);
    return NextResponse.json({ ok: true, data: { sync: await syncRegisterAcc(user, [params.id]) } });
  } catch (error) {
    return registerAccErrorResponse(error);
  }
}
