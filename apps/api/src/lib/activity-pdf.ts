import { readFileSync } from "node:fs";
import PDFDocument from "pdfkit";
import type { FastifyInstance } from "fastify";
import { readSettings } from "./settings.js";
import { safeJoin } from "./media.js";
import { readLetterhead } from "../routes/police-reports.js";
import type { ActivityPhotoRow, ActivityReportRow } from "./activity.js";
import { renderStaticMap } from "./static-map.js";

export type Doc = PDFKit.PDFDocument;

export const M = 50;
const BOTTOM = 60;
export const INK = "#111111";
export const MUTED = "#5b6470";
export const LINE = "#9aa1ab";
export const HEAD = "#1e293b";

export type RecapPeriod = "mingguan" | "bulanan" | "tahunan" | "rentang";

export interface ReportWithPhotos {
  report: ActivityReportRow;
  photos: ActivityPhotoRow[];
}

export function clean(value: string | null | undefined): string {
  return (value ?? "")
    .replace(/[−–—]/g, "-")
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/\r\n?/g, "\n")
    .replace(/[^\n\x20-\x7e -ÿ]/g, "")
    .trim();
}

export function oneLine(value: string | null | undefined): string {
  return clean(value).replace(/\s+/g, " ");
}

const DAY = new Intl.DateTimeFormat("id-ID", { weekday: "long", day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
export const SHORT = new Intl.DateTimeFormat("id-ID", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
const LONG = new Intl.DateTimeFormat("id-ID", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });

/** "2026-12-07" → "Senin, 7 Desember 2026" (tanggal kalender, tanpa geser zona waktu). */
const ZONE_LABEL: Record<string, string> = {
  "Asia/Jakarta": "WIB",
  "Asia/Pontianak": "WIB",
  "Asia/Makassar": "WITA",
  "Asia/Jayapura": "WIT"
};

/** "08:00" + "10:30" → "08.00 – 10.30 WIB" (melewati tengah malam diberi keterangan). */
export function jamText(mulai: string | null, selesai: string | null, timeZone: string): string {
  const zone = ZONE_LABEL[timeZone] ?? "";
  const fmt = (value: string) => value.replace(":", ".");
  if (!mulai && !selesai) return "-";
  if (mulai && !selesai) return `${fmt(mulai)} ${zone} - selesai`.trim();
  if (!mulai && selesai) return `s.d. ${fmt(selesai as string)} ${zone}`.trim();
  const overnight = (selesai as string) < (mulai as string) ? " (hari berikutnya)" : "";
  return `${fmt(mulai as string)} - ${fmt(selesai as string)} ${zone}${overnight}`.replace(/\s+/g, " ").trim();
}

export function hariTanggal(date: string): string {
  return DAY.format(new Date(`${date}T00:00:00Z`));
}

export function longDate(date: string): string {
  return LONG.format(new Date(`${date}T00:00:00Z`));
}

export function width(doc: Doc): number {
  return doc.page.width - M * 2;
}

export function bottom(doc: Doc): number {
  return doc.page.height - BOTTOM;
}

export function ensure(doc: Doc, height: number): void {
  if (doc.y + height > bottom(doc)) doc.addPage();
}

export function createDoc(title: string): { doc: Doc; done: Promise<Buffer> } {
  const doc = new PDFDocument({
    size: "A4",
    margins: { top: 46, left: M, right: M, bottom: BOTTOM },
    bufferPages: true,
    info: { Title: title, Author: "SIGAP" }
  });
  const chunks: Buffer[] = [];
  doc.on("data", (chunk: Buffer) => chunks.push(chunk));
  const done = new Promise<Buffer>((resolve, reject) => {
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);
  });
  return { doc, done };
}

export function kop(app: FastifyInstance, doc: Doc, withLogo: boolean): void {
  const letterhead = readLetterhead(app);
  const kopWidth = 250;
  const top = doc.y;
  doc.fillColor(INK).font("Helvetica-Bold").fontSize(9);
  for (const line of letterhead.lines.filter(Boolean)) {
    doc.text(oneLine(line).toUpperCase(), M, doc.y, { width: kopWidth, align: "center" });
  }
  doc.moveTo(M + 10, doc.y + 2).lineTo(M + kopWidth - 10, doc.y + 2).lineWidth(1).strokeColor(INK).stroke();
  doc.y = Math.max(doc.y + 14, top + 46);
  const match = withLogo ? letterhead.logoDataUrl?.match(/^data:image\/(png|jpeg);base64,(.+)$/) : null;
  if (match) {
    try {
      doc.image(Buffer.from(match[2] ?? "", "base64"), doc.page.width / 2 - 26, doc.y, { fit: [52, 52] });
      doc.y += 58;
    } catch {
      // logo tidak terbaca — lewati
    }
  }
}

export function footers(doc: Doc, label: string): void {
  const range = doc.bufferedPageRange();
  for (let index = 0; index < range.count; index += 1) {
    doc.switchToPage(range.start + index);
    const margin = doc.page.margins.bottom;
    doc.page.margins.bottom = 0;
    doc.font("Helvetica").fontSize(7).fillColor(MUTED);
    doc.text(label, M, doc.page.height - 36, { width: width(doc) - 90, lineBreak: false });
    doc.text(`Halaman ${index + 1} dari ${range.count}`, M, doc.page.height - 36, {
      width: width(doc),
      align: "right",
      lineBreak: false
    });
    doc.page.margins.bottom = margin;
  }
}

function readImage(app: FastifyInstance, relative: string): Buffer | null {
  try {
    return readFileSync(safeJoin(app.config, relative));
  } catch {
    return null;
  }
}

/** Baris "LABEL : nilai" dengan titik dua sejajar. */
function field(doc: Doc, label: string, value: string, labelWidth = 118, link?: string | null): void {
  const valueWidth = width(doc) - labelWidth - 12;
  doc.font("Helvetica").fontSize(10.5);
  const height = Math.max(doc.heightOfString(value || "-", { width: valueWidth }), 13);
  ensure(doc, height + 6);
  const y = doc.y;
  doc.fillColor(INK).font("Helvetica-Bold").fontSize(10.5).text(label, M, y, { width: labelWidth });
  doc.text(":", M + labelWidth, y, { width: 10 });
  if (link) {
    doc.font("Helvetica").fillColor("#1d4ed8").text(value, M + labelWidth + 12, y, { width: valueWidth, link, underline: true });
    doc.fillColor(INK);
  } else {
    doc.font("Helvetica").text(value || "-", M + labelWidth + 12, y, { width: valueWidth });
  }
  doc.y = y + height + 5;
  doc.x = M;
}

/** Foto dokumentasi di dalam kotak berbingkai (kotak ikut terpotong rapi bila pindah halaman). */
function photoBox(
  app: FastifyInstance,
  doc: Doc,
  photos: ActivityPhotoRow[],
  options: { columns: number; cellHeight: number; useThumb: boolean; captions: boolean }
): void {
  const pad = 10;
  const gap = 8;
  const captionHeight = options.captions ? 13 : 0;
  const rowHeight = options.cellHeight + captionHeight;
  const cellWidth = (width(doc) - pad * 2 - gap * (options.columns - 1)) / options.columns;
  const closeBox = (top: number, contentBottom: number) => {
    doc.roundedRect(M, top, width(doc), contentBottom - top + pad, 6).lineWidth(0.8).strokeColor(LINE).stroke();
  };

  if (photos.length === 0) {
    ensure(doc, 40);
    const top = doc.y;
    doc.font("Helvetica-Oblique").fontSize(9.5).fillColor(MUTED).text("Tidak ada foto dokumentasi.", M + pad, top + pad, {
      width: width(doc) - pad * 2,
      align: "center"
    });
    closeBox(top, doc.y);
    doc.y += pad + 6;
    doc.x = M;
    return;
  }

  ensure(doc, rowHeight + pad * 2);
  let top = doc.y;
  let y = top + pad;
  for (let start = 0; start < photos.length; start += options.columns) {
    if (y + rowHeight + pad > bottom(doc)) {
      closeBox(top, y - gap);
      doc.addPage();
      top = doc.y;
      y = top + pad;
    }
    photos.slice(start, start + options.columns).forEach((photo, offset) => {
      const x = M + pad + offset * (cellWidth + gap);
      doc.rect(x, y, cellWidth, options.cellHeight).lineWidth(0.4).strokeColor("#d1d5db").stroke();
      const image = readImage(app, options.useThumb ? photo.thumb_path : photo.file_path);
      if (image) {
        try {
          doc.image(image, x + 2, y + 2, { fit: [cellWidth - 4, options.cellHeight - 4], align: "center", valign: "center" });
        } catch {
          doc.font("Helvetica-Oblique").fontSize(8).fillColor(MUTED).text("Foto tidak terbaca", x, y + options.cellHeight / 2, {
            width: cellWidth,
            align: "center"
          });
        }
      }
      if (options.captions) {
        doc.font("Helvetica").fontSize(8).fillColor(MUTED).text(`Foto ${start + offset + 1}`, x, y + options.cellHeight + 2, {
          width: cellWidth,
          align: "center"
        });
      }
    });
    y += rowHeight + gap;
  }
  closeBox(top, y - gap);
  doc.y = y - gap + pad + 8;
  doc.x = M;
}

function latLongText(report: ActivityReportRow): string {
  return report.lat !== null && report.lng !== null ? `${report.lat.toFixed(6)}, ${report.lng.toFixed(6)}` : "-";
}

/** Baris LATLONG, NAMA DAERAH, LINK MAPS (yang kosong tetap ditulis "-" agar format seragam). */
function locationFields(doc: Doc, report: ActivityReportRow, labelWidth?: number): void {
  field(doc, "LATLONG", latLongText(report), labelWidth);
  field(doc, "NAMA DAERAH", oneLine(report.nama_daerah) || "-", labelWidth);
  field(doc, "LINK MAPS", oneLine(report.link_maps) || "-", labelWidth, report.link_maps);
}

function personelOf(report: ActivityReportRow): string[] {
  try {
    const parsed = JSON.parse(report.personel_json ?? "[]") as unknown;
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === "string" && item.trim() !== "") : [];
  } catch {
    return [];
  }
}

/** "PERSONEL PELAKSANA TUGAS :" lalu daftar bernomor. */
function personelBlock(doc: Doc, report: ActivityReportRow, fontSize = 10.5): void {
  const list = personelOf(report);
  ensure(doc, 40);
  doc.moveDown(0.3);
  doc.fillColor(INK).font("Helvetica-Bold").fontSize(fontSize).text("PERSONEL PELAKSANA TUGAS :", M, doc.y);
  doc.moveDown(0.15);
  if (list.length === 0) {
    doc.font("Helvetica").fontSize(fontSize).text("-", M + 12, doc.y);
  }
  list.forEach((name, index) => {
    const text = oneLine(name);
    doc.font("Helvetica").fontSize(fontSize);
    const height = doc.heightOfString(text, { width: width(doc) - 34 });
    ensure(doc, height + 2);
    const y = doc.y;
    doc.text(`${index + 1}.`, M + 8, y, { width: 22 });
    doc.text(text, M + 30, y, { width: width(doc) - 34 });
    doc.y = Math.max(doc.y, y + height) + 1;
  });
  doc.x = M;
}

/** Peta jalan lokasi kegiatan di dalam kotak; bila gagal dimuat, tampilkan keterangan. */
function mapBox(doc: Doc, png: Buffer | null, report: ActivityReportRow, height: number): void {
  const pad = 8;
  ensure(doc, height + pad * 2 + 6);
  const top = doc.y;
  if (png) {
    try {
      doc.image(png, M + pad, top + pad, { fit: [width(doc) - pad * 2, height], align: "center", valign: "center" });
    } catch {
      png = null;
    }
  }
  if (!png) {
    doc.font("Helvetica-Oblique").fontSize(9.5).fillColor(MUTED).text(
      `Peta tidak dapat dimuat saat dokumen dibuat. Koordinat: ${latLongText(report)}`,
      M + pad,
      top + height / 2,
      { width: width(doc) - pad * 2, align: "center" }
    );
  }
  doc.roundedRect(M, top, width(doc), height + pad * 2, 6).lineWidth(0.8).strokeColor(LINE).stroke();
  doc.y = top + height + pad * 2 + 8;
  doc.x = M;
  doc.fillColor(INK);
}

/** Tata letak foto: 1 foto besar; 2 & 4 foto dua kolom; 3 atau ≥5 foto tiga kolom. */
function photoLayout(count: number): { columns: number; cellHeight: number } {
  if (count <= 1) return { columns: 1, cellHeight: 280 };
  if (count === 2) return { columns: 2, cellHeight: 180 };
  if (count === 4) return { columns: 2, cellHeight: 150 };
  return { columns: 3, cellHeight: 120 };
}

export function signature(doc: Doc, place: string, lines: { heading: string; name: string; rank: string }): void {
  ensure(doc, 100);
  doc.moveDown(0.9);
  const x = M + width(doc) - 230;
  doc.fillColor(INK).font("Helvetica").fontSize(10);
  doc.text(place, x, doc.y, { width: 230, align: "center" });
  doc.font("Helvetica-Bold").text(lines.heading, x, doc.y, { width: 230, align: "center" });
  doc.moveDown(2.8);
  doc.text(lines.name || "(..............................)", x, doc.y, {
    width: 230,
    align: "center",
    underline: Boolean(lines.name)
  });
  if (lines.rank) doc.font("Helvetica").text(lines.rank, x, doc.y, { width: 230, align: "center" });
}

/** PDF satu laporan kegiatan, sesuai format: KEGIATAN, LOKASI, HARI/TGL, DOKUMENTASI, DETAIL. */
export async function buildActivityPdf(app: FastifyInstance, item: ReportWithPhotos): Promise<Buffer> {
  const { report, photos } = item;
  const mapPng =
    report.lat !== null && report.lng !== null ? await renderStaticMap(app, report.lat, report.lng, { width: 1000, height: 460 }) : null;
  const settings = readSettings(app.db, app.config);
  const { doc, done } = createDoc(`Laporan Kegiatan - ${oneLine(report.kegiatan)}`);
  kop(app, doc, true);

  doc.font("Helvetica-Bold").fontSize(14).fillColor(INK).text("LAPORAN KEGIATAN", M, doc.y, {
    width: width(doc),
    align: "center",
    underline: true
  });
  doc.moveDown(1.2);

  field(doc, "KEGIATAN", oneLine(report.kegiatan));
  field(doc, "JENIS KEGIATAN", oneLine(report.jenis_name) || "-");
  field(doc, "DIVISI / UNIT", oneLine(report.divisi_name) || "-");
  field(doc, "LOKASI", oneLine(report.lokasi));
  field(doc, "HARI / TGL", hariTanggal(report.tanggal));
  field(doc, "JAM", jamText(report.jam_mulai, report.jam_selesai, settings.unitTimezone));
  locationFields(doc, report);
  personelBlock(doc, report);

  ensure(doc, 60);
  doc.moveDown(0.4);
  doc.fillColor(INK).font("Helvetica-Bold").fontSize(10.5).text("DETAIL KEGIATAN :", M, doc.y);
  doc.moveDown(0.3);
  doc.font("Helvetica").fontSize(10.5).text(clean(report.detail) || "-", M, doc.y, {
    width: width(doc),
    align: "justify",
    lineGap: 2
  });

  if (report.lat !== null && report.lng !== null) {
    ensure(doc, 250);
    doc.moveDown(0.9);
    doc.fillColor(INK).font("Helvetica-Bold").fontSize(10.5).text("PETA LOKASI :", M, doc.y);
    doc.moveDown(0.35);
    mapBox(doc, mapPng, report, 215);
  }

  // Judul DOKUMENTASI tidak boleh tertinggal sendirian di bawah halaman.
  const layout = photoLayout(photos.length);
  ensure(doc, (photos.length ? layout.cellHeight + 13 : 30) + 60);
  doc.moveDown(0.9);
  doc.fillColor(INK).font("Helvetica-Bold").fontSize(10.5).text(
    `DOKUMENTASI :${photos.length ? `  (${photos.length} foto)` : ""}`,
    M,
    doc.y
  );
  doc.moveDown(0.35);
  photoBox(app, doc, photos, { ...layout, useThumb: false, captions: photos.length > 1 });

  footers(doc, `Laporan Kegiatan - ${oneLine(settings.unitName)} - dibuat melalui SIGAP`);
  doc.end();
  return done;
}

type CountTable = { title: string; rows: Array<[string, number, number?]>; extraHeader?: string };

/** Satu tabel "nama | (tambahan) | jumlah" selebar `tableWidth` mulai di (x, doc.y). */
function drawCountTable(doc: Doc, table: CountTable, x: number, tableWidth: number, breakable: boolean): number {
  const extra = table.extraHeader ? 62 : 0;
  const nameWidth = tableWidth - 64 - extra;
  let y = doc.y;
  const header = () => {
    doc.rect(x, y, tableWidth, 17).fill(HEAD);
    doc.font("Helvetica-Bold").fontSize(8.5).fillColor("#ffffff");
    doc.text(table.title, x + 5, y + 5, { width: nameWidth, lineBreak: false });
    if (table.extraHeader) doc.text(table.extraHeader, x + tableWidth - 52 - extra, y + 5, { width: extra, align: "right", lineBreak: false });
    doc.text("Jumlah", x + tableWidth - 50, y + 5, { width: 45, align: "right", lineBreak: false });
    y += 17;
  };
  header();
  const rows = table.rows.length ? table.rows : [["-", 0] as [string, number]];
  rows.forEach(([name, value, more], index) => {
    doc.font("Helvetica").fontSize(8.5);
    const height = Math.max(15, doc.heightOfString(name, { width: nameWidth }) + 6);
    if (breakable && y + height > bottom(doc)) {
      doc.addPage();
      y = doc.y;
      header();
    }
    if (index % 2) doc.rect(x, y, tableWidth, height).fill("#f3f4f6");
    doc.fillColor(INK).font("Helvetica").fontSize(8.5).text(name, x + 5, y + 4, { width: nameWidth });
    if (table.extraHeader) {
      doc.text(more === undefined ? "-" : String(more), x + tableWidth - 52 - extra, y + 4, { width: extra, align: "right", lineBreak: false });
    }
    doc.font("Helvetica-Bold").text(String(value), x + tableWidth - 50, y + 4, { width: 45, align: "right", lineBreak: false });
    doc.moveTo(x, y + height).lineTo(x + tableWidth, y + height).lineWidth(0.4).strokeColor(LINE).stroke();
    y += height;
  });
  return y;
}

function countTableHeight(doc: Doc, table: CountTable, tableWidth: number): number {
  const nameWidth = tableWidth - 64 - (table.extraHeader ? 62 : 0);
  doc.font("Helvetica").fontSize(8.5);
  const rows = table.rows.length ? table.rows : [["-", 0]];
  return 17 + rows.reduce((sum, [name]) => sum + Math.max(15, doc.heightOfString(String(name), { width: nameWidth }) + 6), 0);
}

/**
 * Tabel rekap jumlah (mis. per jenis & per divisi): berdampingan bila muat di
 * sisa halaman; bila terlalu panjang, disusun bertumpuk dan boleh pindah halaman.
 */
export function countTables(doc: Doc, tables: CountTable[]): void {
  const gap = 14;
  const sideWidth = (width(doc) - gap * (tables.length - 1)) / tables.length;
  const tallest = Math.max(...tables.map((table) => countTableHeight(doc, table, sideWidth)));
  if (tallest <= bottom(doc) - doc.page.margins.top - 20) {
    ensure(doc, tallest + 4);
    const top = doc.y;
    let maxY = top;
    tables.forEach((table, index) => {
      doc.y = top;
      maxY = Math.max(maxY, drawCountTable(doc, table, M + index * (sideWidth + gap), sideWidth, false));
    });
    doc.y = maxY;
  } else {
    for (const table of tables) {
      ensure(doc, 60);
      doc.y = drawCountTable(doc, table, M, width(doc), true) + 10;
    }
  }
  doc.x = M;
}

const PERIOD_LABEL: Record<RecapPeriod, string> = {
  mingguan: "REKAP MINGGUAN",
  bulanan: "REKAP BULANAN",
  tahunan: "REKAP TAHUNAN",
  rentang: "REKAP PERIODE"
};

/** PDF rekap laporan kegiatan untuk satu periode. */
export async function buildActivityRecapPdf(
  app: FastifyInstance,
  items: ReportWithPhotos[],
  options: { from: string; to: string; period: RecapPeriod; withPhotos: boolean; filterLabel?: string | null }
): Promise<Buffer> {
  // Peta kecil per kegiatan (dibatasi agar rekap tahunan tidak terlalu lama dibuat).
  const maps = new Map<string, Buffer | null>();
  const located = options.withPhotos ? items.filter((item) => item.report.lat !== null && item.report.lng !== null).slice(0, 60) : [];
  for (const item of located) {
    maps.set(item.report.id, await renderStaticMap(app, item.report.lat as number, item.report.lng as number, { width: 900, height: 300 }));
  }
  const letterhead = readLetterhead(app);
  const settings = readSettings(app.db, app.config);
  const range = options.from === options.to ? longDate(options.from) : `${longDate(options.from)} s.d. ${longDate(options.to)}`;
  const { doc, done } = createDoc(`Rekap Laporan Kegiatan ${range}`);
  kop(app, doc, true);

  doc.font("Helvetica-Bold").fontSize(14).fillColor(INK).text("REKAP LAPORAN KEGIATAN", M, doc.y, {
    width: width(doc),
    align: "center",
    underline: true
  });
  doc.fontSize(10.5).text(`${PERIOD_LABEL[options.period]} - ${oneLine(settings.unitName).toUpperCase()}`, {
    width: width(doc),
    align: "center"
  });
  doc.font("Helvetica").fontSize(10).fillColor(MUTED).text(`Periode ${range}`, { width: width(doc), align: "center" });
  if (options.filterLabel) doc.fontSize(9).text(oneLine(options.filterLabel), { width: width(doc), align: "center" });
  doc.moveDown(0.8);

  const photoTotal = items.reduce((sum, item) => sum + item.photos.length, 0);
  const days = new Set(items.map((item) => item.report.tanggal));
  const boxes = [
    ["Jumlah kegiatan", String(items.length)],
    ["Foto dokumentasi", String(photoTotal)],
    ["Hari berkegiatan", String(days.size)]
  ];
  const boxWidth = (width(doc) - 20) / 3;
  const boxY = doc.y;
  boxes.forEach(([label, value], index) => {
    const x = M + index * (boxWidth + 10);
    doc.roundedRect(x, boxY, boxWidth, 44, 6).lineWidth(0.6).strokeColor(LINE).stroke();
    doc.font("Helvetica").fontSize(8.5).fillColor(MUTED).text(label ?? "", x + 10, boxY + 8, { width: boxWidth - 20 });
    doc.font("Helvetica-Bold").fontSize(15).fillColor(INK).text(value ?? "", x + 10, boxY + 20, { width: boxWidth - 20 });
  });
  doc.y = boxY + 58;
  doc.x = M;

  if (items.length === 0) {
    doc.font("Helvetica-Oblique").fontSize(10.5).fillColor(INK).text("Tidak ada laporan kegiatan pada periode ini.", {
      width: width(doc),
      align: "center"
    });
  } else {
    // ---- tabel ringkas
    doc.font("Helvetica-Bold").fontSize(11).fillColor(INK).text("I. DAFTAR KEGIATAN", M, doc.y);
    doc.moveDown(0.3);
    const cols = [
      { header: "No", w: 0.5, align: "center" as const },
      { header: "Hari / Tgl", w: 1.7 },
      { header: "Kegiatan", w: 3.3 },
      { header: "Jenis / Divisi", w: 2.1 },
      { header: "Lokasi", w: 2.9 },
      { header: "Foto", w: 0.6, align: "center" as const }
    ];
    const total = cols.reduce((sum, col) => sum + col.w, 0);
    const widths = cols.map((col) => (col.w / total) * width(doc));
    const pad = 4;
    const drawHeader = () => {
      const y = doc.y;
      doc.rect(M, y, width(doc), 18).fill(HEAD);
      let x = M;
      doc.font("Helvetica-Bold").fontSize(8.5).fillColor("#ffffff");
      cols.forEach((col, index) => {
        doc.text(col.header, x + pad, y + 5, { width: (widths[index] ?? 0) - pad * 2, align: col.align ?? "left" });
        x += widths[index] ?? 0;
      });
      doc.y = y + 18;
    };
    drawHeader();
    items.forEach((item, index) => {
      const cells = [
        String(index + 1),
        [
          SHORT.format(new Date(`${item.report.tanggal}T00:00:00Z`)),
          hariTanggal(item.report.tanggal).split(",")[0],
          item.report.jam_mulai || item.report.jam_selesai
            ? jamText(item.report.jam_mulai, item.report.jam_selesai, settings.unitTimezone).replace(" (hari berikutnya)", " (+1)")
            : null
        ]
          .filter(Boolean)
          .join("\n"),
        oneLine(item.report.kegiatan),
        [oneLine(item.report.jenis_name) || "-", oneLine(item.report.divisi_name)].filter(Boolean).join("\n"),
        oneLine(item.report.lokasi),
        String(item.photos.length)
      ];
      doc.font("Helvetica").fontSize(8.5);
      const height = Math.max(...cells.map((cell, i) => doc.heightOfString(cell, { width: (widths[i] ?? 0) - pad * 2 }))) + 8;
      if (doc.y + height > bottom(doc)) {
        doc.addPage();
        drawHeader();
      }
      const y = doc.y;
      if (index % 2) doc.rect(M, y, width(doc), height).fill("#f3f4f6");
      let x = M;
      doc.fillColor(INK).font("Helvetica").fontSize(8.5);
      cells.forEach((cell, i) => {
        doc.text(cell, x + pad, y + 4, { width: (widths[i] ?? 0) - pad * 2, align: cols[i]?.align ?? "left" });
        x += widths[i] ?? 0;
      });
      doc.moveTo(M, y + height).lineTo(M + width(doc), y + height).lineWidth(0.4).strokeColor(LINE).stroke();
      doc.y = y + height;
    });
    doc.x = M;
    doc.moveDown(1);

    // ---- ringkasan per jenis & divisi
    ensure(doc, 120);
    doc.font("Helvetica-Bold").fontSize(11).fillColor(INK).text("II. RINGKASAN JENIS KEGIATAN & DIVISI / UNIT", M, doc.y);
    doc.moveDown(0.4);
    // Satu kegiatan dengan beberapa jenis/divisi dihitung di setiap jenis/divisi tersebut.
    const count = (pick: (row: ActivityReportRow) => string[], empty: string) => {
      const map = new Map<string, number>();
      for (const item of items) {
        const names = pick(item.report).map(oneLine).filter(Boolean);
        for (const key of names.length ? names : [empty]) map.set(key, (map.get(key) ?? 0) + 1);
      }
      return [...map.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], "id"));
    };
    countTables(doc, [
      { title: "Jenis kegiatan", rows: count((row) => row.jenis_names, "Tanpa jenis") },
      { title: "Divisi / unit", rows: count((row) => row.divisi_names, "Tanpa divisi") }
    ]);
    doc.font("Helvetica-Oblique").fontSize(8).fillColor(MUTED);
    doc.text("Kegiatan dengan lebih dari satu jenis/divisi dihitung pada masing-masing jenis/divisi.", M, doc.y + 4, { width: width(doc) });
    doc.fillColor(INK);
    doc.moveDown(1);

    // ---- rincian per kegiatan
    ensure(doc, 120);
    doc.font("Helvetica-Bold").fontSize(11).fillColor(INK).text("III. RINCIAN KEGIATAN", M, doc.y);
    doc.moveDown(0.4);
    items.forEach((item, index) => {
      ensure(doc, options.withPhotos && item.photos.length ? 230 : 120);
      const y = doc.y;
      doc.rect(M, y, width(doc), 20).fill("#e5e7eb");
      doc.fillColor(INK).font("Helvetica-Bold").fontSize(10).text(`${index + 1}. ${oneLine(item.report.kegiatan).toUpperCase()}`, M + 6, y + 5, {
        width: width(doc) - 12,
        lineBreak: false,
        ellipsis: true
      });
      doc.y = y + 26;
      field(doc, "JENIS", oneLine(item.report.jenis_name) || "-", 92);
      field(doc, "DIVISI / UNIT", oneLine(item.report.divisi_name) || "-", 92);
      field(doc, "LOKASI", oneLine(item.report.lokasi), 92);
      field(doc, "HARI / TGL", hariTanggal(item.report.tanggal), 92);
      field(doc, "JAM", jamText(item.report.jam_mulai, item.report.jam_selesai, settings.unitTimezone), 92);
      locationFields(doc, item.report, 92);
      personelBlock(doc, item.report, 10);
      doc.moveDown(0.3);
      doc.font("Helvetica-Bold").fontSize(10).fillColor(INK).text("DETAIL KEGIATAN :", M, doc.y);
      doc.font("Helvetica").fontSize(10).text(clean(item.report.detail) || "-", M, doc.y, { width: width(doc), align: "justify", lineGap: 1.5 });
      if (maps.has(item.report.id)) {
        ensure(doc, 200);
        doc.moveDown(0.5);
        doc.font("Helvetica-Bold").fontSize(10).fillColor(INK).text("PETA LOKASI :", M, doc.y);
        doc.moveDown(0.3);
        mapBox(doc, maps.get(item.report.id) ?? null, item.report, 150);
      }
      if (options.withPhotos) {
        ensure(doc, item.photos.length ? 140 : 70);
        doc.moveDown(0.5);
        doc.font("Helvetica-Bold").fontSize(10).fillColor(INK).text(
          `DOKUMENTASI :${item.photos.length ? `  (${item.photos.length} foto)` : ""}`,
          M,
          doc.y
        );
        doc.moveDown(0.3);
        photoBox(app, doc, item.photos, { columns: 4, cellHeight: 88, useThumb: true, captions: false });
      }
      doc.moveDown(1);
    });
  }

  const today = new Intl.DateTimeFormat("id-ID", { day: "numeric", month: "long", year: "numeric", timeZone: settings.unitTimezone }).format(new Date());
  signature(doc, `${oneLine(letterhead.city) || "Tangerang"}, ${today}`, {
    heading: oneLine(letterhead.kapolsekTitle) || "Mengetahui, KAPOLSEK",
    name: oneLine(letterhead.kapolsekName),
    rank: oneLine(letterhead.kapolsekRank)
  });
  footers(doc, `Rekap Laporan Kegiatan - ${oneLine(settings.unitName)} - ${range}`);
  doc.end();
  return done;
}
