import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { DEFAULT_UNIT_ID } from "../lib/constants.js";
import { decryptWilayahData } from "../lib/crypto.js";
import { badRequest, notFound } from "../lib/errors.js";
import { writeAudit } from "../lib/audit.js";
import {
  readWilayahSource,
  readWilayahState,
  spreadsheetId,
  syncWilayah,
  writeWilayahSource
} from "../lib/wilayah-sync.js";
import type { DesaContacts } from "../lib/wilayah-parser.js";
import { buildWilayahReport, wilayahKecamatanList } from "../lib/wilayah-report.js";

interface WilayahRow {
  id: string;
  key: string;
  name: string;
  jenis: string;
  kecamatan: string;
  source_name: string;
  luas: string | null;
  rt: number | null;
  rw: number | null;
  kk: number | null;
  laki: number | null;
  perempuan: number | null;
  total: number | null;
  lansia: number | null;
  balita: number | null;
  ibu_hamil: number | null;
  fasilitas_json: string;
  counts_json: string;
  warnings_json: string;
  contacts_enc: string | null;
  region_id: string | null;
  region_name: string | null;
  synced_at: string;
}

const sourceSchema = z.object({
  url: z.string().trim().max(500),
  sheet: z.string().trim().min(1, "Nama sheet wajib diisi").max(80),
  autoSync: z.boolean()
});

function parseJson<T>(value: string, fallback: T): T {
  try {
    return JSON.parse(value) as T;
  } catch {
    return fallback;
  }
}

function summary(row: WilayahRow) {
  return {
    id: row.id,
    key: row.key,
    name: row.name,
    jenis: row.jenis,
    kecamatan: row.kecamatan,
    sourceName: row.source_name,
    luas: row.luas,
    rt: row.rt,
    rw: row.rw,
    kk: row.kk,
    laki: row.laki,
    perempuan: row.perempuan,
    total: row.total,
    lansia: row.lansia,
    balita: row.balita,
    ibuHamil: row.ibu_hamil,
    fasilitas: parseJson(row.fasilitas_json, {}),
    counts: parseJson(row.counts_json, { toga: 0, sekolah: 0, ibadah: 0 }),
    warnings: parseJson<string[]>(row.warnings_json, []),
    regionId: row.region_id,
    regionName: row.region_name,
    syncedAt: row.synced_at
  };
}

const reportQuerySchema = z.object({
  kecamatan: z.string().trim().max(80).optional(),
  isi: z.enum(["ringkas", "lengkap"]).default("ringkas")
});

function slug(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "semua";
}

const SELECT = `SELECT w.*, r.name AS region_name FROM wilayah_desa w
  LEFT JOIN regions r ON r.id = w.region_id WHERE w.unit_id = ?`;

/** Menu Wilayah: data demografi per kelurahan/desa hasil sinkron Google Sheets. */
export function registerWilayahRoutes(app: FastifyInstance): void {
  app.get("/api/wilayah", { preHandler: app.authenticate }, async (request) => {
    const isAdmin = request.user?.role === "admin";
    const rows = app.sqlite
      .prepare(`${SELECT} ORDER BY w.kecamatan, w.name`)
      .all(DEFAULT_UNIT_ID) as WilayahRow[];
    const source = readWilayahSource(app);
    return {
      items: rows.map(summary),
      source: {
        configured: Boolean(source.url),
        sheet: source.sheet,
        autoSync: source.autoSync,
        ...(isAdmin ? { url: source.url } : {})
      },
      state: readWilayahState(app)
    };
  });

  app.get("/api/wilayah/report.pdf", { preHandler: app.authenticate }, async (request, reply) => {
    const user = request.user;
    if (!user) throw notFound("Sesi tidak ditemukan");
    const query = reportQuerySchema.parse(request.query);
    const kecamatan = query.kecamatan
      ? wilayahKecamatanList(app).find((name) => name.toLowerCase() === query.kecamatan?.toLowerCase())
      : null;
    if (query.kecamatan && !kecamatan) throw notFound("Kecamatan tidak ditemukan di data wilayah");
    const buffer = await buildWilayahReport(app, { kecamatan: kecamatan ?? null, lengkap: query.isi === "lengkap" });
    writeAudit(app.db, {
      unitId: DEFAULT_UNIT_ID,
      actorId: user.id,
      action: "wilayah.report",
      entity: "wilayah_desa",
      meta: { kecamatan: kecamatan ?? "semua", isi: query.isi },
      ip: request.ip,
      userAgent: request.headers["user-agent"] ?? null
    });
    const date = new Date().toISOString().slice(0, 10);
    const filename = `data-wilkum-${slug(kecamatan ?? "semua-kecamatan")}-${query.isi}-${date}.pdf`;
    return reply
      .header("Content-Type", "application/pdf")
      .header("Content-Disposition", `attachment; filename="${filename}"`)
      .header("Cache-Control", "no-store")
      .send(buffer);
  });

  app.get("/api/wilayah/:id", { preHandler: app.authenticate }, async (request) => {
    const { id } = request.params as { id: string };
    const row = app.sqlite.prepare(`${SELECT} AND w.id = ?`).get(DEFAULT_UNIT_ID, id) as WilayahRow | undefined;
    if (!row) throw notFound("Data wilayah tidak ditemukan");
    let contacts: DesaContacts = { toga: [], sekolah: [], ibadah: [] };
    if (row.contacts_enc) {
      try {
        contacts = JSON.parse(decryptWilayahData(row.contacts_enc, app.config.SIGAP_PHONE_KEY)) as DesaContacts;
      } catch (error) {
        request.log.warn({ err: error, id }, "Kontak data wilayah gagal didekripsi");
      }
    }
    return { item: { ...summary(row), contacts } };
  });

  app.put("/api/wilayah/source", { preHandler: app.requireRole("admin") }, async (request) => {
    const user = request.user;
    if (!user) throw notFound("Sesi tidak ditemukan");
    const input = sourceSchema.parse(request.body);
    if (input.url && !spreadsheetId(input.url)) {
      throw badRequest("Link harus berupa link Google Sheets (docs.google.com/spreadsheets/d/...).");
    }
    writeWilayahSource(app, input, user.id);
    writeAudit(app.db, {
      unitId: DEFAULT_UNIT_ID,
      actorId: user.id,
      action: "wilayah.source.update",
      entity: "settings",
      entityId: "wilayah_source",
      meta: { sheet: input.sheet, autoSync: input.autoSync, configured: Boolean(input.url) },
      ip: request.ip,
      userAgent: request.headers["user-agent"] ?? null
    });
    return { source: { ...readWilayahSource(app), configured: Boolean(input.url) } };
  });

  app.post("/api/wilayah/sync", { preHandler: app.requireRole("admin") }, async (request) => {
    const user = request.user;
    if (!user) throw notFound("Sesi tidak ditemukan");
    if (!readWilayahSource(app).url) throw badRequest("Isi link Google Sheets terlebih dahulu.");
    const state = await syncWilayah(app, { actorId: user.id, trigger: "manual" });
    return { state };
  });
}
