import type { FastifyInstance } from "fastify";
import { pointInGeometry, type GeoPolygon } from "@sigap/core";
import type { ActivityReportRow } from "./activity.js";
import { DEFAULT_UNIT_ID } from "./constants.js";

/**
 * Cakupan wilayah Laporan Kegiatan: setiap kegiatan dipetakan ke satu
 * desa/kelurahan wilkum, lalu dihitung desa mana yang sudah/belum tersentuh.
 *
 * Daftar desa diambil dari menu Data Wilayah (hasil sinkron spreadsheet); bila
 * kosong, dipakai daftar wilayah peta (regions). Pemetaan:
 *  1. titik koordinat di dalam batas wilayah (bila poligon batas tersedia);
 *  2. nama desa/kelurahan disebut di NAMA DAERAH atau LOKASI
 *     ("Kp." = Kampung, "Tj." = Tanjung, dst.).
 */

export interface CoverageArea {
  key: string;
  name: string;
  /** "desa" / "kelurahan". */
  jenis: string;
  kecamatan: string;
  geometry: GeoPolygon | null;
  count: number;
  last: string | null;
  items: ActivityReportRow[];
  byJenis: Map<string, number>;
}

export interface CoverageKecamatan {
  name: string;
  areas: number;
  covered: number;
  count: number;
}

export interface CoverageGroup {
  name: string;
  count: number;
  areas: number;
}

export interface Coverage {
  source: "wilayah" | "regions" | "none";
  total: number;
  /** Kegiatan yang berhasil dipetakan ke desa/kelurahan. */
  mapped: number;
  /** Kegiatan yang punya titik koordinat. */
  located: number;
  areas: CoverageArea[];
  kecamatan: CoverageKecamatan[];
  unmapped: ActivityReportRow[];
  /** Pemetaan id kegiatan → key desa. */
  assignment: Map<string, string>;
  byJenis: CoverageGroup[];
  byDivisi: CoverageGroup[];
  reports: ActivityReportRow[];
}

const UNSET_JENIS = "Tanpa jenis";
const UNSET_DIVISI = "Tanpa divisi";

export function normalizePlace(value: string | null | undefined): string {
  return ` ${(value ?? "")
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/\bkp\b\.?/g, " kampung ")
    .replace(/\bkamp\b\.?/g, " kampung ")
    .replace(/\btj\b\.?/g, " tanjung ")
    .replace(/\btg\b\.?/g, " tanjung ")
    .replace(/\bds\b\.?/g, " desa ")
    .replace(/\bkel\b\.?/g, " kelurahan ")
    .replace(/\bkec\b\.?/g, " kecamatan ")
    .replace(/\bkab\b\.?/g, " kabupaten ")
    .replace(/\bteluk\s+naga\b/g, "teluknaga")
    .replace(/[^a-z0-9]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()} `;
}

interface Target {
  area: CoverageArea;
  /** Bentuk ternormalisasi nama, mis. " kampung melayu barat ". */
  pattern: string;
  /** Nama desa yang sama dengan nama kecamatan wajib diawali "desa"/"kelurahan". */
  needsPrefix: boolean;
}

function loadAreas(app: FastifyInstance): { source: Coverage["source"]; areas: CoverageArea[] } {
  const regionRows = app.sqlite
    .prepare("SELECT id, name, geojson FROM regions WHERE unit_id = ? AND active = 1")
    .all(DEFAULT_UNIT_ID) as Array<{ id: string; name: string; geojson: string }>;
  const parse = (value: string): GeoPolygon | null => {
    try {
      const parsed = JSON.parse(value) as GeoPolygon;
      return parsed && (parsed.type === "Polygon" || parsed.type === "MultiPolygon") ? parsed : null;
    } catch {
      return null;
    }
  };
  const regionById = new Map(regionRows.map((row) => [row.id, row]));
  const regionByName = new Map(regionRows.map((row) => [normalizePlace(row.name), row]));
  const empty = (key: string, name: string, jenis: string, kecamatan: string, geometry: GeoPolygon | null): CoverageArea => ({
    key,
    name,
    jenis,
    kecamatan,
    geometry,
    count: 0,
    last: null,
    items: [],
    byJenis: new Map()
  });

  const desa = app.sqlite
    .prepare("SELECT key, name, jenis, kecamatan, region_id FROM wilayah_desa WHERE unit_id = ? ORDER BY kecamatan, name")
    .all(DEFAULT_UNIT_ID) as Array<{ key: string; name: string; jenis: string; kecamatan: string; region_id: string | null }>;
  if (desa.length > 0) {
    return {
      source: "wilayah",
      areas: desa.map((row) => {
        const region = (row.region_id ? regionById.get(row.region_id) : undefined) ?? regionByName.get(normalizePlace(row.name));
        return empty(`w:${row.key}`, row.name, row.jenis || "desa", row.kecamatan || "-", region ? parse(region.geojson) : null);
      })
    };
  }
  if (regionRows.length > 0) {
    return {
      source: "regions",
      areas: regionRows
        .sort((a, b) => a.name.localeCompare(b.name, "id"))
        .map((row) => empty(`r:${row.id}`, row.name, "kelurahan", "-", parse(row.geojson)))
    };
  }
  return { source: "none", areas: [] };
}

function buildTargets(areas: CoverageArea[]): Target[] {
  const kecamatan = new Set(areas.map((area) => normalizePlace(area.kecamatan)));
  return areas
    .map((area) => {
      const pattern = normalizePlace(area.name);
      return { area, pattern, needsPrefix: kecamatan.has(pattern) };
    })
    .filter((target) => target.pattern.trim().length >= 3)
    // Nama terpanjang dicek dulu: "Kampung Melayu Barat" sebelum "Kampung Melayu".
    .sort((a, b) => b.pattern.length - a.pattern.length);
}

function stripAdministrative(text: string, kecamatan: string[]): string {
  let result = text;
  for (const name of kecamatan) {
    const value = name.trim();
    if (value) result = result.split(` kecamatan ${value} `).join(" ");
  }
  return result.replace(/ (kabupaten|kota|provinsi) [a-z]+ /g, " ");
}

function matchByText(report: ActivityReportRow, targets: Target[], kecamatan: string[]): CoverageArea | null {
  for (const source of [report.nama_daerah, report.lokasi]) {
    const text = stripAdministrative(normalizePlace(source), kecamatan);
    if (text.trim().length < 3) continue;
    for (const target of targets) {
      if (target.needsPrefix) {
        if (text.includes(` desa${target.pattern}`) || text.includes(` kelurahan${target.pattern}`)) return target.area;
      } else if (text.includes(target.pattern)) {
        return target.area;
      }
    }
    // Ejaan beda spasi ("Tegal Angus" vs "Tegalangus"): cocokkan tanpa spasi untuk nama yang cukup panjang.
    const compact = text.replace(/ /g, "");
    for (const target of targets) {
      const name = target.pattern.replace(/ /g, "");
      if (!target.needsPrefix && name.length >= 7 && compact.includes(name)) return target.area;
    }
  }
  return null;
}

/** Kegiatan dengan beberapa jenis/divisi dihitung di setiap jenis/divisi tersebut. */
function groupBy(
  reports: ActivityReportRow[],
  assignment: Map<string, string>,
  pick: (row: ActivityReportRow) => string[],
  empty: string
): CoverageGroup[] {
  const groups = new Map<string, { count: number; areas: Set<string> }>();
  for (const report of reports) {
    const names = pick(report);
    for (const name of names.length ? names : [empty]) {
      const group = groups.get(name) ?? { count: 0, areas: new Set<string>() };
      group.count += 1;
      const area = assignment.get(report.id);
      if (area) group.areas.add(area);
      groups.set(name, group);
    }
  }
  return [...groups.entries()]
    .map(([name, group]) => ({ name, count: group.count, areas: group.areas.size }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, "id"));
}

export function buildCoverage(app: FastifyInstance, reports: ActivityReportRow[]): Coverage {
  const { source, areas } = loadAreas(app);
  const targets = buildTargets(areas);
  const kecamatanNames = [...new Set(areas.map((area) => normalizePlace(area.kecamatan).trim()))].filter(Boolean);
  const withGeometry = areas.filter((area) => area.geometry);
  const assignment = new Map<string, string>();
  const unmapped: ActivityReportRow[] = [];

  for (const report of reports) {
    let area: CoverageArea | null = null;
    if (report.lat !== null && report.lng !== null) {
      const target = { lat: report.lat, lng: report.lng };
      area = withGeometry.find((candidate) => pointInGeometry(target, candidate.geometry as GeoPolygon)) ?? null;
    }
    area ??= matchByText(report, targets, kecamatanNames);
    if (!area) {
      unmapped.push(report);
      continue;
    }
    assignment.set(report.id, area.key);
    area.count += 1;
    area.items.push(report);
    if (!area.last || report.tanggal > area.last) area.last = report.tanggal;
    for (const jenis of report.jenis_names.length ? report.jenis_names : [UNSET_JENIS]) {
      area.byJenis.set(jenis, (area.byJenis.get(jenis) ?? 0) + 1);
    }
  }

  const kecamatan = new Map<string, CoverageKecamatan>();
  for (const area of areas) {
    const row = kecamatan.get(area.kecamatan) ?? { name: area.kecamatan, areas: 0, covered: 0, count: 0 };
    row.areas += 1;
    row.count += area.count;
    if (area.count > 0) row.covered += 1;
    kecamatan.set(area.kecamatan, row);
  }

  return {
    source,
    total: reports.length,
    mapped: reports.length - unmapped.length,
    located: reports.filter((report) => report.lat !== null && report.lng !== null).length,
    areas,
    kecamatan: [...kecamatan.values()],
    unmapped,
    assignment,
    byJenis: groupBy(reports, assignment, (row) => row.jenis_names, UNSET_JENIS),
    byDivisi: groupBy(reports, assignment, (row) => row.divisi_names, UNSET_DIVISI),
    reports
  };
}
