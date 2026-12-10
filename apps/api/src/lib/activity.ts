import { randomUUID } from "node:crypto";
import sharp, { type OutputInfo } from "sharp";
import type { FastifyInstance } from "fastify";
import { DEFAULT_UNIT_ID } from "./constants.js";
import { badRequest } from "./errors.js";
import { removeFile, writeBuffer } from "./media.js";

export const MAX_PHOTOS_PER_REPORT = 12;
export const MAX_PHOTO_UPLOAD_BYTES = 20 * 1024 * 1024;
const FULL_SIZE = 1920;
const THUMB_SIZE = 640;
const MAX_INPUT_PIXELS = 60_000_000;
/** Foto yang diunggah tapi laporannya tidak pernah disimpan dihapus setelah 24 jam. */
const STAGED_TTL_MS = 24 * 60 * 60 * 1000;

export interface ActivityPhotoRow {
  id: string;
  report_id: string | null;
  file_path: string;
  thumb_path: string;
  width: number | null;
  height: number | null;
  size_bytes: number;
  sort_order: number;
  created_by: string | null;
  created_at: string;
}

export interface ActivityReportRow {
  id: string;
  kegiatan: string;
  lokasi: string;
  tanggal: string;
  jam_mulai: string | null;
  jam_selesai: string | null;
  lat: number | null;
  lng: number | null;
  nama_daerah: string | null;
  link_maps: string | null;
  personel_json: string;
  /** Kolom lama (pilihan pertama); sumber utama = activity_report_options. */
  jenis_id: string | null;
  divisi_id: string | null;
  /** Hasil SELECT mentah (dipisah \x1f), diisi ke daftar di bawah oleh hydrateReport. */
  jenis_ids_raw?: string | null;
  jenis_names_raw?: string | null;
  divisi_ids_raw?: string | null;
  divisi_names_raw?: string | null;
  jenis_ids: string[];
  jenis_names: string[];
  divisi_ids: string[];
  divisi_names: string[];
  /** Nama digabung "A, B" untuk tampilan/PDF (null bila kosong). */
  jenis_name: string | null;
  divisi_name: string | null;
  detail: string;
  is_demo: number;
  created_by: string | null;
  created_at: string;
  updated_at: string;
  creator_name: string | null;
  creator_rank: string | null;
  creator_role: string | null;
}

export const OPTION_SEPARATOR = "\u001f";

/** Kolom SELECT daftar jenis & divisi per laporan (urut sesuai pilihan). Butuh alias tabel "r". */
export const REPORT_OPTION_COLUMNS = (["jenis", "divisi"] as const)
  .map(
    (kind) => `(SELECT group_concat(option_id, char(31)) FROM (SELECT x.option_id FROM activity_report_options x
        WHERE x.report_id = r.id AND x.kind = '${kind}' ORDER BY x.sort_order)) AS ${kind}_ids_raw,
      (SELECT group_concat(name, char(31)) FROM (SELECT o.name FROM activity_report_options x JOIN activity_options o ON o.id = x.option_id
        WHERE x.report_id = r.id AND x.kind = '${kind}' ORDER BY x.sort_order)) AS ${kind}_names_raw`
  )
  .join(",\n      ");

function splitRaw(value: string | null | undefined): string[] {
  return value ? value.split(OPTION_SEPARATOR).filter(Boolean) : [];
}

/** Isi daftar jenis/divisi dari kolom mentah hasil SELECT. */
export function hydrateReport<T extends ActivityReportRow>(row: T): T {
  row.jenis_ids = splitRaw(row.jenis_ids_raw);
  row.jenis_names = splitRaw(row.jenis_names_raw);
  row.divisi_ids = splitRaw(row.divisi_ids_raw);
  row.divisi_names = splitRaw(row.divisi_names_raw);
  row.jenis_name = row.jenis_names.length ? row.jenis_names.join(", ") : null;
  row.divisi_name = row.divisi_names.length ? row.divisi_names.join(", ") : null;
  return row;
}

/** Simpan pilihan jenis & divisi laporan (menimpa pilihan lama). Panggil di dalam transaksi. */
export function saveReportOptions(app: FastifyInstance, reportId: string, jenisIds: string[], divisiIds: string[]): void {
  app.sqlite.prepare("DELETE FROM activity_report_options WHERE report_id = ?").run(reportId);
  const insert = app.sqlite.prepare("INSERT OR IGNORE INTO activity_report_options (report_id, option_id, kind, sort_order) VALUES (?, ?, ?, ?)");
  jenisIds.forEach((id, index) => insert.run(reportId, id, "jenis", index));
  divisiIds.forEach((id, index) => insert.run(reportId, id, "divisi", index));
  app.sqlite
    .prepare("UPDATE activity_reports SET jenis_id = ?, divisi_id = ? WHERE id = ?")
    .run(jenisIds[0] ?? null, divisiIds[0] ?? null, reportId);
}

export function photoDto(row: ActivityPhotoRow) {
  return {
    id: row.id,
    width: row.width,
    height: row.height,
    url: `/api/activity-photos/${row.id}/full`,
    thumbUrl: `/api/activity-photos/${row.id}/thumb`
  };
}

/**
 * Rapikan foto dokumentasi: putar sesuai EXIF, buang seluruh metadata
 * (termasuk lokasi GPS kamera), kecilkan ke maks 1920 px, simpan JPEG + thumbnail.
 */
export async function storeActivityPhoto(
  app: FastifyInstance,
  buffer: Buffer,
  actorId: string,
  options: { reportId?: string | null; sortOrder?: number } = {}
): Promise<ActivityPhotoRow> {
  let full: { data: Buffer; info: OutputInfo };
  let thumb: Buffer;
  try {
    const source = sharp(buffer, { failOn: "error", animated: false, limitInputPixels: MAX_INPUT_PIXELS });
    full = await source
      .clone()
      .rotate()
      .resize({ width: FULL_SIZE, height: FULL_SIZE, fit: "inside", withoutEnlargement: true })
      .jpeg({ quality: 82, mozjpeg: true })
      .toBuffer({ resolveWithObject: true });
    thumb = await source
      .clone()
      .rotate()
      .resize({ width: THUMB_SIZE, height: THUMB_SIZE, fit: "inside", withoutEnlargement: true })
      .jpeg({ quality: 76, mozjpeg: true })
      .toBuffer();
  } catch {
    throw badRequest("File bukan gambar yang didukung (gunakan JPG, PNG, atau WEBP).");
  }
  const id = randomUUID();
  const month = new Date().toISOString().slice(0, 7);
  const filePath = `activity/${month}/${id}.jpg`;
  const thumbPath = `activity/${month}/${id}.thumb.jpg`;
  writeBuffer(app.config, filePath, full.data);
  writeBuffer(app.config, thumbPath, thumb);
  const row: ActivityPhotoRow = {
    id,
    report_id: options.reportId ?? null,
    file_path: filePath,
    thumb_path: thumbPath,
    width: full.info.width,
    height: full.info.height,
    size_bytes: full.data.length,
    sort_order: options.sortOrder ?? 0,
    created_by: actorId,
    created_at: new Date().toISOString()
  };
  app.sqlite
    .prepare(
      `INSERT INTO activity_photos (id, unit_id, report_id, file_path, thumb_path, width, height, size_bytes,
         sort_order, created_by, created_at)
       VALUES (@id, @unit, @report_id, @file_path, @thumb_path, @width, @height, @size_bytes, @sort_order,
         @created_by, @created_at)`
    )
    .run({ ...row, unit: DEFAULT_UNIT_ID });
  return row;
}

export function deletePhotoFiles(app: FastifyInstance, rows: Array<Pick<ActivityPhotoRow, "file_path" | "thumb_path">>): void {
  for (const row of rows) {
    removeFile(app.config, row.file_path);
    removeFile(app.config, row.thumb_path);
  }
}

export function photosOf(app: FastifyInstance, reportIds: string[]): Map<string, ActivityPhotoRow[]> {
  const map = new Map<string, ActivityPhotoRow[]>();
  if (reportIds.length === 0) return map;
  const rows = app.sqlite
    .prepare(
      `SELECT * FROM activity_photos WHERE report_id IN (${reportIds.map(() => "?").join(",")})
       ORDER BY sort_order, created_at`
    )
    .all(...reportIds) as ActivityPhotoRow[];
  for (const row of rows) {
    const list = map.get(row.report_id ?? "") ?? [];
    list.push(row);
    map.set(row.report_id ?? "", list);
  }
  return map;
}

/** Hapus foto yang diunggah tapi tidak pernah dipakai di laporan. */
export function sweepStagedActivityPhotos(app: FastifyInstance, now = Date.now()): number {
  const cutoff = new Date(now - STAGED_TTL_MS).toISOString();
  const rows = app.sqlite
    .prepare("SELECT id, file_path, thumb_path FROM activity_photos WHERE report_id IS NULL AND created_at < ?")
    .all(cutoff) as Array<Pick<ActivityPhotoRow, "id" | "file_path" | "thumb_path">>;
  if (rows.length === 0) return 0;
  deletePhotoFiles(app, rows);
  const remove = app.sqlite.prepare("DELETE FROM activity_photos WHERE id = ?");
  app.sqlite.transaction(() => {
    for (const row of rows) remove.run(row.id);
  })();
  return rows.length;
}

// ------------------------------------------------------------------ data demo

const DEMO_ITEMS: Array<{
  kegiatan: string;
  lokasi: string;
  detail: string;
  daysAgo: number;
  photos: number;
  hue: number;
  jam?: [string, string];
  /** Titik perkiraan (demo) di sekitar Teluknaga & alamat umum. */
  pos?: [number, number, string];
  personel?: string[];
  /** Id bawaan dari migrasi 0021 (diabaikan bila sudah dihapus admin). */
  jenis?: string | string[];
  divisi?: string | string[];
}> = [
  {
    kegiatan: "Patroli dialogis malam hari",
    jenis: "jenis-patroli",
    divisi: "divisi-samapta",
    personel: ["KANIT SAMAPTA POLSEK TELUKNAGA", "BRIPKA (ANGGOTA SAMAPTA)", "BRIGADIR (ANGGOTA SAMAPTA)"],
    pos: [-6.0712, 106.6411, "Kp. Melayu Barat, Kec. Teluknaga, Kabupaten Tangerang, Banten"],
    jam: ["21:00", "23:30"],
    lokasi: "Pos Kamling Kp. Melayu Barat, Teluknaga",
    detail:
      "Melaksanakan patroli dialogis bersama warga di pos kamling. Menyampaikan himbauan kamtibmas terkait pencurian kendaraan bermotor dan pentingnya ronda malam. Situasi aman dan kondusif.",
    daysAgo: 0,
    photos: 3,
    hue: 215
  },
  {
    kegiatan: "Pengaturan lalu lintas pagi",
    jenis: "jenis-gatur",
    divisi: "divisi-lantas",
    pos: [-6.0835, 106.6382, "Jl. Raya Teluknaga, Kec. Teluknaga, Kabupaten Tangerang, Banten"],
    jam: ["06:30", "08:00"],
    lokasi: "Simpang Jl. Raya Teluknaga",
    detail:
      "Melaksanakan pengaturan lalu lintas pada jam berangkat sekolah dan kerja untuk mengurai kepadatan di persimpangan. Arus lalu lintas ramai lancar.",
    daysAgo: 1,
    photos: 2,
    hue: 30
  },
  {
    kegiatan: "Sambang Bhabinkamtibmas ke kantor desa",
    jenis: "jenis-sambang",
    divisi: "divisi-binmas",
    personel: ["BHABINKAMTIBMAS DESA LEMO"],
    pos: [-6.0428, 106.665, "Desa Lemo, Kec. Teluknaga, Kabupaten Tangerang, Banten"],
    jam: ["09:00", "11:00"],
    lokasi: "Kantor Desa Lemo",
    detail:
      "Silaturahmi dengan perangkat desa membahas persiapan pengamanan kegiatan warga akhir pekan serta pendataan titik rawan banjir.",
    daysAgo: 2,
    photos: 2,
    hue: 145
  },
  {
    kegiatan: "Penyuluhan bahaya narkoba",
    jenis: "jenis-penyuluhan",
    divisi: "divisi-binmas",
    personel: ["KANIT BINMAS POLSEK TELUKNAGA", "ANGGOTA UNIT BINMAS", "ANGGOTA UNIT RESKRIM"],
    pos: [-6.079, 106.6455, "Kec. Teluknaga, Kabupaten Tangerang, Banten"],
    jam: ["08:00", "10:30"],
    lokasi: "Aula sekolah menengah, Teluknaga",
    detail:
      "Memberikan penyuluhan kepada pelajar tentang bahaya narkoba dan kenakalan remaja, dilanjutkan sesi tanya jawab. Diikuti sekitar 120 siswa.",
    daysAgo: 4,
    photos: 4,
    hue: 275
  },
  {
    kegiatan: "Pengamanan ibadah Minggu",
    jenis: "jenis-pam",
    divisi: "divisi-samapta",
    personel: ["PAMAPTA POLSEK TELUKNAGA", "ANGGOTA SAMAPTA (2 PERSONEL)"],
    pos: [-6.068, 106.647, "Kp. Melayu Timur, Kec. Teluknaga, Kabupaten Tangerang, Banten"],
    jam: ["07:00", "10:00"],
    lokasi: "Rumah ibadah di Desa Kp. Melayu Timur",
    detail: "Melaksanakan pengamanan dan pengaturan parkir kendaraan jemaat selama ibadah berlangsung. Kegiatan berjalan aman dan tertib.",
    daysAgo: 6,
    photos: 2,
    hue: 0
  },
  {
    kegiatan: "Jumat Curhat bersama warga",
    jenis: ["jenis-curhat", "jenis-sambang"],
    divisi: ["divisi-pimpinan", "divisi-binmas"],
    personel: ["KAPOLSEK TELUKNAGA", "KANIT BINMAS", "BHABINKAMTIBMAS DESA BABAKAN ASEM"],
    pos: [-6.0905, 106.627, "Desa Babakan Asem, Kec. Teluknaga, Kabupaten Tangerang, Banten"],
    jam: ["13:30", "15:30"],
    lokasi: "Balai warga Desa Babakan Asem",
    detail:
      "Menampung keluhan warga terkait balap liar dan parkir liar di sekitar pasar. Disepakati patroli rutin pada malam akhir pekan.",
    daysAgo: 9,
    photos: 3,
    hue: 190
  },
  {
    kegiatan: "Patroli pantai dan kawasan wisata",
    jenis: "jenis-patroli",
    divisi: "divisi-samapta",
    pos: [-6.0185, 106.656, "Desa Tanjung Pasir, Kec. Teluknaga, Kabupaten Tangerang, Banten"],
    jam: ["15:00", "17:30"],
    lokasi: "Kawasan wisata Tanjung Pasir",
    detail: "Patroli di kawasan wisata pantai, menghimbau pengunjung menjaga barang bawaan dan tidak berenang di area berbahaya.",
    daysAgo: 13,
    photos: 3,
    hue: 200
  },
  {
    kegiatan: "Pengamanan unjuk rasa damai",
    jenis: "jenis-pam",
    divisi: ["divisi-intelkam", "divisi-samapta"],
    jam: ["10:00", "13:00"],
    lokasi: "Depan kantor kecamatan",
    detail: "Mengamankan penyampaian aspirasi warga. Massa membubarkan diri dengan tertib setelah diterima perwakilan kecamatan.",
    daysAgo: 18,
    photos: 2,
    hue: 10
  },
  {
    kegiatan: "Bakti sosial pembagian sembako",
    jenis: "jenis-baksos",
    divisi: "divisi-binmas",
    jam: ["08:30", "12:00"],
    lokasi: "Desa Muara",
    detail: "Membagikan paket sembako kepada warga kurang mampu dan nelayan terdampak cuaca buruk bekerja sama dengan pemerintah desa.",
    daysAgo: 27,
    photos: 4,
    hue: 50
  },
  {
    kegiatan: "Sosialisasi penerimaan anggota Polri",
    jenis: "jenis-penyuluhan",
    divisi: "divisi-humas",
    jam: ["09:00", "11:30"],
    lokasi: "Sekolah menengah atas, Teluknaga",
    detail: "Menyampaikan informasi persyaratan dan tahapan penerimaan anggota Polri serta menegaskan proses seleksi bersih tanpa pungutan.",
    daysAgo: 41,
    photos: 2,
    hue: 230
  },
  {
    kegiatan: "Patroli rawan banjir",
    jenis: "jenis-patroli",
    divisi: "divisi-samapta",
    jam: ["19:00", "22:00"],
    lokasi: "Bantaran kali Desa Bojong Renged",
    detail: "Memantau ketinggian air dan menyiapkan jalur evakuasi bersama relawan desa. Ketinggian air normal.",
    daysAgo: 66,
    photos: 2,
    hue: 180
  },
  {
    kegiatan: "Pengamanan malam pergantian tahun",
    jenis: "jenis-pam",
    divisi: "divisi-samapta",
    jam: ["20:00", "02:00"],
    lokasi: "Jalan protokol Teluknaga",
    detail: "Pengamanan dan pengaturan arus lalu lintas malam pergantian tahun bersama unsur TNI dan Satpol PP. Situasi aman terkendali.",
    daysAgo: 340,
    photos: 3,
    hue: 300
  }
];

function escapeXml(value: string): string {
  return value.replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" })[char] ?? char);
}

/** Gambar ilustrasi sederhana untuk foto demo (bukan foto asli). */
async function demoImage(title: string, hue: number, index: number): Promise<Buffer> {
  const sky = `hsl(${hue}, 55%, ${68 - index * 4}%)`;
  const ground = `hsl(${(hue + 40) % 360}, 35%, ${38 + index * 3}%)`;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="960" viewBox="0 0 1280 960">
    <defs><linearGradient id="s" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${sky}"/><stop offset="1" stop-color="#ffffff"/></linearGradient></defs>
    <rect width="1280" height="960" fill="url(#s)"/>
    <circle cx="${980 - index * 120}" cy="210" r="90" fill="#fff6c9" opacity="0.85"/>
    <path d="M0 640 Q 320 ${520 + index * 20} 640 620 T 1280 600 V 960 H 0 Z" fill="${ground}"/>
    <rect x="${180 + index * 140}" y="470" width="220" height="190" fill="#f4efe6"/><path d="M${160 + index * 140} 480 L ${290 + index * 140} 380 L ${420 + index * 140} 480 Z" fill="#b5523b"/>
    <rect x="0" y="820" width="1280" height="140" fill="rgba(0,0,0,0.55)"/>
    <text x="40" y="875" font-family="sans-serif" font-size="44" font-weight="700" fill="#ffffff">${escapeXml(title)}</text>
    <text x="40" y="925" font-family="sans-serif" font-size="30" fill="#ffd9a8">FOTO DEMO ${index + 1} - bukan dokumentasi asli</text>
  </svg>`;
  return sharp(Buffer.from(svg)).resize(960, 720).jpeg({ quality: 80 }).toBuffer();
}

function localDate(daysAgo: number, timeZone: string): string {
  const date = new Date(Date.now() - daysAgo * 86_400_000);
  return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(date);
}

export function demoCount(app: FastifyInstance): number {
  return (
    app.sqlite.prepare("SELECT COUNT(*) AS n FROM activity_reports WHERE unit_id = ? AND is_demo = 1").get(DEFAULT_UNIT_ID) as {
      n: number;
    }
  ).n;
}

/** Nyalakan data demo: buat contoh laporan kegiatan beserta foto ilustrasi. */
export async function enableActivityDemo(app: FastifyInstance, actorId: string, timeZone: string): Promise<number> {
  if (demoCount(app) > 0) return demoCount(app);
  const officers = app.sqlite
    .prepare("SELECT id FROM officers WHERE unit_id = ? AND active = 1 ORDER BY username")
    .all(DEFAULT_UNIT_ID) as Array<{ id: string }>;
  const insert = app.sqlite.prepare(
    `INSERT INTO activity_reports (id, unit_id, kegiatan, lokasi, tanggal, jam_mulai, jam_selesai, lat, lng, nama_daerah,
       link_maps, personel_json, jenis_id, divisi_id, detail, is_demo, created_by, updated_by, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?)`
  );
  const activeOptions = new Set(
    (app.sqlite.prepare("SELECT id FROM activity_options WHERE unit_id = ? AND active = 1").all(DEFAULT_UNIT_ID) as Array<{ id: string }>).map(
      (row) => row.id
    )
  );
  const pick = (value: string | string[] | undefined) => (Array.isArray(value) ? value : value ? [value] : []).filter((id) => activeOptions.has(id));
  for (const [index, item] of DEMO_ITEMS.entries()) {
    const id = randomUUID();
    const author = officers[index % Math.max(1, officers.length)]?.id ?? actorId;
    const createdAt = new Date(Date.now() - item.daysAgo * 86_400_000).toISOString();
    insert.run(
      id,
      DEFAULT_UNIT_ID,
      item.kegiatan,
      item.lokasi,
      localDate(item.daysAgo, timeZone),
      item.jam?.[0] ?? null,
      item.jam?.[1] ?? null,
      item.pos?.[0] ?? null,
      item.pos?.[1] ?? null,
      item.pos?.[2] ?? null,
      item.pos ? `https://www.google.com/maps?q=${item.pos[0]},${item.pos[1]}` : null,
      JSON.stringify(item.personel ?? []),
      null,
      null,
      item.detail,
      author,
      author,
      createdAt,
      createdAt
    );
    saveReportOptions(app, id, pick(item.jenis), pick(item.divisi));
    await Promise.all(
      Array.from({ length: item.photos }, async (_, photo) =>
        storeActivityPhoto(app, await demoImage(item.kegiatan, item.hue, photo), author, { reportId: id, sortOrder: photo })
      )
    );
  }
  return demoCount(app);
}

/** Matikan data demo: hapus semua laporan demo beserta fotonya. */
export function disableActivityDemo(app: FastifyInstance): number {
  const photos = app.sqlite
    .prepare(
      `SELECT p.file_path, p.thumb_path FROM activity_photos p JOIN activity_reports r ON r.id = p.report_id
       WHERE r.unit_id = ? AND r.is_demo = 1`
    )
    .all(DEFAULT_UNIT_ID) as Array<Pick<ActivityPhotoRow, "file_path" | "thumb_path">>;
  const result = app.sqlite.prepare("DELETE FROM activity_reports WHERE unit_id = ? AND is_demo = 1").run(DEFAULT_UNIT_ID);
  deletePhotoFiles(app, photos);
  return result.changes;
}
