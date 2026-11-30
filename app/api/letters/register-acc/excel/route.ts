import { NextResponse } from "next/server";
import { auditLog } from "@/lib/audit";
import { createRegisterAcc, listRegisterAcc, RegisterAccError } from "@/lib/register-acc";
import { registerAccErrorResponse, requireRegisterAccUser } from "@/lib/register-acc-api";
import { registerAccPublicUrl, syncRegisterAcc } from "@/lib/register-acc-sheets";
import { readRegisterAccWorkbook, registerAccWorkbook } from "@/lib/register-acc-workbook";
import { takeFile } from "@/lib/v11-data";
import { jakartaDate } from "@/lib/v11-workflow";

export const runtime = "nodejs";

export async function GET(request: Request) {
  try {
    const user = await requireRegisterAccUser();
    const params = new URL(request.url).searchParams;
    const template = params.get("template") === "1";
    const rows = template ? [] : await listRegisterAcc(user, { query: params.get("q") ?? undefined, limit: 20_000 });
    const filename = template ? "Template-Register-ACC.xlsx" : "Register-ACC-" + jakartaDate() + ".xlsx";
    const bytes = registerAccWorkbook(rows, registerAccPublicUrl());
    return new Response(bytes, { headers: {
      "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "Content-Disposition": `attachment; filename="${filename}"`,
      "Cache-Control": "private, no-store",
    } });
  } catch (error) {
    return registerAccErrorResponse(error);
  }
}

export async function POST(request: Request) {
  try {
    const user = await requireRegisterAccUser();
    const form = await request.formData();
    const file = takeFile(form.get("file"));
    if (!file) throw new RegisterAccError("Pilih file Excel register.");
    const result = await readRegisterAccWorkbook(file);
    const ids: string[] = [];
    let duplicates = 0;
    let invalid = result.issues.length;
    const issues = result.issues.slice(0, 30);
    for (const { label, input } of result.rows) {
      try {
        const entry = await createRegisterAcc(user, input, request);
        ids.push(entry.id);
      } catch (error) {
        if (error instanceof RegisterAccError && error.status === 409) duplicates++;
        else invalid++;
        if (issues.length < 30) {
          const message = error instanceof Error && !("code" in error) ? error.message : "Entri belum bisa disimpan.";
          issues.push(label + " · " + message);
        }
      }
    }
    await auditLog({
      user, action: "LETTER_REGISTER_ACC_EXCEL", entityType: "LETTER", request,
      metadata: { inserted: ids.length, duplicates, invalid },
    });
    const sync = await syncRegisterAcc(user, ids.length ? ids : undefined);
    return NextResponse.json({ ok: true, data: { inserted: ids.length, duplicates, invalid, issues, sync } });
  } catch (error) {
    return registerAccErrorResponse(error);
  }
}
