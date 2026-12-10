import { randomUUID } from "node:crypto";
import { and, desc, eq, like, or } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import {
  CATEGORY_META,
  DEFAULT_LETTERHEAD,
  LP_MODELS,
  crimeTypesSchema,
  DEFAULT_CRIME_TYPES,
  formatLostNumber,
  formatLpNumber,
  letterheadSchema,
  missingPersonReportSchema,
  policeReportInputSchema,
  policeReportQuerySchema,
  type Category,
  type Letterhead,
  type LpModel,
  type MissingPersonReportInput,
  type PoliceReportInput
} from "@sigap/core";

type ReportInput = (PoliceReportInput & { kind?: "lp" }) | MissingPersonReportInput;

/** Pilih skema sesuai jenis dokumen; tanpa "kind" = LP tindak pidana (kompatibel lama). */
function parseReportInput(body: unknown): ReportInput {
  const kind = (body as { kind?: unknown } | null)?.kind;
  if (kind === "kehilangan_orang") return missingPersonReportSchema.parse(body);
  return { ...policeReportInputSchema.parse(body), kind: "lp" };
}

/** Kolom ringkas (tidak terenkripsi) untuk daftar & pencarian. */
function columnsFor(input: ReportInput) {
  if (input.kind === "kehilangan_orang") {
    return {
      kind: "kehilangan_orang",
      model: "-",
      reportNo: input.reportNo,
      ticketId: input.ticketId ?? null,
      reporterName: input.pelapor.nama || "-",
      incident: `KEHILANGAN ORANG${input.orangHilang.nama ? `: ${input.orangHilang.nama}` : ""}`,
      incidentAt: input.waktuLapor || null,
      regionId: null,
      crimeType: null
    };
  }
  return {
    kind: "lp",
    model: input.model,
    reportNo: input.reportNo,
    ticketId: input.ticketId ?? null,
    reporterName: input.pelapor.nama || "-",
    incident: input.peristiwa.apaYangTerjadi,
    incidentAt: input.peristiwa.waktuKejadian || null,
    regionId: input.regionId ?? null,
    crimeType: input.jenisKejahatan || null
  };
}
import { z } from "zod";
import { officers, policeReports, regions, reporters, tickets } from "../db/schema.js";
import { writeAudit } from "../lib/audit.js";
import { DEFAULT_UNIT_ID } from "../lib/constants.js";
import { decryptPhone, decryptReportData, encryptReportData } from "../lib/crypto.js";
import { badRequest, conflict, notFound } from "../lib/errors.js";
import { readSettings } from "../lib/settings.js";
import { pendingDeletionDto, pendingDeletionMap, registerDeletionHandler, submitDeletion } from "../lib/deletion.js";

const LETTERHEAD_KEY = "lp_letterhead";
const VIEW_ROLES = ["admin", "pawas", "piket", "kapolsek"] as const;
const EDIT_ROLES = ["admin", "pawas", "piket"] as const;

function localParts(date: Date, timeZone: string) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-CA", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23"
    })
      .formatToParts(date)
      .map((part) => [part.type, part.value])
  );
  return {
    year: Number(parts.year),
    month: Number(parts.month),
    date: `${parts.year}-${parts.month}-${parts.day}`,
    dateTime: `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}`
  };
}

export function readLetterhead(app: FastifyInstance): Letterhead {
  const settings = readSettings(app.db, app.config);
  const fallback: Letterhead = {
    ...DEFAULT_LETTERHEAD,
    lines: [
      "KEPOLISIAN NEGARA REPUBLIK INDONESIA",
      "DAERAH ...",
      settings.unitName.toUpperCase()
    ],
    officeName: settings.unitName
  };
  const row = app.sqlite
    .prepare("SELECT value FROM settings WHERE unit_id = ? AND key = ?")
    .get(DEFAULT_UNIT_ID, LETTERHEAD_KEY) as { value: string } | undefined;
  if (!row) return fallback;
  try {
    const parsed = letterheadSchema.safeParse({ ...fallback, ...JSON.parse(row.value) });
    return parsed.success ? parsed.data : fallback;
  } catch {
    return fallback;
  }
}

function nextReportNo(app: FastifyInstance, kind: "lp" | "kehilangan_orang", model: LpModel): string {
  const settings = readSettings(app.db, app.config);
  const { year, month } = localParts(new Date(), settings.unitTimezone);
  const rows = app.sqlite
    .prepare("SELECT report_no AS reportNo FROM police_reports WHERE unit_id = ? AND kind = ?")
    .all(DEFAULT_UNIT_ID, kind) as Array<{ reportNo: string }>;
  let max = 0;
  const pattern =
    kind === "kehilangan_orang"
      ? new RegExp(`^B/(\\d+)/[IVX]+/${year}(?:/|$)`, "i")
      : new RegExp(`^LP/${model}/(\\d+)/[IVX]+/${year}(?:/|$)`, "i");
  for (const row of rows) {
    const match = pattern.exec(row.reportNo);
    if (match) max = Math.max(max, Number(match[1]));
  }
  const letterhead = readLetterhead(app);
  return kind === "kehilangan_orang"
    ? formatLostNumber(max + 1, month, year, letterhead.lostNumberSuffix)
    : formatLpNumber(model, max + 1, month, year, letterhead.numberSuffix);
}

function decodeData(app: FastifyInstance, kind: string, dataEnc: string): ReportInput {
  const raw = JSON.parse(decryptReportData(dataEnc, app.config.SIGAP_PHONE_KEY)) as Record<string, unknown>;
  return parseReportInput({ ...raw, kind });
}

function summaryRow(row: typeof policeReports.$inferSelect, creatorName: string | null) {
  return {
    id: row.id,
    kind: row.kind,
    model: row.model,
    reportNo: row.reportNo,
    ticketId: row.ticketId,
    reporterName: row.reporterName,
    incident: row.incident,
    incidentAt: row.incidentAt,
    regionId: row.regionId,
    crimeType: row.crimeType,
    createdBy: creatorName,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt
  };
}

/** LP tindak pidana wajib punya kelurahan/desa TKP yang terdaftar (untuk pemetaan LP). */
function assertLpRegion(app: FastifyInstance, input: ReportInput): void {
  if (input.kind === "kehilangan_orang") return;
  if (!input.regionId) throw badRequest("Kelurahan/desa TKP wajib dipilih");
  const region = app.db.select({ id: regions.id }).from(regions).where(eq(regions.id, input.regionId)).get();
  if (!region) throw badRequest("Kelurahan/desa yang dipilih tidak terdaftar");
}

const CRIME_TYPES_KEY = "lp_crime_types";

export function readCrimeTypes(app: FastifyInstance) {
  const row = app.sqlite
    .prepare("SELECT value FROM settings WHERE unit_id = ? AND key = ?")
    .get(DEFAULT_UNIT_ID, CRIME_TYPES_KEY) as { value: string } | undefined;
  if (!row) return DEFAULT_CRIME_TYPES;
  try {
    const parsed = crimeTypesSchema.safeParse(JSON.parse(row.value));
    return parsed.success ? parsed.data : DEFAULT_CRIME_TYPES;
  } catch {
    return DEFAULT_CRIME_TYPES;
  }
}

function assertTicketExists(app: FastifyInstance, ticketId: string | null | undefined): void {
  if (!ticketId) return;
  const exists = app.db.select({ id: tickets.id }).from(tickets).where(eq(tickets.id, ticketId)).get();
  if (!exists) throw badRequest("Tiket SIGAP yang ditautkan tidak ditemukan");
}

function isUniqueViolation(error: unknown): boolean {
  return error instanceof Error && /UNIQUE constraint failed: police_reports/.test(error.message);
}

export function registerPoliceReportRoutes(app: FastifyInstance): void {
  /** Daftar jenis kejahatan untuk dropdown LP (diatur admin di Sistem). */
  app.get("/api/crime-types", { preHandler: app.authenticate }, async () => ({
    items: readCrimeTypes(app)
  }));

  app.put("/api/crime-types", { preHandler: app.requireRole("admin") }, async (request) => {
    const user = request.user;
    if (!user) throw notFound("Sesi tidak ditemukan");
    const items = crimeTypesSchema.parse((request.body as { items?: unknown } | null)?.items);
    app.sqlite
      .prepare(
        `INSERT INTO settings (unit_id, key, value, updated_by, updated_at) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(unit_id, key) DO UPDATE SET value = excluded.value,
           updated_by = excluded.updated_by, updated_at = excluded.updated_at`
      )
      .run(DEFAULT_UNIT_ID, CRIME_TYPES_KEY, JSON.stringify(items), user.id, new Date().toISOString());
    writeAudit(app.db, {
      unitId: DEFAULT_UNIT_ID,
      actorId: user.id,
      action: "lp.crime_types.update",
      entity: "settings",
      entityId: CRIME_TYPES_KEY,
      meta: { count: items.length },
      ip: request.ip,
      userAgent: request.headers["user-agent"] ?? null
    });
    return { items: readCrimeTypes(app) };
  });

  app.get("/api/letterhead", { preHandler: app.requireRole(...VIEW_ROLES) }, async () => ({
    letterhead: readLetterhead(app)
  }));

  app.put("/api/letterhead", { preHandler: app.requireRole("admin") }, async (request) => {
    const user = request.user;
    if (!user) throw notFound("Sesi tidak ditemukan");
    const input = letterheadSchema.parse(request.body);
    const now = new Date().toISOString();
    app.sqlite
      .prepare(
        `INSERT INTO settings (unit_id, key, value, updated_by, updated_at) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(unit_id, key) DO UPDATE SET value = excluded.value,
           updated_by = excluded.updated_by, updated_at = excluded.updated_at`
      )
      .run(DEFAULT_UNIT_ID, LETTERHEAD_KEY, JSON.stringify(input), user.id, now);
    writeAudit(app.db, {
      unitId: DEFAULT_UNIT_ID,
      actorId: user.id,
      action: "lp.letterhead.update",
      entity: "settings",
      entityId: LETTERHEAD_KEY,
      meta: { lines: input.lines, logo: Boolean(input.logoDataUrl) },
      ip: request.ip,
      userAgent: request.headers["user-agent"] ?? null
    });
    return { letterhead: readLetterhead(app) };
  });

  app.get(
    "/api/police-reports/next-number",
    { preHandler: app.requireRole(...EDIT_ROLES) },
    async (request) => {
      const { model, kind } = z
        .object({
          model: z.enum(LP_MODELS).default("B"),
          kind: z.enum(["lp", "kehilangan_orang"]).default("lp")
        })
        .parse(request.query);
      return { reportNo: nextReportNo(app, kind, model) };
    }
  );

  /** Draf LP dari tiket SIGAP: pelapor, waktu, lokasi, jenis kejadian, kronologi. */
  app.get(
    "/api/police-reports/prefill/:ticketId",
    { preHandler: app.requireRole(...EDIT_ROLES) },
    async (request) => {
      const user = request.user;
      if (!user) throw notFound("Sesi tidak ditemukan");
      const { ticketId } = request.params as { ticketId: string };
      const ticket = app.db.select().from(tickets).where(eq(tickets.id, ticketId)).get();
      if (!ticket) throw notFound("Tiket tidak ditemukan");
      const reporter = app.db
        .select()
        .from(reporters)
        .where(eq(reporters.id, ticket.reporterId))
        .get();
      const regionName = ticket.regionId
        ? (app.db.select().from(regions).where(eq(regions.id, ticket.regionId)).get()?.name ?? null)
        : null;
      const settings = readSettings(app.db, app.config);
      let phone = "";
      if (reporter) {
        try {
          phone = decryptPhone(reporter.phoneEnc, app.config.SIGAP_PHONE_KEY);
        } catch {
          phone = "";
        }
      }
      writeAudit(app.db, {
        unitId: DEFAULT_UNIT_ID,
        actorId: user.id,
        action: "lp.prefill_from_ticket",
        entity: "ticket",
        entityId: ticket.id,
        meta: { ticketNo: ticket.ticketNo },
        ip: request.ip,
        userAgent: request.headers["user-agent"] ?? null
      });
      const place = [
        ticket.address,
        regionName && regionName !== ticket.address ? regionName : null,
        ticket.lat !== null && ticket.lng !== null ? `TITIK KOORDINAT ${ticket.lat}, ${ticket.lng}` : null
      ]
        .filter(Boolean)
        .join(", ");
      return {
        ticketNo: ticket.ticketNo,
        prefill: {
          ticketId: ticket.id,
          regionId: ticket.regionId,
          pelapor: {
            nama: reporter && reporter.name !== "Belum diisi" ? reporter.name : "",
            hp: phone
          },
          peristiwa: {
            waktuKejadian: localParts(new Date(ticket.createdAt), settings.unitTimezone).dateTime,
            tempatKejadian: place,
            lat: ticket.lat,
            lng: ticket.lng,
            apaYangTerjadi: (
              CATEGORY_META[ticket.category as Category]?.label ?? ticket.category
            ).toUpperCase(),
            waktuDilaporkan: localParts(new Date(ticket.createdAt), settings.unitTimezone).dateTime
          },
          uraian: ticket.description ?? ""
        }
      };
    }
  );

  app.get("/api/police-reports", { preHandler: app.requireRole(...VIEW_ROLES) }, async (request) => {
    const query = policeReportQuerySchema.parse(request.query);
    const conditions = [eq(policeReports.unitId, DEFAULT_UNIT_ID)];
    if (query.q) {
      const term = `%${query.q}%`;
      const search = or(
        like(policeReports.reportNo, term),
        like(policeReports.reporterName, term),
        like(policeReports.incident, term)
      );
      if (search) conditions.push(search);
    }
    const rows = app.db
      .select({ report: policeReports, creatorName: officers.name })
      .from(policeReports)
      .leftJoin(officers, eq(policeReports.createdBy, officers.id))
      .where(and(...conditions))
      .orderBy(desc(policeReports.createdAt))
      .limit(query.limit)
      .all();
    const pending = pendingDeletionMap(
      app,
      "police_report",
      rows.map((row) => row.report.id)
    );
    return {
      items: rows.map((row) => ({
        ...summaryRow(row.report, row.creatorName),
        deletionPending: pendingDeletionDto(pending.get(row.report.id))
      }))
    };
  });

  app.get("/api/police-reports/:id", { preHandler: app.requireRole(...VIEW_ROLES) }, async (request) => {
    const user = request.user;
    if (!user) throw notFound("Sesi tidak ditemukan");
    const { id } = request.params as { id: string };
    const row = app.db
      .select({ report: policeReports, creatorName: officers.name })
      .from(policeReports)
      .leftJoin(officers, eq(policeReports.createdBy, officers.id))
      .where(and(eq(policeReports.id, id), eq(policeReports.unitId, DEFAULT_UNIT_ID)))
      .get();
    if (!row) throw notFound("Laporan Polisi tidak ditemukan");
    // Isi LP memuat NIK pelapor/korban/saksi: setiap pembukaan tercatat.
    writeAudit(app.db, {
      unitId: DEFAULT_UNIT_ID,
      actorId: user.id,
      action: "lp.view",
      entity: "police_report",
      entityId: id,
      meta: { reportNo: row.report.reportNo },
      ip: request.ip,
      userAgent: request.headers["user-agent"] ?? null
    });
    return {
      report: {
        ...summaryRow(row.report, row.creatorName),
        data: decodeData(app, row.report.kind, row.report.dataEnc)
      }
    };
  });

  app.post("/api/police-reports", { preHandler: app.requireRole(...EDIT_ROLES) }, async (request, reply) => {
    const user = request.user;
    if (!user) throw notFound("Sesi tidak ditemukan");
    const input = parseReportInput(request.body);
    assertTicketExists(app, input.ticketId);
    assertLpRegion(app, input);
    const id = randomUUID();
    const now = new Date().toISOString();
    try {
      app.db
        .insert(policeReports)
        .values({
          id,
          unitId: DEFAULT_UNIT_ID,
          ...columnsFor(input),
          dataEnc: encryptReportData(JSON.stringify(input), app.config.SIGAP_PHONE_KEY),
          createdBy: user.id,
          updatedBy: user.id,
          createdAt: now,
          updatedAt: now
        })
        .run();
    } catch (error) {
      if (isUniqueViolation(error)) throw conflict(`Nomor ${input.reportNo} sudah dipakai LP lain`);
      throw error;
    }
    writeAudit(app.db, {
      unitId: DEFAULT_UNIT_ID,
      actorId: user.id,
      action: "lp.create",
      entity: "police_report",
      entityId: id,
      meta: { reportNo: input.reportNo, kind: input.kind, ticketId: input.ticketId ?? null },
      ip: request.ip,
      userAgent: request.headers["user-agent"] ?? null
    });
    reply.code(201);
    return { id };
  });

  app.put("/api/police-reports/:id", { preHandler: app.requireRole(...EDIT_ROLES) }, async (request) => {
    const user = request.user;
    if (!user) throw notFound("Sesi tidak ditemukan");
    const { id } = request.params as { id: string };
    const existing = app.db
      .select({ id: policeReports.id })
      .from(policeReports)
      .where(and(eq(policeReports.id, id), eq(policeReports.unitId, DEFAULT_UNIT_ID)))
      .get();
    if (!existing) throw notFound("Laporan Polisi tidak ditemukan");
    const input = parseReportInput(request.body);
    assertTicketExists(app, input.ticketId);
    assertLpRegion(app, input);
    try {
      app.db
        .update(policeReports)
        .set({
          ...columnsFor(input),
          dataEnc: encryptReportData(JSON.stringify(input), app.config.SIGAP_PHONE_KEY),
          updatedBy: user.id,
          updatedAt: new Date().toISOString()
        })
        .where(eq(policeReports.id, id))
        .run();
    } catch (error) {
      if (isUniqueViolation(error)) throw conflict(`Nomor ${input.reportNo} sudah dipakai LP lain`);
      throw error;
    }
    writeAudit(app.db, {
      unitId: DEFAULT_UNIT_ID,
      actorId: user.id,
      action: "lp.update",
      entity: "police_report",
      entityId: id,
      meta: { reportNo: input.reportNo },
      ip: request.ip,
      userAgent: request.headers["user-agent"] ?? null
    });
    return { id };
  });

  registerDeletionHandler(app, "police_report", {
    describe: (id) => {
      const row = app.sqlite
        .prepare("SELECT report_no AS reportNo FROM police_reports WHERE unit_id = ? AND id = ?")
        .get(DEFAULT_UNIT_ID, id) as { reportNo: string | null } | undefined;
      return row ? `LP ${row.reportNo || "(tanpa nomor)"}` : null;
    },
    perform: async (id, context) => {
      const user = context.actor;
      const request = { ip: context.ip, headers: { "user-agent": context.userAgent ?? undefined } };
      const existing = app.db
        .select({ id: policeReports.id, reportNo: policeReports.reportNo })
        .from(policeReports)
        .where(and(eq(policeReports.id, id), eq(policeReports.unitId, DEFAULT_UNIT_ID)))
        .get();
      if (!existing) throw notFound("Laporan Polisi tidak ditemukan");
      app.db.delete(policeReports).where(eq(policeReports.id, id)).run();
      writeAudit(app.db, {
        unitId: DEFAULT_UNIT_ID,
        actorId: user.id,
        action: "lp.delete",
        entity: "police_report",
        entityId: id,
        meta: { reportNo: existing.reportNo },
        ip: request.ip,
        userAgent: request.headers["user-agent"] ?? null
      });
      return { ok: true };
    }
  });

  app.delete("/api/police-reports/:id", { preHandler: app.requireRole(...EDIT_ROLES) }, async (request, reply) => {
    if (!request.user) throw notFound("Sesi tidak ditemukan");
    const { id } = request.params as { id: string };
    return submitDeletion(app, request, reply, "police_report", id);
  });
}

