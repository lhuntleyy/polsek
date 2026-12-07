import { randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { DEFAULT_UNIT_ID } from "./constants.js";

export type MessageDirection = "in" | "out";
export type MessageKind = "text" | "media" | "location" | "auto";

export interface TicketMessageRow {
  id: string;
  ticket_id: string;
  direction: MessageDirection;
  kind: MessageKind;
  body: string;
  media_count: number;
  officer_id: string | null;
  outbox_id: string | null;
  wa_message_id: string | null;
  read_at: string | null;
  created_at: string;
}

export function recordTicketMessage(
  app: FastifyInstance,
  input: {
    ticketId: string;
    direction: MessageDirection;
    kind?: MessageKind;
    body: string;
    mediaCount?: number;
    officerId?: string | null;
    outboxId?: string | null;
    waMessageId?: string | null;
    read?: boolean;
  }
): string {
  const id = randomUUID();
  const now = new Date().toISOString();
  app.sqlite
    .prepare(
      `INSERT INTO ticket_messages (id, ticket_id, direction, kind, body, media_count, officer_id, outbox_id, wa_message_id, read_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      id,
      input.ticketId,
      input.direction,
      input.kind ?? "text",
      input.body,
      input.mediaCount ?? 0,
      input.officerId ?? null,
      input.outboxId ?? null,
      input.waMessageId ?? null,
      // Pesan keluar & pesan otomatis tidak perlu "dibaca" operator.
      input.read || input.direction === "out" ? now : null,
      now
    );
  return id;
}

/** Jumlah pesan pelapor yang belum dibaca operator, per tiket. */
export function unreadCounts(app: FastifyInstance): Record<string, number> {
  const rows = app.sqlite
    .prepare(
      `SELECT m.ticket_id AS ticketId, COUNT(*) AS n FROM ticket_messages m JOIN tickets t ON t.id = m.ticket_id
       WHERE t.unit_id = ? AND m.direction = 'in' AND m.read_at IS NULL GROUP BY m.ticket_id`
    )
    .all(DEFAULT_UNIT_ID) as Array<{ ticketId: string; n: number }>;
  return Object.fromEntries(rows.map((row) => [row.ticketId, row.n]));
}

// ------------------------------------------------------------------ template balasan

export const REPLY_TEMPLATES_KEY = "reply_templates";

export const replyTemplateSchema = z.object({
  id: z.string().trim().min(1).max(40),
  title: z.string().trim().min(2, "Judul template minimal 2 karakter").max(60),
  body: z.string().trim().min(2, "Isi template minimal 2 karakter").max(1000)
});
export const replyTemplatesSchema = z.array(replyTemplateSchema).max(50, "Maksimal 50 template");
export type ReplyTemplate = z.infer<typeof replyTemplateSchema>;

/**
 * Template bawaan. Variabel yang diganti otomatis di dashboard:
 * {nama} nama pelapor, {tiket} nomor tiket, {kategori}, {status}, {polsek}.
 */
export const DEFAULT_REPLY_TEMPLATES: ReplyTemplate[] = [
  {
    id: "terima",
    title: "Aduan diterima",
    body: "Selamat {waktu} Bapak/Ibu {nama}, aduan Anda sudah kami terima dengan nomor {tiket}. Petugas {polsek} sedang menindaklanjuti. Terima kasih."
  },
  {
    id: "minta-lokasi",
    title: "Minta lokasi",
    body: "Mohon kirimkan lokasi kejadian melalui fitur Share Location WhatsApp, atau tuliskan alamat lengkap (RT/RW, kampung, desa) agar petugas bisa segera menuju lokasi."
  },
  {
    id: "minta-foto",
    title: "Minta foto/video",
    body: "Bila memungkinkan dan aman, mohon kirimkan foto atau video kejadian untuk membantu petugas di lapangan. Utamakan keselamatan Anda."
  },
  {
    id: "minta-detail",
    title: "Minta keterangan",
    body: "Mohon jelaskan lebih rinci: apa yang terjadi, kapan kejadiannya, dan siapa saja yang terlibat."
  },
  {
    id: "otw",
    title: "Petugas menuju lokasi",
    body: "Petugas {polsek} sedang menuju lokasi. Mohon tetap di tempat yang aman dan aktifkan WhatsApp Anda."
  },
  {
    id: "selesai",
    title: "Aduan selesai",
    body: "Aduan {tiket} telah ditindaklanjuti dan dinyatakan selesai. Terima kasih atas laporan Anda kepada {polsek}."
  },
  {
    id: "darurat-110",
    title: "Darurat → 110",
    body: "Untuk keadaan darurat yang mengancam nyawa, segera hubungi Call Center Polri 110 (gratis, 24 jam)."
  },
  {
    id: "luar-wilkum",
    title: "Di luar wilayah",
    body: "Lokasi yang Anda laporkan berada di luar wilayah hukum {polsek}. Aduan Anda kami koordinasikan dengan Polsek setempat."
  }
];

export function readReplyTemplates(app: FastifyInstance): ReplyTemplate[] {
  const row = app.sqlite
    .prepare("SELECT value FROM settings WHERE unit_id = ? AND key = ?")
    .get(DEFAULT_UNIT_ID, REPLY_TEMPLATES_KEY) as { value: string } | undefined;
  if (!row) return DEFAULT_REPLY_TEMPLATES;
  try {
    const parsed = replyTemplatesSchema.safeParse(JSON.parse(row.value));
    return parsed.success ? parsed.data : DEFAULT_REPLY_TEMPLATES;
  } catch {
    return DEFAULT_REPLY_TEMPLATES;
  }
}

export function writeReplyTemplates(app: FastifyInstance, items: ReplyTemplate[], actorId: string): void {
  app.sqlite
    .prepare(
      `INSERT INTO settings (unit_id, key, value, updated_by, updated_at) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(unit_id, key) DO UPDATE SET value = excluded.value,
         updated_by = excluded.updated_by, updated_at = excluded.updated_at`
    )
    .run(DEFAULT_UNIT_ID, REPLY_TEMPLATES_KEY, JSON.stringify(items), actorId, new Date().toISOString());
}
