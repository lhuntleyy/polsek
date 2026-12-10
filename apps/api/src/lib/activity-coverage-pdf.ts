import type { FastifyInstance } from "fastify";
import { geometryCenter, type GeoPolygon } from "@sigap/core";
import { readLetterhead } from "../routes/police-reports.js";
import type { Coverage, CoverageArea } from "./activity-coverage.js";
import {
  HEAD,
  INK,
  LINE,
  M,
  MUTED,
  SHORT,
  bottom,
  countTables,
  createDoc,
  ensure,
  footers,
  kop,
  longDate,
  oneLine,
  signature,
  width,
  type Doc
} from "./activity-pdf.js";
import { readSettings } from "./settings.js";
import { renderPointsMap, type MapArea, type MapPoint } from "./static-map.js";

/** Warna titik per jenis kegiatan (urut dari yang terbanyak); sisanya abu-abu. */
const PALETTE = ["#d7263d", "#1d4ed8", "#059669", "#d97706", "#7c3aed", "#0891b2", "#db2777", "#65a30d"];
const OTHER = "#6b7280";
const COVERED = "#047857";
const UNCOVERED = "#b91c1c";

function shortDate(date: string | null): string {
  return date ? SHORT.format(new Date(`${date}T00:00:00Z`)) : "-";
}

function percent(part: number, whole: number): string {
  if (whole === 0) return "0%";
  const value = (part / whole) * 100;
  return `${value >= 10 || value === 0 ? Math.round(value) : value.toFixed(1).replace(".", ",")}%`;
}

function heading(doc: Doc, text: string, space = 120): void {
  ensure(doc, space);
  doc.moveDown(0.6);
  doc.font("Helvetica-Bold").fontSize(11).fillColor(INK).text(text, M, doc.y);
  doc.moveDown(0.35);
}

function statBoxes(doc: Doc, boxes: Array<[string, string, string?]>): void {
  const gap = 8;
  const boxWidth = (width(doc) - gap * (boxes.length - 1)) / boxes.length;
  const top = doc.y;
  boxes.forEach(([label, value, note], index) => {
    const x = M + index * (boxWidth + gap);
    doc.roundedRect(x, top, boxWidth, 52, 6).lineWidth(0.6).strokeColor(LINE).stroke();
    doc.font("Helvetica").fontSize(8).fillColor(MUTED).text(label, x + 8, top + 7, { width: boxWidth - 16, lineBreak: false });
    doc.font("Helvetica-Bold").fontSize(15).fillColor(INK).text(value, x + 8, top + 19, { width: boxWidth - 16, lineBreak: false });
    if (note) doc.font("Helvetica").fontSize(7.5).fillColor(MUTED).text(note, x + 8, top + 38, { width: boxWidth - 16, lineBreak: false });
  });
  doc.y = top + 64;
  doc.x = M;
}

/** Baris kecamatan: nama, bilah persentase, keterangan angka. */
function kecamatanBars(doc: Doc, coverage: Coverage): void {
  const labelWidth = 120;
  const noteWidth = 170;
  const barWidth = width(doc) - labelWidth - noteWidth - 16;
  for (const row of coverage.kecamatan) {
    ensure(doc, 22);
    const y = doc.y;
    const ratio = row.areas ? row.covered / row.areas : 0;
    doc.font("Helvetica-Bold").fontSize(9.5).fillColor(INK).text(oneLine(row.name), M, y + 2, { width: labelWidth, lineBreak: false, ellipsis: true });
    const barX = M + labelWidth + 8;
    doc.roundedRect(barX, y + 2, barWidth, 11, 3).fill("#e5e7eb");
    if (ratio > 0) doc.roundedRect(barX, y + 2, Math.max(6, barWidth * ratio), 11, 3).fill(ratio >= 1 ? COVERED : "#10b981");
    doc
      .font("Helvetica")
      .fontSize(8.5)
      .fillColor(INK)
      .text(`${row.covered} dari ${row.areas} desa/kel (${percent(row.covered, row.areas)}) - ${row.count} kegiatan`, barX + barWidth + 8, y + 3, {
        width: noteWidth,
        lineBreak: false
      });
    doc.y = y + 20;
  }
  doc.x = M;
}

function legend(doc: Doc, entries: Array<{ color: string; label: string; shape: "dot" | "box" }>): void {
  let x = M;
  let y = doc.y;
  doc.font("Helvetica").fontSize(8);
  for (const entry of entries) {
    const textWidth = doc.widthOfString(entry.label);
    if (x + textWidth + 22 > M + width(doc)) {
      x = M;
      y += 13;
    }
    if (entry.shape === "dot") doc.circle(x + 5, y + 5, 4).fill(entry.color);
    else doc.rect(x, y + 1, 10, 8).fillOpacity(0.35).fill(entry.color).fillOpacity(1).rect(x, y + 1, 10, 8).lineWidth(0.8).strokeColor(entry.color).stroke();
    doc.fillColor(INK).text(entry.label, x + 14, y + 1, { lineBreak: false });
    x += textWidth + 28;
  }
  doc.y = y + 16;
  doc.x = M;
}

function areaTable(doc: Doc, areas: CoverageArea[]): void {
  const cols = [
    { header: "No", w: 0.45, align: "center" as const },
    { header: "Kecamatan", w: 1.25 },
    { header: "Desa / Kelurahan", w: 1.85 },
    { header: "Jml", w: 0.55, align: "center" as const },
    { header: "Jenis kegiatan terbanyak", w: 3.1 },
    { header: "Terakhir", w: 1.2 },
    { header: "Status", w: 1.45, align: "center" as const }
  ];
  const total = cols.reduce((sum, col) => sum + col.w, 0);
  const widths = cols.map((col) => (col.w / total) * width(doc));
  const pad = 4;
  const drawHeader = () => {
    const y = doc.y;
    doc.rect(M, y, width(doc), 18).fill(HEAD);
    let x = M;
    doc.font("Helvetica-Bold").fontSize(8).fillColor("#ffffff");
    cols.forEach((col, index) => {
      doc.text(col.header, x + pad, y + 5, { width: (widths[index] ?? 0) - pad * 2, align: col.align ?? "left", lineBreak: false });
      x += widths[index] ?? 0;
    });
    doc.y = y + 18;
  };
  ensure(doc, 60);
  drawHeader();
  areas.forEach((area, index) => {
    const top = [...area.byJenis.entries()]
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], "id"))
      .slice(0, 3)
      .map(([name, count]) => `${oneLine(name)} (${count})`)
      .join(", ");
    const cells = [
      String(index + 1),
      oneLine(area.kecamatan),
      `${area.jenis === "kelurahan" ? "Kel." : "Desa"} ${oneLine(area.name)}`,
      String(area.count),
      top || "-",
      shortDate(area.last),
      area.count > 0 ? "TERCAKUP" : "BELUM"
    ];
    doc.font("Helvetica").fontSize(8.5);
    const height = Math.max(...cells.map((cell, i) => doc.heightOfString(cell, { width: (widths[i] ?? 0) - pad * 2 }))) + 8;
    if (doc.y + height > bottom(doc)) {
      doc.addPage();
      drawHeader();
    }
    const y = doc.y;
    if (area.count === 0) doc.rect(M, y, width(doc), height).fill("#fdecec");
    else if (index % 2) doc.rect(M, y, width(doc), height).fill("#f3f4f6");
    let x = M;
    cells.forEach((cell, i) => {
      const isStatus = i === cells.length - 1;
      doc
        .font(isStatus || i === 3 ? "Helvetica-Bold" : "Helvetica")
        .fontSize(8.5)
        .fillColor(isStatus ? (area.count > 0 ? COVERED : UNCOVERED) : INK)
        .text(cell, x + pad, y + 4, { width: (widths[i] ?? 0) - pad * 2, align: cols[i]?.align ?? "left" });
      x += widths[i] ?? 0;
    });
    doc.moveTo(M, y + height).lineTo(M + width(doc), y + height).lineWidth(0.4).strokeColor(LINE).stroke();
    doc.y = y + height;
  });
  doc.x = M;
}

/** PDF cakupan wilayah kegiatan: desa/kelurahan mana yang sudah & belum tersentuh. */
export async function buildActivityCoveragePdf(
  app: FastifyInstance,
  coverage: Coverage,
  options: { from: string; to: string; filterLabel?: string | null }
): Promise<Buffer> {
  const settings = readSettings(app.db, app.config);
  const letterhead = readLetterhead(app);
  const range = options.from === options.to ? longDate(options.from) : `${longDate(options.from)} s.d. ${longDate(options.to)}`;

  // ---- peta sebaran (warna titik per jenis kegiatan)
  const colorOf = new Map<string, string>();
  coverage.byJenis.slice(0, PALETTE.length).forEach((group, index) => colorOf.set(group.name, PALETTE[index] as string));
  const points: MapPoint[] = coverage.reports
    .filter((report) => report.lat !== null && report.lng !== null)
    .map((report) => ({
      lat: report.lat as number,
      lng: report.lng as number,
      // Kegiatan berjenis ganda memakai warna jenis pertamanya.
      color: colorOf.get(report.jenis_names[0] ?? "Tanpa jenis") ?? OTHER
    }));
  const shaped = coverage.areas.filter((area) => area.geometry);
  const mapAreas: MapArea[] = shaped.map((area) => ({
    geometry: area.geometry as GeoPolygon,
    fill: area.count > 0 ? "rgba(4,120,87,0.22)" : "rgba(185,28,28,0.12)",
    stroke: area.count > 0 ? COVERED : UNCOVERED,
    label: shaped.length <= 40 ? area.name : undefined,
    center: geometryCenter(area.geometry as GeoPolygon)
  }));
  const mapPng = points.length || mapAreas.length ? await renderPointsMap(app, points, mapAreas, { width: 1200, height: 820 }) : null;

  const { doc, done } = createDoc(`Cakupan Wilayah Kegiatan ${range}`);
  kop(app, doc, true);
  doc.font("Helvetica-Bold").fontSize(14).fillColor(INK).text("LAPORAN CAKUPAN WILAYAH KEGIATAN", M, doc.y, {
    width: width(doc),
    align: "center",
    underline: true
  });
  doc.fontSize(10.5).text(oneLine(settings.unitName).toUpperCase(), { width: width(doc), align: "center" });
  doc.font("Helvetica").fontSize(10).fillColor(MUTED).text(`Periode ${range}`, { width: width(doc), align: "center" });
  if (options.filterLabel) doc.fontSize(9).text(oneLine(options.filterLabel), { width: width(doc), align: "center" });
  doc.moveDown(0.8);

  const targetCount = coverage.areas.length;
  const covered = coverage.areas.filter((area) => area.count > 0);
  const uncovered = coverage.areas.filter((area) => area.count === 0);
  statBoxes(doc, [
    ["Jumlah kegiatan", String(coverage.total), `${coverage.mapped} terpetakan ke desa/kel`],
    ["Desa / kel tercakup", `${covered.length} / ${targetCount}`, "minimal 1 kegiatan"],
    ["Persentase cakupan", percent(covered.length, targetCount), "dari seluruh wilkum"],
    ["Belum tersentuh", `${uncovered.length} desa/kel`, uncovered.length ? "perlu tindak lanjut" : "semua tercakup"]
  ]);

  if (coverage.source === "none") {
    doc
      .font("Helvetica-Oblique")
      .fontSize(10)
      .fillColor(INK)
      .text(
        "Daftar desa/kelurahan wilkum belum tersedia. Sinkronkan menu Data Wilayah (atau isi wilayah peta di menu Sistem) agar cakupan dapat dihitung.",
        M,
        doc.y,
        { width: width(doc), align: "center" }
      );
    doc.moveDown(1);
  } else {
    heading(doc, "I. CAKUPAN PER KECAMATAN", 80);
    kecamatanBars(doc, coverage);
  }

  // ---- peta
  heading(doc, "II. PETA SEBARAN KEGIATAN", 380);
  const mapHeight = 330;
  const top = doc.y;
  if (mapPng) {
    doc.image(mapPng, M + 6, top + 6, { fit: [width(doc) - 12, mapHeight], align: "center", valign: "center" });
  } else {
    doc
      .font("Helvetica-Oblique")
      .fontSize(9.5)
      .fillColor(MUTED)
      .text(
        points.length
          ? "Peta tidak dapat dimuat saat dokumen dibuat (server peta tidak terjangkau)."
          : "Belum ada kegiatan berkoordinat pada periode ini. Isi LATLONG / LINK MAPS di laporan agar titiknya tampil di peta.",
        M + 20,
        top + mapHeight / 2 - 6,
        { width: width(doc) - 40, align: "center" }
      );
  }
  doc.roundedRect(M, top, width(doc), mapHeight + 12, 6).lineWidth(0.8).strokeColor(LINE).stroke();
  doc.y = top + mapHeight + 18;
  const legendEntries: Array<{ color: string; label: string; shape: "dot" | "box" }> = [...colorOf.entries()].map(([label, color]) => ({
    color,
    label: oneLine(label),
    shape: "dot"
  }));
  if (coverage.byJenis.length > PALETTE.length) legendEntries.push({ color: OTHER, label: "Jenis lainnya", shape: "dot" });
  if (mapAreas.length) {
    legendEntries.push({ color: COVERED, label: "Wilayah tercakup", shape: "box" }, { color: UNCOVERED, label: "Belum tersentuh", shape: "box" });
  }
  if (legendEntries.length) legend(doc, legendEntries);
  doc
    .font("Helvetica")
    .fontSize(8)
    .fillColor(MUTED)
    .text(
      `Titik = lokasi kegiatan yang memiliki koordinat (${coverage.located} dari ${coverage.total} kegiatan).${
        mapAreas.length ? "" : " Batas wilayah desa belum tersedia, sehingga hanya titik yang digambar."
      }`,
      M,
      doc.y,
      { width: width(doc) }
    );
  doc.fillColor(INK);

  if (coverage.source !== "none") {
    heading(doc, "III. RINCIAN PER DESA / KELURAHAN", 100);
    areaTable(doc, coverage.areas);

    heading(doc, "IV. DESA / KELURAHAN BELUM TERSENTUH KEGIATAN", 70);
    if (uncovered.length === 0) {
      doc.font("Helvetica").fontSize(10).fillColor(INK).text("Seluruh desa/kelurahan wilkum sudah tersentuh kegiatan pada periode ini.", M, doc.y, {
        width: width(doc)
      });
    } else {
      const byKecamatan = new Map<string, string[]>();
      for (const area of uncovered) byKecamatan.set(area.kecamatan, [...(byKecamatan.get(area.kecamatan) ?? []), oneLine(area.name)]);
      for (const [kecamatan, names] of byKecamatan) {
        ensure(doc, 30);
        doc.font("Helvetica-Bold").fontSize(10).fillColor(UNCOVERED).text(`Kec. ${oneLine(kecamatan)} (${names.length}): `, M, doc.y, { continued: true });
        doc.font("Helvetica").fillColor(INK).text(names.join(", "), { width: width(doc) });
        doc.moveDown(0.2);
      }
      doc.font("Helvetica-Oblique").fontSize(8.5).fillColor(MUTED).text("Saran: prioritaskan sambang/patroli ke wilayah di atas pada periode berikutnya.", M, doc.y, {
        width: width(doc)
      });
      doc.fillColor(INK);
    }
  }

  // Judul ikut pindah halaman bersama tabelnya (tabel pendek digambar berdampingan).
  const tableRows = Math.max(coverage.byJenis.length, coverage.byDivisi.length, 1);
  heading(doc, `${coverage.source === "none" ? "III" : "V"}. SEBARAN PER JENIS KEGIATAN & DIVISI / UNIT`, Math.min(60 + tableRows * 16, 320));
  countTables(doc, [
    { title: "Jenis kegiatan", extraHeader: "Desa/kel", rows: coverage.byJenis.map((group) => [oneLine(group.name), group.count, group.areas]) },
    { title: "Divisi / unit", extraHeader: "Desa/kel", rows: coverage.byDivisi.map((group) => [oneLine(group.name), group.count, group.areas]) }
  ]);

  if (coverage.unmapped.length > 0 && coverage.source !== "none") {
    heading(doc, "VI. KEGIATAN BELUM TERPETAKAN KE DESA / KELURAHAN", 80);
    doc
      .font("Helvetica")
      .fontSize(8.5)
      .fillColor(MUTED)
      .text(
        "Kegiatan berikut tidak menyebut nama desa/kelurahan wilkum di NAMA DAERAH / LOKASI dan titiknya tidak berada di batas wilayah yang tersedia. Lengkapi NAMA DAERAH (mis. \"Desa Lemo\") agar ikut terhitung.",
        M,
        doc.y,
        { width: width(doc) }
      );
    doc.moveDown(0.3);
    coverage.unmapped.slice(0, 200).forEach((report, index) => {
      const text = `${index + 1}. ${shortDate(report.tanggal)} - ${oneLine(report.kegiatan)} - ${oneLine(report.nama_daerah) || oneLine(report.lokasi)}`;
      doc.font("Helvetica").fontSize(8.5);
      ensure(doc, doc.heightOfString(text, { width: width(doc) - 8 }) + 2);
      doc.fillColor(INK).text(text, M + 4, doc.y, { width: width(doc) - 8 });
    });
    if (coverage.unmapped.length > 200) {
      doc.font("Helvetica-Oblique").text(`... dan ${coverage.unmapped.length - 200} kegiatan lainnya.`, M + 4, doc.y);
    }
  }

  const today = new Intl.DateTimeFormat("id-ID", { day: "numeric", month: "long", year: "numeric", timeZone: settings.unitTimezone }).format(new Date());
  signature(doc, `${oneLine(letterhead.city) || "Tangerang"}, ${today}`, {
    heading: oneLine(letterhead.kapolsekTitle) || "Mengetahui, KAPOLSEK",
    name: oneLine(letterhead.kapolsekName),
    rank: oneLine(letterhead.kapolsekRank)
  });
  footers(doc, `Cakupan Wilayah Kegiatan - ${oneLine(settings.unitName)} - ${range}`);
  doc.end();
  return done;
}
