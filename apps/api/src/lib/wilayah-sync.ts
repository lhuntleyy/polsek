import { randomUUID } from "node:crypto";
import ExcelJS from "exceljs";
import type { FastifyInstance } from "fastify";
import { DEFAULT_UNIT_ID } from "./constants.js";
import { encryptWilayahData } from "./crypto.js";
import { readSettings } from "./settings.js";
import { writeAudit } from "./audit.js";
import { desaKey, parseDemografiSheet, type CellValue, type Grid, type ParsedDesa } from "./wilayah-parser.js";

export const WILAYAH_SOURCE_KEY = "wilayah_source";
export const WILAYAH_STATE_KEY = "wilayah_sync_state";
const MAX_DOWNLOAD_BYTES = 25 * 1024 * 1024;
const DOWNLOAD_TIMEOUT_MS = 45_000;
/** Sinkron otomatis: sekali sehari, mulai pukul 02.00 waktu unit. */
const AUTO_SYNC_HOUR = 2;
const RETRY_AFTER_FAILURE_MS = 60 * 60 * 1000;

export interface WilayahSource {
  url: string;
  sheet: string;
  autoSync: boolean;
}

export interface WilayahSyncState {
  status: "never" | "running" | "ok" | "error";
  lastAttemptAt: string | null;
  lastSyncAt: string | null;
  lastError: string | null;
  durationMs: number | null;
  summary: {
    desa: number;
    toga: number;
    sekolah: number;
    ibadah: number;
    warnings: number;
    unmatched: string[];
  } | null;
}

const DEFAULT_SOURCE: WilayahSource = { url: "", sheet: "TELUKNAGA", autoSync: true };
const DEFAULT_STATE: WilayahSyncState = {
  status: "never",
  lastAttemptAt: null,
  lastSyncAt: null,
  lastError: null,
  durationMs: null,
  summary: null
};

function readJson<T>(app: FastifyInstance, key: string, fallback: T): T {
  const row = app.sqlite
    .prepare("SELECT value FROM settings WHERE unit_id = ? AND key = ?")
    .get(DEFAULT_UNIT_ID, key) as { value: string } | undefined;
  if (!row) return fallback;
  try {
    return { ...fallback, ...(JSON.parse(row.value) as Partial<T>) };
  } catch {
    return fallback;
  }
}

function writeJson(app: FastifyInstance, key: string, value: unknown, actorId: string | null): void {
  app.sqlite
    .prepare(
      `INSERT INTO settings (unit_id, key, value, updated_by, updated_at) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(unit_id, key) DO UPDATE SET value = excluded.value,
         updated_by = excluded.updated_by, updated_at = excluded.updated_at`
    )
    .run(DEFAULT_UNIT_ID, key, JSON.stringify(value), actorId, new Date().toISOString());
}

export function readWilayahSource(app: FastifyInstance): WilayahSource {
  return readJson(app, WILAYAH_SOURCE_KEY, DEFAULT_SOURCE);
}

export function writeWilayahSource(app: FastifyInstance, source: WilayahSource, actorId: string): void {
  writeJson(app, WILAYAH_SOURCE_KEY, source, actorId);
}

export function readWilayahState(app: FastifyInstance): WilayahSyncState {
  const state = readJson(app, WILAYAH_STATE_KEY, DEFAULT_STATE);
  // Proses yang terputus (server restart) jangan terlihat "berjalan" selamanya.
  if (state.status === "running" && !running.has(app)) state.status = state.lastSyncAt ? "ok" : "never";
  return state;
}

/** Ambil ID spreadsheet dari link Google Sheets (atau ID mentah). */
export function spreadsheetId(input: string): string | null {
  const value = input.trim();
  const fromUrl = value.match(/docs\.google\.com\/spreadsheets\/d\/([A-Za-z0-9_-]{20,})/);
  if (fromUrl) return fromUrl[1] ?? null;
  return /^[A-Za-z0-9_-]{20,}$/.test(value) ? value : null;
}

/** Unduh sheet sebagai xlsx ke memori — tidak pernah ditulis ke disk. */
async function downloadWorkbook(url: string): Promise<Buffer> {
  const id = spreadsheetId(url);
  if (!id) throw new Error("Link Google Sheets tidak valid.");
  const response = await fetch(`https://docs.google.com/spreadsheets/d/${id}/export?format=xlsx`, {
    redirect: "follow",
    signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS)
  });
  if (!response.ok) {
    throw new Error(
      response.status === 401 || response.status === 403 || response.status === 404
        ? "Spreadsheet tidak bisa diakses. Pastikan aksesnya \"Siapa saja yang memiliki link dapat melihat\"."
        : `Gagal mengunduh spreadsheet (HTTP ${response.status}).`
    );
  }
  const declared = Number(response.headers.get("content-length") ?? 0);
  if (declared > MAX_DOWNLOAD_BYTES) throw new Error("File spreadsheet terlalu besar.");
  const buffer = Buffer.from(await response.arrayBuffer());
  if (buffer.length > MAX_DOWNLOAD_BYTES) throw new Error("File spreadsheet terlalu besar.");
  if (buffer.subarray(0, 2).toString("latin1") !== "PK") {
    throw new Error("Respons bukan file xlsx. Kemungkinan spreadsheet belum dibagikan untuk publik (lihat saja).");
  }
  return buffer;
}

function plainValue(value: ExcelJS.CellValue): CellValue {
  if (value === null || value === undefined) return null;
  if (typeof value === "number" || typeof value === "string") return value;
  if (typeof value === "boolean") return value ? "1" : "0";
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  if (typeof value === "object") {
    if ("richText" in value) return value.richText.map((part) => part.text).join("");
    if ("result" in value) return plainValue(value.result as ExcelJS.CellValue);
    if ("text" in value) return String(value.text);
    if ("error" in value) return null;
  }
  return String(value);
}

/** Worksheet exceljs → grid 0-index (sel gabungan hanya terisi di sel utama). */
export function worksheetToGrid(sheet: ExcelJS.Worksheet): Grid {
  const grid: Grid = [];
  sheet.eachRow({ includeEmpty: false }, (row, rowNumber) => {
    const values: CellValue[] = [];
    row.eachCell({ includeEmpty: false }, (cell, colNumber) => {
      if (cell.isMerged && cell.master !== cell) return;
      values[colNumber - 1] = plainValue(cell.value);
    });
    grid[rowNumber - 1] = values;
  });
  for (let index = 0; index < grid.length; index += 1) grid[index] ??= [];
  return grid;
}

export async function parseWorkbook(buffer: Buffer, sheetName: string) {
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(buffer as unknown as ArrayBuffer);
  const wanted = sheetName.trim().toLowerCase();
  const sheet = workbook.worksheets.find((item) => item.name.trim().toLowerCase() === wanted);
  if (!sheet) {
    const names = workbook.worksheets.map((item) => item.name).join(", ");
    throw new Error(`Sheet "${sheetName}" tidak ada. Sheet yang tersedia: ${names}.`);
  }
  return parseDemografiSheet(worksheetToGrid(sheet), sheet.name);
}

/** Pasangkan desa ke polygon wilayah (menu Peta) berdasarkan nama. */
function regionLinks(app: FastifyInstance): Map<string, string> {
  const rows = app.sqlite
    .prepare("SELECT id, name FROM regions WHERE unit_id = ?")
    .all(DEFAULT_UNIT_ID) as Array<{ id: string; name: string }>;
  const map = new Map<string, string>();
  for (const row of rows) map.set(desaKey(row.name), row.id);
  return map;
}

function saveDesa(app: FastifyInstance, items: ParsedDesa[], now: string): void {
  const links = regionLinks(app);
  const upsert = app.sqlite.prepare(
    `INSERT INTO wilayah_desa (id, unit_id, key, name, jenis, kecamatan, source_name, luas, rt, rw, kk, laki,
       perempuan, total, lansia, balita, ibu_hamil, fasilitas_json, counts_json, warnings_json, contacts_enc,
       region_id, synced_at)
     VALUES (@id, @unitId, @key, @name, @jenis, @kecamatan, @sourceName, @luas, @rt, @rw, @kk, @laki,
       @perempuan, @total, @lansia, @balita, @ibuHamil, @fasilitas, @counts, @warnings, @contacts, @regionId, @syncedAt)
     ON CONFLICT(unit_id, key) DO UPDATE SET name = excluded.name, jenis = excluded.jenis,
       kecamatan = excluded.kecamatan, source_name = excluded.source_name, luas = excluded.luas, rt = excluded.rt,
       rw = excluded.rw, kk = excluded.kk, laki = excluded.laki, perempuan = excluded.perempuan,
       total = excluded.total, lansia = excluded.lansia, balita = excluded.balita, ibu_hamil = excluded.ibu_hamil,
       fasilitas_json = excluded.fasilitas_json, counts_json = excluded.counts_json,
       warnings_json = excluded.warnings_json, contacts_enc = excluded.contacts_enc,
       region_id = COALESCE(excluded.region_id, wilayah_desa.region_id), synced_at = excluded.synced_at`
  );
  const keys = items.map((item) => item.key);
  app.sqlite.transaction(() => {
    for (const item of items) {
      upsert.run({
        id: randomUUID(),
        unitId: DEFAULT_UNIT_ID,
        key: item.key,
        name: item.name,
        jenis: item.jenis,
        kecamatan: item.kecamatan,
        sourceName: item.sourceName,
        luas: item.luas,
        rt: item.rt,
        rw: item.rw,
        kk: item.kk,
        laki: item.laki,
        perempuan: item.perempuan,
        total: item.total,
        lansia: item.lansia,
        balita: item.balita,
        ibuHamil: item.ibuHamil,
        fasilitas: JSON.stringify(item.fasilitas),
        counts: JSON.stringify({
          toga: item.contacts.toga.length,
          sekolah: item.contacts.sekolah.length,
          ibadah: item.contacts.ibadah.length
        }),
        warnings: JSON.stringify(item.warnings),
        contacts: encryptWilayahData(JSON.stringify(item.contacts), app.config.SIGAP_PHONE_KEY),
        regionId: links.get(item.key) ?? null,
        syncedAt: now
      });
    }
    // Desa yang sudah tidak ada di sumber ikut dihapus agar data selalu sama dengan sheet.
    const placeholders = keys.map(() => "?").join(", ");
    app.sqlite
      .prepare(`DELETE FROM wilayah_desa WHERE unit_id = ? AND key NOT IN (${placeholders})`)
      .run(DEFAULT_UNIT_ID, ...keys);
  })();
}

const running = new Map<FastifyInstance, Promise<WilayahSyncState>>();

/**
 * Sinkronkan data wilayah dari Google Sheets. Satu proses per server; bila
 * sedang berjalan, pemanggil berikutnya menunggu hasil yang sama.
 */
export function syncWilayah(
  app: FastifyInstance,
  options: { actorId: string | null; trigger: "manual" | "auto" }
): Promise<WilayahSyncState> {
  const existing = running.get(app);
  if (existing) return existing;
  const task = (async () => {
    const started = Date.now();
    const previous = readWilayahState(app);
    const source = readWilayahSource(app);
    const attemptAt = new Date().toISOString();
    writeJson(app, WILAYAH_STATE_KEY, { ...previous, status: "running", lastAttemptAt: attemptAt }, options.actorId);
    try {
      if (!source.url) throw new Error("Link Google Sheets belum diisi.");
      let buffer: Buffer | null = await downloadWorkbook(source.url);
      const result = await parseWorkbook(buffer, source.sheet || DEFAULT_SOURCE.sheet);
      buffer = null; // file hanya ada di memori dan dilepas setelah diproses
      const now = new Date().toISOString();
      saveDesa(app, result.desa, now);
      const state: WilayahSyncState = {
        status: "ok",
        lastAttemptAt: attemptAt,
        lastSyncAt: now,
        lastError: null,
        durationMs: Date.now() - started,
        summary: {
          desa: result.desa.length,
          toga: result.desa.reduce((sum, item) => sum + item.contacts.toga.length, 0),
          sekolah: result.desa.reduce((sum, item) => sum + item.contacts.sekolah.length, 0),
          ibadah: result.desa.reduce((sum, item) => sum + item.contacts.ibadah.length, 0),
          warnings: result.desa.reduce((sum, item) => sum + item.warnings.length, 0),
          unmatched: result.unmatched.slice(0, 30)
        }
      };
      writeJson(app, WILAYAH_STATE_KEY, state, options.actorId);
      writeAudit(app.db, {
        unitId: DEFAULT_UNIT_ID,
        actorId: options.actorId,
        action: "wilayah.sync",
        entity: "wilayah_desa",
        meta: { trigger: options.trigger, sheet: source.sheet, desa: state.summary?.desa ?? 0 }
      });
      return state;
    } catch (error) {
      const state: WilayahSyncState = {
        ...previous,
        status: "error",
        lastAttemptAt: attemptAt,
        lastError: error instanceof Error ? error.message : "Sinkronisasi gagal.",
        durationMs: Date.now() - started
      };
      writeJson(app, WILAYAH_STATE_KEY, state, options.actorId);
      app.log.warn({ err: error, trigger: options.trigger }, "Sinkronisasi data wilayah gagal");
      return state;
    } finally {
      running.delete(app);
    }
  })();
  running.set(app, task);
  return task;
}

function localDateHour(date: Date, timeZone: string): { day: string; hour: number } {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    hourCycle: "h23"
  }).formatToParts(date);
  const get = (type: string) => parts.find((part) => part.type === type)?.value ?? "00";
  return { day: `${get("year")}-${get("month")}-${get("day")}`, hour: Number(get("hour")) };
}

/** Dipanggil berkala: jalankan sinkron harian bila aktif dan belum jalan hari ini. */
export function runWilayahAutoSync(app: FastifyInstance, now = new Date()): boolean {
  const source = readWilayahSource(app);
  if (!source.autoSync || !source.url || running.has(app)) return false;
  const state = readWilayahState(app);
  const timeZone = readSettings(app.db, app.config).unitTimezone;
  const current = localDateHour(now, timeZone);
  if (current.hour < AUTO_SYNC_HOUR) return false;
  if (state.lastSyncAt && localDateHour(new Date(state.lastSyncAt), timeZone).day === current.day) return false;
  if (
    state.status === "error" &&
    state.lastAttemptAt &&
    now.getTime() - new Date(state.lastAttemptAt).getTime() < RETRY_AFTER_FAILURE_MS
  ) {
    return false;
  }
  void syncWilayah(app, { actorId: null, trigger: "auto" });
  return true;
}
