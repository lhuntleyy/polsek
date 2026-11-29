import { and, eq, gte, lte } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { CATEGORY_META, type Category, type TicketStatus } from "@sigap/core";
import { policeReports, tickets } from "../db/schema.js";
import { DEFAULT_UNIT_ID } from "../lib/constants.js";
import { forbidden, notFound } from "../lib/errors.js";

const mapStatsQuerySchema = z.object({
  mode: z.enum(["aduan", "lp"]).default("aduan"),
  from: z.string().datetime().optional(),
  to: z.string().datetime().optional()
});

/** Peran yang boleh melihat data LP (sama dengan menu LP). */
const LP_ROLES = new Set(["admin", "pawas", "piket", "kapolsek"]);

const DONE: TicketStatus[] = ["selesai"];
const PROCESSING: TicketStatus[] = ["diterima", "otw", "ditkp", "ditunda"];
const REJECTED: TicketStatus[] = ["ditolak", "dibatalkan"];

export interface MapTypeCount {
  key: string;
  label: string;
  count: number;
  selesai: number;
  proses: number;
  baru: number;
}

interface Bucket {
  total: number;
  selesai: number;
  proses: number;
  baru: number;
  ditolak: number;
  types: Map<string, MapTypeCount>;
}

function emptyBucket(): Bucket {
  return { total: 0, selesai: 0, proses: 0, baru: 0, ditolak: 0, types: new Map() };
}

function addTo(bucket: Bucket, key: string, label: string, status: TicketStatus | null): void {
  bucket.total += 1;
  const type = bucket.types.get(key) ?? { key, label, count: 0, selesai: 0, proses: 0, baru: 0 };
  type.count += 1;
  if (status) {
    if (DONE.includes(status)) {
      bucket.selesai += 1;
      type.selesai += 1;
    } else if (PROCESSING.includes(status)) {
      bucket.proses += 1;
      type.proses += 1;
    } else if (REJECTED.includes(status)) {
      bucket.ditolak += 1;
    } else {
      bucket.baru += 1;
      type.baru += 1;
    }
  }
  bucket.types.set(key, type);
}

function serialize(bucket: Bucket) {
  return {
    total: bucket.total,
    selesai: bucket.selesai,
    proses: bucket.proses,
    baru: bucket.baru,
    ditolak: bucket.ditolak,
    types: [...bucket.types.values()].sort((a, b) => b.count - a.count || a.label.localeCompare(b.label))
  };
}

/**
 * Statistik peta: jumlah aduan (per kategori + status) atau LP (per jenis
 * kejahatan) untuk tiap kelurahan/desa dalam rentang tanggal.
 */
export function registerMapStatsRoutes(app: FastifyInstance): void {
  app.get("/api/map-stats", { preHandler: app.authenticate }, async (request) => {
    const user = request.user;
    if (!user) throw notFound("Sesi tidak ditemukan");
    const query = mapStatsQuerySchema.parse(request.query);
    const overall = emptyBucket();
    const perRegion = new Map<string, Bucket>();
    let unmapped = 0;

    const record = (regionId: string | null, key: string, label: string, status: TicketStatus | null) => {
      addTo(overall, key, label, status);
      if (!regionId) {
        unmapped += 1;
        return;
      }
      const bucket = perRegion.get(regionId) ?? emptyBucket();
      addTo(bucket, key, label, status);
      perRegion.set(regionId, bucket);
    };

    if (query.mode === "lp") {
      if (!LP_ROLES.has(user.role)) throw forbidden("Peran ini tidak dapat melihat peta LP");
      const conditions = [eq(policeReports.unitId, DEFAULT_UNIT_ID)];
      if (query.from) conditions.push(gte(policeReports.createdAt, query.from));
      if (query.to) conditions.push(lte(policeReports.createdAt, query.to));
      const rows = app.db
        .select({ kind: policeReports.kind, regionId: policeReports.regionId, crimeType: policeReports.crimeType })
        .from(policeReports)
        .where(and(...conditions))
        .all();
      for (const row of rows) {
        if (row.kind === "kehilangan_orang") {
          record(row.regionId, "kehilangan_orang", "Kehilangan orang", null);
          continue;
        }
        const label = row.crimeType?.trim() || "Jenis belum dipilih";
        record(row.regionId, label.toLowerCase(), label, null);
      }
    } else {
      const conditions = [eq(tickets.unitId, DEFAULT_UNIT_ID)];
      if (query.from) conditions.push(gte(tickets.createdAt, query.from));
      if (query.to) conditions.push(lte(tickets.createdAt, query.to));
      if (user.role === "bhabin") {
        if (!user.regionId) throw forbidden("Akun bhabin belum terikat wilayah");
        conditions.push(eq(tickets.regionId, user.regionId));
      }
      const rows = app.db
        .select({ regionId: tickets.regionId, category: tickets.category, status: tickets.status })
        .from(tickets)
        .where(and(...conditions))
        .all();
      for (const row of rows) {
        const label = CATEGORY_META[row.category as Category]?.label ?? row.category;
        record(row.regionId, row.category, label, row.status as TicketStatus);
      }
    }

    return {
      mode: query.mode,
      from: query.from ?? null,
      to: query.to ?? null,
      ...serialize(overall),
      unmapped,
      regions: [...perRegion.entries()].map(([regionId, bucket]) => ({ regionId, ...serialize(bucket) }))
    };
  });
}
