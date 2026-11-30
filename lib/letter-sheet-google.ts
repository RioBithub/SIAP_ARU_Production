import { randomInt } from "node:crypto";
import { REGISTER_SHEETS, normalizeRegisterNumber, parseRegisterDate } from "@/lib/aru-register";
import { clearGoogleRegisterToken, googleRegisterAccessToken } from "@/lib/google-number-register";

const METADATA_KEY = "siap_correspondence_letter";
const STATUS_HEADERS = ["Status SIAP", "Tanda Tangan"];
const NEW_TABS: Record<string, string> = {
  NOTA_DINAS: "Nota Dinas", SURAT_PERINTAH_KERJA: "Surat Perintah Kerja (SPK)", INVOICE_KELUAR: "Invoice Keluar",
};
type CellValue = string | number | null;
export type LetterSheetRow = {
  id: string; documentType: string; number: string; base: number | null; variant: number; date: string;
  userInput: string; recipient: string; subject: string; link: string; status: string; signature: string; fromExcel: boolean;
};
type Tab = { title: string; sheetId?: number; gridProperties: { rowCount: number; columnCount: number } };
type Metadata = { metadataId: number; metadataValue: string; location: { dimensionRange?: { sheetId?: number; startIndex: number } } };
type Lookup = { developerMetadataLookup: { metadataId?: number; metadataKey: string; metadataValue?: string; visibility: "PROJECT" } };

const lookup = (value: { metadataId: number } | { metadataValue: string }): Lookup => ({
  developerMetadataLookup: { ...value, metadataKey: METADATA_KEY, visibility: "PROJECT" },
});
const rangeFor = (title: string, range: string) => "'" + title.replaceAll("'", "''") + "'!" + range;
const textCell = (value: string) => ({ userEnteredValue: { stringValue: value } });
const headers = (operations: boolean) => operations ? ["User Input", ...STATUS_HEADERS] : STATUS_HEADERS;

async function sheets<T>(book: string, endpoint: string, body?: object): Promise<T> {
  const token = await googleRegisterAccessToken("spreadsheets");
  const response = await fetch(`https://sheets.googleapis.com/v4/spreadsheets/${book}${endpoint}`, {
    method: body ? "POST" : "GET", cache: "no-store", redirect: "error", signal: AbortSignal.timeout(9000),
    headers: { Authorization: "Bearer " + token, ...(body ? { "Content-Type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (response.status === 401) clearGoogleRegisterToken("spreadsheets");
  if (!response.ok) throw new Error(`Google Sheets HTTP ${response.status} (${endpoint.split("?")[0] || "metadata"}).`);
  return await response.json() as T;
}

function target(documentType: string) {
  const old = REGISTER_SHEETS.find(config => config.documentType === documentType);
  return { title: old?.sheet ?? NEW_TABS[documentType] ?? "Surat Keluar Lainnya", old, operations: Boolean(old && !old.hasUserInput) };
}

function rowValues(row: LetterSheetRow) {
  const { old, operations } = target(row.documentType);
  let number: CellValue = row.number;
  if (old && row.base !== null) number = row.variant ? `${row.base}.${row.variant}` : row.base;
  const serial = (Date.parse(row.date + "T00:00:00Z") - Date.UTC(1899, 11, 30)) / 86_400_000;
  const info = operations ? [row.recipient, row.subject, row.link, row.userInput] : [row.userInput, row.recipient, row.subject, row.link];
  return [number, serial, ...info, row.status, row.signature];
}

function columnWidths(sheetId: number, start: number, widths: number[]) {
  return widths.map((pixelSize, index) => ({ updateDimensionProperties: {
    range: { sheetId, dimension: "COLUMNS", startIndex: start + index, endIndex: start + index + 1 },
    properties: { pixelSize }, fields: "pixelSize",
  } }));
}

function writeHeaders(sheetId: number, start: number, names: string[]) {
  return { updateCells: {
    start: { sheetId, rowIndex: 3, columnIndex: start },
    rows: [{ values: names.map(name => ({ ...textCell(name), userEnteredFormat: {
      backgroundColor: { red: 0.92, green: 0.94, blue: 0.96 }, textFormat: { bold: true },
    } })) }], fields: "userEnteredValue,userEnteredFormat",
  } };
}

async function findRows(book: string, ids: string[]) {
  const { matchedDeveloperMetadata = [] } = await sheets<{ matchedDeveloperMetadata?: { developerMetadata: Metadata }[] }>(
    book, "/developerMetadata:search", { dataFilters: ids.map(metadataValue => lookup({ metadataValue })) },
  );
  return matchedDeveloperMetadata.map(row => row.developerMetadata).filter(row => row.location.dimensionRange && ids.includes(row.metadataValue));
}

async function removeRows(book: string, metadata: Metadata[]) {
  if (!metadata.length) return;
  const filters = metadata.map(({ metadataId }) => lookup({ metadataId }));
  // A row remains identifiable even if an editor inserts or moves other rows.
  await sheets(book, "/values:batchClearByDataFilter", { dataFilters: filters });
  await sheets(book, ":batchUpdate", { requests: filters.map(dataFilter => ({ deleteDeveloperMetadata: { dataFilter } })) });
}

function matchesExisting(row: LetterSheetRow, values: CellValue[], number: CellValue) {
  return row.fromExcel && normalizeRegisterNumber(number) !== "" &&
    normalizeRegisterNumber(values[1]).toUpperCase() === normalizeRegisterNumber(number).toUpperCase() &&
    parseRegisterDate(values[2]).date === row.date;
}

export async function syncLetterSheetRows(book: string, rows: LetterSheetRow[], deletedIds: string[]) {
  const metadata = await findRows(book, [...rows.map(row => row.id), ...deletedIds]);
  await removeRows(book, metadata.filter(row => deletedIds.includes(row.metadataValue)));
  if (!rows.length) return;

  const { sheets: tabs = [] } = await sheets<{ sheets?: { properties: Tab }[] }>(book,
    "?fields=sheets(properties(sheetId,title,gridProperties(rowCount,columnCount)))");
  const targets = Array.from(new Set(rows.map(row => target(row.documentType).title)));
  const usedIds = new Set(tabs.map(tab => tab.properties.sheetId ?? 0));
  const ranges = new URLSearchParams({ valueRenderOption: "UNFORMATTED_VALUE" });
  const existingTitles = targets.filter(title => tabs.some(tab => tab.properties.title === title));
  for (const title of existingTitles) ranges.append("ranges", rangeFor(title, "A4:I"));
  const used = existingTitles.length ? (await sheets<{ valueRanges: { values?: CellValue[][] }[] }>(book,
    "/values:batchGet?" + ranges)).valueRanges : [];
  if (used.length !== existingTitles.length) throw new Error("Data tab persuratan Google Sheets tidak lengkap.");

  const requests: object[] = [];
  const updates: { dataFilter: Lookup; majorDimension: "ROWS"; values: CellValue[][] }[] = [];
  const wrongTab: Metadata[] = [];
  for (const title of targets) {
    const group = rows.filter(row => target(row.documentType).title === title);
    const config = target(group[0].documentType);
    const existing = tabs.find(tab => tab.properties.title === title)?.properties;
    if (config.old && !existing) throw new Error(`Tab ${title} tidak ditemukan di Form Persuratan ARU.`);
    let sheetId = existing ? existing.sheetId ?? 0 : undefined;
    if (sheetId === undefined) {
      sheetId = randomInt(1, 2_147_483_647);
      while (usedIds.has(sheetId)) sheetId = randomInt(1, 2_147_483_647);
      usedIds.add(sheetId);
      requests.push({ addSheet: { properties: { sheetId, title, gridProperties: {
        rowCount: 1000, columnCount: 9, frozenRowCount: 4,
      } } } });
      requests.push({ updateCells: { start: { sheetId, rowIndex: 0, columnIndex: 1 },
        rows: [{ values: [textCell(title)] }], fields: "userEnteredValue" } });
      requests.push(writeHeaders(sheetId, 1, ["No. Surat", "Tanggal Surat", "User Input", "Tujuan Surat", "Perihal", "Link File", ...STATUS_HEADERS]));
      requests.push(...columnWidths(sheetId, 1, [176, 116, 160, 228, 300, 300, 190, 178]));
    }
    const existingRows = used[existingTitles.indexOf(title)]?.values ?? [];
    if (existing) {
      const [heading = []] = existingRows;
      const fileIndex = config.operations ? 5 : 6;
      const expected = config.operations ? "Tujuan Surat" : "User Input";
      if (!/^(no\.?|nomor)\s+surat$/i.test(String(heading[1] ?? "").trim()) ||
          !/^tanggal\s+surat$/i.test(String(heading[2] ?? "").trim()) ||
          String(heading[3] ?? "").trim().toLowerCase() !== expected.toLowerCase() ||
          !/^link file/i.test(String(heading[fileIndex] ?? "").trim())) {
        throw new Error(`Susunan kolom tab ${title} tidak sesuai dengan register persuratan.`);
      }
      const extra = headers(config.operations);
      const start = fileIndex + 1;
      if (!extra.every((name, index) => heading[start + index] === name)) {
        if (extra.some(name => heading.includes(name))) throw new Error(`Periksa posisi kolom SIAP di tab ${title}.`);
        if (start + extra.length > existing.gridProperties.columnCount) {
          requests.push({ appendDimension: { sheetId, dimension: "COLUMNS", length: extra.length } });
        }
        requests.push({ insertDimension: { range: { sheetId, dimension: "COLUMNS", startIndex: start, endIndex: start + extra.length }, inheritFromBefore: true } });
        requests.push(writeHeaders(sheetId, start, extra));
        requests.push(...columnWidths(sheetId, start, config.operations ? [160, 190, 178] : [190, 178]));
      }
    }

    const newRows: { id: string; values: CellValue[] }[] = [];
    for (const row of group) {
      const values = rowValues(row);
      const matches = metadata.filter(found => found.metadataValue === row.id);
      // The Sheets API can omit the sheet ID on a row location when the ID is zero.
      const current = matches.find(found => (found.location.dimensionRange?.sheetId ?? 0) === sheetId);
      wrongTab.push(...matches.filter(found => found.metadataId !== current?.metadataId));
      if (current) updates.push({ dataFilter: lookup({ metadataId: current.metadataId }), majorDimension: "ROWS", values: [[null, ...values]] });
      else if (!existingRows.slice(1).some(previous => matchesExisting(row, previous, values[0]))) newRows.push({ id: row.id, values });
    }
    if (!newRows.length) continue;
    const start = Math.max(4, existingRows.length + 3);
    const end = start + newRows.length;
    const gridRows = existing?.gridProperties.rowCount ?? 1000;
    // Insert into the populated table without overwriting cells below it.
    if (end > gridRows) requests.push({ appendDimension: { sheetId, dimension: "ROWS", length: end - gridRows } });
    requests.push({ insertDimension: { range: { sheetId, dimension: "ROWS", startIndex: start, endIndex: end }, inheritFromBefore: start > 4 } });
    requests.push({ updateCells: {
      start: { sheetId, rowIndex: start, columnIndex: 1 }, rows: newRows.map(row => ({ values: row.values.map((value, index) => ({
        userEnteredValue: typeof value === "number" ? { numberValue: value } : { stringValue: value ?? "" },
        ...(index === 1 ? { userEnteredFormat: { numberFormat: { type: "DATE", pattern: "dd mmm yy" } } } : {}),
      })) })), fields: "userEnteredValue,userEnteredFormat.numberFormat,dataValidation",
    } });
    newRows.forEach((row, index) => requests.push({ createDeveloperMetadata: { developerMetadata: {
      metadataKey: METADATA_KEY, metadataValue: row.id, visibility: "PROJECT", location: {
        dimensionRange: { sheetId, dimension: "ROWS", startIndex: start + index, endIndex: start + index + 1 },
      },
    } } }));
  }
  if (requests.length) await sheets(book, ":batchUpdate", { requests });
  if (updates.length) {
    const result = await sheets<{ totalUpdatedRows?: number }>(book, "/values:batchUpdateByDataFilter", { valueInputOption: "RAW", data: updates });
    if (result.totalUpdatedRows !== updates.length) throw new Error("Sebagian baris SIAP tidak ditemukan saat diperbarui.");
  }
  await removeRows(book, wrongTab);
}
