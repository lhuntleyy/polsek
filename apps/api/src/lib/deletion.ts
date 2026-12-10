import { randomUUID } from "node:crypto";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { AuthUser } from "./auth-types.js";
import { writeAudit } from "./audit.js";
import { DEFAULT_UNIT_ID } from "./constants.js";
import { AppError, conflict, notFound } from "./errors.js";
import { readSettings, type UnitSettings } from "./settings.js";

/**
 * Persetujuan penghapusan data.
 *
 * Semua endpoint hapus lewat `submitDeletion`:
 *  - pemohon yang berwenang menyetujui (admin; Kapolsek bila diizinkan di Sistem)
 *    → data langsung dihapus dan tercatat sebagai "disetujui";
 *  - pemohon lain → tersimpan sebagai permintaan "menunggu", data BELUM dihapus
 *    sampai admin/Kapolsek menyetujuinya.
 */

export type DeletionEntity =
  | "activity"
  | "police_report"
  | "reporter"
  | "region"
  | "officer"
  | "user_type"
  | "activity_option";

export const DELETION_ENTITY_LABEL: Record<DeletionEntity, string> = {
  activity: "Laporan kegiatan",
  police_report: "Laporan Polisi (LP)",
  reporter: "Pelapor & seluruh aduannya",
  region: "Wilayah (peta)",
  officer: "Akun petugas",
  user_type: "Jenis user",
  activity_option: "Jenis kegiatan / divisi"
};

export type DeletionStatus = "pending" | "approved" | "rejected" | "cancelled" | "failed";

export interface DeletionContext {
  actor: AuthUser;
  ip: string;
  userAgent: string | null;
  /** Id permintaan (untuk jejak audit). */
  requestId: string;
  requestedBy: string | null;
}

export interface DeletionHandler {
  /** Ringkasan data yang akan dihapus (null = data sudah tidak ada). */
  describe: (id: string) => string | null;
  /** Lakukan penghapusan; hasilnya diteruskan ke respons API. */
  perform: (id: string, context: DeletionContext) => Promise<Record<string, unknown>> | Record<string, unknown>;
}

export interface DeletionRequestRow {
  id: string;
  entity: DeletionEntity;
  entity_id: string;
  label: string;
  reason: string | null;
  status: DeletionStatus;
  requested_by: string | null;
  requested_at: string;
  decided_by: string | null;
  decided_at: string | null;
  decision_note: string | null;
  requester_name?: string | null;
  decider_name?: string | null;
}

const handlers = new WeakMap<FastifyInstance, Map<DeletionEntity, DeletionHandler>>();

export function registerDeletionHandler(app: FastifyInstance, entity: DeletionEntity, handler: DeletionHandler): void {
  let map = handlers.get(app);
  if (!map) {
    map = new Map();
    handlers.set(app, map);
  }
  map.set(entity, handler);
}

function handlerFor(app: FastifyInstance, entity: DeletionEntity): DeletionHandler {
  const handler = handlers.get(app)?.get(entity);
  if (!handler) throw new AppError(500, "deletion_handler_missing", `Penghapusan ${entity} belum terdaftar`);
  return handler;
}

export function canApproveDeletion(user: Pick<AuthUser, "role">, settings: Pick<UnitSettings, "deletionKapolsekApprove">): boolean {
  return user.role === "admin" || (user.role === "kapolsek" && settings.deletionKapolsekApprove);
}

export function approverLabel(settings: Pick<UnitSettings, "deletionKapolsekApprove">): string {
  return settings.deletionKapolsekApprove ? "admin atau Kapolsek" : "admin";
}

function contextOf(request: FastifyRequest, actor: AuthUser, requestId: string, requestedBy: string | null): DeletionContext {
  return { actor, ip: request.ip, userAgent: request.headers["user-agent"] ?? null, requestId, requestedBy };
}

export function pendingDeletion(app: FastifyInstance, entity: DeletionEntity, entityId: string): DeletionRequestRow | null {
  return (
    (app.sqlite
      .prepare(
        `SELECT d.*, o.name AS requester_name FROM deletion_requests d LEFT JOIN officers o ON o.id = d.requested_by
         WHERE d.entity = ? AND d.entity_id = ? AND d.status = 'pending'`
      )
      .get(entity, entityId) as DeletionRequestRow | undefined) ?? null
  );
}

/** Peta id data → permintaan hapus yang masih menunggu (untuk penanda di daftar). */
export function pendingDeletionMap(app: FastifyInstance, entity: DeletionEntity, ids: string[]): Map<string, DeletionRequestRow> {
  const result = new Map<string, DeletionRequestRow>();
  if (ids.length === 0) return result;
  for (let start = 0; start < ids.length; start += 500) {
    const chunk = ids.slice(start, start + 500);
    const rows = app.sqlite
      .prepare(
        `SELECT d.*, o.name AS requester_name FROM deletion_requests d LEFT JOIN officers o ON o.id = d.requested_by
         WHERE d.entity = ? AND d.status = 'pending' AND d.entity_id IN (${chunk.map(() => "?").join(",")})`
      )
      .all(entity, ...chunk) as DeletionRequestRow[];
    for (const row of rows) result.set(row.entity_id, row);
  }
  return result;
}

export function pendingDeletionDto(row: DeletionRequestRow | null | undefined) {
  return row ? { id: row.id, requestedBy: row.requester_name ?? null, requestedAt: row.requested_at, reason: row.reason } : null;
}

export function pendingDeletionCount(app: FastifyInstance): number {
  return (
    app.sqlite
      .prepare("SELECT COUNT(*) AS n FROM deletion_requests WHERE unit_id = ? AND status = 'pending'")
      .get(DEFAULT_UNIT_ID) as { n: number }
  ).n;
}

function notify(app: FastifyInstance): void {
  app.bus.broadcast("deletion.updated", { pending: pendingDeletionCount(app) });
}

function reasonFrom(request: FastifyRequest): string | null {
  const query = request.query as { reason?: unknown } | undefined;
  const body = request.body as { reason?: unknown } | undefined;
  const raw = typeof body?.reason === "string" ? body.reason : typeof query?.reason === "string" ? query.reason : "";
  const reason = raw.trim().slice(0, 500);
  return reason || null;
}

/**
 * Titik masuk semua endpoint DELETE. Pemeriksaan "boleh mengajukan" (mis. hanya
 * pembuat laporan) dilakukan oleh route sebelum memanggil fungsi ini.
 */
export async function submitDeletion(
  app: FastifyInstance,
  request: FastifyRequest,
  reply: FastifyReply,
  entity: DeletionEntity,
  entityId: string
): Promise<Record<string, unknown>> {
  const user = request.user;
  if (!user) throw notFound("Sesi tidak ditemukan");
  const handler = handlerFor(app, entity);
  const label = handler.describe(entityId);
  if (label === null) throw notFound("Data tidak ditemukan");
  const settings = readSettings(app.db, app.config);
  const reason = reasonFrom(request);
  const now = new Date().toISOString();

  if (canApproveDeletion(user, settings)) {
    const id = randomUUID();
    const result = await handler.perform(entityId, contextOf(request, user, id, user.id));
    // Permintaan lain yang masih menunggu untuk data yang sama ikut selesai.
    app.sqlite
      .prepare(
        `UPDATE deletion_requests SET status = 'approved', decided_by = ?, decided_at = ?, decision_note = 'Dihapus langsung oleh penyetuju'
         WHERE entity = ? AND entity_id = ? AND status = 'pending'`
      )
      .run(user.id, now, entity, entityId);
    app.sqlite
      .prepare(
        `INSERT INTO deletion_requests (id, unit_id, entity, entity_id, label, reason, status, requested_by, requested_at,
           decided_by, decided_at, decision_note)
         VALUES (?, ?, ?, ?, ?, ?, 'approved', ?, ?, ?, ?, 'Langsung (pemohon berwenang menyetujui)')`
      )
      .run(id, DEFAULT_UNIT_ID, entity, entityId, label, reason, user.id, now, user.id, now);
    notify(app);
    return { ok: true, ...result };
  }

  const existing = pendingDeletion(app, entity, entityId);
  if (existing) {
    reply.code(202);
    return {
      ok: true,
      pending: true,
      requestId: existing.id,
      message: `Permintaan hapus sudah diajukan${existing.requester_name ? ` oleh ${existing.requester_name}` : ""} dan menunggu persetujuan ${approverLabel(settings)}.`
    };
  }
  const id = randomUUID();
  app.sqlite
    .prepare(
      `INSERT INTO deletion_requests (id, unit_id, entity, entity_id, label, reason, status, requested_by, requested_at)
       VALUES (?, ?, ?, ?, ?, ?, 'pending', ?, ?)`
    )
    .run(id, DEFAULT_UNIT_ID, entity, entityId, label, reason, user.id, now);
  writeAudit(app.db, {
    unitId: DEFAULT_UNIT_ID,
    actorId: user.id,
    action: "deletion.request",
    entity: "deletion_requests",
    entityId: id,
    meta: { target: entity, targetId: entityId, label },
    ip: request.ip,
    userAgent: request.headers["user-agent"] ?? null
  });
  notify(app);
  reply.code(202);
  return {
    ok: true,
    pending: true,
    requestId: id,
    message: `Permintaan hapus dikirim. Data baru dihapus setelah disetujui ${approverLabel(settings)}.`
  };
}

export function getDeletionRequest(app: FastifyInstance, id: string): DeletionRequestRow | null {
  return (
    (app.sqlite
      .prepare(
        `SELECT d.*, r.name AS requester_name, a.name AS decider_name FROM deletion_requests d
         LEFT JOIN officers r ON r.id = d.requested_by LEFT JOIN officers a ON a.id = d.decided_by
         WHERE d.unit_id = ? AND d.id = ?`
      )
      .get(DEFAULT_UNIT_ID, id) as DeletionRequestRow | undefined) ?? null
  );
}

/** Setujui permintaan: jalankan penghapusan. Data yang sudah hilang → status "gagal". */
export async function approveDeletion(
  app: FastifyInstance,
  request: FastifyRequest,
  row: DeletionRequestRow,
  note: string | null
): Promise<{ status: DeletionStatus; result?: Record<string, unknown>; message?: string }> {
  const user = request.user as AuthUser;
  if (row.status !== "pending") throw conflict("Permintaan ini sudah diputuskan.");
  const handler = handlerFor(app, row.entity);
  const now = new Date().toISOString();
  const decide = (status: DeletionStatus, decisionNote: string | null) =>
    app.sqlite
      .prepare("UPDATE deletion_requests SET status = ?, decided_by = ?, decided_at = ?, decision_note = ? WHERE id = ? AND status = 'pending'")
      .run(status, user.id, now, decisionNote, row.id);

  if (handler.describe(row.entity_id) === null) {
    decide("failed", "Data sudah tidak ada saat disetujui");
    notify(app);
    return { status: "failed", message: "Data sudah tidak ada (mungkin sudah dihapus)." };
  }
  let result: Record<string, unknown>;
  try {
    result = await handler.perform(row.entity_id, contextOf(request, user, row.id, row.requested_by));
  } catch (cause) {
    // Aturan bisnis menolak (mis. admin aktif terakhir) → catat gagal beserta alasannya.
    if (cause instanceof AppError && cause.statusCode < 500) {
      decide("failed", cause.message.slice(0, 500));
      notify(app);
      return { status: "failed", message: cause.message };
    }
    throw cause;
  }
  decide("approved", note);
  writeAudit(app.db, {
    unitId: DEFAULT_UNIT_ID,
    actorId: user.id,
    action: "deletion.approve",
    entity: "deletion_requests",
    entityId: row.id,
    meta: { target: row.entity, targetId: row.entity_id, requestedBy: row.requested_by },
    ip: request.ip,
    userAgent: request.headers["user-agent"] ?? null
  });
  notify(app);
  return { status: "approved", result };
}

export function closeDeletion(
  app: FastifyInstance,
  request: FastifyRequest,
  row: DeletionRequestRow,
  status: "rejected" | "cancelled",
  note: string | null
): void {
  const user = request.user as AuthUser;
  if (row.status !== "pending") throw conflict("Permintaan ini sudah diputuskan.");
  app.sqlite
    .prepare("UPDATE deletion_requests SET status = ?, decided_by = ?, decided_at = ?, decision_note = ? WHERE id = ? AND status = 'pending'")
    .run(status, user.id, new Date().toISOString(), note, row.id);
  writeAudit(app.db, {
    unitId: DEFAULT_UNIT_ID,
    actorId: user.id,
    action: status === "rejected" ? "deletion.reject" : "deletion.cancel",
    entity: "deletion_requests",
    entityId: row.id,
    meta: { target: row.entity, targetId: row.entity_id },
    ip: request.ip,
    userAgent: request.headers["user-agent"] ?? null
  });
  notify(app);
}

export function deletionRequestDto(row: DeletionRequestRow) {
  return {
    id: row.id,
    entity: row.entity,
    entityLabel: DELETION_ENTITY_LABEL[row.entity] ?? row.entity,
    entityId: row.entity_id,
    label: row.label,
    reason: row.reason,
    status: row.status,
    requestedBy: row.requested_by,
    requesterName: row.requester_name ?? null,
    requestedAt: row.requested_at,
    deciderName: row.decider_name ?? null,
    decidedAt: row.decided_at,
    decisionNote: row.decision_note
  };
}
