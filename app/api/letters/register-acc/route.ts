import { NextResponse } from "next/server";
import { createRegisterAcc, listRegisterAcc, RegisterAccError, registerAccInput } from "@/lib/register-acc";
import { registerAccErrorResponse, requireRegisterAccUser } from "@/lib/register-acc-api";
import { syncRegisterAcc } from "@/lib/register-acc-sheets";
import { takeFile } from "@/lib/v11-data";

export const runtime = "nodejs";

export async function GET(request: Request) {
  try {
    const user = await requireRegisterAccUser();
    const params = new URL(request.url).searchParams;
    const id = params.get("id")?.slice(0, 36) || undefined;
    const rows = await listRegisterAcc(user, { id, query: params.get("q") ?? undefined, limit: id ? 1 : 500 });
    if (id && !rows.length) throw new RegisterAccError("Surat register tidak ditemukan.", 404);
    return NextResponse.json({ ok: true, data: rows });
  } catch (error) {
    return registerAccErrorResponse(error);
  }
}

export async function POST(request: Request) {
  try {
    const user = await requireRegisterAccUser();
    const form = request.headers.get("content-type")?.includes("multipart/form-data") ? await request.formData() : null;
    const body = form ? JSON.parse(String(form.get("metadata") || "{}")) : await request.json();
    const source = body?.source;
    if (source !== "GENERATED" && source !== "UPLOAD") throw new RegisterAccError("Pilih buat surat atau daftarkan PDF.");
    const file = takeFile(form?.get("file"));
    if (source === "GENERATED" && file) throw new RegisterAccError("Pilih buat surat atau daftarkan satu PDF.");
    const data = await createRegisterAcc(user, registerAccInput(body, source, file), request);
    const sync = await syncRegisterAcc(user, [data.id]);
    return NextResponse.json({ ok: true, data: { ...data, sync } }, { status: data.reused ? 200 : 201 });
  } catch (error) {
    return registerAccErrorResponse(error);
  }
}
