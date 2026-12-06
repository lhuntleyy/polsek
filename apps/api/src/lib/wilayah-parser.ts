/**
 * Parser sheet "REKAPITULASI DATA DEMOGRAFI PER WILAYAH" (format Binmas).
 *
 * Bekerja pada grid sel (baris × kolom, 0-index) dan mencari bagian-bagian
 * berdasarkan judul/teks kolom, bukan nomor baris tetap, sehingga tetap jalan
 * walau baris digeser atau tabel ditambah.
 */

export type CellValue = string | number | null;
export type Grid = CellValue[][];

export type SchoolLevel = "TK" | "SD" | "SMP" | "SMA" | "SMK" | "PT" | "Lainnya";
export type WorshipKind = "masjid" | "musholla" | "gereja" | "vihara" | "pura" | "klenteng" | "lainnya";

export interface SchoolCount {
  negeri: number;
  swasta: number;
}

export interface Fasilitas {
  sekolah: Record<"tk" | "sd" | "smp" | "sma" | "smk" | "universitas", SchoolCount>;
  ibadah: Record<"masjid" | "gereja" | "vihara" | "pura" | "klenteng" | "lainnya", number>;
}

export interface TogaContact {
  nama: string;
  hp: string | null;
  alamat: string | null;
}

export interface SchoolContact {
  tingkat: SchoolLevel;
  nama: string;
  alamat: string | null;
  kepala: string | null;
  hp: string | null;
}

export interface WorshipContact {
  jenis: WorshipKind;
  nama: string;
  alamat: string | null;
  pengurus: string | null;
  hp: string | null;
}

export interface DesaContacts {
  toga: TogaContact[];
  sekolah: SchoolContact[];
  ibadah: WorshipContact[];
}

export interface ParsedDesa {
  key: string;
  name: string;
  jenis: "desa" | "kelurahan";
  kecamatan: string;
  sourceName: string;
  luas: string | null;
  rt: number | null;
  rw: number | null;
  kk: number | null;
  laki: number | null;
  perempuan: number | null;
  total: number | null;
  lansia: number | null;
  balita: number | null;
  ibuHamil: number | null;
  fasilitas: Fasilitas;
  warnings: string[];
  contacts: DesaContacts;
}

export interface ParseResult {
  desa: ParsedDesa[];
  /** Baris yang tidak bisa dipasangkan ke desa mana pun. */
  unmatched: string[];
}

// ---------------------------------------------------------------- utilitas

export function cellText(value: CellValue | undefined): string {
  if (value === null || value === undefined) return "";
  return String(value).replace(/\s+/g, " ").trim();
}

function cell(grid: Grid, row: number, col: number): CellValue {
  return grid[row]?.[col] ?? null;
}

function text(grid: Grid, row: number, col: number): string {
  return cellText(cell(grid, row, col));
}

function rowTexts(grid: Grid, row: number): Array<{ col: number; text: string }> {
  const result: Array<{ col: number; text: string }> = [];
  const values = grid[row] ?? [];
  for (let col = 0; col < values.length; col += 1) {
    const value = cellText(values[col]);
    if (value) result.push({ col, text: value });
  }
  return result;
}

function findCol(grid: Grid, row: number, pattern: RegExp, from = 0, to = Number.POSITIVE_INFINITY): number {
  for (const item of rowTexts(grid, row)) {
    if (item.col >= from && item.col < to && pattern.test(item.text)) return item.col;
  }
  return -1;
}

function isRowNumber(value: CellValue): boolean {
  if (typeof value === "number") return Number.isFinite(value) && value > 0 && value < 1000;
  return /^\d{1,3}(\.0)?\.?$/.test(cellText(value));
}

/** Kunci pencocokan nama desa: "DS. KP. MELAYU BARAT" → "kampungmelayubarat". */
export function desaKey(raw: string): string {
  let value = raw.toLowerCase().replace(/\s+/g, " ").trim();
  value = value.replace(/^\d+\s*[.)]\s*/, "");
  value = value.replace(/^(kelurahan\s*|kel\.\s*|kel\s+|desa\s*|ds\.\s*|ds\s+)/, "");
  value = value.replace(/\bkp\b\.?/g, "kampung").replace(/\btj\b\.?/g, "tanjung");
  return value.replace(/[^a-z0-9]/g, "");
}

function levenshtein(a: string, b: string): number {
  if (a === b) return 0;
  const previous = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let i = 1; i <= a.length; i += 1) {
    let diagonal = previous[0]!;
    previous[0] = i;
    for (let j = 1; j <= b.length; j += 1) {
      const temp = previous[j]!;
      previous[j] = Math.min(previous[j]! + 1, previous[j - 1]! + 1, diagonal + (a[i - 1] === b[j - 1] ? 0 : 1));
      diagonal = temp;
    }
  }
  return previous[b.length]!;
}

function titleCase(value: string): string {
  return value
    .toLowerCase()
    .split(" ")
    .filter(Boolean)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(" ");
}

/** "DS. KP. MELAYU BARAT" → { name: "Kp. Melayu Barat", jenis: "desa" }. */
function splitDesaName(raw: string): { name: string; jenis: "desa" | "kelurahan" } {
  const value = cellText(raw);
  const jenis = /^(kel\b|kel\.|kelurahan)/i.test(value) ? "kelurahan" : "desa";
  const stripped = value.replace(/^(kelurahan\s*|kel\.\s*|kel\s+|desa\s*|ds\.\s*|ds\s+)/i, "");
  return { name: titleCase(stripped), jenis };
}

/** Telepon dari angka/teks sel → "08xxxxxxxxxx" (null bila tak ada). */
export function parsePhone(value: CellValue): string | null {
  if (value === null || value === undefined || value === "") return null;
  let digits: string;
  if (typeof value === "number") {
    digits = String(Math.round(value));
  } else {
    const match = String(value).match(/(?:\+?62|0)?\s*8[\d\s\-.']{6,16}\d/);
    if (!match) return null;
    digits = match[0].replace(/\D/g, "");
  }
  if (digits.startsWith("62")) digits = digits.slice(2);
  if (digits.startsWith("0")) digits = digits.slice(1);
  if (!digits.startsWith("8") || digits.length < 8 || digits.length > 13) return null;
  return `0${digits}`;
}

/** Pisahkan "Rosidah, S.Pd, 0859..." → nama + telepon. */
function splitNamePhone(value: CellValue): { name: string | null; phone: string | null } {
  const raw = cellText(value);
  if (!raw) return { name: null, phone: null };
  const phone = parsePhone(raw);
  const name = raw
    .replace(/(?:\+?62|0)?\s*8[\d\s\-.']{6,16}\d/, "")
    .replace(/\b(no\.?\s*hp|hp|telp)\b\s*:?/gi, "")
    .replace(/[\s,:;.-]+$/g, "")
    .replace(/\s*:\s*$/, "")
    .trim();
  return { name: name || null, phone };
}

interface CountValue {
  value: number | null;
  /** Sumber tertulis dengan titik/desimal (mis. 2.902) dan dibaca ulang. */
  reinterpreted: boolean;
  /** Bisa dipercaya penuh (bukan desimal ambigu seperti 10.11). */
  exact: boolean;
  raw: string;
}

/** Angka jumlah (penduduk, KK, RT) yang kadang ditulis "2.902" atau "10.11" di sumber. */
export function parseCount(value: CellValue): CountValue {
  const raw = cellText(value);
  if (!raw || raw === "-") return { value: null, reinterpreted: false, exact: true, raw };
  let number: number;
  let decimals = 0;
  if (typeof value === "number") {
    number = value;
    const fraction = String(value).split(".")[1];
    decimals = fraction ? fraction.length : 0;
  } else {
    const compact = raw.replace(/\s/g, "");
    if (/^\d{1,3}([.,]\d{3})+$/.test(compact)) {
      return { value: Number(compact.replace(/[.,]/g, "")), reinterpreted: false, exact: true, raw };
    }
    if (!/^\d+([.,]\d+)?$/.test(compact)) return { value: null, reinterpreted: false, exact: true, raw };
    number = Number(compact.replace(",", "."));
    decimals = compact.split(/[.,]/)[1]?.length ?? 0;
  }
  if (Number.isInteger(number)) return { value: number, reinterpreted: false, exact: true, raw };
  if (number < 1000) {
    // "2.902" di Excel terbaca 2,902 → maksudnya 2.902 (ribuan).
    return { value: Math.round(number * 1000), reinterpreted: true, exact: decimals === 3, raw };
  }
  return { value: Math.round(number), reinterpreted: true, exact: false, raw };
}

function formatId(value: number): string {
  return value.toLocaleString("id-ID");
}

function emptyFasilitas(): Fasilitas {
  const zero = () => ({ negeri: 0, swasta: 0 });
  return {
    sekolah: { tk: zero(), sd: zero(), smp: zero(), sma: zero(), smk: zero(), universitas: zero() },
    ibadah: { masjid: 0, gereja: 0, vihara: 0, pura: 0, klenteng: 0, lainnya: 0 }
  };
}

function classifySchool(name: string, section: SchoolLevel): SchoolLevel {
  const value = name.toUpperCase().replace(/\s+/g, " ").trim();
  if (/^(TK|PAUD|RA|KB)\b/.test(value)) return "TK";
  if (/^SMK\b/.test(value)) return "SMK";
  if (/^(SMA|SMAN|MA|ALIYAH)\b/.test(value)) return "SMA";
  if (/^(SMP|SMPN|SMPI|MTS|MTSN)\b/.test(value)) return "SMP";
  if (/^(SD|SDN|SND|MI)\b/.test(value)) return "SD";
  if (/^(UNIVERSITAS|INSTITUT|SEKOLAH TINGGI|STIE|STIKES|AKADEMI|POLITEKNIK)\b/.test(value)) return "PT";
  return section;
}

function sectionLevel(raw: string): SchoolLevel {
  const value = raw.toUpperCase();
  if (/SMK/.test(value) && !/SMA/.test(value)) return "SMK";
  if (/SMA|ALIYAH/.test(value)) return "SMA";
  if (/SMP|MTS/.test(value)) return "SMP";
  if (/SD|\bMI\b/.test(value)) return "SD";
  if (/TK|PAUD/.test(value)) return "TK";
  if (/UNIV|TINGGI/.test(value)) return "PT";
  return "Lainnya";
}

export function classifyWorship(name: string, fallback: WorshipKind): WorshipKind {
  const value = name.toLowerCase();
  if (/mushol|musala|musholla|langgar|surau/.test(value)) return "musholla";
  if (/masjid|mesjid/.test(value)) return "masjid";
  if (/vihara|wihara|cetiya/.test(value)) return "vihara";
  if (/klenteng|kelenteng/.test(value)) return "klenteng";
  if (/\bpura\b/.test(value)) return "pura";
  if (
    /gereja|kapel|stasi|paroki|\b(gbi|gpdi|gki|gkj|hkbp|ghkbp|gpib|gkbj|gpps|gpi|gmi|gsri|gyi|gkpy|grirm|gkmi|gbis|gpt|gkii)\b/.test(
      value
    )
  ) {
    return "gereja";
  }
  return fallback;
}

// ---------------------------------------------------------------- pencocokan desa

class DesaIndex {
  readonly items: ParsedDesa[] = [];
  private byKey = new Map<string, ParsedDesa>();

  add(desa: ParsedDesa): void {
    this.items.push(desa);
    this.byKey.set(desa.key, desa);
  }

  get(key: string): ParsedDesa | undefined {
    return this.byKey.get(key);
  }

  /** Cocokkan teks nama desa (judul bagian). */
  match(raw: string): ParsedDesa | null {
    const key = desaKey(raw);
    if (!key) return null;
    const exact = this.byKey.get(key);
    if (exact) return exact;
    let best: ParsedDesa | null = null;
    for (const desa of this.items) {
      if (key.includes(desa.key) || (desa.key.includes(key) && key.length >= 5)) {
        if (!best || desa.key.length > best.key.length) best = desa;
      }
    }
    if (best) return best;
    let bestDistance = Number.POSITIVE_INFINITY;
    for (const desa of this.items) {
      if (desa.key.length < 5) continue;
      const distance = levenshtein(key, desa.key);
      const limit = desa.key.length >= 10 ? 3 : 2;
      if (distance <= limit && distance < bestDistance) {
        best = desa;
        bestDistance = distance;
      }
    }
    return best;
  }

  /** Cari desa dari teks alamat: utamakan bagian setelah "Desa"/"Kel.". */
  fromAddress(address: string | null): ParsedDesa | null {
    if (!address) return null;
    const matches = [...address.matchAll(/\b(desa|ds\.|kel\.|kelurahan)\s*([^,\n]+)/gi)];
    for (const match of matches.reverse()) {
      const segment = (match[2] ?? "").split(/\b(kec|kecamatan|kab|kabupaten)\b\.?/i)[0] ?? "";
      const found = this.match(segment);
      if (found) return found;
    }
    const key = desaKey(address);
    let best: ParsedDesa | null = null;
    for (const desa of this.items) {
      if (desa.key.length >= 5 && key.includes(desa.key) && (!best || desa.key.length > best.key.length)) best = desa;
    }
    return best;
  }
}

// ---------------------------------------------------------------- bagian-bagian sheet

function parseRekap(grid: Grid, index: DesaIndex, fallbackKecamatan: string): number {
  let header = -1;
  for (let row = 0; row < grid.length && header < 0; row += 1) {
    if (findCol(grid, row, /KELURAHAN\s*\/\s*DESA/i) < 0) continue;
    for (let offset = 0; offset <= 2; offset += 1) {
      if (findCol(grid, row + offset, /TOTAL\s+PENDUDUK/i) >= 0) {
        header = row;
        break;
      }
    }
  }
  if (header < 0) return -1;

  const lookup = (pattern: RegExp) => {
    for (let offset = 0; offset <= 2; offset += 1) {
      const col = findCol(grid, header + offset, pattern);
      if (col >= 0) return col;
    }
    return -1;
  };
  const cols = {
    no: lookup(/^NO\.?$/i),
    kecamatan: lookup(/KECAMATAN/i),
    desa: lookup(/KELURAHAN\s*\/\s*DESA/i),
    rt: lookup(/^RT$/i),
    rw: lookup(/^RW$/i),
    kk: lookup(/KARTU\s+KELUARGA|^KK$/i),
    laki: lookup(/LAKI/i),
    perempuan: lookup(/PEREMPUAN/i),
    total: lookup(/TOTAL\s+PENDUDUK/i),
    lansia: lookup(/LANSIA/i),
    balita: lookup(/BALITA/i),
    ibuHamil: lookup(/IBU\s+HAMIL/i)
  };
  const read = (row: number, col: number) => (col >= 0 ? parseCount(cell(grid, row, col)) : parseCount(null));

  let kecamatan = fallbackKecamatan;
  let blanks = 0;
  let row = header + 1;
  for (; row < grid.length; row += 1) {
    const line = rowTexts(grid, row).map((item) => item.text).join(" ");
    if (/DATA\s+FASILITAS|JUMLAH\s+SEKOLAH|TOGA\s*\/\s*TOMAS|NAMA\s+SEKOLAH/i.test(line)) break;
    const name = text(grid, row, cols.desa);
    if (!name || /KELURAHAN|LANSIA|^RT$|LAKI/i.test(name)) {
      if (!line) blanks += 1;
      if (blanks > 6) break;
      continue;
    }
    blanks = 0;
    const kecText = cols.kecamatan >= 0 ? text(grid, row, cols.kecamatan) : "";
    let luas: string | null = null;
    if (kecText) {
      if (/km|%|\d/i.test(kecText)) luas = kecText;
      else kecamatan = titleCase(kecText);
    }
    const { name: displayName, jenis } = splitDesaName(name);
    const key = desaKey(name);
    if (!key || index.get(key)) continue;

    const warnings: string[] = [];
    const counts = {
      rt: read(row, cols.rt),
      rw: read(row, cols.rw),
      kk: read(row, cols.kk),
      laki: read(row, cols.laki),
      perempuan: read(row, cols.perempuan),
      total: read(row, cols.total),
      lansia: read(row, cols.lansia),
      balita: read(row, cols.balita),
      ibuHamil: read(row, cols.ibuHamil)
    };
    const labels: Record<keyof typeof counts, string> = {
      rt: "RT",
      rw: "RW",
      kk: "Jumlah KK",
      laki: "Laki-laki",
      perempuan: "Perempuan",
      total: "Total penduduk",
      lansia: "Lansia",
      balita: "Balita",
      ibuHamil: "Ibu hamil"
    };

    // Rekonsiliasi L + P = total bila salah satunya ditulis ambigu (mis. "10.11").
    const { laki, perempuan, total } = counts;
    const trusted = (count: CountValue) => count.value !== null && count.exact;
    if (!trusted(total) && trusted(laki) && trusted(perempuan)) {
      const fixed = (laki.value ?? 0) + (perempuan.value ?? 0);
      if (total.value !== null) warnings.push(`Total penduduk di sumber tertulis "${total.raw}", dihitung ulang dari L+P = ${formatId(fixed)}.`);
      total.value = fixed;
      total.exact = true;
      total.reinterpreted = false;
    } else if (!trusted(laki) && trusted(perempuan) && trusted(total)) {
      const fixed = (total.value ?? 0) - (perempuan.value ?? 0);
      if (laki.value !== null) warnings.push(`Laki-laki di sumber tertulis "${laki.raw}", dihitung ulang dari total − perempuan = ${formatId(fixed)}.`);
      laki.value = fixed;
      laki.exact = true;
      laki.reinterpreted = false;
    } else if (!trusted(perempuan) && trusted(laki) && trusted(total)) {
      const fixed = (total.value ?? 0) - (laki.value ?? 0);
      if (perempuan.value !== null) warnings.push(`Perempuan di sumber tertulis "${perempuan.raw}", dihitung ulang dari total − laki-laki = ${formatId(fixed)}.`);
      perempuan.value = fixed;
      perempuan.exact = true;
      perempuan.reinterpreted = false;
    }
    for (const [field, count] of Object.entries(counts) as Array<[keyof typeof counts, CountValue]>) {
      // "2.902" (3 desimal) jelas maksudnya ribuan: tidak perlu peringatan.
      if (count.reinterpreted && !count.exact && count.value !== null) {
        warnings.push(
          `${labels[field]} di sumber tertulis "${count.raw}" (ambigu), dibaca ±${formatId(count.value)} — mohon dicek.`
        );
      }
    }
    if (laki.value !== null && perempuan.value !== null && total.value !== null && laki.value + perempuan.value !== total.value) {
      warnings.push(
        `Laki-laki + perempuan (${formatId(laki.value + perempuan.value)}) tidak sama dengan total penduduk (${formatId(total.value)}) di sumber.`
      );
    }

    index.add({
      key,
      name: displayName,
      jenis,
      kecamatan,
      sourceName: name,
      luas,
      rt: counts.rt.value,
      rw: counts.rw.value,
      kk: counts.kk.value,
      laki: laki.value,
      perempuan: perempuan.value,
      total: total.value,
      lansia: counts.lansia.value,
      balita: counts.balita.value,
      ibuHamil: counts.ibuHamil.value,
      fasilitas: emptyFasilitas(),
      warnings,
      contacts: { toga: [], sekolah: [], ibadah: [] }
    });
  }
  return row;
}

function parseFasilitas(grid: Grid, index: DesaIndex, unmatched: string[]): void {
  for (let header = 0; header < grid.length; header += 1) {
    if (findCol(grid, header, /JUMLAH\s+SEKOLAH/i) < 0) continue;
    const desaCol = findCol(grid, header, /KELURAHAN\s*\/\s*DESA/i);
    if (desaCol < 0) continue;
    const levelRow = header + 1;
    const typeRow = header + 2;
    const schoolKeys: Array<[RegExp, keyof Fasilitas["sekolah"]]> = [
      [/^TK$|PAUD/i, "tk"],
      [/^SD$/i, "sd"],
      [/^SMP$/i, "smp"],
      [/^SMA$/i, "sma"],
      [/^SMK$/i, "smk"],
      [/UNIVERSITAS|PERGURUAN/i, "universitas"]
    ];
    const worshipKeys: Array<[RegExp, keyof Fasilitas["ibadah"]]> = [
      [/MASJID/i, "masjid"],
      [/GEREJA/i, "gereja"],
      [/VIHARA/i, "vihara"],
      [/^PURA$/i, "pura"],
      [/KLENTENG/i, "klenteng"],
      [/^DLL$|LAIN/i, "lainnya"]
    ];
    const schoolCols: Array<{ key: keyof Fasilitas["sekolah"]; negeri: number; swasta: number }> = [];
    for (const [pattern, key] of schoolKeys) {
      const col = findCol(grid, levelRow, pattern);
      if (col < 0) continue;
      const negeri = /NEGERI/i.test(text(grid, typeRow, col)) ? col : findCol(grid, typeRow, /NEGERI/i, col);
      const swasta = findCol(grid, typeRow, /SWASTA/i, negeri >= 0 ? negeri : col);
      schoolCols.push({ key, negeri: negeri >= 0 ? negeri : col, swasta: swasta >= 0 ? swasta : col + 1 });
    }
    const worshipCols: Array<{ key: keyof Fasilitas["ibadah"]; col: number }> = [];
    for (const [pattern, key] of worshipKeys) {
      const col = findCol(grid, levelRow, pattern);
      if (col >= 0) worshipCols.push({ key, col });
    }
    const count = (row: number, col: number) => parseCount(cell(grid, row, col)).value ?? 0;

    let started = false;
    for (let row = typeRow + 1; row < grid.length; row += 1) {
      const name = text(grid, row, desaCol);
      if (!name) {
        if (started) break;
        continue;
      }
      if (/KELURAHAN|JUMLAH|NEGERI/i.test(name)) break;
      started = true;
      const desa = index.match(name);
      if (!desa) {
        unmatched.push(`Fasilitas: ${name}`);
        continue;
      }
      for (const item of schoolCols) {
        desa.fasilitas.sekolah[item.key] = { negeri: count(row, item.negeri), swasta: count(row, item.swasta) };
      }
      for (const item of worshipCols) desa.fasilitas.ibadah[item.key] = count(row, item.col);
    }
    header = typeRow;
  }
}

/** Tabel tanpa judul "ALAMAT": ambil teks pertama di antara kolom nama dan kolom berikutnya. */
function betweenText(grid: Grid, row: number, from: number, to: number): string | null {
  const end = to > from ? to : from + 3;
  for (let col = from; col < end; col += 1) {
    const value = text(grid, row, col);
    if (value && !parsePhone(value)) return value;
  }
  return null;
}

function contactKey(...parts: Array<string | null>): string {
  return parts.map((part) => desaKey(part ?? "")).join("|");
}

function pushUnique<T>(list: T[], item: T, key: (value: T) => string): void {
  const value = key(item);
  if (!list.some((existing) => key(existing) === value)) list.push(item);
}

/** Bagian kiri: TOGA/TOMAS, sekolah, dan tabel tempat ibadah (masjid) di bawah. */
function parseLeftSections(grid: Grid, index: DesaIndex, rightStart: number, unmatched: string[]): void {
  type Mode = "none" | "toga" | "sekolah" | "ibadah";
  let mode: Mode = "none";
  let desa: ParsedDesa | null = null;
  let level: SchoolLevel = "Lainnya";
  let worshipKind: WorshipKind = "masjid";
  let cols = { name: 1, phone: 3, address: 5, person: 5, extra: 6 };
  let headingRow = -10;

  for (let row = 0; row < grid.length; row += 1) {
    const first = text(grid, row, 0);
    const togaHeading = first.match(/TOGA\s*\/\s*TOMAS.*?\b((?:DESA|DS\.?|KEL\.?|KELURAHAN)\s*.+)$/i);
    if (togaHeading) {
      mode = "toga";
      headingRow = row;
      desa = index.match(togaHeading[1] ?? "");
      if (!desa) unmatched.push(`Judul TOGA: ${first}`);
      continue;
    }
    const schoolHeading = first.match(/NAMA\s+SEKOLAH\s+(.+)$/i);
    if (schoolHeading) {
      mode = "sekolah";
      level = "Lainnya";
      desa = index.match(schoolHeading[1] ?? "");
      if (!desa) unmatched.push(`Judul sekolah: ${first}`);
      continue;
    }
    if (/^TEMPAT\s+IBADAH\b/i.test(first)) {
      mode = "ibadah";
      desa = null;
      continue;
    }

    const nameHeader = findCol(grid, row, /^NAMA\b/i, 0, rightStart);
    if (nameHeader >= 0 && /^NO\.?$/i.test(first)) {
      const phoneCol = findCol(grid, row, /NO\.?\s*HP|TELP/i, nameHeader + 1, rightStart);
      const addressCol = findCol(grid, row, /ALAMAT/i, nameHeader + 1, rightStart);
      const personCol = findCol(grid, row, /KEPALA|PENGURUS/i, nameHeader + 1, rightStart);
      if (/TOGA|TOMAS/i.test(text(grid, row, nameHeader))) {
        // Tabel TOGA tanpa judul desa: desa ditebak dari alamat tiap baris.
        if (row - headingRow > 2) desa = null;
        mode = "toga";
      }
      cols = {
        name: nameHeader,
        phone: phoneCol,
        address: addressCol,
        person: personCol >= 0 ? personCol : phoneCol,
        extra: Math.max(phoneCol, addressCol, personCol) + 1
      };
      continue;
    }

    if (mode === "sekolah") {
      const levelMatch = first.match(/^TINGKAT\s+(.+)$/i);
      if (levelMatch) {
        level = sectionLevel(levelMatch[1] ?? "");
        continue;
      }
    }
    if (mode === "ibadah" && first && !isRowNumber(cell(grid, row, 0)) && !text(grid, row, cols.name)) {
      worshipKind = classifyWorship(first, "lainnya");
      if (worshipKind === "lainnya" && /MASJID/i.test(first)) worshipKind = "masjid";
      continue;
    }

    const name = cols.name >= 0 && cols.name < rightStart ? text(grid, row, cols.name) : "";
    if (!name || mode === "none") continue;

    if (mode === "toga") {
      const address =
        cols.address >= 0
          ? text(grid, row, cols.address) || null
          : betweenText(grid, row, Math.max(cols.name, cols.phone) + 1, rightStart);
      const target = desa ?? index.fromAddress(address) ?? (address ? index.match(address) : null);
      if (!target) {
        unmatched.push(`TOGA: ${name}`);
        continue;
      }
      pushUnique(
        target.contacts.toga,
        { nama: name, hp: cols.phone >= 0 ? parsePhone(cell(grid, row, cols.phone)) : null, alamat: address },
        (item) => contactKey(item.nama)
      );
    } else if (mode === "sekolah") {
      if (!desa) continue;
      let address = cols.address >= 0 ? text(grid, row, cols.address) || null : null;
      if (!address && cols.address < 0) address = betweenText(grid, row, cols.name + 1, cols.person);
      if (!address && cols.extra < rightStart) address = text(grid, row, cols.extra) || null;
      const head = splitNamePhone(cols.person >= 0 ? cell(grid, row, cols.person) : null);
      pushUnique(
        desa.contacts.sekolah,
        { tingkat: classifySchool(name, level), nama: name, alamat: address, kepala: head.name, hp: head.phone },
        (item) => contactKey(item.nama, item.alamat)
      );
    } else if (mode === "ibadah") {
      const address = cols.address >= 0 ? text(grid, row, cols.address) || null : null;
      const target = index.fromAddress(address);
      if (!target) {
        unmatched.push(`Tempat ibadah: ${name}`);
        continue;
      }
      const phone = cols.phone >= 0 ? parsePhone(cell(grid, row, cols.phone)) : null;
      let person: string | null = null;
      for (let col = Math.max(cols.phone, cols.address) + 1; col < Math.min(rightStart, cols.extra + 3); col += 1) {
        const value = text(grid, row, col);
        if (value && !parsePhone(value)) {
          person = value;
          break;
        }
      }
      pushUnique(
        target.contacts.ibadah,
        { jenis: classifyWorship(name, worshipKind), nama: name, alamat: address, pengurus: person, hp: phone },
        (item) => contactKey(item.nama, item.alamat)
      );
    }
  }
}

/** Bagian kanan (mulai kolom "TEMPAT IBADAH GEREJA"): daftar tempat ibadah per desa. */
function parseRightWorship(grid: Grid, index: DesaIndex, rightStart: number, unmatched: string[]): void {
  if (!Number.isFinite(rightStart)) return;
  let desa: ParsedDesa | null = null;
  let fallback: WorshipKind = "gereja";
  let cols = { name: rightStart + 1, address: rightStart + 3, person: rightStart + 6 };
  let active = false;
  for (let row = 0; row < grid.length; row += 1) {
    const first = text(grid, row, rightStart);
    if (!first) continue;
    const heading = first.match(/^TEMPAT\s+IBADAH\s*(.*)$/i);
    if (!heading && !active) continue;
    if (heading) {
      active = true;
      fallback = classifyWorship(heading[1] ?? "", "gereja");
      desa = null;
      continue;
    }
    if (/^NO\.?$/i.test(first)) {
      const nameCol = findCol(grid, row, /NAMA/i, rightStart + 1);
      const addressCol = findCol(grid, row, /ALAMAT/i, rightStart + 1);
      const personCol = findCol(grid, row, /PENGURUS|NO\.?\s*HP/i, (addressCol >= 0 ? addressCol : nameCol) + 1);
      cols = { name: nameCol, address: addressCol, person: personCol };
      continue;
    }
    if (!isRowNumber(cell(grid, row, rightStart))) {
      if (/^(DESA|DS\.?|KEL\.?|KELURAHAN)/i.test(first)) {
        desa = index.match(first);
        if (!desa) unmatched.push(`Judul tempat ibadah: ${first}`);
      }
      continue;
    }
    const name = cols.name >= 0 ? text(grid, row, cols.name) : "";
    if (!name) continue;
    const address = cols.address >= 0 ? text(grid, row, cols.address) || null : null;
    const target = desa ?? index.fromAddress(address);
    if (!target) {
      unmatched.push(`Tempat ibadah: ${name}`);
      continue;
    }
    const person = splitNamePhone(cols.person >= 0 ? cell(grid, row, cols.person) : null);
    pushUnique(
      target.contacts.ibadah,
      { jenis: classifyWorship(name, fallback), nama: name, alamat: address, pengurus: person.name, hp: person.phone },
      (item) => contactKey(item.nama, item.alamat)
    );
  }
}

/** Urai satu sheet kecamatan/polsek menjadi data per desa. */
export function parseDemografiSheet(grid: Grid, sheetName: string): ParseResult {
  const index = new DesaIndex();
  const unmatched: string[] = [];
  parseRekap(grid, index, titleCase(sheetName));
  if (index.items.length === 0) {
    throw new Error(
      'Format sheet tidak dikenali: tabel "KELURAHAN/DESA … TOTAL PENDUDUK" tidak ditemukan.'
    );
  }
  parseFasilitas(grid, index, unmatched);

  let rightStart = Number.POSITIVE_INFINITY;
  for (let row = 0; row < grid.length && !Number.isFinite(rightStart); row += 1) {
    for (const item of rowTexts(grid, row)) {
      if (item.col > 3 && /^TEMPAT\s+IBADAH/i.test(item.text)) {
        rightStart = item.col;
        break;
      }
    }
  }
  parseLeftSections(grid, index, rightStart, unmatched);
  parseRightWorship(grid, index, rightStart, unmatched);

  const levelOrder: SchoolLevel[] = ["TK", "SD", "SMP", "SMA", "SMK", "PT", "Lainnya"];
  for (const desa of index.items) {
    desa.contacts.sekolah.sort((a, b) => levelOrder.indexOf(a.tingkat) - levelOrder.indexOf(b.tingkat));
  }
  return { desa: index.items, unmatched };
}
