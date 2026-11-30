import { NextResponse } from "next/server";
import * as XLSX from "xlsx";
import { getCurrentUser } from "@/lib/auth";
import { bankDetailStatusLabels } from "@/lib/bank-detail-status";
import { getBankDetails, importBankDetails } from "@/lib/bank-details";
import { BankWriteError, bankWriteStatus } from "@/lib/bank-write";
import { canEditFinance, canSeeBankStatement } from "@/lib/permissions";

export const runtime = "nodejs";

function errorResponse(error: unknown) {
  const message = error instanceof Error && !("code" in error) ? error.message : "Rincian rekening koran gagal diproses.";
  return NextResponse.json({ ok: false, error: message }, { status: bankWriteStatus(error) });
}

export async function GET(request: Request) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ ok: false, error: "Silakan masuk." }, { status: 401 });
  if (!canSeeBankStatement(user.role)) return NextResponse.json({ ok: false, error: "Akses perbankan diperlukan." }, { status: 403 });
  try {
    const query = new URL(request.url).searchParams;
    const from = query.get("from") ?? "";
    const to = query.get("to") ?? "";
    const data = await getBankDetails(query.get("account_id") ?? "", from, to);
    if (query.get("export") !== "1") return NextResponse.json({ ok: true, data });

    const details = new Map(data.rows.map(row => [row.id, row]));
    const sheet = XLSX.utils.aoa_to_sheet([
      ["Rincian Rekening Koran", data.account.bank_name, String(data.account.account_number)],
      ["Periode", from, to],
      ["Tanggal & Waktu", "Mutasi Rekening Koran", "No. Referensi", "Debit", "Kredit", "Saldo Rekening",
        "Status Rincian", "Keterangan Buku Bank", "No. Bukti", "Debet Buku", "Kredit Buku", "Saldo Buku",
        "Sumber Rekening Koran", "File Excel Asal"],
      ...data.transactions.map(row => {
        const book = details.get(row.detail_id ?? "");
        return [row.transaction_at, row.description, row.reference_no, row.debit_amount, row.credit_amount, row.balance,
          bankDetailStatusLabels[row.status], book?.description, book?.proof_no, book?.debit_amount, book?.credit_amount,
          book?.balance, row.source, book?.original_name];
      }),
    ]);
    sheet["!cols"] = [22, 50, 25, 16, 16, 18, 24, 50, 25, 16, 16, 18, 23, 36].map(wch => ({ wch }));
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, sheet, "Rincian Rekening Koran");
    const unlinked = data.rows.filter(row => row.status !== "LINKED");
    if (unlinked.length) {
      const bookSheet = XLSX.utils.aoa_to_sheet([
        ["Tanggal", "Keterangan Buku Bank", "No. Bukti", "Debet Buku", "Kredit Buku", "Saldo Buku", "Status", "File Excel Asal"],
        ...unlinked.map(row => [row.entry_date, row.description, row.proof_no, row.debit_amount, row.credit_amount,
          row.balance, bankDetailStatusLabels[row.status], row.original_name]),
      ]);
      bookSheet["!cols"] = [13, 50, 25, 16, 16, 18, 30, 36].map(wch => ({ wch }));
      XLSX.utils.book_append_sheet(workbook, bookSheet, "Buku Bank Belum Tertaut");
    }
    const bytes = new Uint8Array(XLSX.write(workbook, { type: "buffer", bookType: "xlsx" }));
    return new NextResponse(bytes, { headers: {
      "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "Content-Disposition": `attachment; filename="rincian-rekening-koran-${from}-${to}.xlsx"`,
      "Cache-Control": "private, no-store",
    } });
  } catch (error) {
    return errorResponse(error);
  }
}

export async function POST(request: Request) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ ok: false, error: "Silakan masuk." }, { status: 401 });
  if (!canEditFinance(user.role)) return NextResponse.json({ ok: false, error: "Hanya Finance dan Root Admin yang dapat mengimpor rincian." }, { status: 403 });
  try {
    const form = await request.formData();
    const accountId = String(form.get("account_id") ?? "");
    const file = form.get("file");
    if (!accountId || !(file instanceof File)) throw new BankWriteError("Pilih rekening dan file Excel.", 400);
    const data = await importBankDetails(user, accountId, file, request);
    return NextResponse.json({ ok: true, data }, { status: data.inserted ? 201 : 200 });
  } catch (error) {
    return errorResponse(error);
  }
}
