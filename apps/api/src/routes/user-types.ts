import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { ROLES, sanitizeMenuHidden, type MenuId } from "@sigap/core";
import { writeAudit } from "../lib/audit.js";
import { DEFAULT_UNIT_ID } from "../lib/constants.js";
import { badRequest, notFound } from "../lib/errors.js";
import { readSettings, writeSettings } from "../lib/settings.js";
import { getUserType, listUserTypes, userTypeDto, userTypeIdFromName } from "../lib/user-types.js";
import { registerDeletionHandler, submitDeletion } from "../lib/deletion.js";

const createSchema = z.object({
  name: z.string().trim().min(2, "Nama jenis user minimal 2 karakter").max(60),
  baseRole: z.enum(ROLES),
  /** Salin pengaturan menu dari jenis user lain (opsional). */
  copyMenuFrom: z.string().trim().max(40).optional()
});

const updateSchema = z
  .object({
    name: z.string().trim().min(2, "Nama jenis user minimal 2 karakter").max(60).optional(),
    baseRole: z.enum(ROLES).optional()
  })
  .strict();

/** Sistem → Jenis user: tambah, ubah, hapus jenis user dinamis. */
export function registerUserTypeRoutes(app: FastifyInstance): void {
  app.get("/api/user-types", { preHandler: app.authenticate }, async () => ({
    items: listUserTypes(app).map(userTypeDto)
  }));

  app.post("/api/user-types", { preHandler: app.requireRole("admin") }, async (request, reply) => {
    const user = request.user;
    if (!user) throw notFound("Sesi tidak ditemukan");
    const input = createSchema.parse(request.body);
    const types = listUserTypes(app);
    if (types.some((type) => type.name.toLowerCase() === input.name.toLowerCase())) {
      throw badRequest("Nama jenis user sudah ada.");
    }
    if (types.length >= 40) throw badRequest("Maksimal 40 jenis user.");
    const id = userTypeIdFromName(app, input.name);
    const now = new Date().toISOString();
    const sortOrder = Math.max(0, ...types.map((type) => type.sort_order)) + 10;
    app.sqlite
      .prepare(
        `INSERT INTO user_types (id, unit_id, name, base_role, is_system, sort_order, created_at, updated_at)
         VALUES (?, ?, ?, ?, 0, ?, ?, ?)`
      )
      .run(id, DEFAULT_UNIT_ID, input.name, input.baseRole, sortOrder, now, now);
    // Jenis baru mewarisi visibilitas menu dari jenis acuan (default: jenis bawaan role dasarnya).
    const settings = readSettings(app.db, app.config);
    const source = input.copyMenuFrom && getUserType(app, input.copyMenuFrom) ? input.copyMenuFrom : input.baseRole;
    const inherited = settings.menuHidden[source];
    if (inherited?.length) {
      writeSettings(app.db, { menu_hidden: sanitizeMenuHidden({ ...settings.menuHidden, [id]: inherited }) as Record<string, MenuId[]> }, user.id);
    }
    writeAudit(app.db, {
      unitId: DEFAULT_UNIT_ID,
      actorId: user.id,
      action: "user_type.create",
      entity: "user_type",
      entityId: id,
      meta: { name: input.name, baseRole: input.baseRole },
      ip: request.ip,
      userAgent: request.headers["user-agent"] ?? null
    });
    const created = getUserType(app, id);
    return reply.code(201).send({ item: created ? userTypeDto(created) : null });
  });

  app.patch("/api/user-types/:id", { preHandler: app.requireRole("admin") }, async (request) => {
    const user = request.user;
    if (!user) throw notFound("Sesi tidak ditemukan");
    const { id } = request.params as { id: string };
    const type = getUserType(app, id);
    if (!type) throw notFound("Jenis user tidak ditemukan");
    const input = updateSchema.parse(request.body);
    if (input.baseRole && type.id === "admin" && input.baseRole !== "admin") {
      throw badRequest("Hak akses dasar jenis Admin tidak bisa diubah.");
    }
    if (input.name && listUserTypes(app).some((row) => row.id !== id && row.name.toLowerCase() === input.name?.toLowerCase())) {
      throw badRequest("Nama jenis user sudah ada.");
    }
    if (input.baseRole && type.base_role === "admin" && input.baseRole !== "admin") {
      // Jangan sampai tidak ada admin aktif tersisa.
      const remaining = app.sqlite
        .prepare(
          `SELECT COUNT(*) AS n FROM officers WHERE unit_id = ? AND role = 'admin' AND active = 1
             AND COALESCE(user_type_id, role) <> ?`
        )
        .get(DEFAULT_UNIT_ID, id) as { n: number };
      if (remaining.n === 0) throw badRequest("Tidak bisa: tidak akan ada admin aktif tersisa.");
    }
    const now = new Date().toISOString();
    const changedRole = input.baseRole && input.baseRole !== type.base_role;
    app.sqlite.transaction(() => {
      app.sqlite
        .prepare("UPDATE user_types SET name = ?, base_role = ?, updated_at = ? WHERE id = ?")
        .run(input.name ?? type.name, input.baseRole ?? type.base_role, now, id);
      if (changedRole) {
        // Hak akses petugas mengikuti hak akses dasar jenis user-nya.
        const affected = app.sqlite
          .prepare("SELECT id FROM officers WHERE COALESCE(user_type_id, role) = ?")
          .all(id) as Array<{ id: string }>;
        app.sqlite
          .prepare("UPDATE officers SET role = ?, updated_at = ? WHERE COALESCE(user_type_id, role) = ?")
          .run(input.baseRole, now, id);
        // Scope role di-cache di sesi SSE: paksa login ulang agar hak akses baru berlaku.
        const revoke = app.sqlite.prepare("UPDATE sessions SET revoked_at = ? WHERE officer_id = ? AND revoked_at IS NULL");
        for (const officer of affected) {
          revoke.run(now, officer.id);
          app.bus.disconnectOfficer(officer.id);
        }
      }
    })();
    writeAudit(app.db, {
      unitId: DEFAULT_UNIT_ID,
      actorId: user.id,
      action: "user_type.update",
      entity: "user_type",
      entityId: id,
      meta: { ...input },
      ip: request.ip,
      userAgent: request.headers["user-agent"] ?? null
    });
    const updated = listUserTypes(app).find((row) => row.id === id);
    return { item: updated ? userTypeDto(updated) : null };
  });

  registerDeletionHandler(app, "user_type", {
    describe: (id) => {
      const type = listUserTypes(app).find((row) => row.id === id);
      return type ? `Jenis user ${type.name}` : null;
    },
    perform: async (id, context) => {
      const user = context.actor;
      const request = { ip: context.ip, headers: { "user-agent": context.userAgent ?? undefined } };
      const type = listUserTypes(app).find((row) => row.id === id);
      if (!type) throw notFound("Jenis user tidak ditemukan");
      if (id === "admin") throw badRequest("Jenis Admin tidak bisa dihapus.");
      const used = app.sqlite
        .prepare("SELECT COUNT(*) AS n FROM officers WHERE unit_id = ? AND COALESCE(user_type_id, role) = ?")
        .get(DEFAULT_UNIT_ID, id) as { n: number };
      if (used.n > 0) {
        throw badRequest(`Masih dipakai ${used.n} petugas. Pindahkan petugas ke jenis user lain dulu.`);
      }
      app.sqlite.prepare("DELETE FROM user_types WHERE id = ?").run(id);
      const settings = readSettings(app.db, app.config);
      if (settings.menuHidden[id]) {
        const next = { ...settings.menuHidden };
        delete next[id];
        writeSettings(app.db, { menu_hidden: sanitizeMenuHidden(next) as Record<string, MenuId[]> }, user.id);
      }
      writeAudit(app.db, {
        unitId: DEFAULT_UNIT_ID,
        actorId: user.id,
        action: "user_type.delete",
        entity: "user_type",
        entityId: id,
        meta: { name: type.name },
        ip: request.ip,
        userAgent: request.headers["user-agent"] ?? null
      });
      return { ok: true };
    }
  });

  app.delete("/api/user-types/:id", { preHandler: app.requireRole("admin") }, async (request, reply) => {
    if (!request.user) throw notFound("Sesi tidak ditemukan");
    const { id } = request.params as { id: string };
    return submitDeletion(app, request, reply, "user_type", id);
  });
}
