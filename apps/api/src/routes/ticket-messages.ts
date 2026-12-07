import type { FastifyInstance } from "fastify";
import { eq } from "drizzle-orm";
import { z } from "zod";
import type { AuthUser } from "../lib/auth-types.js";
import { writeAudit } from "../lib/audit.js";
import { DEFAULT_UNIT_ID } from "../lib/constants.js";
import { badRequest, forbidden, notFound } from "../lib/errors.js";
import { enqueueOutbox } from "../lib/outbox.js";
import { readSettings } from "../lib/settings.js";
import { resolveReporterJid } from "../lib/wa-status.js";
import {
  readReplyTemplates,
  recordTicketMessage,
  replyTemplatesSchema,
  unreadCounts,
  writeReplyTemplates,
  type TicketMessageRow
} from "../lib/ticket-messages.js";
import { reporters, tickets } from "../db/schema.js";

/** Peran operator yang boleh membalas pelapor lewat sistem. */
const REPLY_ROLES = ["admin", "pawas", "piket", "kapolsek"] as const;

const sendSchema = z.object({
  body: z.string().trim().min(1, "Pesan tidak boleh kosong").max(2000, "Pesan maksimal 2000 karakter"),
  templateId: z.string().trim().max(40).optional()
});

function getTicket(app: FastifyInstance, user: AuthUser, id: string) {
  const ticket = app.db.select().from(tickets).where(eq(tickets.id, id)).get();
  if (!ticket || ticket.unitId !== DEFAULT_UNIT_ID) throw notFound("Tiket tidak ditemukan");
  if (user.role === "bhabin" && ticket.regionId !== user.regionId) {
    throw forbidden("Tiket ini berada di luar wilayah Anda");
  }
  return ticket;
}

export function registerTicketMessageRoutes(app: FastifyInstance): void {
  app.get("/api/tickets/:id/messages", { preHandler: app.authenticate }, async (request) => {
    const user = request.user;
    if (!user) throw notFound("Sesi tidak ditemukan");
    const { id } = request.params as { id: string };
    const ticket = getTicket(app, user, id);
    const rows = app.sqlite
      .prepare(
        `SELECT m.*, o.name AS officer_name, ob.status AS delivery_status, ob.last_error AS delivery_error
         FROM ticket_messages m
         LEFT JOIN officers o ON o.id = m.officer_id
         LEFT JOIN outbound_messages ob ON ob.id = m.outbox_id
         WHERE m.ticket_id = ? ORDER BY m.created_at ASC`
      )
      .all(id) as Array<TicketMessageRow & { officer_name: string | null; delivery_status: string | null; delivery_error: string | null }>;
    const reporter = app.db
      .select({ waJid: reporters.waJid, phoneEnc: reporters.phoneEnc })
      .from(reporters)
      .where(eq(reporters.id, ticket.reporterId))
      .get();
    const reachable = Boolean(reporter && resolveReporterJid(reporter, app.config.SIGAP_PHONE_KEY));
    const canReply = (REPLY_ROLES as readonly string[]).includes(user.role);
    return {
      items: rows.map((row) => ({
        id: row.id,
        direction: row.direction,
        kind: row.kind,
        body: row.body,
        mediaCount: row.media_count,
        officerName: row.officer_name,
        delivery: row.direction === "out" ? (row.delivery_status ?? (row.kind === "auto" ? "sent" : null)) : null,
        deliveryError: row.delivery_error,
        readAt: row.read_at,
        createdAt: row.created_at
      })),
      canReply: canReply && ticket.source === "wa" && !ticket.isDemo && reachable,
      replyBlockedReason: !canReply
        ? "Role Anda tidak dapat membalas pelapor."
        : ticket.source !== "wa"
          ? "Tiket ini tidak berasal dari WhatsApp."
          : ticket.isDemo
            ? "Tiket demo tidak bisa dibalas."
            : !reachable
              ? "Nomor WhatsApp pelapor tidak tersedia."
              : null,
      operatorMode: readSettings(app.db, app.config).operatorMode
    };
  });

  app.post("/api/tickets/:id/messages", { preHandler: app.requireRole(...REPLY_ROLES) }, async (request, reply) => {
    const user = request.user;
    if (!user) throw notFound("Sesi tidak ditemukan");
    const { id } = request.params as { id: string };
    const ticket = getTicket(app, user, id);
    const input = sendSchema.parse(request.body);
    if (ticket.source !== "wa") throw badRequest("Tiket ini tidak berasal dari WhatsApp.");
    if (ticket.isDemo) throw badRequest("Tiket demo tidak bisa dibalas ke WhatsApp.");
    const reporter = app.db
      .select({ waJid: reporters.waJid, phoneEnc: reporters.phoneEnc })
      .from(reporters)
      .where(eq(reporters.id, ticket.reporterId))
      .get();
    const targetJid = reporter ? resolveReporterJid(reporter, app.config.SIGAP_PHONE_KEY) : null;
    if (!targetJid) throw badRequest("Nomor WhatsApp pelapor tidak tersedia.");

    const messageId = app.sqlite.transaction(() => {
      const outboxId = enqueueOutbox(app.db, { targetJid, kind: "text", payload: { text: input.body } });
      const created = recordTicketMessage(app, {
        ticketId: ticket.id,
        direction: "out",
        kind: "text",
        body: input.body,
        officerId: user.id,
        outboxId
      });
      // Balasan operator menjaga aduan tetap "aktif" agar balasan pelapor menyambung ke tiket ini.
      app.db.update(tickets).set({ updatedAt: new Date().toISOString() }).where(eq(tickets.id, ticket.id)).run();
      // Operator yang membalas otomatis dianggap sudah membaca pesan sebelumnya.
      app.sqlite
        .prepare("UPDATE ticket_messages SET read_at = ? WHERE ticket_id = ? AND direction = 'in' AND read_at IS NULL")
        .run(new Date().toISOString(), ticket.id);
      return created;
    })();

    writeAudit(app.db, {
      unitId: DEFAULT_UNIT_ID,
      actorId: user.id,
      action: "ticket.message.send",
      entity: "ticket",
      entityId: ticket.id,
      meta: { templateId: input.templateId ?? null, length: input.body.length },
      ip: request.ip,
      userAgent: request.headers["user-agent"] ?? null
    });
    app.bus.broadcast("ticket.message", { ticketId: ticket.id, ticketNo: ticket.ticketNo, direction: "out" });
    return reply.code(201).send({ id: messageId });
  });

  app.post("/api/tickets/:id/messages/read", { preHandler: app.authenticate }, async (request) => {
    const user = request.user;
    if (!user) throw notFound("Sesi tidak ditemukan");
    const { id } = request.params as { id: string };
    getTicket(app, user, id);
    const result = app.sqlite
      .prepare("UPDATE ticket_messages SET read_at = ? WHERE ticket_id = ? AND direction = 'in' AND read_at IS NULL")
      .run(new Date().toISOString(), id);
    if (result.changes > 0) app.bus.broadcast("ticket.message", { ticketId: id, direction: "read" });
    return { ok: true, marked: result.changes };
  });

  app.get("/api/ticket-messages/unread", { preHandler: app.authenticate }, async () => ({ counts: unreadCounts(app) }));

  // ---------------------------------------------------------------- template balasan

  app.get("/api/reply-templates", { preHandler: app.authenticate }, async () => ({ items: readReplyTemplates(app) }));

  app.put("/api/reply-templates", { preHandler: app.requireRole("admin", "pawas") }, async (request) => {
    const user = request.user;
    if (!user) throw notFound("Sesi tidak ditemukan");
    const items = replyTemplatesSchema.parse((request.body as { items?: unknown } | null)?.items);
    const ids = new Set<string>();
    for (const item of items) {
      if (ids.has(item.id)) throw badRequest("ID template ganda.");
      ids.add(item.id);
    }
    writeReplyTemplates(app, items, user.id);
    writeAudit(app.db, {
      unitId: DEFAULT_UNIT_ID,
      actorId: user.id,
      action: "reply_templates.update",
      entity: "settings",
      entityId: "reply_templates",
      meta: { count: items.length },
      ip: request.ip,
      userAgent: request.headers["user-agent"] ?? null
    });
    return { items: readReplyTemplates(app) };
  });
}
