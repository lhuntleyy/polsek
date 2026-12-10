import { and, desc, eq, like } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { blockReporterSchema, maskPhone, reporterQuerySchema } from "@sigap/core";
import { reporters } from "../db/schema.js";
import { writeAudit } from "../lib/audit.js";
import { DEFAULT_UNIT_ID } from "../lib/constants.js";
import { decryptPhone } from "../lib/crypto.js";
import { conflict, forbidden, notFound } from "../lib/errors.js";
import { removeFile } from "../lib/media.js";
import { canViewReporterPhone, readSettings } from "../lib/settings.js";
import { phoneJid } from "../lib/wa-status.js";
import { registerDeletionHandler, submitDeletion } from "../lib/deletion.js";

export function registerReporterRoutes(app: FastifyInstance): void {
  app.get(
    "/api/reporters",
    { preHandler: app.requireRole("admin", "pawas") },
    async (request) => {
      const query = reporterQuerySchema.parse(request.query);
      const limit = query.limit;
      const term = query.q;
      const conditions = [eq(reporters.unitId, DEFAULT_UNIT_ID)];
      if (term) conditions.push(like(reporters.name, `%${term}%`));

      const rows = app.db
        .select()
        .from(reporters)
        .where(and(...conditions))
        .orderBy(desc(reporters.createdAt))
        .limit(limit)
        .all();

      return {
        items: rows.map((row) => ({
          id: row.id,
          name: row.name,
          phoneMasked: (() => {
            try {
              return maskPhone(decryptPhone(row.phoneEnc, app.config.SIGAP_PHONE_KEY));
            } catch {
              return "••••";
            }
          })(),
          reportCount: row.reportCount,
          validCount: row.validCount,
          falseCount: row.falseCount,
          blockedAt: row.blockedAt,
          blockedReason: row.blockedReason,
          blockedUntil: row.blockedUntil,
          createdAt: row.createdAt
        }))
      };
    }
  );

  app.post(
    "/api/reporters/:id/block",
    { preHandler: app.requireRole("admin", "pawas") },
    async (request) => {
      const user = request.user;
      if (!user) throw notFound("Sesi tidak ditemukan");
      const { id } = request.params as { id: string };
      const input = blockReporterSchema.parse(request.body);
      const existing = app.db
        .select()
        .from(reporters)
        .where(and(eq(reporters.id, id), eq(reporters.unitId, DEFAULT_UNIT_ID)))
        .get();
      if (!existing) throw notFound("Pelapor tidak ditemukan");

      const now = new Date().toISOString();
      app.db
        .update(reporters)
        .set({ blockedAt: now, blockedReason: input.reason, blockedUntil: null, updatedAt: now })
        .where(eq(reporters.id, id))
        .run();
      writeAudit(app.db, {
        unitId: DEFAULT_UNIT_ID,
        actorId: user.id,
        action: "reporter.block",
        entity: "reporter",
        entityId: id,
        meta: { reason: input.reason },
        ip: request.ip,
        userAgent: request.headers["user-agent"] ?? null
      });
      return { ok: true };
    }
  );

  /** Lihat nomor lengkap pelapor dari Data → Pelapor (role diatur di Sistem; tercatat audit). */
  app.post(
    "/api/reporters/:id/reveal-phone",
    { preHandler: app.requireRole("admin", "pawas"), config: { rateLimit: { max: 30, timeWindow: "1 minute" } } },
    async (request) => {
      const user = request.user;
      if (!user) throw notFound("Sesi tidak ditemukan");
      if (!canViewReporterPhone(readSettings(app.db, app.config), user.role)) {
        throw forbidden("Role Anda tidak diizinkan melihat nomor telepon pelapor");
      }
      const { id } = request.params as { id: string };
      const reporter = app.db
        .select()
        .from(reporters)
        .where(and(eq(reporters.id, id), eq(reporters.unitId, DEFAULT_UNIT_ID)))
        .get();
      if (!reporter) throw notFound("Pelapor tidak ditemukan");
      if (reporter.phoneVerified === false) {
        throw conflict("Pelapor ini hanya dikenal lewat LID WhatsApp; nomor aslinya tidak diketahui.");
      }
      const phone = decryptPhone(reporter.phoneEnc, app.config.SIGAP_PHONE_KEY);
      writeAudit(app.db, {
        unitId: DEFAULT_UNIT_ID,
        actorId: user.id,
        action: "reporter.phone.reveal",
        entity: "reporter",
        entityId: id,
        meta: { from: "data_pelapor" },
        ip: request.ip,
        userAgent: request.headers["user-agent"] ?? null
      });
      return { phone };
    }
  );

  app.post(
    "/api/reporters/:id/unblock",
    { preHandler: app.requireRole("admin", "pawas") },
    async (request) => {
      const user = request.user;
      if (!user) throw notFound("Sesi tidak ditemukan");
      const { id } = request.params as { id: string };
      const existing = app.db
        .select()
        .from(reporters)
        .where(and(eq(reporters.id, id), eq(reporters.unitId, DEFAULT_UNIT_ID)))
        .get();
      if (!existing) throw notFound("Pelapor tidak ditemukan");

      app.db
        .update(reporters)
        .set({
          blockedAt: null,
          blockedReason: null,
          blockedUntil: null,
          // Riwayat sinyal spam sebelum dibuka blokir tidak dihitung lagi.
          spamResetAt: new Date().toISOString(),
          updatedAt: new Date().toISOString()
        })
        .where(eq(reporters.id, id))
        .run();
      writeAudit(app.db, {
        unitId: DEFAULT_UNIT_ID,
        actorId: user.id,
        action: "reporter.unblock",
        entity: "reporter",
        entityId: id,
        meta: null,
        ip: request.ip,
        userAgent: request.headers["user-agent"] ?? null
      });
      return { ok: true };
    }
  );

  /**
   * Hapus permanen pelapor (khusus admin): data pelapor beserta SEMUA tiketnya,
   * riwayat tiket, file foto/video/voice note bukti, percakapan bot, dan pesan
   * WhatsApp yang tersimpan untuk nomor itu. Tidak bisa dibatalkan. Jejak di
   * audit log tetap ada (tanpa nomor telepon) sebagai bukti penghapusan.
   */
  registerDeletionHandler(app, "reporter", {
    describe: (id) => {
      const row = app.sqlite
        .prepare("SELECT name, (SELECT COUNT(*) FROM tickets t WHERE t.reporter_id = r.id) AS tickets FROM reporters r WHERE unit_id = ? AND id = ?")
        .get(DEFAULT_UNIT_ID, id) as { name: string | null; tickets: number } | undefined;
      return row ? `Pelapor ${row.name || "tanpa nama"} (${row.tickets} aduan)` : null;
    },
    perform: async (id, context) => {
      const user = context.actor;
      const request = { ip: context.ip, headers: { "user-agent": context.userAgent ?? undefined } };
      const existing = app.db
        .select()
        .from(reporters)
        .where(and(eq(reporters.id, id), eq(reporters.unitId, DEFAULT_UNIT_ID)))
        .get();
      if (!existing) throw notFound("Pelapor tidak ditemukan");

      const jids = new Set<string>();
      if (existing.waJid) jids.add(existing.waJid);
      try {
        jids.add(phoneJid(decryptPhone(existing.phoneEnc, app.config.SIGAP_PHONE_KEY)));
      } catch {
        // Nomor tidak bisa didekripsi: cukup hapus berdasarkan waJid/reporterId.
      }
      const jidList = [...jids];
      const ticketIds = (
        app.sqlite.prepare("SELECT id FROM tickets WHERE reporter_id = ?").all(id) as Array<{
          id: string;
        }>
      ).map((row) => row.id);

      // File media dikumpulkan dulu, dihapus dari disk setelah transaksi sukses.
      const mediaFiles = app.sqlite
        .prepare(
          `SELECT original_path AS originalPath, thumb_path AS thumbPath FROM ticket_media
           WHERE reporter_id = ? OR ticket_id IN (SELECT id FROM tickets WHERE reporter_id = ?)`
        )
        .all(id, id) as Array<{ originalPath: string; thumbPath: string | null }>;

      const purge = app.sqlite.transaction(() => {
        const placeholders = jidList.map(() => "?").join(",");
        app.sqlite
          .prepare(
            `DELETE FROM ticket_media WHERE reporter_id = ?
             OR ticket_id IN (SELECT id FROM tickets WHERE reporter_id = ?)`
          )
          .run(id, id);
        // Tiket lain yang ditandai duplikat dari tiket ini dilepas tautannya.
        app.sqlite
          .prepare(
            "UPDATE tickets SET duplicate_of = NULL WHERE duplicate_of IN (SELECT id FROM tickets WHERE reporter_id = ?)"
          )
          .run(id);
        // ticket_events ikut terhapus lewat ON DELETE CASCADE.
        app.sqlite.prepare("DELETE FROM tickets WHERE reporter_id = ?").run(id);
        app.sqlite
          .prepare(
            `DELETE FROM conversations WHERE reporter_id = ?${jidList.length ? ` OR wa_jid IN (${placeholders})` : ""}`
          )
          .run(id, ...jidList);
        if (jidList.length) {
          app.sqlite.prepare(`DELETE FROM message_log WHERE wa_jid IN (${placeholders})`).run(...jidList);
          app.sqlite
            .prepare(`DELETE FROM outbound_messages WHERE target_jid IN (${placeholders})`)
            .run(...jidList);
        }
        app.sqlite.prepare("DELETE FROM reporters WHERE id = ?").run(id);
        writeAudit(app.db, {
          unitId: DEFAULT_UNIT_ID,
          actorId: user.id,
          action: "reporter.delete",
          entity: "reporter",
          entityId: id,
          meta: { name: existing.name, tickets: ticketIds.length, media: mediaFiles.length },
          ip: request.ip,
          userAgent: request.headers["user-agent"] ?? null
        });
      });
      purge.immediate();

      for (const file of mediaFiles) {
        removeFile(app.config, file.originalPath);
        removeFile(app.config, file.thumbPath);
      }
      if (ticketIds.length) {
        app.bus.broadcast("ticket.updated", { deleted: true, ids: ticketIds });
      }
      return { ok: true, tickets: ticketIds.length, media: mediaFiles.length };
    }
  });

  app.delete("/api/reporters/:id", { preHandler: app.requireRole("admin") }, async (request, reply) => {
    if (!request.user) throw notFound("Sesi tidak ditemukan");
    const { id } = request.params as { id: string };
    return submitDeletion(app, request, reply, "reporter", id);
  });
}
