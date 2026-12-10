/**
 * Reverse geocoding: koordinat → alamat Indonesia ("Jl. ..., Kp. ..., Kec. ...,
 * Kabupaten ..., Banten 15510") memakai Nominatim OpenStreetMap.
 *
 * Kebijakan pemakaian Nominatim: maks 1 permintaan/detik, User-Agent yang
 * mengenali aplikasi (tanpa data pribadi), dan hasil di-cache.
 */

const ENDPOINT = "https://nominatim.openstreetmap.org/reverse";
const USER_AGENT = "SIGAP-laporan-kegiatan/1.0 (reverse geocoding for activity reports)";
const TIMEOUT_MS = 8000;
const MIN_INTERVAL_MS = 1100;
const CACHE_TTL_MS = 7 * 24 * 3600 * 1000;
const CACHE_MAX = 2000;

export interface NominatimAddress {
  road?: string;
  pedestrian?: string;
  hamlet?: string;
  neighbourhood?: string;
  quarter?: string;
  residential?: string;
  village?: string;
  suburb?: string;
  city_district?: string;
  district?: string;
  municipality?: string;
  subdistrict?: string;
  county?: string;
  regency?: string;
  city?: string;
  town?: string;
  state?: string;
  postcode?: string;
}

const cache = new Map<string, { value: string | null; at: number }>();
let queue: Promise<unknown> = Promise.resolve();
let lastCall = 0;

function clean(value: string | undefined): string {
  return (value ?? "").replace(/\s+/g, " ").trim();
}

/** Susun alamat gaya Indonesia dari komponen Nominatim; komponen ganda dibuang. */
export function formatIndonesianAddress(address: NominatimAddress, fallback = ""): string {
  const parts: string[] = [];
  const push = (value: string | undefined) => {
    const text = clean(value);
    if (!text) return;
    const key = text.toLowerCase().replace(/^(kecamatan|kec\.|desa|kelurahan|kel\.)\s+/, "");
    if (parts.some((part) => part.toLowerCase().replace(/^(kecamatan|kec\.|desa|kelurahan|kel\.)\s+/, "") === key)) return;
    parts.push(text);
  };
  push(address.road ?? address.pedestrian);
  push(address.hamlet ?? address.neighbourhood ?? address.quarter ?? address.residential);
  push(address.village ?? address.suburb);
  const kecamatan = clean(address.city_district ?? address.district ?? address.subdistrict ?? address.municipality);
  if (kecamatan) push(/^(kec\.|kecamatan)\s/i.test(kecamatan) ? kecamatan : `Kec. ${kecamatan}`);
  push(address.county ?? address.regency ?? address.city ?? address.town);
  const state = clean(address.state);
  const postcode = clean(address.postcode);
  if (state || postcode) push([state, postcode].filter(Boolean).join(" "));
  return parts.length >= 2 ? parts.join(", ") : clean(fallback);
}

async function throttled<T>(task: () => Promise<T>): Promise<T> {
  const run = queue.then(async () => {
    const wait = lastCall + MIN_INTERVAL_MS - Date.now();
    if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
    lastCall = Date.now();
    return task();
  });
  queue = run.catch(() => undefined);
  return run;
}

/** Alamat untuk koordinat, atau null bila layanan tidak terjangkau / lokasi tak dikenal. */
export async function reverseGeocode(lat: number, lng: number): Promise<string | null> {
  // ±1 m cukup; titik GPS yang sama tidak perlu ditanyakan ulang.
  const key = `${lat.toFixed(5)},${lng.toFixed(5)}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_TTL_MS) return hit.value;

  const url = `${ENDPOINT}?format=jsonv2&addressdetails=1&zoom=18&accept-language=id&lat=${lat.toFixed(6)}&lon=${lng.toFixed(6)}`;
  let value: string | null = null;
  try {
    const response = await throttled(() =>
      fetch(url, { headers: { "User-Agent": USER_AGENT, Accept: "application/json" }, signal: AbortSignal.timeout(TIMEOUT_MS) })
    );
    if (!response.ok) return null;
    const data = (await response.json()) as { address?: NominatimAddress; display_name?: string; error?: string };
    if (data.error || !data.address) value = null;
    else value = formatIndonesianAddress(data.address, data.display_name ?? "").slice(0, 400) || null;
  } catch {
    return null; // jaringan gagal: jangan di-cache
  }
  if (cache.size >= CACHE_MAX) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  cache.set(key, { value, at: Date.now() });
  return value;
}
