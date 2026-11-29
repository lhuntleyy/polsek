import { randomUUID } from "node:crypto";
import { and, desc, eq, inArray, isNull, lte, sql } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { stripWhatsAppDevice, type TicketStatus } from "@sigap/core";
import { conversations, officers, reporters, ticketConfirmations, ticketEvents, tickets } from "../db/schema.js";
import { writeAudit } from "./audit.js";
import { DEFAULT_UNIT_ID } from "./constants.js";
import { enqueueOutbox, type OutboxDraft } from "./outbox.js";
import { sendPushToRoles } from "./push.js";
import { groupsForTicket } from "./group-routing.js";
import { resolveReporterJid } from "./wa-status.js";

/**
 * Konfirmasi "apakah aduan ini sudah tertangani?".
 *
 * - Otomatis: 12 jam setelah anggota OTW, HANYA ke pelapor.
 * - Manual (tombol eskalasi di dashboard): ke pelapor DAN anggota yang menanggapi.
 * - Jawaban pelapor IYA → tiket selesai; TIDAK → piket & grup diberi tahu;
 *   tidak dibalas dalam CONFIRM_REPLY_WINDOW_MS → tiket dianggap selesai.
 * - Jawaban anggota dicatat (TIDAK → piket diberi tahu); yang menutup tiket
 *   tetap jawaban pelapor atau batas waktu.
 */

export const CONFIRM_AFTER_OTW_MS = 12 * 3_600_000;
export const CONFIRM_REPLY_WINDOW_MS = 24 * 3_600_000;

/** Status yang boleh dikirimi konfirmasi lewat tombol. */
export const CONFIRMABLE_STATUSES: TicketStatus[] = ["diterima", "otw", "ditkp", "ditunda"];
const ACTIVE: TicketStatus[] = ["baru", "diterima", "otw", "ditkp", "ditunda"];

/* ------------------------------------------------------------------ parser */

const YES_WORDS = new Set([
  "y", "ya", "iya", "iy", "iyah", "iye", "iyo", "yo", "yes", "yup", "yups", "yoi", "ok", "oke", "okey",
  "okay", "okee", "sip", "siap", "sudah", "sdh", "udah", "udh", "uda", "suda", "dah", "sudh", "beres",
  "done", "tertangani", "selesai", "slesai", "benar", "betul", "bener", "mantap", "aman", "makasih",
  "terimakasih", "trimakasih", "makasi", "trims", "thx", "thanks", "tq", "alhamdulillah", "1"
]);

const NO_WORDS = new Set([
  "t", "tdk", "tidak", "tida", "tak", "ga", "gak", "gk", "g", "ngga", "nga", "nggak", "ngak", "ngk",
  "enggak", "engga", "enga", "egak", "ndak", "nda", "kagak", "kaga", "no", "nope", "belum", "blm", "blom",
  "belom", "lom", "durung", "2"
]);

/** Huruf berulang dirapatkan: "iyaaa" → "iya", "tdkkk" → "tdk", "siiip" → "sip". */
function squeeze(word: string): string {
  return word.replace(/(.)\1+/g, "$1");
}

/**
 * Baca jawaban IYA/TIDAK dari chat warga, termasuk singkatan & gaya "alay":
 * "y", "iy", "iyaaa", "udh", "ok", 👍 → IYA; "t", "tdk", "gk", "ngga", "blm", 👎 → TIDAK.
 * Bila ada kata TIDAK sama sekali, hasilnya TIDAK (lebih aman daripada salah menutup).
 * Pesan panjang (> 8 kata) atau tanpa kata kunci → null (bukan jawaban).
 */
export function parseYesNo(raw: string): "yes" | "no" | null {
  const text = raw
    .toLowerCase()
    .replace(/👍|✅|👌|🙏|✔️?/g, " ya ")
    .replace(/👎|❌|✖️?/g, " tidak ")
    .normalize("NFKD")
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!text) return null;
  const tokens = text.split(" ");
  if (tokens.length > 8) return null;
  let yes = /\bterima kasih\b|\bmakasih\b/.test(text);
  let no = /\bbelum (ada|datang|ditangani|selesai|tertangani)\b/.test(text);
  for (const token of tokens) {
    const candidates = [token, squeeze(token)];
    if (candidates.some((word) => NO_WORDS.has(word))) no = true;
    else if (candidates.some((word) => YES_WORDS.has(word))) yes = true;
  }
  if (no) return "no";
  if (yes) return "yes";
  return null;
}

/** Kata perintah bot yang tidak boleh dianggap jawaban konfirmasi. */
const COMMAND_PATTERN =
  /^(lapor|laporan|darurat|status|bantu|help|batal|menu|halo|hai|hallo|assalamualaikum|p|ping|info)\b/i;

/* ------------------------------------------------------------------ helpers */

function text(targetJid: string, body: string): OutboxDraft {
  return { targetJid, kind: "text", payload: { text: body } };
}

function event(app: FastifyInstance, ticket: typeof tickets.$inferSelect, note: string, to?: TicketStatus) {
  app.db
    .insert(ticketEvents)
    .values({
      id: randomUUID(),
      ticketId: ticket.id,
      actorType: "system",
      actorId: null,
      fromStatus: ticket.status,
      toStatus: to ?? ticket.status,
      note,
      createdAt: new Date().toISOString()
    })
    .run();
}

/** Grup yang menangani jenis aduan ini (setelah aduan diteruskan). */
function groupJids(app: FastifyInstance, ticket: typeof tickets.$inferSelect): string[] {
  return ticket.ackAt && !ticket.isDemo ? groupsForTicket(app, ticket) : [];
}

function broadcast(app: FastifyInstance, ticket: typeof tickets.$inferSelect, status: string) {
  app.bus.broadcast("ticket.updated", {
    id: ticket.id,
    ticketNo: ticket.ticketNo,
    status,
    priority: ticket.priority,
    title: ticket.title,
    regionId: ticket.regionId
  });
}

function reporterMessage(ticketNo: string): string {
  return [
    `Aduan #${ticketNo}: apakah aduan ini sudah tertangani?`,
    "Jika iya, balas *IYA*.",
    "Jika tidak, balas *TIDAK*.",
    "Jika tidak direspon dalam 24 jam, aduan Anda akan dianggap selesai."
  ].join("\n");
}

function responderMessage(ticket: typeof tickets.$inferSelect): string {
  return [
    `Konfirmasi petugas — aduan #${ticket.ticketNo}`,
    ticket.title,
    "Apakah aduan ini sudah tertangani?",
    "Balas *IYA* jika sudah, atau *TIDAK* jika belum."
  ].join("\n");
}

/** Tutup tiket sebagai selesai oleh sistem (konfirmasi pelapor / batas waktu). */
function closeBySystem(
  app: FastifyInstance,
  ticket: typeof tickets.$inferSelect,
  note: string,
  drafts: OutboxDraft[]
): void {
  const now = new Date().toISOString();
  app.db
    .update(tickets)
    .set({ status: "selesai", closedAt: now, closeNote: note, updatedAt: now })
    .where(eq(tickets.id, ticket.id))
    .run();
  app.db
    .update(reporters)
    .set({ validCount: sql`${reporters.validCount} + 1`, updatedAt: now })
    .where(eq(reporters.id, ticket.reporterId))
    .run();
  event(app, ticket, note, "selesai");
  // Konfirmasi lain untuk tiket ini (mis. ke anggota) tidak perlu dijawab lagi.
  app.db
    .update(ticketConfirmations)
    .set({ status: "cancelled" })
    .where(and(eq(ticketConfirmations.ticketId, ticket.id), eq(ticketConfirmations.status, "pending")))
    .run();
  for (const group of groupJids(app, ticket)) drafts.push(text(group, `✅ ${ticket.ticketNo} — ${note}.`));
}

/* ------------------------------------------------------------------ send */

interface RequestOptions {
  /** true = tombol eskalasi: ke pelapor + anggota penanggap. false = otomatis: pelapor saja. */
  includeResponder: boolean;
  source: "auto" | "manual";
  actorId?: string | null;
}

/** Kirim pertanyaan konfirmasi. Mengembalikan siapa saja yang dikirimi. */
export function requestConfirmation(
  app: FastifyInstance,
  ticket: typeof tickets.$inferSelect,
  options: RequestOptions
): { reporter: boolean; responder: string | null } {
  const now = new Date();
  const nowIso = now.toISOString();
  const expiresAt = new Date(now.getTime() + CONFIRM_REPLY_WINDOW_MS).toISOString();

  // Pertanyaan baru menggantikan yang lama dan belum dijawab.
  app.db
    .update(ticketConfirmations)
    .set({ status: "cancelled" })
    .where(and(eq(ticketConfirmations.ticketId, ticket.id), eq(ticketConfirmations.status, "pending")))
    .run();

  const reporter = app.db.select().from(reporters).where(eq(reporters.id, ticket.reporterId)).get();
  const reporterJid = reporter ? resolveReporterJid(reporter, app.config.SIGAP_PHONE_KEY) : null;
  app.db
    .insert(ticketConfirmations)
    .values({
      id: randomUUID(),
      ticketId: ticket.id,
      targetJid: reporterJid ? stripWhatsAppDevice(reporterJid) : null,
      targetRole: "reporter",
      officerId: null,
      source: options.source,
      status: reporterJid ? "pending" : "skipped",
      sentAt: nowIso,
      expiresAt,
      answeredAt: null,
      answerText: null,
      createdBy: options.actorId ?? null
    })
    .run();
  if (reporterJid) enqueueOutbox(app.db, text(reporterJid, reporterMessage(ticket.ticketNo)));

  let responderName: string | null = null;
  if (options.includeResponder && ticket.assignedTo) {
    const officer = app.db.select().from(officers).where(eq(officers.id, ticket.assignedTo)).get();
    if (officer?.waJid && officer.active) {
      responderName = officer.name;
      app.db
        .insert(ticketConfirmations)
        .values({
          id: randomUUID(),
          ticketId: ticket.id,
          targetJid: stripWhatsAppDevice(officer.waJid),
          targetRole: "responder",
          officerId: officer.id,
          source: options.source,
          status: "pending",
          sentAt: nowIso,
          expiresAt,
          answeredAt: null,
          answerText: null,
          createdBy: options.actorId ?? null
        })
        .run();
      enqueueOutbox(app.db, text(officer.waJid, responderMessage(ticket)));
    }
  }

  const who = [reporterJid ? "pelapor" : null, responderName ? `petugas ${responderName}` : null]
    .filter(Boolean)
    .join(" & ");
  event(
    app,
    ticket,
    reporterJid || responderName
      ? `Konfirmasi "sudah tertangani?" dikirim ke ${who} (${options.source === "auto" ? "otomatis 12 jam setelah OTW" : "eskalasi manual"})`
      : "Konfirmasi tidak terkirim: nomor pelapor tidak tersedia"
  );
  writeAudit(app.db, {
    unitId: DEFAULT_UNIT_ID,
    actorId: options.actorId ?? null,
    action: "ticket.confirmation_request",
    entity: "ticket",
    entityId: ticket.id,
    meta: { source: options.source, reporter: Boolean(reporterJid), responder: responderName },
    ip: null,
    userAgent: null
  });
  return { reporter: Boolean(reporterJid), responder: responderName };
}

/* ------------------------------------------------------------------ reply */

/**
 * Tangani balasan IYA/TIDAK di chat pribadi. Mengembalikan null bila pesan
 * bukan jawaban konfirmasi (diteruskan ke alur percakapan biasa).
 */
export function handleConfirmationReply(
  app: FastifyInstance,
  input: { chatJid: string; senderJid?: string; text?: string; isGroup?: boolean }
): { replies: OutboxDraft[]; afterCommit?: () => void; reason?: string } | null {
  if (input.isGroup || !input.text?.trim()) return null;
  const jids = [...new Set([input.chatJid, input.senderJid].filter(Boolean).map((jid) => stripWhatsAppDevice(jid!)))];
  const pending = app.db
    .select()
    .from(ticketConfirmations)
    .where(and(eq(ticketConfirmations.status, "pending"), inArray(ticketConfirmations.targetJid, jids)))
    .orderBy(desc(ticketConfirmations.sentAt))
    .get();
  if (!pending) return null;

  // Warga yang sedang mengisi laporan lain (menu angka, nama, lokasi) tidak dipotong.
  const conversation = app.db
    .select({ state: conversations.state })
    .from(conversations)
    .where(eq(conversations.waJid, input.chatJid))
    .get();
  if (conversation && !["IDLE", "DONE"].includes(conversation.state)) return null;

  const ticket = app.db.select().from(tickets).where(eq(tickets.id, pending.ticketId)).get();
  if (!ticket) return null;
  const answer = parseYesNo(input.text);
  const replies: OutboxDraft[] = [];
  const target = input.chatJid;

  if (!answer) {
    // Perintah bot (LAPOR, DARURAT, STATUS, ...) dan pesan yang lebih dari
    // sekadar jawaban singkat diteruskan ke alur biasa; hanya jawaban pendek
    // yang tidak jelas ("hmm", "?") yang diminta ulang.
    const trimmed = input.text.trim();
    if (COMMAND_PATTERN.test(trimmed) || trimmed.split(/\s+/).length > 3) return null;
    replies.push(
      text(
        target,
        `Mohon balas *IYA* bila aduan #${ticket.ticketNo} sudah tertangani, atau *TIDAK* bila belum.`
      )
    );
    return { replies, reason: "confirmation_unclear" };
  }

  const now = new Date().toISOString();
  app.db
    .update(ticketConfirmations)
    .set({ status: answer, answeredAt: now, answerText: input.text.slice(0, 200) })
    .where(eq(ticketConfirmations.id, pending.id))
    .run();
  const active = ACTIVE.includes(ticket.status as TicketStatus);
  const groups = groupJids(app, ticket);

  if (pending.targetRole === "responder") {
    const officer = pending.officerId
      ? app.db.select({ name: officers.name }).from(officers).where(eq(officers.id, pending.officerId)).get()
      : null;
    const name = officer?.name ?? "Petugas";
    event(app, ticket, `${name} menjawab konfirmasi: ${answer === "yes" ? "SUDAH" : "BELUM"} tertangani`);
    replies.push(text(target, `Terima kasih, jawaban Anda untuk aduan #${ticket.ticketNo} sudah dicatat.`));
    if (answer === "no") {
      for (const group of groups) {
        replies.push(text(group, `⚠️ ${ticket.ticketNo} — ${name} menyatakan aduan BELUM tertangani.`));
      }
      void sendPushToRoles(app, ["piket", "pawas"], {
        title: "SIGAP — aduan belum tertangani",
        body: `${ticket.ticketNo} · ${name}`,
        url: `/?ticket=${ticket.id}`,
        tag: `confirm-${ticket.id}`
      });
    }
    return { replies, reason: `confirmation_responder_${answer}` };
  }

  if (answer === "yes") {
    if (active) {
      closeBySystem(app, ticket, "Pelapor mengonfirmasi aduan sudah tertangani", replies);
    }
    replies.push(text(target, `Terima kasih atas konfirmasinya. Aduan #${ticket.ticketNo} kami tutup sebagai selesai.`));
    writeAudit(app.db, {
      unitId: DEFAULT_UNIT_ID,
      actorId: null,
      action: "ticket.confirmation_yes",
      entity: "ticket",
      entityId: ticket.id,
      meta: { answer: input.text.slice(0, 60) },
      ip: null,
      userAgent: null
    });
    return { replies, afterCommit: () => broadcast(app, ticket, active ? "selesai" : ticket.status), reason: "confirmation_yes" };
  }

  // TIDAK: tiket tetap aktif, piket & grup diminta menindaklanjuti.
  event(app, ticket, "Pelapor menyatakan aduan BELUM tertangani — mohon tindak lanjut");
  for (const group of groups) {
    replies.push(
      text(group, `⚠️ ${ticket.ticketNo} — pelapor menyatakan aduan BELUM tertangani. Mohon segera ditindaklanjuti.`)
    );
  }
  replies.push(
    text(
      target,
      active
        ? `Terima kasih. Aduan #${ticket.ticketNo} kami teruskan kembali ke petugas untuk ditindaklanjuti.`
        : `Terima kasih. Aduan #${ticket.ticketNo} sudah ditutup; kami teruskan ke piket untuk dicek ulang.`
    )
  );
  writeAudit(app.db, {
    unitId: DEFAULT_UNIT_ID,
    actorId: null,
    action: "ticket.confirmation_no",
    entity: "ticket",
    entityId: ticket.id,
    meta: { answer: input.text.slice(0, 60) },
    ip: null,
    userAgent: null
  });
  return {
    replies,
    afterCommit: () => {
      broadcast(app, ticket, ticket.status);
      void sendPushToRoles(app, ["piket", "pawas"], {
        title: "SIGAP — aduan belum tertangani",
        body: `${ticket.ticketNo} · ${ticket.title}`,
        url: `/?ticket=${ticket.id}`,
        tag: `confirm-${ticket.id}`
      });
    },
    reason: "confirmation_no"
  };
}

/* ------------------------------------------------------------------ scheduler */

/**
 * Dijalankan tiap menit: kirim konfirmasi otomatis ke pelapor 12 jam setelah
 * OTW, dan tutup aduan yang konfirmasinya tidak dijawab sampai batas waktu.
 */
export function runConfirmations(app: FastifyInstance, now = new Date()): { sent: number; closed: number } {
  const result = { sent: 0, closed: 0 };
  const dueBefore = new Date(now.getTime() - CONFIRM_AFTER_OTW_MS).toISOString();
  const due = app.db
    .select()
    .from(tickets)
    .where(
      and(
        eq(tickets.unitId, DEFAULT_UNIT_ID),
        inArray(tickets.status, ["otw", "ditkp"]),
        lte(tickets.otwAt, dueBefore),
        eq(tickets.isDemo, false),
        isNull(tickets.duplicateOf)
      )
    )
    .all();
  for (const ticket of due) {
    const already = app.db
      .select({ id: ticketConfirmations.id })
      .from(ticketConfirmations)
      .where(and(eq(ticketConfirmations.ticketId, ticket.id), eq(ticketConfirmations.targetRole, "reporter")))
      .get();
    if (already) continue;
    app.sqlite.transaction(() => requestConfirmation(app, ticket, { includeResponder: false, source: "auto" }))();
    result.sent += 1;
  }

  const expired = app.db
    .select()
    .from(ticketConfirmations)
    .where(and(eq(ticketConfirmations.status, "pending"), lte(ticketConfirmations.expiresAt, now.toISOString())))
    .all();
  for (const confirmation of expired) {
    const drafts: OutboxDraft[] = [];
    let closedTicket: typeof tickets.$inferSelect | null = null;
    app.sqlite.transaction(() => {
      app.db
        .update(ticketConfirmations)
        .set({ status: "expired" })
        .where(eq(ticketConfirmations.id, confirmation.id))
        .run();
      if (confirmation.targetRole !== "reporter") return;
      const ticket = app.db.select().from(tickets).where(eq(tickets.id, confirmation.ticketId)).get();
      if (!ticket || !ACTIVE.includes(ticket.status as TicketStatus) || ticket.status === "baru") return;
      closeBySystem(app, ticket, "Dianggap selesai: pelapor tidak merespons konfirmasi dalam 24 jam", drafts);
      if (confirmation.targetJid) {
        drafts.push(
          text(confirmation.targetJid, `Aduan #${ticket.ticketNo} kami anggap selesai karena tidak ada balasan. Terima kasih.`)
        );
      }
      for (const draft of drafts) enqueueOutbox(app.db, draft);
      closedTicket = ticket;
    })();
    if (closedTicket) {
      broadcast(app, closedTicket, "selesai");
      result.closed += 1;
    }
  }
  return result;
}
