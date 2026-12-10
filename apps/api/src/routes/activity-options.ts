import { randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { writeAudit } from "../lib/audit.js";
import { DEFAULT_UNIT_ID } from "../lib/constants.js";
import { registerDeletionHandler, submitDeletion } from "../lib/deletion.js";
import { badRequest, notFound } from "../lib/errors.js";

/** Daftar JENIS KEGIATAN & DIVISI / UNIT untuk Laporan Kegiatan (CRUD khusus admin). */

export type ActivityOptionKind = "jenis" | "divisi";

export interface ActivityOptionRow {
  id: string;
  kind: ActivityOptionKind;
  name: string;
  sort_order: number;
  active: number;
  used?: number;
}

const KIND_LABEL: Record<ActivityOptionKind, string> = { jenis: "Jenis kegiatan", divisi: "Divisi / unit" };

const kindSchema = z.enum(["jenis", "divisi"]);
const nameSchema = z.string().trim().min(2, "Nama minimal 2 karakter").max(80, "Nama maksimal 80 karakter");

export function listActivityOptions(app: FastifyInstance, includeInactive = false): ActivityOptionRow[] {
  return app.sqlite
    .prepare(
      `SELECT o.id, o.kind, o.name, o.sort_order, o.active,
         (SELECT COUNT(*) FROM activity_report_options x WHERE x.option_id = o.id) AS used
       FROM activity_options o WHERE o.unit_id = ?${includeInactive ? "" : " AND o.active = 1"}
       ORDER BY o.kind, o.sort_order, o.name COLLATE NOCASE`
    )
    .all(DEFAULT_UNIT_ID) as ActivityOptionRow[];
}

export function getActivityOption(app: FastifyInstance, id: string): ActivityOptionRow | null {
  return (
    (app.sqlite
      .prepare("SELECT id, kind, name, sort_order, active FROM activity_options WHERE unit_id = ? AND id = ?")
      .get(DEFAULT_UNIT_ID, id) as ActivityOptionRow | undefined) ?? null
  );
}

/**
 * Validasi pilihan di formulir laporan: harus ada & sesuai jenisnya. Opsi yang
 * sudah dinonaktifkan masih diterima bila memang nilai lama laporan tersebut.
 */
export function assertActivityOption(
  app: FastifyInstance,
  kind: ActivityOptionKind,
  id: string | null,
  previous: string | null = null
): void {
  if (!id) return;
  const row = getActivityOption(app, id);
  if (!row || row.kind !== kind) throw badRequest(`${KIND_LABEL[kind]} tidak ditemukan. Muat ulang halaman.`);
  if (!row.active && id !== previous) throw badRequest(`${KIND_LABEL[kind]} "${row.name}" sudah dihapus admin. Pilih yang lain.`);
}

function optionDto(row: ActivityOptionRow) {
  return { id: row.id, kind: row.kind, name: row.name, sortOrder: row.sort_order, active: row.active === 1, used: row.used ?? 0 };
}

function assertUniqueName(app: FastifyInstance, kind: ActivityOptionKind, name: string, exceptId?: string): void {
  const clash = app.sqlite
    .prepare("SELECT id FROM activity_options WHERE unit_id = ? AND kind = ? AND active = 1 AND name = ? COLLATE NOCASE AND id <> ?")
    .get(DEFAULT_UNIT_ID, kind, name, exceptId ?? "") as { id: string } | undefined;
  if (clash) throw badRequest(`${KIND_LABEL[kind]} "${name}" sudah ada.`);
}

export function registerActivityOptionRoutes(app: FastifyInstance): void {
  registerDeletionHandler(app, "activity_option", {
    describe: (id) => {
      const row = getActivityOption(app, id);
      return row && row.active ? `${KIND_LABEL[row.kind]}: ${row.name}` : null;
    },
    perform: (id, context) => {
      const row = getActivityOption(app, id);
      if (!row) throw notFound("Pilihan tidak ditemukan");
      const used = (
        app.sqlite.prepare("SELECT COUNT(*) AS n FROM activity_report_options WHERE option_id = ?").get(id) as { n: number }
      ).n;
      // Sudah dipakai laporan → nonaktifkan saja agar laporan lama tetap menampilkan namanya.
      if (used > 0) {
        app.sqlite.prepare("UPDATE activity_options SET active = 0, updated_at = ? WHERE id = ?").run(new Date().toISOString(), id);
      } else {
        app.sqlite.prepare("DELETE FROM activity_options WHERE id = ?").run(id);
      }
      writeAudit(app.db, {
        unitId: DEFAULT_UNIT_ID,
        actorId: context.actor.id,
        action: used > 0 ? "activity_option.deactivate" : "activity_option.delete",
        entity: "activity_options",
        entityId: id,
        meta: { kind: row.kind, name: row.name, used, deletionRequest: context.requestId },
        ip: context.ip,
        userAgent: context.userAgent
      });
      return { mode: used > 0 ? "deactivated" : "deleted", used };
    }
  });

  /** Semua petugas yang memuat formulir butuh daftar ini; admin juga melihat jumlah pemakaian. */
  app.get("/api/activity-options", { preHandler: app.authenticate }, async () => {
    const rows = listActivityOptions(app);
    return {
      jenis: rows.filter((row) => row.kind === "jenis").map(optionDto),
      divisi: rows.filter((row) => row.kind === "divisi").map(optionDto)
    };
  });

  app.post("/api/activity-options", { preHandler: app.requireRole("admin") }, async (request, reply) => {
    const user = request.user;
    if (!user) throw notFound("Sesi tidak ditemukan");
    const input = z.object({ kind: kindSchema, name: nameSchema }).parse(request.body);
    assertUniqueName(app, input.kind, input.name);
    const now = new Date().toISOString();
    const last = app.sqlite
      .prepare("SELECT COALESCE(MAX(sort_order), 0) AS n FROM activity_options WHERE unit_id = ? AND kind = ?")
      .get(DEFAULT_UNIT_ID, input.kind) as { n: number };
    const id = `${input.kind}-${randomUUID().slice(0, 8)}`;
    app.sqlite
      .prepare(
        `INSERT INTO activity_options (id, unit_id, kind, name, sort_order, active, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 1, ?, ?)`
      )
      .run(id, DEFAULT_UNIT_ID, input.kind, input.name, last.n + 10, now, now);
    writeAudit(app.db, {
      unitId: DEFAULT_UNIT_ID,
      actorId: user.id,
      action: "activity_option.create",
      entity: "activity_options",
      entityId: id,
      meta: { kind: input.kind, name: input.name },
      ip: request.ip,
      userAgent: request.headers["user-agent"] ?? null
    });
    return reply.code(201).send({ item: optionDto({ ...(getActivityOption(app, id) as ActivityOptionRow), used: 0 }) });
  });

  app.patch("/api/activity-options/:id", { preHandler: app.requireRole("admin") }, async (request) => {
    const user = request.user;
    if (!user) throw notFound("Sesi tidak ditemukan");
    const { id } = request.params as { id: string };
    const row = getActivityOption(app, id);
    if (!row || !row.active) throw notFound("Pilihan tidak ditemukan");
    const input = z.object({ name: nameSchema }).parse(request.body);
    assertUniqueName(app, row.kind, input.name, id);
    app.sqlite.prepare("UPDATE activity_options SET name = ?, updated_at = ? WHERE id = ?").run(input.name, new Date().toISOString(), id);
    writeAudit(app.db, {
      unitId: DEFAULT_UNIT_ID,
      actorId: user.id,
      action: "activity_option.rename",
      entity: "activity_options",
      entityId: id,
      meta: { from: row.name, to: input.name },
      ip: request.ip,
      userAgent: request.headers["user-agent"] ?? null
    });
    return { item: optionDto(listActivityOptions(app).find((item) => item.id === id) as ActivityOptionRow) };
  });

  /** Simpan urutan tampil (daftar id sesuai urutan baru). */
  app.put("/api/activity-options/order", { preHandler: app.requireRole("admin") }, async (request) => {
    const input = z.object({ kind: kindSchema, ids: z.array(z.string().min(1).max(80)).max(500) }).parse(request.body);
    const update = app.sqlite.prepare("UPDATE activity_options SET sort_order = ? WHERE unit_id = ? AND kind = ? AND id = ?");
    app.sqlite.transaction(() => {
      input.ids.forEach((id, index) => update.run((index + 1) * 10, DEFAULT_UNIT_ID, input.kind, id));
    })();
    return { ok: true };
  });

  app.delete("/api/activity-options/:id", { preHandler: app.requireRole("admin") }, async (request, reply) => {
    const { id } = request.params as { id: string };
    return submitDeletion(app, request, reply, "activity_option", id);
  });
}
