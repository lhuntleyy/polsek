import { mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import sharp, { type OverlayOptions } from "sharp";
import type { FastifyInstance } from "fastify";
import { safeJoin } from "./media.js";

const TILE = 256;
const TILE_URL = (z: number, x: number, y: number) => `https://tile.openstreetmap.org/${z}/${x}/${y}.png`;
const FALLBACK_URL = (z: number, x: number, y: number) =>
  `https://server.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/tile/${z}/${y}/${x}`;
const TILE_CACHE_MS = 30 * 24 * 3600 * 1000;
const TILE_TIMEOUT_MS = 7000;
/** Kebijakan tile OSM: kenali aplikasi lewat User-Agent (tanpa data pribadi). */
const USER_AGENT = "SIGAP-laporan-kegiatan/1.0 (static map for printed activity reports)";

function lngToTileX(lng: number, zoom: number): number {
  return ((lng + 180) / 360) * 2 ** zoom;
}

function latToTileY(lat: number, zoom: number): number {
  const rad = (lat * Math.PI) / 180;
  return ((1 - Math.log(Math.tan(rad) + 1 / Math.cos(rad)) / Math.PI) / 2) * 2 ** zoom;
}

async function fetchTile(app: FastifyInstance, z: number, x: number, y: number): Promise<Buffer | null> {
  const relative = `map-tiles/${z}/${x}/${y}.png`;
  const path = safeJoin(app.config, relative);
  try {
    if (Date.now() - statSync(path).mtimeMs < TILE_CACHE_MS) return readFileSync(path);
  } catch {
    // belum ada di cache
  }
  for (const url of [TILE_URL(z, x, y), FALLBACK_URL(z, x, y)]) {
    try {
      const response = await fetch(url, {
        headers: { "User-Agent": USER_AGENT, Accept: "image/png,image/*" },
        signal: AbortSignal.timeout(TILE_TIMEOUT_MS)
      });
      if (!response.ok) continue;
      const raw = Buffer.from(await response.arrayBuffer());
      // Normalisasi ke PNG 256 px (Esri mengirim JPEG).
      const png = await sharp(raw).resize(TILE, TILE).png().toBuffer();
      try {
        mkdirSync(dirname(path), { recursive: true });
        writeFileSync(path, png);
      } catch {
        // cache gagal ditulis — tetap pakai tile-nya
      }
      return png;
    } catch {
      // coba sumber berikutnya
    }
  }
  return null;
}

function markerSvg(): Buffer {
  return Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="44" height="58" viewBox="0 0 44 58">
    <ellipse cx="22" cy="55" rx="9" ry="3" fill="rgba(0,0,0,0.35)"/>
    <path d="M22 2C11 2 3 10.5 3 21c0 14 19 33 19 33s19-19 19-33C41 10.5 33 2 22 2z" fill="#d7263d" stroke="#ffffff" stroke-width="3"/>
    <circle cx="22" cy="21" r="7" fill="#ffffff"/>
  </svg>`);
}

const ATTRIBUTION_WIDTH = 196;

function attributionSvg(width: number, height: number): Buffer {
  return Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">
    <rect x="${width - ATTRIBUTION_WIDTH}" y="${height - 20}" width="${ATTRIBUTION_WIDTH}" height="20" fill="rgba(255,255,255,0.8)"/>
    <text x="${width - 8}" y="${height - 6}" font-family="sans-serif" font-size="12" text-anchor="end" fill="#333">© OpenStreetMap contributors</text>
  </svg>`);
}

/**
 * Susun tile peta untuk area piksel dunia [left, top, width, height] pada zoom tertentu.
 * Mengembalikan null bila semua tile gagal diambil (mis. server offline).
 */
async function composeTiles(
  app: FastifyInstance,
  zoom: number,
  left: number,
  top: number,
  width: number,
  height: number
): Promise<Buffer | null> {
  const firstX = Math.floor(left / TILE);
  const firstY = Math.floor(top / TILE);
  const lastX = Math.floor((left + width - 1) / TILE);
  const lastY = Math.floor((top + height - 1) / TILE);
  const max = 2 ** zoom;

  const jobs: Array<Promise<OverlayOptions | null>> = [];
  for (let x = firstX; x <= lastX; x += 1) {
    for (let y = firstY; y <= lastY; y += 1) {
      if (y < 0 || y >= max) continue;
      const wrappedX = ((x % max) + max) % max;
      jobs.push(
        fetchTile(app, zoom, wrappedX, y).then((input) =>
          input ? { input, left: Math.round(x * TILE - left), top: Math.round(y * TILE - top) } : null
        )
      );
    }
  }
  const tiles = (await Promise.all(jobs)).filter((tile): tile is OverlayOptions => tile !== null);
  if (tiles.length === 0) return null;

  // Tile di tepi bisa keluar kanvas: komposit di kanvas besar lalu potong.
  const pad = TILE;
  const base = await sharp({
    create: { width: width + pad * 2, height: height + pad * 2, channels: 3, background: { r: 235, g: 235, b: 230 } }
  })
    .composite(tiles.map((tile) => ({ ...tile, left: (tile.left ?? 0) + pad, top: (tile.top ?? 0) + pad })))
    .png()
    .toBuffer();
  return sharp(base).extract({ left: pad, top: pad, width, height }).png().toBuffer();
}

/**
 * Gambar peta jalan (PNG) berpusat di koordinat dengan penanda lokasi.
 * Mengembalikan null bila semua tile gagal diambil (mis. server offline).
 */
export async function renderStaticMap(
  app: FastifyInstance,
  lat: number,
  lng: number,
  options: { width?: number; height?: number; zoom?: number } = {}
): Promise<Buffer | null> {
  const width = options.width ?? 800;
  const height = options.height ?? 400;
  const zoom = options.zoom ?? 16;
  const centerX = lngToTileX(lng, zoom) * TILE;
  const centerY = latToTileY(lat, zoom) * TILE;
  const base = await composeTiles(app, zoom, centerX - width / 2, centerY - height / 2, width, height);
  if (!base) return null;
  return sharp(base)
    .composite([
      { input: markerSvg(), left: Math.round(width / 2 - 22), top: Math.round(height / 2 - 54) },
      { input: attributionSvg(width, height), left: 0, top: 0 }
    ])
    .png()
    .toBuffer();
}

export interface MapPoint {
  lat: number;
  lng: number;
  /** Warna isi titik (hex). */
  color: string;
}

export interface MapArea {
  geometry: { type: "Polygon" | "MultiPolygon"; coordinates: unknown };
  fill: string;
  stroke: string;
  /** Label nama wilayah di tengah poligon (opsional). */
  label?: string;
  center?: { lat: number; lng: number };
}

function ringsOf(geometry: MapArea["geometry"]): number[][][] {
  const polygons = (geometry.type === "Polygon" ? [geometry.coordinates] : geometry.coordinates) as number[][][][];
  return polygons.flat();
}

function escapeXml(value: string): string {
  return value.replace(/[<>&"']/g, (char) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;", "'": "&apos;" })[char] ?? char);
}

/**
 * Peta sebaran: banyak titik (+ poligon wilayah opsional), zoom otomatis agar
 * semua muat. Null bila tidak ada titik/wilayah atau tile gagal dimuat.
 */
export async function renderPointsMap(
  app: FastifyInstance,
  points: MapPoint[],
  areas: MapArea[] = [],
  options: { width?: number; height?: number; maxZoom?: number } = {}
): Promise<Buffer | null> {
  const width = options.width ?? 1200;
  const height = options.height ?? 760;
  const coords: Array<[number, number]> = points.map((p) => [p.lng, p.lat]);
  for (const area of areas) for (const ring of ringsOf(area.geometry)) for (const c of ring) coords.push([c[0] ?? 0, c[1] ?? 0]);
  const valid = coords.filter(([lng, lat]) => Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) < 85);
  if (valid.length === 0) return null;

  const lats = valid.map(([, lat]) => lat);
  const lngs = valid.map(([lng]) => lng);
  const minLat = Math.min(...lats);
  const maxLat = Math.max(...lats);
  const minLng = Math.min(...lngs);
  const maxLng = Math.max(...lngs);
  const margin = 60;
  const maxZoom = options.maxZoom ?? 16;
  let zoom = 3;
  for (let z = maxZoom; z >= 3; z -= 1) {
    const spanX = (lngToTileX(maxLng, z) - lngToTileX(minLng, z)) * TILE;
    const spanY = (latToTileY(minLat, z) - latToTileY(maxLat, z)) * TILE;
    if (spanX <= width - margin * 2 && spanY <= height - margin * 2) {
      zoom = z;
      break;
    }
  }
  const centerX = ((lngToTileX(minLng, zoom) + lngToTileX(maxLng, zoom)) / 2) * TILE;
  const centerY = ((latToTileY(maxLat, zoom) + latToTileY(minLat, zoom)) / 2) * TILE;
  const left = centerX - width / 2;
  const top = centerY - height / 2;
  const base = await composeTiles(app, zoom, left, top, width, height);
  if (!base) return null;

  const px = (lng: number, lat: number) =>
    [(lngToTileX(lng, zoom) * TILE - left).toFixed(1), (latToTileY(lat, zoom) * TILE - top).toFixed(1)] as const;
  const shapes: string[] = [];
  for (const area of areas) {
    const d = ringsOf(area.geometry)
      .map((ring) => `M${ring.map((c) => px(c[0] ?? 0, c[1] ?? 0).join(",")).join("L")}Z`)
      .join(" ");
    shapes.push(`<path d="${d}" fill="${area.fill}" stroke="${area.stroke}" stroke-width="2" fill-rule="evenodd"/>`);
  }
  for (const area of areas) {
    if (!area.label || !area.center) continue;
    const [x, y] = px(area.center.lng, area.center.lat);
    shapes.push(
      `<text x="${x}" y="${y}" font-family="sans-serif" font-size="15" font-weight="bold" text-anchor="middle" fill="#1f2937" stroke="#ffffff" stroke-width="4" paint-order="stroke">${escapeXml(area.label)}</text>`
    );
  }
  const radius = points.length > 150 ? 6 : 8;
  for (const point of points) {
    const [x, y] = px(point.lng, point.lat);
    shapes.push(`<circle cx="${x}" cy="${y}" r="${radius}" fill="${point.color}" fill-opacity="0.9" stroke="#ffffff" stroke-width="2.5"/>`);
  }
  const overlay = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">${shapes.join("")}</svg>`);
  return sharp(base)
    .composite([
      { input: overlay, left: 0, top: 0 },
      { input: attributionSvg(width, height), left: 0, top: 0 }
    ])
    .png()
    .toBuffer();
}

// ------------------------------------------------------------------ link Google Maps

const GOOGLE_HOST = /^(?:[a-z0-9-]+\.)*(?:google\.[a-z.]+|goo\.gl|app\.goo\.gl)$/i;

/** Ambil koordinat yang tertulis di URL Google Maps (tanpa jaringan). */
export function coordsFromMapsUrl(url: string): { lat: number; lng: number } | null {
  const decoded = decodeURIComponent(url);
  const patterns = [
    /!3d(-?\d{1,2}\.\d+)!4d(-?\d{1,3}\.\d+)/,
    /@(-?\d{1,2}\.\d+),(-?\d{1,3}\.\d+)/,
    /[?&](?:q|query|ll|center|destination|daddr)=(-?\d{1,2}\.\d+)\s*,\s*(-?\d{1,3}\.\d+)/,
    /\/maps\/(?:place|search)\/(-?\d{1,2}\.\d+)\s*,\s*\+?(-?\d{1,3}\.\d+)/
  ];
  for (const pattern of patterns) {
    const match = decoded.match(pattern);
    if (match) {
      const lat = Number(match[1]);
      const lng = Number(match[2]);
      if (Math.abs(lat) <= 90 && Math.abs(lng) <= 180) return { lat, lng };
    }
  }
  return null;
}

/**
 * Ikuti redirect link pendek Google Maps (maps.app.goo.gl/…) sampai ketemu URL
 * yang memuat koordinat. Hanya domain Google yang diikuti (cegah SSRF).
 */
export async function resolveMapsLink(url: string): Promise<{ lat: number; lng: number } | null> {
  let current: URL;
  try {
    current = new URL(url.trim());
  } catch {
    return null;
  }
  for (let hop = 0; hop < 6; hop += 1) {
    if (!/^https?:$/.test(current.protocol) || !GOOGLE_HOST.test(current.hostname)) return null;
    const direct = coordsFromMapsUrl(current.toString());
    if (direct) return direct;
    let response: Response;
    try {
      response = await fetch(current, {
        redirect: "manual",
        headers: { "User-Agent": USER_AGENT },
        signal: AbortSignal.timeout(8000)
      });
    } catch {
      return null;
    }
    const location = response.headers.get("location");
    if (response.status >= 300 && response.status < 400 && location) {
      current = new URL(location, current);
      continue;
    }
    if (response.ok) {
      const html = (await response.text()).slice(0, 400_000);
      const fromHtml = coordsFromMapsUrl(html);
      if (fromHtml) return fromHtml;
    }
    return null;
  }
  return null;
}

export function isGoogleMapsUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return /^https?:$/.test(parsed.protocol) && GOOGLE_HOST.test(parsed.hostname);
  } catch {
    return false;
  }
}
