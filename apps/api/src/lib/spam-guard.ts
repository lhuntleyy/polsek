import { createHash, randomUUID } from "node:crypto";
import { and, eq, gte } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { reporters, spamSignals, tickets } from "../db/schema.js";
import { writeAudit } from "./audit.js";
import { DEFAULT_UNIT_ID } from "./constants.js";
import { sendPushToRoles } from "./push.js";
import { readSettings } from "./settings.js";

/**
 * Detektor spam laporan DARURAT.
 *
 * Setiap pelapor diberi skor dari beberapa sinyal. Bila skor ≥ SPAM_THRESHOLD
 * dan fitur aktif (Sistem → emergency_spam_guard), nomor diblokir otomatis.
 *
 * Prinsip keamanan (laporan darurat asli tidak boleh hilang):
 * - Satu laporan darurat pertama TIDAK PERNAH cukup untuk memblokir.
 * - Sinyal terkuat adalah keputusan manusia: tiket darurat yang ditolak piket
 *   dengan alasan "palsu".
 * - Pelapor tepercaya (≥ TRUSTED_VALID_REPORTS laporan selesai) dikecualikan.
 * - Blokir otomatis kedaluwarsa (default 7 hari) dan bisa dibuka admin; setelah
 *   dibuka, riwayat sinyal lama tidak dihitung lagi (spamResetAt).
 * - Nomor yang diblokir selalu diarahkan ke 110 untuk darurat nyawa.
 */

export const SPAM_THRESHOLD = 6;
export const TRUSTED_VALID_REPORTS = 2;

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

export type SpamSignalKind = "emergency_start" | "emergency_junk";

export const AUTO_BLOCK_NOTICE = [
  "Nomor ini terdeteksi mengirim laporan darurat yang tidak wajar berulang kali, sehingga diblokir sementara dari layanan laporan WhatsApp.",
  "Jika ini keliru, silakan hubungi SPKT Polsek untuk klarifikasi.",
  "Untuk darurat nyawa, segera telepon 110."
].join("\n");

/** Normalisasi teks untuk mendeteksi pesan darurat yang sama dikirim berulang. */
export function textFingerprint(text: string): string | null {
  const normalized = text
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
  if (normalized.length < 4) return null;
  return createHash("sha256").update(normalized).digest("hex").slice(0, 16);
}

export function recordSpamSignal(
  app: FastifyInstance,
  reporterId: string,
  kind: SpamSignalKind,
  detail: string | null = null
): void {
  app.db
    .insert(spamSignals)
    .values({ id: randomUUID(), reporterId, kind, detail, createdAt: new Date().toISOString() })
    .run();
}

/** Blokir masih berlaku? Blokir otomatis yang sudah lewat masa berlakunya dibuka. */
export function isReporterBlocked(
  app: FastifyInstance,
  reporter: typeof reporters.$inferSelect,
  now = new Date()
): boolean {
  if (!reporter.blockedAt) return false;
  if (!reporter.blockedUntil || new Date(reporter.blockedUntil).getTime() > now.getTime()) return true;
  const iso = now.toISOString();
  app.db
    .update(reporters)
    .set({ blockedAt: null, blockedReason: null, blockedUntil: null, spamResetAt: iso, updatedAt: iso })
    .where(eq(reporters.id, reporter.id))
    .run();
  writeAudit(app.db, {
    unitId: DEFAULT_UNIT_ID,
    actorId: null,
    action: "reporter.auto_unblock",
    entity: "reporter",
    entityId: reporter.id,
    meta: { expiredAt: reporter.blockedUntil },
    ip: null,
    userAgent: null
  });
  return false;
}

export interface SpamVerdict {
  score: number;
  reasons: string[];
}

/** Hitung skor spam darurat seorang pelapor (tanpa efek samping). */
export function scoreEmergencySpam(
  app: FastifyInstance,
  reporter: typeof reporters.$inferSelect,
  now = new Date()
): SpamVerdict {
  const resetMs = reporter.spamResetAt ? new Date(reporter.spamResetAt).getTime() : 0;
  const since = (windowMs: number) => new Date(Math.max(now.getTime() - windowMs, resetMs)).toISOString();
  const reasons: string[] = [];
  let score = 0;

  // 1. Tiket darurat yang ditolak piket sebagai PALSU (30 hari) — keputusan manusia.
  const falseP1 = app.db
    .select({ id: tickets.id })
    .from(tickets)
    .where(
      and(
        eq(tickets.reporterId, reporter.id),
        eq(tickets.priority, "P1"),
        eq(tickets.status, "ditolak"),
        eq(tickets.rejectReason, "palsu"),
        gte(tickets.updatedAt, since(30 * DAY))
      )
    )
    .all().length;
  if (falseP1 > 0) {
    score += 4 * falseP1;
    reasons.push(`${falseP1} laporan darurat ditolak sebagai palsu`);
  }

  // 2. Banyak tiket darurat dalam 1 jam.
  const recentP1 = app.db
    .select({ id: tickets.id })
    .from(tickets)
    .where(
      and(
        eq(tickets.reporterId, reporter.id),
        eq(tickets.priority, "P1"),
        eq(tickets.source, "wa"),
        gte(tickets.createdAt, since(HOUR))
      )
    )
    .all().length;
  if (recentP1 > 1) {
    score += 2 * (recentP1 - 1);
    reasons.push(`${recentP1} tiket darurat dalam 1 jam`);
  }

  const signals = app.db
    .select()
    .from(spamSignals)
    .where(and(eq(spamSignals.reporterId, reporter.id), gte(spamSignals.createdAt, since(DAY))))
    .all();
  const hourAgo = now.getTime() - HOUR;
  const lastHour = signals.filter((signal) => new Date(signal.createdAt).getTime() >= hourAgo);

  // 3. Mulai darurat berkali-kali dalam 1 jam (iseng/menguji).
  const starts = lastHour.filter((signal) => signal.kind === "emergency_start").length;
  if (starts > 2) {
    score += starts - 2;
    reasons.push(`${starts}× memulai laporan darurat dalam 1 jam`);
  }

  // 4. Keterangan darurat tidak bermakna berulang ("tes", "p", huruf acak).
  const junk = lastHour.filter((signal) => signal.kind === "emergency_junk").length;
  if (junk > 0) {
    score += Math.min(junk, 4);
    reasons.push(`${junk}× keterangan darurat tidak jelas`);
  }

  // 5. Teks darurat yang sama persis dikirim berulang (24 jam).
  const fingerprints = new Map<string, number>();
  for (const signal of signals) {
    if (signal.kind !== "emergency_start" || !signal.detail) continue;
    fingerprints.set(signal.detail, (fingerprints.get(signal.detail) ?? 0) + 1);
  }
  const repeats = Math.max(0, ...fingerprints.values());
  if (repeats > 2) {
    score += 2 * (repeats - 2);
    reasons.push(`teks darurat yang sama dikirim ${repeats}×`);
  }

  return { score, reasons };
}

/**
 * Nilai pelapor dan blokir otomatis bila skor melewati ambang. Mengembalikan
 * true bila pelapor (kini) diblokir. Tidak melakukan apa pun bila fitur nonaktif.
 */
export function guardEmergencySpam(
  app: FastifyInstance,
  reporterId: string,
  trigger: string,
  now = new Date()
): { blocked: boolean; verdict: SpamVerdict | null } {
  const settings = readSettings(app.db, app.config);
  if (!settings.emergencySpamGuard) return { blocked: false, verdict: null };
  const reporter = app.db.select().from(reporters).where(eq(reporters.id, reporterId)).get();
  if (!reporter) return { blocked: false, verdict: null };
  if (isReporterBlocked(app, reporter, now)) return { blocked: true, verdict: null };
  if (reporter.validCount >= TRUSTED_VALID_REPORTS) return { blocked: false, verdict: null };

  const verdict = scoreEmergencySpam(app, reporter, now);
  if (verdict.score < SPAM_THRESHOLD) return { blocked: false, verdict };

  const iso = now.toISOString();
  const until =
    settings.emergencySpamBlockDays > 0
      ? new Date(now.getTime() + settings.emergencySpamBlockDays * DAY).toISOString()
      : null;
  const reason = `Otomatis: spam laporan darurat (${verdict.reasons.join("; ")})`.slice(0, 300);
  app.db
    .update(reporters)
    .set({
      blockedAt: iso,
      blockedReason: reason,
      blockedUntil: until,
      // Pemberitahuan blokir sudah dikirim pemanggil; jangan diulang dalam 6 jam.
      lastNoticeAt: iso,
      updatedAt: iso
    })
    .where(eq(reporters.id, reporterId))
    .run();
  writeAudit(app.db, {
    unitId: DEFAULT_UNIT_ID,
    actorId: null,
    action: "reporter.auto_block",
    entity: "reporter",
    entityId: reporterId,
    meta: { trigger, score: verdict.score, reasons: verdict.reasons, until },
    ip: null,
    userAgent: null
  });
  void sendPushToRoles(app, ["piket", "pawas", "admin"], {
    title: "SIGAP — nomor diblokir otomatis",
    body: `${reporter.name}: ${verdict.reasons.join("; ")}`.slice(0, 180),
    url: "/",
    tag: `spam-${reporterId}`
  });
  return { blocked: true, verdict };
}
