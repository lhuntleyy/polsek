import PDFDocument from "pdfkit";
import type { FastifyInstance } from "fastify";
import { DEFAULT_UNIT_ID } from "./constants.js";
import { decryptWilayahData } from "./crypto.js";
import { readSettings } from "./settings.js";
import { readLetterhead } from "../routes/police-reports.js";
import { readWilayahSource } from "./wilayah-sync.js";
import type { DesaContacts, Fasilitas, SchoolLevel, WorshipKind } from "./wilayah-parser.js";

type Doc = PDFKit.PDFDocument;

interface DesaRow {
  id: string;
  name: string;
  jenis: string;
  kecamatan: string;
  luas: string | null;
  rt: number | null;
  rw: number | null;
  kk: number | null;
  laki: number | null;
  perempuan: number | null;
  total: number | null;
  lansia: number | null;
  balita: number | null;
  ibu_hamil: number | null;
  fasilitas_json: string;
  counts_json: string;
  warnings_json: string;
  contacts_enc: string | null;
  synced_at: string;
}

interface Desa {
  row: DesaRow;
  fasilitas: Fasilitas;
  counts: { toga: number; sekolah: number; ibadah: number };
  warnings: string[];
  contacts: DesaContacts | null;
}

export interface WilayahReportOptions {
  /** null = seluruh wilayah hukum. */
  kecamatan: string | null;
  /** Sertakan profil tiap desa beserta daftar TOGA, sekolah, dan tempat ibadah. */
  lengkap: boolean;
}

const PAGE = { margin: 42, bottom: 56 };
const COLOR = {
  ink: "#111827",
  text: "#1f2937",
  muted: "#6b7280",
  line: "#9ca3af",
  head: "#1e293b",
  headText: "#ffffff",
  zebra: "#f3f4f6",
  group: "#e5e7eb",
  total: "#fde68a",
  accent: "#c2410c"
};
const SCHOOL_KEYS = ["tk", "sd", "smp", "sma", "smk", "universitas"] as const;
const SCHOOL_LABEL: Record<(typeof SCHOOL_KEYS)[number], string> = {
  tk: "TK",
  sd: "SD",
  smp: "SMP",
  sma: "SMA",
  smk: "SMK",
  universitas: "PT"
};
const WORSHIP_KEYS = ["masjid", "gereja", "vihara", "pura", "klenteng", "lainnya"] as const;
const WORSHIP_LABEL: Record<WorshipKind, string> = {
  masjid: "Masjid",
  musholla: "Musholla",
  gereja: "Gereja",
  vihara: "Vihara",
  pura: "Pura",
  klenteng: "Klenteng",
  lainnya: "Lainnya"
};
const LEVEL_ORDER: SchoolLevel[] = ["TK", "SD", "SMP", "SMA", "SMK", "PT", "Lainnya"];

/** Font standar PDF hanya mendukung WinAnsi: ganti karakter di luar itu. */
function clean(value: string | null | undefined): string {
  return (value ?? "")
    .replace(/[−–—]/g, "-")
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/\s+/g, " ")
    .replace(/[^\x20-\x7e -ÿ]/g, "")
    .trim();
}

function num(value: number | null | undefined): string {
  return value === null || value === undefined ? "-" : value.toLocaleString("id-ID");
}

function sum<T>(items: T[], pick: (item: T) => number | null | undefined): number {
  return items.reduce((total, item) => total + (pick(item) ?? 0), 0);
}

function parseJson<T>(value: string, fallback: T): T {
  try {
    return JSON.parse(value) as T;
  } catch {
    return fallback;
  }
}

function desaLabel(row: Pick<DesaRow, "jenis" | "name">): string {
  return `${row.jenis === "kelurahan" ? "Kel." : "Desa"} ${row.name}`;
}

function schoolTotal(desa: Desa, key: (typeof SCHOOL_KEYS)[number]): { negeri: number; swasta: number } {
  return desa.fasilitas.sekolah?.[key] ?? { negeri: 0, swasta: 0 };
}

function allSchools(desa: Desa): number {
  return SCHOOL_KEYS.reduce((total, key) => total + schoolTotal(desa, key).negeri + schoolTotal(desa, key).swasta, 0);
}

function allWorship(desa: Desa): number {
  return WORSHIP_KEYS.reduce((total, key) => total + (desa.fasilitas.ibadah?.[key] ?? 0), 0);
}

// ------------------------------------------------------------------ layout

function contentWidth(doc: Doc): number {
  return doc.page.width - PAGE.margin * 2;
}

function pageBottom(doc: Doc): number {
  return doc.page.height - PAGE.bottom;
}

function ensureSpace(doc: Doc, height: number): void {
  if (doc.y + height > pageBottom(doc)) doc.addPage();
}

function heading(doc: Doc, text: string): void {
  ensureSpace(doc, 70);
  doc.moveDown(0.6);
  const y = doc.y;
  doc.rect(PAGE.margin, y + 1, 3, 12).fill(COLOR.accent);
  doc.fillColor(COLOR.ink).font("Helvetica-Bold").fontSize(11).text(clean(text), PAGE.margin + 9, y, {
    width: contentWidth(doc) - 9
  });
  doc.moveDown(0.35);
  doc.x = PAGE.margin;
}

function subheading(doc: Doc, text: string): void {
  ensureSpace(doc, 50);
  doc.moveDown(0.4);
  doc.fillColor(COLOR.text).font("Helvetica-Bold").fontSize(9).text(clean(text), PAGE.margin, doc.y);
  doc.moveDown(0.2);
}

function note(doc: Doc, text: string): void {
  doc.fillColor(COLOR.muted).font("Helvetica-Oblique").fontSize(7.5).text(clean(text), PAGE.margin, doc.y, {
    width: contentWidth(doc)
  });
  doc.moveDown(0.2);
}

interface Column {
  header: string;
  /** Bobot lebar relatif. */
  weight: number;
  align?: "left" | "right" | "center";
}

interface TableRow {
  cells: string[];
  kind?: "group" | "subtotal" | "total";
}

/** Tabel sederhana dengan header berulang di setiap halaman baru. */
function table(doc: Doc, columns: Column[], rows: TableRow[], fontSize = 8): void {
  const totalWeight = columns.reduce((total, column) => total + column.weight, 0);
  const width = contentWidth(doc);
  const widths = columns.map((column) => (column.weight / totalWeight) * width);
  const padX = 4;
  const padY = 3;
  let y = doc.y;

  const rowHeight = (cells: string[], font: string) => {
    doc.font(font).fontSize(fontSize);
    return (
      Math.max(
        ...cells.map((cell, index) => doc.heightOfString(clean(cell) || " ", { width: (widths[index] ?? 20) - padX * 2 }))
      ) +
      padY * 2
    );
  };

  const drawHeader = () => {
    const height = rowHeight(
      columns.map((column) => column.header),
      "Helvetica-Bold"
    );
    let x = PAGE.margin;
    doc.rect(PAGE.margin, y, width, height).fill(COLOR.head);
    doc.fillColor(COLOR.headText).font("Helvetica-Bold").fontSize(fontSize);
    columns.forEach((column, index) => {
      doc.text(clean(column.header), x + padX, y + padY, {
        width: (widths[index] ?? 0) - padX * 2,
        align: column.align ?? "left"
      });
      x += widths[index] ?? 0;
    });
    y += height;
  };

  if (y + 40 > pageBottom(doc)) {
    doc.addPage();
    y = doc.y;
  }
  drawHeader();

  rows.forEach((row, rowIndex) => {
    if (row.kind === "group") {
      doc.font("Helvetica-Bold").fontSize(fontSize);
      const height = doc.heightOfString(clean(row.cells[0]) || " ", { width: width - padX * 2 }) + padY * 2;
      if (y + height + 16 > pageBottom(doc)) {
        doc.addPage();
        y = doc.y;
        drawHeader();
      }
      doc.rect(PAGE.margin, y, width, height).fill(COLOR.group);
      doc.fillColor(COLOR.ink).font("Helvetica-Bold").fontSize(fontSize).text(clean(row.cells[0]), PAGE.margin + padX, y + padY, {
        width: width - padX * 2
      });
      y += height;
      return;
    }
    const bold = row.kind === "subtotal" || row.kind === "total";
    const font = bold ? "Helvetica-Bold" : "Helvetica";
    const height = rowHeight(row.cells, font);
    if (y + height > pageBottom(doc)) {
      doc.addPage();
      y = doc.y;
      drawHeader();
    }
    const fill = row.kind === "total" ? COLOR.total : row.kind === "subtotal" ? COLOR.group : rowIndex % 2 ? COLOR.zebra : null;
    if (fill) doc.rect(PAGE.margin, y, width, height).fill(fill);
    let x = PAGE.margin;
    doc.fillColor(COLOR.text).font(font).fontSize(fontSize);
    row.cells.forEach((cell, index) => {
      doc.text(cell === "" ? "" : clean(cell) || "-", x + padX, y + padY, {
        width: (widths[index] ?? 0) - padX * 2,
        align: columns[index]?.align ?? "left"
      });
      x += widths[index] ?? 0;
    });
    doc
      .moveTo(PAGE.margin, y + height)
      .lineTo(PAGE.margin + width, y + height)
      .lineWidth(0.4)
      .strokeColor(COLOR.line)
      .stroke();
    y += height;
  });

  doc.x = PAGE.margin;
  doc.y = y + 6;
}

function logoBuffer(dataUrl: string | null): Buffer | null {
  const match = dataUrl?.match(/^data:image\/(png|jpeg);base64,(.+)$/);
  return match ? Buffer.from(match[2] ?? "", "base64") : null;
}

// ------------------------------------------------------------------ isi laporan

function loadDesa(app: FastifyInstance, options: WilayahReportOptions): Desa[] {
  const rows = app.sqlite
    .prepare(
      `SELECT * FROM wilayah_desa WHERE unit_id = ? ${options.kecamatan ? "AND lower(kecamatan) = lower(?)" : ""}
       ORDER BY kecamatan, name`
    )
    .all(...(options.kecamatan ? [DEFAULT_UNIT_ID, options.kecamatan] : [DEFAULT_UNIT_ID])) as DesaRow[];
  // Kecamatan sesuai nama sheet sumber (mis. Teluknaga) ditaruh paling depan.
  const home = readWilayahSource(app).sheet.trim().toLowerCase();
  const rank = (row: DesaRow) => (row.kecamatan.toLowerCase() === home ? 0 : 1);
  rows.sort((a, b) => rank(a) - rank(b));
  return rows.map((row) => {
    let contacts: DesaContacts | null = null;
    if (options.lengkap && row.contacts_enc) {
      try {
        contacts = JSON.parse(decryptWilayahData(row.contacts_enc, app.config.SIGAP_PHONE_KEY)) as DesaContacts;
      } catch (error) {
        app.log.warn({ err: error, id: row.id }, "Kontak data wilayah gagal didekripsi untuk laporan");
      }
    }
    return {
      row,
      fasilitas: parseJson<Fasilitas>(row.fasilitas_json, { sekolah: {}, ibadah: {} } as unknown as Fasilitas),
      counts: parseJson(row.counts_json, { toga: 0, sekolah: 0, ibadah: 0 }),
      warnings: parseJson<string[]>(row.warnings_json, []),
      contacts
    };
  });
}

export function wilayahKecamatanList(app: FastifyInstance): string[] {
  return (
    app.sqlite
      .prepare("SELECT DISTINCT kecamatan FROM wilayah_desa WHERE unit_id = ? ORDER BY kecamatan")
      .all(DEFAULT_UNIT_ID) as Array<{ kecamatan: string }>
  ).map((row) => row.kecamatan);
}

/** Buat PDF laporan data wilayah hukum (seluruhnya atau per kecamatan). */
export function buildWilayahReport(app: FastifyInstance, options: WilayahReportOptions): Promise<Buffer> {
  const settings = readSettings(app.db, app.config);
  const letterhead = readLetterhead(app);
  const items = loadDesa(app, options);
  const timeZone = settings.unitTimezone;
  const dateFormat = new Intl.DateTimeFormat("id-ID", { timeZone, day: "numeric", month: "long", year: "numeric" });
  const dateTimeFormat = new Intl.DateTimeFormat("id-ID", { timeZone, dateStyle: "long", timeStyle: "short" });
  const latestSync = items.reduce<string | null>(
    (latest, item) => (!latest || item.row.synced_at > latest ? item.row.synced_at : latest),
    null
  );
  const unitName = clean(settings.unitName).toUpperCase();
  const scopeLabel = options.kecamatan
    ? `KECAMATAN ${clean(items[0]?.row.kecamatan ?? options.kecamatan).toUpperCase()}`
    : "SELURUH WILAYAH HUKUM";

  const doc = new PDFDocument({
    size: "A4",
    margins: { top: PAGE.margin, left: PAGE.margin, right: PAGE.margin, bottom: PAGE.bottom },
    bufferPages: true,
    info: { Title: `Data Wilayah Hukum ${settings.unitName} - ${scopeLabel}`, Author: "SIGAP" }
  });
  const chunks: Buffer[] = [];
  doc.on("data", (chunk: Buffer) => chunks.push(chunk));
  const done = new Promise<Buffer>((resolve, reject) => {
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);
  });

  // ---- kop & judul
  const kopWidth = 250;
  doc.fillColor(COLOR.ink).font("Helvetica-Bold").fontSize(9);
  const kopTop = doc.y;
  for (const line of letterhead.lines.filter(Boolean)) {
    doc.text(clean(line).toUpperCase(), PAGE.margin, doc.y, { width: kopWidth, align: "center" });
  }
  doc
    .moveTo(PAGE.margin + 10, doc.y + 2)
    .lineTo(PAGE.margin + kopWidth - 10, doc.y + 2)
    .lineWidth(1)
    .strokeColor(COLOR.ink)
    .stroke();
  doc.y = Math.max(doc.y + 14, kopTop + 50);
  const logo = logoBuffer(letterhead.logoDataUrl);
  if (logo) {
    try {
      doc.image(logo, doc.page.width / 2 - 28, doc.y, { fit: [56, 56] });
      doc.y += 62;
    } catch {
      // Logo tidak terbaca (format tak didukung) — lewati.
    }
  }
  doc.font("Helvetica-Bold").fontSize(13).fillColor(COLOR.ink);
  doc.text("LAPORAN DATA WILAYAH HUKUM", PAGE.margin, doc.y, { width: contentWidth(doc), align: "center", underline: true });
  doc.fontSize(11).text(unitName, { width: contentWidth(doc), align: "center" });
  doc.fontSize(10).fillColor(COLOR.accent).text(scopeLabel, { width: contentWidth(doc), align: "center" });
  doc.moveDown(0.3);
  doc.font("Helvetica").fontSize(8).fillColor(COLOR.muted);
  doc.text(
    `Sumber: rekap demografi per wilayah (Google Sheets Binmas)${latestSync ? `, data per ${dateTimeFormat.format(new Date(latestSync))}` : ""}. Dicetak ${dateTimeFormat.format(new Date())}.`,
    { width: contentWidth(doc), align: "center" }
  );
  doc.moveDown(0.6);

  if (items.length === 0) {
    doc.font("Helvetica-Oblique").fontSize(10).fillColor(COLOR.text).text("Belum ada data wilayah untuk cakupan ini.", {
      align: "center"
    });
  } else {
    const kecamatanNames = [...new Set(items.map((item) => item.row.kecamatan))];
    const rentan = sum(items, (item) => item.row.lansia) + sum(items, (item) => item.row.balita) + sum(items, (item) => item.row.ibu_hamil);
    const schoolSum = (key: (typeof SCHOOL_KEYS)[number]) => {
      const negeri = sum(items, (item) => schoolTotal(item, key).negeri);
      const swasta = sum(items, (item) => schoolTotal(item, key).swasta);
      return `${num(negeri + swasta)} (${negeri} N / ${swasta} S)`;
    };
    let section = 0;
    const roman = ["I", "II", "III", "IV", "V", "VI", "VII", "VIII"];
    const nextSection = (title: string) => heading(doc, `${roman[section++]}. ${title}`);

    nextSection("RINGKASAN");
    table(
      doc,
      [
        { header: "Uraian", weight: 3 },
        { header: "Jumlah", weight: 2.4, align: "right" },
        { header: "Uraian", weight: 3 },
        { header: "Jumlah", weight: 2.4, align: "right" }
      ],
      [
        { cells: ["Kecamatan", num(kecamatanNames.length), "Kelurahan / desa", num(items.length)] },
        { cells: ["Rukun Tetangga (RT)", num(sum(items, (item) => item.row.rt)), "Rukun Warga (RW)", num(sum(items, (item) => item.row.rw))] },
        { cells: ["Kartu keluarga (KK)", num(sum(items, (item) => item.row.kk)), "Total penduduk", num(sum(items, (item) => item.row.total))] },
        { cells: ["Laki-laki", num(sum(items, (item) => item.row.laki)), "Perempuan", num(sum(items, (item) => item.row.perempuan))] },
        {
          cells: [
            "Lansia",
            rentan ? num(sum(items, (item) => item.row.lansia)) : "belum ada data",
            "Balita / ibu hamil",
            rentan
              ? `${num(sum(items, (item) => item.row.balita))} / ${num(sum(items, (item) => item.row.ibu_hamil))}`
              : "belum ada data"
          ]
        },
        { cells: ["Sekolah TK", schoolSum("tk"), "Sekolah SD", schoolSum("sd")] },
        { cells: ["Sekolah SMP", schoolSum("smp"), "Sekolah SMA", schoolSum("sma")] },
        { cells: ["Sekolah SMK", schoolSum("smk"), "Perguruan tinggi", schoolSum("universitas")] },
        {
          cells: [
            "Masjid",
            num(sum(items, (item) => item.fasilitas.ibadah?.masjid)),
            "Gereja",
            num(sum(items, (item) => item.fasilitas.ibadah?.gereja))
          ]
        },
        {
          cells: [
            "Vihara / pura / klenteng",
            num(
              sum(items, (item) => item.fasilitas.ibadah?.vihara) +
                sum(items, (item) => item.fasilitas.ibadah?.pura) +
                sum(items, (item) => item.fasilitas.ibadah?.klenteng)
            ),
            "TOGA / TOMAS tercatat",
            num(sum(items, (item) => item.counts.toga))
          ]
        }
      ],
      8.5
    );
    note(doc, "N = negeri, S = swasta.");

    const rekapRow = (label: string, list: Desa[], kind?: TableRow["kind"]): TableRow => ({
      cells: [
        "",
        label,
        num(sum(list, (item) => item.row.rt)),
        num(sum(list, (item) => item.row.rw)),
        num(sum(list, (item) => item.row.kk)),
        num(sum(list, (item) => item.row.laki)),
        num(sum(list, (item) => item.row.perempuan)),
        num(sum(list, (item) => item.row.total))
      ],
      kind
    });

    if (kecamatanNames.length > 1) {
      nextSection("REKAP PER KECAMATAN");
      table(
        doc,
        [
          { header: "No", weight: 0.6, align: "center" },
          { header: "Kecamatan", weight: 3 },
          { header: "Desa", weight: 1, align: "right" },
          { header: "RT", weight: 1, align: "right" },
          { header: "RW", weight: 1, align: "right" },
          { header: "KK", weight: 1.4, align: "right" },
          { header: "Laki-laki", weight: 1.5, align: "right" },
          { header: "Perempuan", weight: 1.5, align: "right" },
          { header: "Total", weight: 1.6, align: "right" }
        ],
        [
          ...kecamatanNames.map((name, index) => {
            const list = items.filter((item) => item.row.kecamatan === name);
            const base = rekapRow(name, list);
            return { cells: [String(index + 1), name, num(list.length), ...base.cells.slice(2)] };
          }),
          { cells: ["", "JUMLAH", num(items.length), ...rekapRow("", items).cells.slice(2)], kind: "total" as const }
        ]
      );
    }

    nextSection("DEMOGRAFI PER KELURAHAN / DESA");
    const demografiRows: TableRow[] = [];
    let counter = 0;
    for (const name of kecamatanNames) {
      const list = items.filter((item) => item.row.kecamatan === name);
      if (kecamatanNames.length > 1) demografiRows.push({ cells: [`KECAMATAN ${name.toUpperCase()}`], kind: "group" });
      for (const item of list) {
        counter += 1;
        demografiRows.push({
          cells: [
            String(counter),
            `${desaLabel(item.row)}${item.warnings.length ? " *" : ""}`,
            num(item.row.rt),
            num(item.row.rw),
            num(item.row.kk),
            num(item.row.laki),
            num(item.row.perempuan),
            num(item.row.total)
          ]
        });
      }
      if (kecamatanNames.length > 1) demografiRows.push(rekapRow(`Subtotal Kec. ${name}`, list, "subtotal"));
    }
    demografiRows.push(rekapRow("JUMLAH", items, "total"));
    table(
      doc,
      [
        { header: "No", weight: 0.6, align: "center" },
        { header: "Kelurahan / desa", weight: 3.4 },
        { header: "RT", weight: 0.9, align: "right" },
        { header: "RW", weight: 0.9, align: "right" },
        { header: "KK", weight: 1.3, align: "right" },
        { header: "Laki-laki", weight: 1.4, align: "right" },
        { header: "Perempuan", weight: 1.4, align: "right" },
        { header: "Total", weight: 1.5, align: "right" }
      ],
      demografiRows
    );
    if (items.some((item) => item.warnings.length)) note(doc, "* Ada angka di sumber yang perlu dicek (lihat Catatan Kualitas Data).");

    nextSection("FASILITAS UMUM PER KELURAHAN / DESA");
    const pair = (value: { negeri: number; swasta: number }) => `${value.negeri}/${value.swasta}`;
    const fasilitasRows: TableRow[] = items.map((item, index) => ({
      cells: [
        String(index + 1),
        desaLabel(item.row),
        ...SCHOOL_KEYS.map((key) => pair(schoolTotal(item, key))),
        num(item.fasilitas.ibadah?.masjid ?? 0),
        num(item.fasilitas.ibadah?.gereja ?? 0),
        num((item.fasilitas.ibadah?.vihara ?? 0) + (item.fasilitas.ibadah?.pura ?? 0) + (item.fasilitas.ibadah?.klenteng ?? 0)),
        num(item.fasilitas.ibadah?.lainnya ?? 0)
      ]
    }));
    fasilitasRows.push({
      cells: [
        "",
        "JUMLAH",
        ...SCHOOL_KEYS.map((key) =>
          pair({
            negeri: sum(items, (item) => schoolTotal(item, key).negeri),
            swasta: sum(items, (item) => schoolTotal(item, key).swasta)
          })
        ),
        num(sum(items, (item) => item.fasilitas.ibadah?.masjid)),
        num(sum(items, (item) => item.fasilitas.ibadah?.gereja)),
        num(
          sum(items, (item) => item.fasilitas.ibadah?.vihara) +
            sum(items, (item) => item.fasilitas.ibadah?.pura) +
            sum(items, (item) => item.fasilitas.ibadah?.klenteng)
        ),
        num(sum(items, (item) => item.fasilitas.ibadah?.lainnya))
      ],
      kind: "total"
    });
    table(
      doc,
      [
        { header: "No", weight: 0.6, align: "center" },
        { header: "Kelurahan / desa", weight: 3 },
        ...SCHOOL_KEYS.map((key) => ({ header: SCHOOL_LABEL[key], weight: 0.85, align: "center" as const })),
        { header: "Masjid", weight: 0.95, align: "right" },
        { header: "Gereja", weight: 0.95, align: "right" },
        { header: "Vihara dll", weight: 1, align: "right" },
        { header: "Lain", weight: 0.75, align: "right" }
      ],
      fasilitasRows,
      7.5
    );
    note(doc, "Kolom sekolah ditulis negeri/swasta.");

    nextSection("KEPADATAN & SEBARAN PENDUDUK");
    const ranked = [...items].sort((a, b) => (b.row.total ?? 0) - (a.row.total ?? 0));
    const grand = Math.max(1, sum(items, (item) => item.row.total));
    table(
      doc,
      [
        { header: "Peringkat", weight: 0.9, align: "center" },
        { header: "Kelurahan / desa", weight: 3 },
        { header: "Kecamatan", weight: 1.8 },
        { header: "Penduduk", weight: 1.4, align: "right" },
        { header: "% dari total", weight: 1.2, align: "right" },
        { header: "Jiwa per KK", weight: 1.2, align: "right" }
      ],
      ranked.map((item, index) => ({
        cells: [
          String(index + 1),
          desaLabel(item.row),
          item.row.kecamatan,
          num(item.row.total),
          `${(((item.row.total ?? 0) / grand) * 100).toLocaleString("id-ID", { maximumFractionDigits: 1 })}%`,
          item.row.kk && item.row.total ? (item.row.total / item.row.kk).toLocaleString("id-ID", { maximumFractionDigits: 1 }) : "-"
        ]
      }))
    );

    const flagged = items.filter((item) => item.warnings.length > 0);
    if (flagged.length > 0) {
      nextSection("CATATAN KUALITAS DATA");
      table(
        doc,
        [
          { header: "Kelurahan / desa", weight: 2.2 },
          { header: "Catatan", weight: 6 }
        ],
        flagged.map((item) => ({ cells: [desaLabel(item.row), item.warnings.join(" ")] }))
      );
    }

    if (options.lengkap) {
      nextSection("PROFIL TIAP KELURAHAN / DESA");
      note(doc, "Bagian ini memuat nomor kontak pribadi. Dokumen terbatas untuk kepentingan dinas.");
      items.forEach((item, index) => {
        if (index > 0) doc.addPage();
        else ensureSpace(doc, 200);
        writeDesaProfile(doc, item, index + 1);
      });
    }

    // ---- penutup / tanda tangan
    ensureSpace(doc, 120);
    doc.moveDown(1.5);
    const signX = PAGE.margin + contentWidth(doc) - 220;
    doc.font("Helvetica").fontSize(9).fillColor(COLOR.ink);
    doc.text(`${clean(letterhead.city) || "Tangerang"}, ${dateFormat.format(new Date())}`, signX, doc.y, { width: 220, align: "center" });
    doc.font("Helvetica-Bold").text(clean(letterhead.kapolsekTitle) || `KAPOLSEK ${unitName.replace(/^POLSEK\s+/i, "")}`, signX, doc.y, {
      width: 220,
      align: "center"
    });
    doc.moveDown(3.2);
    doc.font("Helvetica-Bold").text(clean(letterhead.kapolsekName) || "(..............................)", signX, doc.y, {
      width: 220,
      align: "center",
      underline: Boolean(letterhead.kapolsekName)
    });
    if (letterhead.kapolsekRank) {
      doc.font("Helvetica").text(clean(letterhead.kapolsekRank), signX, doc.y, { width: 220, align: "center" });
    }
  }

  // ---- nomor halaman
  const range = doc.bufferedPageRange();
  for (let index = 0; index < range.count; index += 1) {
    doc.switchToPage(range.start + index);
    const margin = doc.page.margins.bottom;
    doc.page.margins.bottom = 0;
    doc.font("Helvetica").fontSize(7).fillColor(COLOR.muted);
    doc.text(
      `Data Wilayah Hukum ${clean(settings.unitName)} - ${scopeLabel.toLowerCase()} - terbatas untuk kepentingan dinas`,
      PAGE.margin,
      doc.page.height - 34,
      { width: contentWidth(doc) - 90, lineBreak: false }
    );
    doc.text(`Halaman ${index + 1} dari ${range.count}`, PAGE.margin, doc.page.height - 34, {
      width: contentWidth(doc),
      align: "right",
      lineBreak: false
    });
    doc.page.margins.bottom = margin;
  }

  doc.end();
  return done;
}

function writeDesaProfile(doc: Doc, item: Desa, number: number): void {
  const { row } = item;
  doc.fillColor(COLOR.ink).font("Helvetica-Bold").fontSize(12).text(
    `${number}. ${desaLabel(row).toUpperCase()}`,
    PAGE.margin,
    doc.y
  );
  doc.font("Helvetica").fontSize(8.5).fillColor(COLOR.muted).text(
    `Kecamatan ${clean(row.kecamatan)}${row.luas ? ` - luas ${clean(row.luas)}` : ""}`
  );
  doc.moveDown(0.3);
  table(
    doc,
    [
      { header: "RT", weight: 1, align: "right" },
      { header: "RW", weight: 1, align: "right" },
      { header: "KK", weight: 1.2, align: "right" },
      { header: "Laki-laki", weight: 1.3, align: "right" },
      { header: "Perempuan", weight: 1.3, align: "right" },
      { header: "Total", weight: 1.3, align: "right" },
      { header: "Lansia", weight: 1.1, align: "right" },
      { header: "Balita", weight: 1.1, align: "right" },
      { header: "Ibu hamil", weight: 1.1, align: "right" }
    ],
    [
      {
        cells: [
          num(row.rt),
          num(row.rw),
          num(row.kk),
          num(row.laki),
          num(row.perempuan),
          num(row.total),
          num(row.lansia),
          num(row.balita),
          num(row.ibu_hamil)
        ]
      }
    ]
  );
  const schools = SCHOOL_KEYS.map((key) => {
    const value = schoolTotal(item, key);
    return `${SCHOOL_LABEL[key]} ${value.negeri} negeri, ${value.swasta} swasta`;
  }).join("; ");
  const worship = WORSHIP_KEYS.map((key) => `${WORSHIP_LABEL[key]} ${item.fasilitas.ibadah?.[key] ?? 0}`).join(", ");
  doc.font("Helvetica").fontSize(8).fillColor(COLOR.text);
  doc.text(`Sekolah (${allSchools(item)}): ${schools}.`, PAGE.margin, doc.y, { width: contentWidth(doc) });
  doc.text(`Tempat ibadah (${allWorship(item)}): ${worship}.`, { width: contentWidth(doc) });
  if (item.warnings.length) {
    doc.moveDown(0.2);
    note(doc, `Catatan data: ${item.warnings.join(" ")}`);
  }

  const contacts = item.contacts ?? { toga: [], sekolah: [], ibadah: [] };
  subheading(doc, `TOGA / TOMAS berpengaruh (${contacts.toga.length})`);
  if (contacts.toga.length === 0) note(doc, "Belum ada data.");
  else {
    table(
      doc,
      [
        { header: "No", weight: 0.5, align: "center" },
        { header: "Nama", weight: 3 },
        { header: "No. HP", weight: 1.8 },
        { header: "Alamat", weight: 3 }
      ],
      contacts.toga.map((person, index) => ({
        cells: [String(index + 1), person.nama, person.hp ?? "-", person.alamat ?? "-"]
      }))
    );
  }

  subheading(doc, `Daftar sekolah (${contacts.sekolah.length})`);
  if (contacts.sekolah.length === 0) note(doc, "Belum ada data.");
  else {
    const sorted = [...contacts.sekolah].sort((a, b) => LEVEL_ORDER.indexOf(a.tingkat) - LEVEL_ORDER.indexOf(b.tingkat));
    table(
      doc,
      [
        { header: "No", weight: 0.5, align: "center" },
        { header: "Tingkat", weight: 0.9 },
        { header: "Nama sekolah", weight: 2.6 },
        { header: "Alamat", weight: 2.6 },
        { header: "Kepala sekolah", weight: 2.1 },
        { header: "No. HP", weight: 1.5 }
      ],
      sorted.map((school, index) => ({
        cells: [String(index + 1), school.tingkat, school.nama, school.alamat ?? "-", school.kepala ?? "-", school.hp ?? "-"]
      })),
      7.5
    );
  }

  subheading(doc, `Tempat ibadah (${contacts.ibadah.length})`);
  if (contacts.ibadah.length === 0) note(doc, "Belum ada data.");
  else {
    table(
      doc,
      [
        { header: "No", weight: 0.5, align: "center" },
        { header: "Jenis", weight: 0.9 },
        { header: "Nama", weight: 2.4 },
        { header: "Alamat", weight: 3 },
        { header: "Pengurus", weight: 1.8 },
        { header: "No. HP", weight: 1.5 }
      ],
      contacts.ibadah.map((place, index) => ({
        cells: [
          String(index + 1),
          WORSHIP_LABEL[place.jenis] ?? place.jenis,
          place.nama,
          place.alamat ?? "-",
          place.pengurus ?? "-",
          place.hp ?? "-"
        ]
      })),
      7.5
    );
  }
}
