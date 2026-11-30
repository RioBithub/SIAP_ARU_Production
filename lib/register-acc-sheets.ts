import { randomInt } from "node:crypto";
import type { PoolConnection, ResultSetHeader, RowDataPacket } from "mysql2/promise";
import { db } from "@/lib/db";
import { clearGoogleRegisterToken, googleRegisterAccessToken } from "@/lib/google-number-register";
import { getRegisterAccSpreadsheet } from "@/lib/register-acc";
import { REGISTER_ACC_PATH } from "@/lib/register-acc-types";
import type { SessionUser } from "@/lib/types";

const TAB = "Register ACC";
const RANGE = "'" + TAB + "'!";
const HEADERS = ["ID SIAP", "Nomor Surat", "Tanggal Surat", "Jenis Dokumen", "Perihal", "Tujuan Surat",
  "Tanda Tangan", "Sifat", "Lihat di SIAP", "Status Register"];
const COLUMN_WIDTHS = [252, 180, 110, 180, 335, 240, 180, 95, 400, 142];

export type RegisterAccSync = { synced: number; state: "SYNCED" | "PENDING" | "UNCONFIGURED"; message?: string };
type GoogleTab = { sheetId: number; title: string; gridProperties?: { rowCount?: number; columnCount?: number } };
type SyncEntry = RowDataPacket & {
  id: string;
  direction: string;
  document_type_name: string;
  letter_number: string;
  letter_date: string;
  subject: string;
  recipient: string;
  confidentiality: string;
  signed: number;
  cancelled: number;
  sheet_revision: number;
};

async function sheets<T>(id: string, endpoint = "", body?: object, method = body ? "POST" : "GET"): Promise<T> {
  const token = await googleRegisterAccessToken("spreadsheets");
  const response = await fetch("https://sheets.googleapis.com/v4/spreadsheets/" + id + endpoint, {
    method, cache: "no-store", redirect: "error", signal: AbortSignal.timeout(7000),
    headers: { Authorization: "Bearer " + token, ...(body ? { "Content-Type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (response.status === 401) clearGoogleRegisterToken("spreadsheets");
  if (response.status === 403) throw new Error("Google Sheets menolak akses tulis akun SIAP.");
  if (response.status === 404) throw new Error("Google Spreadsheet register belum bisa diakses.");
  if (!response.ok) throw new Error("Sinkronisasi Google Sheets tertunda.");
  return await response.json() as T;
}

const valuesEndpoint = (range: string) => "/values/" + encodeURIComponent(RANGE + range);
const headerCells = (sheetId: number, names: string[], columnIndex = 0) => ({
  updateCells: {
    start: { sheetId, rowIndex: 0, columnIndex },
    rows: [{ values: names.map(name => ({
      userEnteredValue: { stringValue: name },
      userEnteredFormat: { backgroundColor: { red: 0.92, green: 0.94, blue: 0.96 }, textFormat: { bold: true } },
    })) }],
    fields: "userEnteredValue,userEnteredFormat",
  },
});

export async function prepareRegisterAccSheet(id: string) {
  const metadata = await sheets<{ sheets?: { properties: GoogleTab }[] }>(
    id, "?fields=sheets(properties(sheetId,title,gridProperties(rowCount,columnCount)))",
  );
  const tabs = metadata.sheets?.map(row => row.properties) ?? [];
  const existing = tabs.find(tab => tab.title === TAB);
  if (existing) {
    const previousLayout = existing.gridProperties?.columnCount === HEADERS.length - 1;
    const { values } = await sheets<{ values?: string[][] }>(id, valuesEndpoint(previousLayout ? "A1:I1" : "A1:J1"));
    const expected = previousLayout ? HEADERS.slice(0, -1) : HEADERS;
    if (!expected.every((name, i) => values?.[0]?.[i] === name)) {
      throw new Error("Tab Register ACC sudah ada dengan susunan kolom berbeda.");
    }
    if (previousLayout) {
      await sheets(id, ":batchUpdate", { requests: [
        { appendDimension: { sheetId: existing.sheetId, dimension: "COLUMNS", length: 1 } },
        headerCells(existing.sheetId, HEADERS.slice(-1), expected.length),
        { updateDimensionProperties: {
          range: { sheetId: existing.sheetId, dimension: "COLUMNS", startIndex: expected.length, endIndex: HEADERS.length },
          properties: { pixelSize: COLUMN_WIDTHS[expected.length] }, fields: "pixelSize",
        } },
      ] });
    }
    return existing;
  }

  let sheetId = randomInt(1, 2_147_483_647);
  while (tabs.some(tab => tab.sheetId === sheetId)) sheetId = randomInt(1, 2_147_483_647);
  await sheets(id, ":batchUpdate", {
    requests: [
      { addSheet: { properties: { sheetId, title: TAB, gridProperties: { rowCount: 1000, columnCount: HEADERS.length, frozenRowCount: 1 } } } },
      headerCells(sheetId, HEADERS),
      ...COLUMN_WIDTHS.map((pixelSize, index) => ({
        updateDimensionProperties: {
          range: { sheetId, dimension: "COLUMNS", startIndex: index, endIndex: index + 1 },
          properties: { pixelSize }, fields: "pixelSize",
        },
      })),
    ],
  });
  return { sheetId, title: TAB, gridProperties: { rowCount: 1000, columnCount: HEADERS.length } };
}

export function registerAccPublicUrl() {
  return new URL(REGISTER_ACC_PATH, process.env.APP_URL || "https://siap.aruraharja.co.id").href;
}

function sheetRow(entry: SyncEntry) {
  const confidential = entry.confidentiality === "RAHASIA";
  return [
    entry.id, entry.letter_number, entry.letter_date, entry.document_type_name,
    confidential ? "Rahasia" : entry.subject, confidential ? "" : entry.recipient,
    entry.signed ? "Sudah ditandatangani" : "Belum ditandatangani", entry.confidentiality,
    registerAccPublicUrl() + "?letter_id=" + entry.id,
    entry.cancelled ? "Dibatalkan" : "Terdaftar",
  ];
}

async function upsertSheetRows(id: string, entries: SyncEntry[]) {
  const tab = await prepareRegisterAccSheet(id);
  const rowCount = tab.gridProperties?.rowCount ?? 1000;
  const rowNumbers = new Map<string, number>();
  for (let start = 2; start <= rowCount; start += 10_000) {
    const endpoint = valuesEndpoint("A" + start + ":A" + Math.min(start + 9999, rowCount));
    const { values } = await sheets<{ values?: string[][] }>(id, endpoint);
    values?.forEach((row, index) => {
      if (row?.[0] && !rowNumbers.has(row[0])) rowNumbers.set(row[0], start + index);
    });
  }
  const updates = [];
  const inserts = [];
  for (const entry of entries) {
    const rowNumber = rowNumbers.get(entry.id);
    const values = sheetRow(entry);
    if (rowNumber) updates.push({ range: RANGE + "A" + rowNumber + ":J" + rowNumber, values: [values] });
    else inserts.push(values);
  }
  if (updates.length) await sheets(id, "/values:batchUpdate", { valueInputOption: "RAW", data: updates });
  if (inserts.length) {
    await sheets(id, valuesEndpoint("A1:J") + ":append?valueInputOption=RAW&insertDataOption=INSERT_ROWS", { values: inserts });
  }
}

export async function syncRegisterAcc(user: SessionUser, ids?: string[]): Promise<RegisterAccSync> {
  let conn: PoolConnection | undefined;
  let held = false;
  const lockKey = "siap:register-acc:" + (process.env.DB_NAME || "aru_siap").slice(0, 40);
  try {
    conn = await db.getConnection();
    const id = await getRegisterAccSpreadsheet(conn);
    if (!id) return { synced: 0, state: "UNCONFIGURED", message: "Spreadsheet register belum dikonfigurasi." };
    const [[lock]] = await conn.query<RowDataPacket[]>("SELECT GET_LOCK(?, 0) acquired", [lockKey]);
    held = Number(lock.acquired) === 1;
    if (!held) return { synced: 0, state: "PENDING" };
    const [entries] = await conn.query<SyncEntry[]>(
      `SELECT l.id,l.direction,l.letter_number,DATE_FORMAT(l.letter_date,'%Y-%m-%d') letter_date,l.subject,
        l.recipient,l.confidentiality,IF(l.direction='INTERNAL','Nota Dinas',COALESCE(t.name,l.document_type)) document_type_name,
        r.signed,r.cancelled_at IS NOT NULL cancelled,r.sheet_revision
       FROM siap_register_acc r JOIN siap_letters l ON l.id=r.letter_id
       LEFT JOIN siap_document_types t ON t.code=l.document_type AND t.direction=l.direction
       WHERE l.deleted_at IS NULL AND (l.created_by=? OR ?='ROOT_ADMIN')
         AND (r.sheet_revision<>r.sheet_synced_revision OR r.sheet_spreadsheet_id IS NULL OR r.sheet_spreadsheet_id<>?)
         ${ids?.length ? "AND l.id IN (?)" : ""}
       ORDER BY l.created_at,l.id LIMIT 2000`,
      [user.id, user.role, id, ...(ids?.length ? [ids] : [])],
    );
    if (!entries.length) return { synced: 0, state: "SYNCED" };

    await upsertSheetRows(id, entries);
    let synced = 0;
    for (const entry of entries) {
      const [result] = await conn.execute<ResultSetHeader>(
        "UPDATE siap_register_acc SET sheet_synced_revision=?,sheet_spreadsheet_id=? WHERE letter_id=? AND sheet_revision=?",
        [entry.sheet_revision, id, entry.id, entry.sheet_revision],
      );
      synced += result.affectedRows;
    }
    return { synced, state: synced === entries.length ? "SYNCED" : "PENDING" };
  } catch (error) {
    const messages = ["Google Sheets menolak akses", "Google Spreadsheet register", "Tab Register ACC"];
    const message = error instanceof Error && messages.some(prefix => error.message.startsWith(prefix))
      ? error.message : "Sinkronisasi Google Sheets tertunda. Entri tersimpan di SIAP.";
    return { synced: 0, state: "PENDING", message };
  } finally {
    if (conn && held) {
      const [[release]] = await conn.query<RowDataPacket[]>("SELECT RELEASE_LOCK(?) released", [lockKey]).catch(() => [[{ released: 0 }]]);
      if (Number(release.released) !== 1) conn.destroy();
      else conn.release();
    } else conn?.release();
  }
}
