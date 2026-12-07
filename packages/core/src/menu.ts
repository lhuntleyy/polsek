import { ROLES, type Role } from "./types.js";

/** Menu navigasi dashboard (urutan = urutan tampil). */
export const MENU_IDS = ["live", "reports", "lp", "kegiatan", "map", "wilayah", "analytics", "data", "handover", "system", "guide"] as const;
export type MenuId = (typeof MENU_IDS)[number];

export const MENU_LABELS: Record<MenuId, string> = {
  live: "Live",
  reports: "Aduan",
  lp: "Laporan Polisi",
  kegiatan: "Laporan Kegiatan",
  map: "Peta",
  wilayah: "Data Wilayah",
  analytics: "Analitik",
  data: "Data",
  handover: "Serah Terima",
  system: "Sistem",
  guide: "Panduan"
};

/** Menu yang memang dibatasi role (RBAC bawaan), terlepas dari pengaturan admin. */
export const MENU_ROLE_LIMITS: Partial<Record<MenuId, readonly Role[]>> = {
  data: ["admin", "pawas"],
  lp: ["admin", "pawas", "piket", "kapolsek"],
  handover: ["admin", "kapolsek", "pawas", "piket", "urc"]
};

/** Menu tersembunyi per jenis user (kunci = ID jenis user; jenis bawaan memakai ID role). */
export type MenuHidden = Partial<Record<string, MenuId[]>>;

/** Pola ID jenis user: huruf kecil, angka, _ atau -. */
export const USER_TYPE_ID_PATTERN = /^[a-z0-9][a-z0-9_-]{1,39}$/;

/**
 * Rapikan pengaturan menu tersembunyi dari database/input:
 * buang kunci/menu tak dikenal, hapus duplikat, dan jangan pernah
 * menyembunyikan Sistem dari admin (supaya admin tidak terkunci keluar).
 */
export function sanitizeMenuHidden(input: unknown): MenuHidden {
  const result: MenuHidden = {};
  if (!input || typeof input !== "object" || Array.isArray(input)) return result;
  for (const [key, value] of Object.entries(input as Record<string, unknown>)) {
    if (!USER_TYPE_ID_PATTERN.test(key) || !Array.isArray(value)) continue;
    const menus = MENU_IDS.filter((menu) => value.includes(menu) && !(key === "admin" && menu === "system"));
    if (menus.length) result[key] = menus;
  }
  return result;
}

/** Menu yang boleh dilihat role ini: lolos RBAC bawaan dan tidak disembunyikan admin. */
export function visibleMenusFor(role: Role, hidden: MenuHidden, userTypeId: string = role): MenuId[] {
  const hiddenSet = new Set(hidden[userTypeId] ?? []);
  return MENU_IDS.filter((menu) => {
    const limit = MENU_ROLE_LIMITS[menu];
    if (limit && !limit.includes(role)) return false;
    return !hiddenSet.has(menu);
  });
}
