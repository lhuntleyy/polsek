import { randomUUID } from "node:crypto";
import { createReadStream, statSync } from "node:fs";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import type { AuthUser } from "../lib/auth-types.js";
import { writeAudit } from "../lib/audit.js";
import { DEFAULT_UNIT_ID } from "../lib/constants.js";
import { badRequest, forbidden, notFound } from "../lib/errors.js";
import { safeJoin } from "../lib/media.js";
import { canAccessActivityReports, readSettings } from "../lib/settings.js";
import {
  MAX_PHOTOS_PER_REPORT,
  MAX_PHOTO_UPLOAD_BYTES,
  deletePhotoFiles,
  demoCount,
  disableActivityDemo,
  enableActivityDemo,
  photoDto,
  photosOf,
  storeActivityPhoto,
  type ActivityPhotoRow,
  type ActivityReportRow
} from "../lib/activity.js";
import { buildActivityPdf, buildActivityRecapPdf, type RecapPeriod } from "../lib/activity-pdf.js";
import { coordsFromMapsUrl, isGoogleMapsUrl, renderStaticMap, resolveMapsLink } from "../lib/static-map.js";

const dateString = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Tanggal harus berformat YYYY-MM-DD");

const timeString = z
  .string()
  .regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Jam harus berformat JJ:MM")
  .nullable()
  .optional()
  .transform((value) => value || null);

const reportInputSchema = z.object({
  kegiatan: z.string().trim().min(3, "Nama kegiatan minimal 3 karakter").max(200),
  lokasi: z.string().trim().min(2, "Lokasi wajib diisi").max(200),
  tanggal: dateString,
  /** Jam mulai & selesai (boleh melewati tengah malam, mis. 22:00–02:00). */
  jamMulai: timeString,
  jamSelesai: timeString,
  lat: z.number().min(-90).max(90).nullable().optional().transform((value) => value ?? null),
  lng: z.number().min(-180).max(180).nullable().optional().transform((value) => value ?? null),
  namaDaerah: z.string().trim().max(400).nullable().optional().transform((value) => value || null),
  linkMaps: z
    .string()
    .trim()
    .max(500)
    .refine((value) => !value || /^https?:\/\//i.test(value), "Link maps harus diawali http:// atau https://")
    .nullable()
    .optional()
    .transform((value) => value || null),
  /** Personel pelaksana tugas (teks bebas per baris, mis. "IPTU ... (KANIT BINMAS)"). */
  personel: z
    .preprocess(
      (value) => (Array.isArray(value) ? value.map((item) => (typeof item === "string" ? item.trim() : item)).filter(Boolean) : value),
      z.array(z.string().max(160, "Nama personel maksimal 160 karakter")).max(40, "Maksimal 40 personel")
    )
    .default([]),
  detail: z.string().trim().max(8000).default(""),
  photoIds: z.array(z.string().uuid()).max(MAX_PHOTOS_PER_REPORT, `Maksimal ${MAX_PHOTOS_PER_REPORT} foto`).default([])
});

const listQuerySchema = z.object({
  from: dateString.optional(),
  to: dateString.optional(),
  q: z.string().trim().max(120).optional(),
  mine: z.enum(["1", "0"]).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(30),
  offset: z.coerce.number().int().min(0).default(0)
});

const recapQuerySchema = z.object({
  from: dateString,
  to: dateString,
  periode: z.enum(["mingguan", "bulanan", "tahunan", "rentang"]).default("rentang"),
  foto: z.enum(["1", "0"]).default("1"),
  mine: z.enum(["1", "0"]).optional()
});

const MAX_RECAP_DAYS = 1100;
const MAX_RECAP_REPORTS = 1000;

const SELECT_REPORT = `SELECT r.*, o.name AS creator_name, o.rank AS creator_rank, o.role AS creator_role
  FROM activity_reports r LEFT JOIN officers o ON o.id = r.created_by`;

function canManage(user: AuthUser, report: Pick<ActivityReportRow, "created_by">): boolean {
  return user.role === "admin" || report.created_by === user.id;
}

function reportDto(user: AuthUser, report: ActivityReportRow, photos: ActivityPhotoRow[]) {
  return {
    id: report.id,
    kegiatan: report.kegiatan,
    lokasi: report.lokasi,
    tanggal: report.tanggal,
    jamMulai: report.jam_mulai,
    jamSelesai: report.jam_selesai,
    lat: report.lat,
    lng: report.lng,
    namaDaerah: report.nama_daerah,
    linkMaps: report.link_maps,
    personel: parsePersonel(report.personel_json),
    mapUrl: report.lat !== null && report.lng !== null ? `/api/activities/${report.id}/map.png?v=${encodeURIComponent(report.updated_at)}` : null,
    detail: report.detail,
    isDemo: report.is_demo === 1,
    createdBy: report.created_by,
    creatorName: report.creator_name,
    creatorRank: report.creator_rank,
    createdAt: report.created_at,
    updatedAt: report.updated_at,
    canEdit: canManage(user, report),
    photos: photos.map(photoDto)
  };
}

function parsePersonel(value: string | null | undefined): string[] {
  try {
    const parsed = JSON.parse(value ?? "[]") as unknown;
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === "string") : [];
  } catch {
    return [];
  }
}

function assertCoords(input: { lat: number | null; lng: number | null }): void {
  if ((input.lat === null) !== (input.lng === null)) throw badRequest("Isi latitude dan longitude sekaligus.");
}

function slug(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 60) || "kegiatan";
}

export function registerActivityRoutes(app: FastifyInstance): void {
  /** Login + role diizinkan admin untuk menu Laporan Kegiatan. */
  const guard = async (request: FastifyRequest) => {
    const user = request.user;
    if (!user) throw notFound("Sesi tidak ditemukan");
    if (!canAccessActivityReports(readSettings(app.db, app.config), user.role)) {
      throw forbidden("Role Anda tidak diberi akses ke Laporan Kegiatan");
    }
    return user;
  };
  const pre = { preHandler: app.authenticate };

  const getReport = (id: string) =>
    app.sqlite.prepare(`${SELECT_REPORT} WHERE r.unit_id = ? AND r.id = ?`).get(DEFAULT_UNIT_ID, id) as
      | ActivityReportRow
      | undefined;

  /** Pasang foto (urutan sesuai daftar) ke laporan; foto baru harus milik pengunggah & belum terpakai. */
  const attachPhotos = (user: AuthUser, reportId: string, photoIds: string[]) => {
    const unique = [...new Set(photoIds)];
    const rows = unique.length
      ? (app.sqlite
          .prepare(`SELECT * FROM activity_photos WHERE id IN (${unique.map(() => "?").join(",")})`)
          .all(...unique) as ActivityPhotoRow[])
      : [];
    const byId = new Map(rows.map((row) => [row.id, row]));
    for (const id of unique) {
      const row = byId.get(id);
      if (!row) throw badRequest("Ada foto yang tidak ditemukan. Unggah ulang fotonya.");
      if (row.report_id && row.report_id !== reportId) throw badRequest("Foto sudah dipakai di laporan lain.");
      if (!row.report_id && row.created_by !== user.id && user.role !== "admin") {
        throw forbidden("Foto ini diunggah oleh akun lain.");
      }
    }
    const existing = app.sqlite
      .prepare("SELECT * FROM activity_photos WHERE report_id = ?")
      .all(reportId) as ActivityPhotoRow[];
    const removed = existing.filter((row) => !unique.includes(row.id));
    const update = app.sqlite.prepare("UPDATE activity_photos SET report_id = ?, sort_order = ? WHERE id = ?");
    const remove = app.sqlite.prepare("DELETE FROM activity_photos WHERE id = ?");
    unique.forEach((id, index) => update.run(reportId, index, id));
    for (const row of removed) remove.run(row.id);
    return removed;
  };

  app.get("/api/activities", pre, async (request) => {
    const user = await guard(request);
    const query = listQuerySchema.parse(request.query);
    const conditions = ["r.unit_id = ?"];
    const params: unknown[] = [DEFAULT_UNIT_ID];
    if (query.from) {
      conditions.push("r.tanggal >= ?");
      params.push(query.from);
    }
    if (query.to) {
      conditions.push("r.tanggal <= ?");
      params.push(query.to);
    }
    if (query.mine === "1") {
      conditions.push("r.created_by = ?");
      params.push(user.id);
    }
    if (query.q) {
      conditions.push("(r.kegiatan LIKE ? OR r.lokasi LIKE ? OR r.detail LIKE ? OR o.name LIKE ?)");
      const term = `%${query.q}%`;
      params.push(term, term, term, term);
    }
    const where = conditions.join(" AND ");
    const total = (
      app.sqlite
        .prepare(`SELECT COUNT(*) AS n FROM activity_reports r LEFT JOIN officers o ON o.id = r.created_by WHERE ${where}`)
        .get(...params) as { n: number }
    ).n;
    const rows = app.sqlite
      .prepare(`${SELECT_REPORT} WHERE ${where} ORDER BY r.tanggal DESC, COALESCE(r.jam_mulai, '') DESC, r.created_at DESC LIMIT ? OFFSET ?`)
      .all(...params, query.limit, query.offset) as ActivityReportRow[];
    const photos = photosOf(
      app,
      rows.map((row) => row.id)
    );
    return {
      items: rows.map((row) => reportDto(user, row, photos.get(row.id) ?? [])),
      total,
      demoCount: demoCount(app)
    };
  });

  app.get("/api/activities/report.pdf", pre, async (request, reply) => {
    const user = await guard(request);
    const query = recapQuerySchema.parse(request.query);
    if (query.from > query.to) throw badRequest("Tanggal awal harus sebelum tanggal akhir.");
    const days = (Date.parse(`${query.to}T00:00:00Z`) - Date.parse(`${query.from}T00:00:00Z`)) / 86_400_000;
    if (days > MAX_RECAP_DAYS) throw badRequest("Rentang rekap maksimal 3 tahun.");
    const params: unknown[] = [DEFAULT_UNIT_ID, query.from, query.to];
    let mine = "";
    if (query.mine === "1") {
      mine = " AND r.created_by = ?";
      params.push(user.id);
    }
    const rows = app.sqlite
      .prepare(
        `${SELECT_REPORT} WHERE r.unit_id = ? AND r.tanggal >= ? AND r.tanggal <= ?${mine}
         ORDER BY r.tanggal ASC, COALESCE(r.jam_mulai, '99:99') ASC, r.created_at ASC LIMIT ${MAX_RECAP_REPORTS + 1}`
      )
      .all(...params) as ActivityReportRow[];
    if (rows.length > MAX_RECAP_REPORTS) throw badRequest("Terlalu banyak laporan; persempit rentang tanggal.");
    const photos = photosOf(
      app,
      rows.map((row) => row.id)
    );
    const buffer = await buildActivityRecapPdf(
      app,
      rows.map((report) => ({ report, photos: photos.get(report.id) ?? [] })),
      { from: query.from, to: query.to, period: query.periode as RecapPeriod, withPhotos: query.foto === "1" }
    );
    writeAudit(app.db, {
      unitId: DEFAULT_UNIT_ID,
      actorId: user.id,
      action: "activity.recap.pdf",
      entity: "activity_reports",
      meta: { from: query.from, to: query.to, periode: query.periode, count: rows.length },
      ip: request.ip,
      userAgent: request.headers["user-agent"] ?? null
    });
    return reply
      .header("Content-Type", "application/pdf")
      .header("Content-Disposition", `attachment; filename="rekap-kegiatan-${query.periode}-${query.from}_${query.to}.pdf"`)
      .header("Cache-Control", "no-store")
      .send(buffer);
  });

  app.get("/api/activities/:id", pre, async (request) => {
    const user = await guard(request);
    const { id } = request.params as { id: string };
    const report = getReport(id);
    if (!report) throw notFound("Laporan kegiatan tidak ditemukan");
    return { item: reportDto(user, report, photosOf(app, [id]).get(id) ?? []) };
  });

  app.get("/api/activities/:id/pdf", pre, async (request, reply) => {
    const user = await guard(request);
    const { id } = request.params as { id: string };
    const report = getReport(id);
    if (!report) throw notFound("Laporan kegiatan tidak ditemukan");
    const buffer = await buildActivityPdf(app, { report, photos: photosOf(app, [id]).get(id) ?? [] });
    writeAudit(app.db, {
      unitId: DEFAULT_UNIT_ID,
      actorId: user.id,
      action: "activity.pdf",
      entity: "activity_reports",
      entityId: id,
      ip: request.ip,
      userAgent: request.headers["user-agent"] ?? null
    });
    return reply
      .header("Content-Type", "application/pdf")
      .header("Content-Disposition", `attachment; filename="laporan-kegiatan-${report.tanggal}-${slug(report.kegiatan)}.pdf"`)
      .header("Cache-Control", "no-store")
      .send(buffer);
  });

  app.post("/api/activities", pre, async (request, reply) => {
    const user = await guard(request);
    const input = reportInputSchema.parse(request.body);
    assertCoords(input);
    const id = randomUUID();
    const now = new Date().toISOString();
    app.sqlite.transaction(() => {
      app.sqlite
        .prepare(
          `INSERT INTO activity_reports (id, unit_id, kegiatan, lokasi, tanggal, jam_mulai, jam_selesai, lat, lng,
             nama_daerah, link_maps, personel_json, detail, is_demo, created_by, updated_by, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?)`
        )
        .run(
          id,
          DEFAULT_UNIT_ID,
          input.kegiatan,
          input.lokasi,
          input.tanggal,
          input.jamMulai,
          input.jamSelesai,
          input.lat,
          input.lng,
          input.namaDaerah,
          input.linkMaps,
          JSON.stringify(input.personel),
          input.detail,
          user.id,
          user.id,
          now,
          now
        );
      attachPhotos(user, id, input.photoIds);
    })();
    writeAudit(app.db, {
      unitId: DEFAULT_UNIT_ID,
      actorId: user.id,
      action: "activity.create",
      entity: "activity_reports",
      entityId: id,
      meta: { tanggal: input.tanggal, photos: input.photoIds.length },
      ip: request.ip,
      userAgent: request.headers["user-agent"] ?? null
    });
    const report = getReport(id) as ActivityReportRow;
    return reply.code(201).send({ item: reportDto(user, report, photosOf(app, [id]).get(id) ?? []) });
  });

  app.put("/api/activities/:id", pre, async (request) => {
    const user = await guard(request);
    const { id } = request.params as { id: string };
    const report = getReport(id);
    if (!report) throw notFound("Laporan kegiatan tidak ditemukan");
    if (!canManage(user, report)) throw forbidden("Hanya pembuat laporan atau admin yang bisa mengubah.");
    const input = reportInputSchema.parse(request.body);
    assertCoords(input);
    let removed: ActivityPhotoRow[] = [];
    app.sqlite.transaction(() => {
      app.sqlite
        .prepare(
          `UPDATE activity_reports SET kegiatan = ?, lokasi = ?, tanggal = ?, jam_mulai = ?, jam_selesai = ?, lat = ?, lng = ?,
             nama_daerah = ?, link_maps = ?, personel_json = ?, detail = ?, updated_by = ?, updated_at = ? WHERE id = ?`
        )
        .run(
          input.kegiatan,
          input.lokasi,
          input.tanggal,
          input.jamMulai,
          input.jamSelesai,
          input.lat,
          input.lng,
          input.namaDaerah,
          input.linkMaps,
          JSON.stringify(input.personel),
          input.detail,
          user.id,
          new Date().toISOString(),
          id
        );
      removed = attachPhotos(user, id, input.photoIds);
    })();
    deletePhotoFiles(app, removed);
    writeAudit(app.db, {
      unitId: DEFAULT_UNIT_ID,
      actorId: user.id,
      action: "activity.update",
      entity: "activity_reports",
      entityId: id,
      ip: request.ip,
      userAgent: request.headers["user-agent"] ?? null
    });
    return { item: reportDto(user, getReport(id) as ActivityReportRow, photosOf(app, [id]).get(id) ?? []) };
  });

  app.delete("/api/activities/:id", pre, async (request) => {
    const user = await guard(request);
    const { id } = request.params as { id: string };
    const report = getReport(id);
    if (!report) throw notFound("Laporan kegiatan tidak ditemukan");
    if (!canManage(user, report)) throw forbidden("Hanya pembuat laporan atau admin yang bisa menghapus.");
    const photos = photosOf(app, [id]).get(id) ?? [];
    app.sqlite.prepare("DELETE FROM activity_reports WHERE id = ?").run(id);
    deletePhotoFiles(app, photos);
    writeAudit(app.db, {
      unitId: DEFAULT_UNIT_ID,
      actorId: user.id,
      action: "activity.delete",
      entity: "activity_reports",
      entityId: id,
      meta: { kegiatan: report.kegiatan, tanggal: report.tanggal },
      ip: request.ip,
      userAgent: request.headers["user-agent"] ?? null
    });
    return { ok: true };
  });

  /** Ambil koordinat dari link Google Maps (termasuk link pendek maps.app.goo.gl). */
  app.post("/api/activities/maps-link", pre, async (request) => {
    await guard(request);
    const { url } = z.object({ url: z.string().trim().min(8).max(500) }).parse(request.body);
    if (!isGoogleMapsUrl(url)) throw badRequest("Link harus dari Google Maps (maps.app.goo.gl / google.com/maps).");
    const coords = coordsFromMapsUrl(url) ?? (await resolveMapsLink(url));
    if (!coords) throw badRequest("Koordinat tidak ditemukan di link tersebut. Isi latitude/longitude manual.");
    return coords;
  });

  /** Gambar peta jalan lokasi kegiatan (dipakai di detail & PDF). */
  app.get("/api/activities/:id/map.png", pre, async (request, reply) => {
    await guard(request);
    const { id } = request.params as { id: string };
    const report = getReport(id);
    if (!report || report.lat === null || report.lng === null) throw notFound("Lokasi kegiatan belum diisi");
    const png = await renderStaticMap(app, report.lat, report.lng);
    if (!png) throw notFound("Peta tidak bisa dimuat (server peta tidak terjangkau)");
    return reply.header("Content-Type", "image/png").header("Cache-Control", "private, max-age=3600").send(png);
  });

  // ---------------------------------------------------------------- foto

  app.post("/api/activity-photos", pre, async (request, reply) => {
    const user = await guard(request);
    if (!request.isMultipart()) throw badRequest("Gunakan multipart/form-data");
    const file = await request.file({ limits: { fileSize: MAX_PHOTO_UPLOAD_BYTES, files: 1 } });
    if (!file) throw badRequest("Pilih satu foto untuk diunggah.");
    if (!file.mimetype.startsWith("image/")) throw badRequest("Dokumentasi hanya boleh berupa gambar.");
    const buffer = await file.toBuffer();
    if (file.file.truncated) throw badRequest("Foto terlalu besar (maks 20 MB).");
    const row = await storeActivityPhoto(app, buffer, user.id);
    return reply.code(201).send({ photo: photoDto(row) });
  });

  app.delete("/api/activity-photos/:id", pre, async (request) => {
    const user = await guard(request);
    const { id } = request.params as { id: string };
    const row = app.sqlite.prepare("SELECT * FROM activity_photos WHERE id = ?").get(id) as ActivityPhotoRow | undefined;
    if (!row) throw notFound("Foto tidak ditemukan");
    if (row.report_id) throw badRequest("Foto sudah tersimpan di laporan; hapus lewat ubah laporan.");
    if (row.created_by !== user.id && user.role !== "admin") throw forbidden("Foto ini milik akun lain.");
    app.sqlite.prepare("DELETE FROM activity_photos WHERE id = ?").run(id);
    deletePhotoFiles(app, [row]);
    return { ok: true };
  });

  app.get("/api/activity-photos/:id/:variant", pre, async (request, reply) => {
    await guard(request);
    const { id, variant } = request.params as { id: string; variant: string };
    if (variant !== "full" && variant !== "thumb") throw notFound("Varian foto tidak dikenal");
    const row = app.sqlite.prepare("SELECT * FROM activity_photos WHERE id = ?").get(id) as ActivityPhotoRow | undefined;
    if (!row) throw notFound("Foto tidak ditemukan");
    const path = safeJoin(app.config, variant === "full" ? row.file_path : row.thumb_path);
    let size: number;
    try {
      size = statSync(path).size;
    } catch {
      throw notFound("File foto tidak ditemukan");
    }
    return reply
      .header("Content-Type", "image/jpeg")
      .header("Content-Length", size)
      .header("Cache-Control", "private, max-age=86400, immutable")
      .header("X-Content-Type-Options", "nosniff")
      .send(createReadStream(path));
  });

  // ---------------------------------------------------------------- data demo (admin)

  app.post("/api/activities/demo", { preHandler: app.requireRole("admin") }, async (request) => {
    const user = request.user;
    if (!user) throw notFound("Sesi tidak ditemukan");
    const { enabled } = z.object({ enabled: z.boolean() }).parse(request.body);
    let count: number;
    if (enabled) {
      count = await enableActivityDemo(app, user.id, readSettings(app.db, app.config).unitTimezone);
    } else {
      disableActivityDemo(app);
      count = 0;
    }
    writeAudit(app.db, {
      unitId: DEFAULT_UNIT_ID,
      actorId: user.id,
      action: enabled ? "activity.demo.enable" : "activity.demo.disable",
      entity: "activity_reports",
      meta: { count },
      ip: request.ip,
      userAgent: request.headers["user-agent"] ?? null
    });
    return { demoCount: count };
  });
}
