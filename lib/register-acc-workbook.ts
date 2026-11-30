import * as XLSX from "xlsx";
import { REGISTER_SHEETS, normalizeRegisterNumber, parseRegisterDate, parseRegisterSlot } from "@/lib/aru-register";
import { RegisterAccError, registerAccInput, type RegisterAccInput } from "@/lib/register-acc";
import type { RegisterAccEntry } from "@/lib/register-acc-types";
import { MAX_FILE_BYTES } from "@/lib/upload";

export const REGISTER_ACC_IMPORT_LIMIT = 2000;
const HEADERS = ["Arah", "Jenis Dokumen", "Kode Format", "Nomor Surat", "Tanggal Surat", "Perihal", "Tujuan Surat",
  "Status Tanda Tangan", "Sifat", "Ringkasan", "Link Dokumen", "Status Register"] as const;
const value = (input: unknown) => String(input ?? "").trim();
const normalized = (input: unknown) => value(input).toUpperCase().replace(/[^A-Z0-9]/g, "");
const SIGNED = new Set(["SIGNED", "SUDAHDITANDATANGANI", "SUDAHTTD"]);
const CANCELLED = new Set(["BATAL", "DIBATALKAN", "CANCELLED"]);

function notaFormat(number: string) {
  if (/^DIR\//i.test(number)) return "DIR";
  if (/^OPRSL\//i.test(number)) return "OPS";
  return "UMUM";
}

function cellLink(sheet: XLSX.WorkSheet, row: number, column: number, fallback: unknown) {
  const cell = sheet[XLSX.utils.encode_cell({ r: row, c: column })];
  return cell?.l?.Target ?? fallback;
}

export function registerAccWorkbook(entries: RegisterAccEntry[], baseUrl: string) {
  const sheet = XLSX.utils.aoa_to_sheet([
    [...HEADERS],
    ...entries.map(row => [
      row.direction === "INTERNAL" ? "Nota Dinas" : "Surat Keluar", row.document_type, row.format_code,
      row.letter_number, row.letter_date, row.subject, row.recipient,
      row.signed ? "Sudah ditandatangani" : "Belum ditandatangani", row.confidentiality, row.summary,
      row.signed_pdf || row.draft_pdf ? baseUrl + "?letter_id=" + row.id : row.external_file_url || "",
      row.cancelled ? "Dibatalkan" : "Terdaftar",
    ]),
  ]);
  sheet["!cols"] = [16, 24, 16, 30, 16, 58, 42, 23, 15, 45, 45, 18].map(wch => ({ wch }));
  sheet["!autofilter"] = { ref: sheet["!ref"] ?? "A1:L1" };
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, sheet, "Register ACC");
  return new Uint8Array(XLSX.write(workbook, { type: "buffer", bookType: "xlsx" }));
}

export async function readRegisterAccWorkbook(file: File) {
  if (!/\.xlsx?$/i.test(file.name) || file.size === 0 || file.size > MAX_FILE_BYTES) {
    throw new RegisterAccError("Pilih file .xlsx atau .xls hingga 10 MB.");
  }
  const bytes = Buffer.from(await file.arrayBuffer());
  const xlsx = bytes.subarray(0, 4).equals(Buffer.from("504b0304", "hex"));
  const xls = bytes.subarray(0, 8).equals(Buffer.from("d0cf11e0a1b11ae1", "hex"));
  if (!xlsx && !xls) throw new RegisterAccError("Isi file harus berupa workbook Excel.");
  const workbook = XLSX.read(bytes, { type: "buffer", sheetRows: REGISTER_ACC_IMPORT_LIMIT + 5 });
  const rows: { label: string; input: RegisterAccInput }[] = [];
  const issues: string[] = [];
  let recognized = 0;
  let count = 0;

  for (const name of workbook.SheetNames) {
    const sheet = workbook.Sheets[name];
    const config = REGISTER_SHEETS.find(candidate => normalized(candidate.sheet) === normalized(name));
    const isCanonical = normalized(name) === "REGISTERACC";
    const isNota = normalized(name) === "NOTADINAS";
    if (!isCanonical && !isNota && !config) continue;
    recognized++;
    const columnOffset = sheet["!ref"] ? XLSX.utils.decode_range(sheet["!ref"]).s.c : 0;
    const table = XLSX.utils.sheet_to_json<unknown[]>(sheet, { header: 1, defval: "", blankrows: true, range: 0 });
    const headerIndex = config ? 3 : 0;
    const header = (table[headerIndex] ?? []).map(normalized);
    const indexOf = (...labels: string[]) => header.findIndex(column => labels.includes(column));
    const numberColumn = indexOf("NOMORSURAT", "NOSURAT");
    const dateColumn = indexOf("TANGGALSURAT", "TANGGAL");
    const subjectColumn = indexOf("PERIHAL", "SUBJEK");
    const recipientColumn = indexOf("TUJUANSURAT", "TUJUAN", "KEPADA");
    const linkColumn = header.findIndex(column => /^(LINKFILE|LINKDOKUMEN)/.test(column));
    if ([numberColumn, dateColumn, subjectColumn, recipientColumn].some(index => index < 0)) {
      issues.push(name + " · Kolom nomor, tanggal, perihal, dan tujuan wajib ada.");
      continue;
    }
    if (sheet["!fullref"] && XLSX.utils.decode_range(sheet["!fullref"]).e.r >= REGISTER_ACC_IMPORT_LIMIT + 5) {
      throw new RegisterAccError(`Impor maksimal ${REGISTER_ACC_IMPORT_LIMIT} entri. Pisahkan file ke beberapa bagian.`);
    }

    for (const [index, row] of table.entries()) {
      if (index <= headerIndex || (row[numberColumn] === "" && row[subjectColumn] === "" && row[dateColumn] === "")) continue;
      count++;
      if (count > REGISTER_ACC_IMPORT_LIMIT) {
        throw new RegisterAccError(`Impor maksimal ${REGISTER_ACC_IMPORT_LIMIT} entri per file.`);
      }
      const label = name + " baris " + (index + 1);
      try {
        const get = (...labels: string[]) => row[indexOf(...labels)];
        const date = parseRegisterDate(row[dateColumn]).date;
        const rawNumber = config ? normalizeRegisterNumber(row[numberColumn]) : value(row[numberColumn]);
        const rawDirection = normalized(get("ARAH", "JENISARAH"));
        const direction = isNota || rawDirection === "NOTADINAS" || rawDirection === "INTERNAL" ? "INTERNAL" : "OUTGOING";
        const number = config && date && parseRegisterSlot(rawNumber)
          ? `${config.prefix}/${rawNumber.replace(",", ".")}/AR/${date.slice(0, 4)}` : rawNumber;
        const formatCode = value(get("KODEFORMAT", "SERI")).toUpperCase()
          || config?.formatCode || (direction === "INTERNAL" ? notaFormat(number) : "");
        rows.push({ label, input: registerAccInput({
          direction, document_type: config?.documentType ?? value(get("JENISDOKUMEN", "JENISSURAT")).toUpperCase(),
          format_code: formatCode, letter_number: number, letter_date: date, subject: value(row[subjectColumn]),
          recipient: value(row[recipientColumn]), summary: value(get("RINGKASAN", "ISI")), confidentiality: value(get("SIFAT")),
          signed: SIGNED.has(normalized(get("STATUSTANDATANGAN", "STATUS"))),
          cancelled: CANCELLED.has(normalized(get("STATUSREGISTER", "STATUS"))),
          external_file_url: linkColumn < 0 ? null : cellLink(sheet, index, linkColumn + columnOffset, row[linkColumn]),
        }, "EXCEL") });
      } catch (error) {
        issues.push(label + " · " + (error instanceof Error ? error.message : "Baris belum valid."));
      }
    }
  }

  if (!recognized) throw new RegisterAccError("Gunakan template Register ACC atau workbook Form Persuratan ARU.");
  if (!count && !issues.length) throw new RegisterAccError("Belum ada entri pada Excel.");
  return { rows, issues };
}
