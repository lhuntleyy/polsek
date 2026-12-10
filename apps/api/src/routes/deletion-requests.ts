import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { DEFAULT_UNIT_ID } from "../lib/constants.js";
import {
  approveDeletion,
  approverLabel,
  canApproveDeletion,
  closeDeletion,
  deletionRequestDto,
  getDeletionRequest,
  type DeletionRequestRow
} from "../lib/deletion.js";
import { forbidden, notFound } from "../lib/errors.js";
import { readSettings } from "../lib/settings.js";

const listQuerySchema = z.object({
  status: z.enum(["pending", "history", "all"]).default("pending"),
  limit: z.coerce.number().int().min(1).max(200).default(50)
});

const decisionSchema = z.object({ note: z.string().trim().max(500).optional() }).default({});

export function registerDeletionRequestRoutes(app: FastifyInstance): void {
  const pre = { preHandler: app.authenticate };

  /** Penyetuju melihat semua permintaan; petugas lain hanya permintaannya sendiri. */
  app.get("/api/deletion-requests", pre, async (request) => {
    const user = request.user;
    if (!user) throw notFound("Sesi tidak ditemukan");
    const query = listQuerySchema.parse(request.query);
    const settings = readSettings(app.db, app.config);
    const canApprove = canApproveDeletion(user, settings);
    const conditions = ["d.unit_id = ?"];
    const params: unknown[] = [DEFAULT_UNIT_ID];
    if (query.status === "pending") conditions.push("d.status = 'pending'");
    if (query.status === "history") conditions.push("d.status <> 'pending'");
    if (!canApprove) {
      conditions.push("d.requested_by = ?");
      params.push(user.id);
    }
    const rows = app.sqlite
      .prepare(
        `SELECT d.*, r.name AS requester_name, a.name AS decider_name FROM deletion_requests d
         LEFT JOIN officers r ON r.id = d.requested_by LEFT JOIN officers a ON a.id = d.decided_by
         WHERE ${conditions.join(" AND ")}
         ORDER BY COALESCE(d.decided_at, d.requested_at) DESC LIMIT ?`
      )
      .all(...params, query.limit) as DeletionRequestRow[];
    const pending = (
      app.sqlite
        .prepare(
          `SELECT COUNT(*) AS n FROM deletion_requests WHERE unit_id = ? AND status = 'pending'${canApprove ? "" : " AND requested_by = ?"}`
        )
        .get(...(canApprove ? [DEFAULT_UNIT_ID] : [DEFAULT_UNIT_ID, user.id])) as { n: number }
    ).n;
    return {
      items: rows.map(deletionRequestDto),
      pending,
      canApprove,
      approver: approverLabel(settings),
      kapolsekCanApprove: settings.deletionKapolsekApprove
    };
  });

  const load = (id: string) => {
    const row = getDeletionRequest(app, id);
    if (!row) throw notFound("Permintaan hapus tidak ditemukan");
    return row;
  };

  const requireApprover = (request: Parameters<typeof canApproveDeletion>[0] | null | undefined) => {
    if (!request) throw notFound("Sesi tidak ditemukan");
    if (!canApproveDeletion(request, readSettings(app.db, app.config))) {
      throw forbidden("Hanya admin (atau Kapolsek bila diizinkan) yang bisa memutuskan permintaan hapus.");
    }
  };

  app.post("/api/deletion-requests/:id/approve", pre, async (request) => {
    requireApprover(request.user);
    const { id } = request.params as { id: string };
    const { note } = decisionSchema.parse(request.body ?? {});
    const outcome = await approveDeletion(app, request, load(id), note || null);
    return { ok: outcome.status === "approved", ...outcome, item: deletionRequestDto(load(id)) };
  });

  app.post("/api/deletion-requests/:id/reject", pre, async (request) => {
    requireApprover(request.user);
    const { id } = request.params as { id: string };
    const { note } = decisionSchema.parse(request.body ?? {});
    closeDeletion(app, request, load(id), "rejected", note || null);
    return { ok: true, item: deletionRequestDto(load(id)) };
  });

  /** Pemohon membatalkan permintaannya sendiri. */
  app.post("/api/deletion-requests/:id/cancel", pre, async (request) => {
    const user = request.user;
    if (!user) throw notFound("Sesi tidak ditemukan");
    const { id } = request.params as { id: string };
    const row = load(id);
    if (row.requested_by !== user.id && !canApproveDeletion(user, readSettings(app.db, app.config))) {
      throw forbidden("Hanya pemohon yang bisa membatalkan permintaan ini.");
    }
    closeDeletion(app, request, row, "cancelled", null);
    return { ok: true, item: deletionRequestDto(load(id)) };
  });
}
