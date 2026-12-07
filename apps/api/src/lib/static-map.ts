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
  const left = centerX - width / 2;
  const top = centerY - height / 2;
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
  const canvas = sharp({
    create: { width: width + pad * 2, height: height + pad * 2, channels: 3, background: { r: 235, g: 235, b: 230 } }
  });
  const base = await canvas
    .composite(tiles.map((tile) => ({ ...tile, left: (tile.left ?? 0) + pad, top: (tile.top ?? 0) + pad })))
    .png()
    .toBuffer();
  const attribution = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">
    <rect x="${width - 196}" y="${height - 20}" width="196" height="20" fill="rgba(255,255,255,0.8)"/>
    <text x="${width - 8}" y="${height - 6}" font-family="sans-serif" font-size="12" text-anchor="end" fill="#333">© OpenStreetMap contributors</text>
  </svg>`);
  return sharp(base)
    .extract({ left: pad, top: pad, width, height })
    .composite([
      { input: markerSvg(), left: Math.round(width / 2 - 22), top: Math.round(height / 2 - 54) },
      { input: attribution, left: 0, top: 0 }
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
