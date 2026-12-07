import type { FastifyInstance } from "fastify";
import type { Role } from "@sigap/core";
import { DEFAULT_UNIT_ID } from "./constants.js";

export interface UserTypeRow {
  id: string;
  name: string;
  base_role: Role;
  is_system: number;
  sort_order: number;
}

export function listUserTypes(app: FastifyInstance): Array<UserTypeRow & { officer_count: number }> {
  return app.sqlite
    .prepare(
      `SELECT t.*, (SELECT COUNT(*) FROM officers o WHERE o.user_type_id = t.id) AS officer_count
       FROM user_types t WHERE t.unit_id = ? ORDER BY t.sort_order, t.name`
    )
    .all(DEFAULT_UNIT_ID) as Array<UserTypeRow & { officer_count: number }>;
}

export function getUserType(app: FastifyInstance, id: string): UserTypeRow | undefined {
  return app.sqlite.prepare("SELECT * FROM user_types WHERE unit_id = ? AND id = ?").get(DEFAULT_UNIT_ID, id) as
    | UserTypeRow
    | undefined;
}

export function userTypeDto(row: UserTypeRow & { officer_count?: number }) {
  return {
    id: row.id,
    name: row.name,
    baseRole: row.base_role,
    isSystem: row.is_system === 1,
    officerCount: row.officer_count ?? 0
  };
}

/** Nama jenis user untuk petugas (fallback: ID-nya). */
export function userTypeName(app: FastifyInstance, id: string | null | undefined): string | null {
  if (!id) return null;
  return getUserType(app, id)?.name ?? null;
}

/** Buat ID dari nama: "Kanit Reskrim" → "kanit-reskrim" (unik). */
export function userTypeIdFromName(app: FastifyInstance, name: string): string {
  const base =
    name
      .toLowerCase()
      .normalize("NFKD")
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 32) || "jenis";
  const safe = /^[a-z0-9]/.test(base) && base.length >= 2 ? base : `jenis-${base}`;
  let id = safe;
  for (let index = 2; getUserType(app, id); index += 1) id = `${safe}-${index}`;
  return id;
}
