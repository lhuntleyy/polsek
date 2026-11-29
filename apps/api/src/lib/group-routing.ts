import { eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { CATEGORIES } from "@sigap/core";
import { waGroups } from "../db/schema.js";
import { DEFAULT_UNIT_ID } from "./constants.js";
import { readSettings } from "./settings.js";

/** "*" = grup menerima semua jenis aduan. */
export const ALL_CATEGORIES = "*";
export const GROUP_CATEGORY_VALUES = [ALL_CATEGORIES, ...CATEGORIES] as const;

/** Baca kolom categories (JSON) dengan aman. */
export function parseGroupCategories(value: string | null | undefined): string[] {
  try {
    const parsed = JSON.parse(value ?? "[]") as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((item): item is string =>
      (GROUP_CATEGORY_VALUES as readonly string[]).includes(String(item))
    );
  } catch {
    return [];
  }
}

/**
 * Grup tujuan untuk satu aduan: semua grup AKTIF yang memilih jenis aduan ini
 * (atau "semua jenis"). Bila tidak ada grup yang cocok, dipakai grup URC utama
 * dari Pengaturan sebagai cadangan, supaya aduan tidak pernah "hilang".
 */
export function groupsForTicket(app: FastifyInstance, ticket: { category: string }): string[] {
  const rows = app.db
    .select({ jid: waGroups.jid, active: waGroups.active, categories: waGroups.categories })
    .from(waGroups)
    .where(eq(waGroups.unitId, DEFAULT_UNIT_ID))
    .all();
  const matched = rows
    .filter((row) => row.active)
    .filter((row) => {
      const categories = parseGroupCategories(row.categories);
      return categories.includes(ALL_CATEGORIES) || categories.includes(ticket.category);
    })
    .map((row) => row.jid);
  if (matched.length > 0) return [...new Set(matched)];
  const fallback = readSettings(app.db, app.config).waGroupUrcJid;
  return fallback ? [fallback] : [];
}
