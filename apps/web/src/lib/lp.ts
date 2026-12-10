/** Tipe & format dokumen Laporan Polisi (LP) Model A/B. Selaras dengan @sigap/core police-report. */

export type LpModel = "A" | "B";
export type ReportKind = "lp" | "kehilangan_orang";

export const REPORT_KIND_LABEL: Record<ReportKind, string> = {
  lp: "LP Tindak Pidana",
  kehilangan_orang: "Kehilangan Orang"
};

export interface LpPerson {
  nama: string;
  nik: string;
  kewarganegaraan: string;
  suku: string;
  jenisKelamin: "" | "Laki-laki" | "Perempuan";
  tempatLahir: string;
  tanggalLahir: string;
  pekerjaan: string;
  agama: string;
  alamat: string;
}

export interface LpReporter extends LpPerson {
  hp: string;
  telp: string;
  email: string;
  medsos: string;
}

export interface PoliceReportData {
  kind?: "lp";
  model: LpModel;
  reportNo: string;
  ticketId: string | null;
  /** Kelurahan/desa TKP (wajib) untuk pemetaan LP. */
  regionId: string | null;
  /** Jenis kejahatan dari daftar yang diatur admin. */
  jenisKejahatan: string;
  pelapor: LpReporter;
  peristiwa: {
    waktuKejadian: string;
    tempatKejadian: string;
    lat: number | null;
    lng: number | null;
    apaYangTerjadi: string;
    terlapor: string;
    waktuDilaporkan: string;
  };
  korban: LpPerson[];
  saksi: LpPerson[];
  tindakPidana: string;
  barangBukti: string[];
  uraian: string;
  ringkasan: {
    kondisiKorban: string;
    kerugian: string;
    motif: string;
    sasaran: string;
    modus: string;
  };
  tindakan: string[];
  penandatangan: {
    kota: string;
    tanggal: string;
    mengetahuiJabatan: string;
    mengetahuiNama: string;
    mengetahuiPangkat: string;
    penerimaNama: string;
    penerimaPangkat: string;
    kapolsekJabatan: string;
    kapolsekNama: string;
    kapolsekPangkat: string;
  };
}

/** Surat Tanda Penerimaan Laporan Kehilangan Orang / Keluarga atau Meninggalkan Rumah. */
export interface MissingPersonData {
  kind: "kehilangan_orang";
  reportNo: string;
  ticketId: string | null;
  waktuLapor: string;
  pelapor: LpReporter;
  orangHilang: LpPerson & { ciri: string; keterangan: string; fotoDataUrl: string | null };
  penandatangan: { kota: string; tanggal: string; jabatan: string; nama: string; pangkat: string };
}

export type ReportData = PoliceReportData | MissingPersonData;

export function isMissingPerson(report: ReportData): report is MissingPersonData {
  return report.kind === "kehilangan_orang";
}

export interface PoliceReportSummary {
  id: string;
  kind: ReportKind;
  model: string;
  reportNo: string;
  ticketId: string | null;
  reporterName: string;
  incident: string;
  incidentAt: string | null;
  regionId?: string | null;
  crimeType?: string | null;
  createdBy: string | null;
  createdAt: string;
  updatedAt: string;
  /** Permintaan hapus yang menunggu persetujuan admin. */
  deletionPending?: { id: string; requestedBy: string | null; requestedAt: string; reason: string | null } | null;
}

export interface Letterhead {
  lines: string[];
  logoDataUrl: string | null;
  numberSuffix: string;
  lostNumberSuffix: string;
  lostSignerTitle: string;
  city: string;
  officeName: string;
  signerTitle: string;
  signerName: string;
  signerRank: string;
  receiverName: string;
  receiverRank: string;
  kapolsekTitle: string;
  kapolsekName: string;
  kapolsekRank: string;
}

export const LP_DEFAULT_ACTIONS = [
  "Membuat Laporan Polisi",
  "Membuat tanda bukti laporan",
  "Menerima barang bukti"
];

export const AGAMA_OPTIONS = ["Islam", "Kristen", "Katolik", "Hindu", "Buddha", "Konghucu", "Lainnya"];

export function emptyPerson(): LpPerson {
  return {
    nama: "",
    nik: "",
    kewarganegaraan: "Indonesia",
    suku: "",
    jenisKelamin: "",
    tempatLahir: "",
    tanggalLahir: "",
    pekerjaan: "",
    agama: "",
    alamat: ""
  };
}

/** Draf LP kosong; tanda tangan & kota diisi dari kop surat. */
export function emptyReport(letterhead: Letterhead | null, reportNo = ""): PoliceReportData {
  return {
    model: "B",
    reportNo,
    ticketId: null,
    regionId: null,
    jenisKejahatan: "",
    pelapor: { ...emptyPerson(), hp: "", telp: "", email: "", medsos: "" },
    peristiwa: {
      waktuKejadian: "",
      tempatKejadian: "",
      lat: null,
      lng: null,
      apaYangTerjadi: "",
      terlapor: "DALAM LIDIK",
      waktuDilaporkan: nowLocal()
    },
    korban: [emptyPerson()],
    saksi: [],
    tindakPidana: "",
    barangBukti: [],
    uraian: "",
    ringkasan: { kondisiKorban: "", kerugian: "", motif: "", sasaran: "", modus: "" },
    tindakan: [...LP_DEFAULT_ACTIONS],
    penandatangan: {
      kota: letterhead?.city ?? "",
      tanggal: nowLocal().slice(0, 10),
      mengetahuiJabatan: letterhead?.signerTitle ?? "",
      mengetahuiNama: letterhead?.signerName ?? "",
      mengetahuiPangkat: letterhead?.signerRank ?? "",
      penerimaNama: letterhead?.receiverName ?? "",
      penerimaPangkat: letterhead?.receiverRank ?? "",
      kapolsekJabatan: letterhead?.kapolsekTitle ?? "",
      kapolsekNama: letterhead?.kapolsekName ?? "",
      kapolsekPangkat: letterhead?.kapolsekRank ?? ""
    }
  };
}

/** Draf surat kehilangan orang kosong; penanda tangan dari kop surat. */
export function emptyMissing(letterhead: Letterhead | null, reportNo = ""): MissingPersonData {
  return {
    kind: "kehilangan_orang",
    reportNo,
    ticketId: null,
    waktuLapor: nowLocal(),
    pelapor: { ...emptyPerson(), hp: "", telp: "", email: "", medsos: "" },
    orangHilang: { ...emptyPerson(), ciri: "", keterangan: "", fotoDataUrl: null },
    penandatangan: {
      kota: letterhead?.city ?? "",
      tanggal: nowLocal().slice(0, 10),
      jabatan: letterhead?.lostSignerTitle ?? "",
      nama: letterhead?.receiverName ?? "",
      pangkat: letterhead?.receiverRank ?? ""
    }
  };
}

/** "pada hari Sabtu tanggal 28 November 2026 sekitar pukul 10.00 Wib" */
export function formatVisitTime(value: string): string {
  const t = parseLocal(value);
  if (!t) return "pada hari ... tanggal ... sekitar pukul ... Wib";
  return `pada hari ${titleCase(HARI[t.weekday]!)} tanggal ${t.day} ${titleCase(BULAN[t.month - 1]!)} ${t.year} sekitar pukul ${t.hour}.${t.minute} Wib`;
}

/** "Tangerang, 05 Juli 1969" */
export function formatBirthPlaceDate(place: string, date: string): string {
  const t = parseLocal(date);
  const when = t ? `${String(t.day).padStart(2, "0")} ${titleCase(BULAN[t.month - 1]!)} ${t.year}` : "";
  return [place, when].filter(Boolean).join(", ");
}

/** Waktu sekarang sebagai nilai input datetime-local (jam dinding WIB). */
export function nowLocal(): string {
  const wib = new Date(Date.now() + 7 * 3_600_000);
  return wib.toISOString().slice(0, 16);
}

const HARI = ["MINGGU", "SENIN", "SELASA", "RABU", "KAMIS", "JUMAT", "SABTU"];
const BULAN = [
  "JANUARI",
  "FEBRUARI",
  "MARET",
  "APRIL",
  "MEI",
  "JUNI",
  "JULI",
  "AGUSTUS",
  "SEPTEMBER",
  "OKTOBER",
  "NOVEMBER",
  "DESEMBER"
];

function titleCase(value: string): string {
  return value.charAt(0) + value.slice(1).toLowerCase();
}

interface WallClock {
  year: number;
  month: number;
  day: number;
  hour: string;
  minute: string;
  weekday: number;
}

/** "2026-06-01T04:00" → komponen jam dinding tanpa konversi zona waktu. */
function parseLocal(value: string): WallClock | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2}))?$/.exec(value);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  return {
    year,
    month,
    day,
    hour: match[4] ?? "00",
    minute: match[5] ?? "00",
    weekday: new Date(Date.UTC(year, month - 1, day)).getUTCDay()
  };
}

/** HARI SENIN, TANGGAL 1 JUNI 2026, SEKITAR PUKUL 04.00 WIB */
export function formatIncidentTime(value: string): string {
  const t = parseLocal(value);
  if (!t) return "-";
  return `HARI ${HARI[t.weekday]}, TANGGAL ${t.day} ${BULAN[t.month - 1]} ${t.year}, SEKITAR PUKUL ${t.hour}.${t.minute} WIB`;
}

/** Pada Hari Senin Tanggal 01 Juni 2026 Pukul 08.08 WIB */
export function formatReportedTime(value: string): string {
  const t = parseLocal(value);
  if (!t) return "-";
  return `Pada Hari ${titleCase(HARI[t.weekday]!)} Tanggal ${String(t.day).padStart(2, "0")} ${titleCase(
    BULAN[t.month - 1]!
  )} ${t.year} Pukul ${t.hour}.${t.minute} WIB`;
}

/** 01 Juni 2026 */
export function formatSignDate(value: string): string {
  const t = parseLocal(value);
  if (!t) return "";
  return `${String(t.day).padStart(2, "0")} ${titleCase(BULAN[t.month - 1]!)} ${t.year}`;
}

/** 14-02-1987 */
export function formatBirthDate(value: string): string {
  const t = parseLocal(value);
  return t ? `${String(t.day).padStart(2, "0")}-${String(t.month).padStart(2, "0")}-${t.year}` : "";
}

/** Umur (tahun) pada tanggal acuan (tanggal kejadian), atau null. */
export function ageAt(birth: string, reference: string): number | null {
  const b = parseLocal(birth);
  const r = parseLocal(reference) ?? parseLocal(nowLocal());
  if (!b || !r) return null;
  let age = r.year - b.year;
  if (r.month < b.month || (r.month === b.month && r.day < b.day)) age -= 1;
  return age >= 0 ? age : null;
}

/** Baris identitas korban/saksi seperti di LP: "nama/alias: ..., nomor identitas: ..." */
export function personLine(person: LpPerson, reference: string): string {
  const age = ageAt(person.tanggalLahir, reference);
  const parts = [
    `nama/alias: ${person.nama || "-"}`,
    `nomor identitas: ${person.nik || "-"}`,
    `kewarganegaraan: ${person.kewarganegaraan || "-"}`,
    `suku: ${person.suku}`,
    `jenis kelamin: ${person.jenisKelamin || "-"}`,
    `tempat/tanggal lahir: ${[person.tempatLahir, person.tanggalLahir].filter(Boolean).join("/ ") || "-"}`,
    age !== null ? `umur: ${age} tahun` : null,
    `pekerjaan: ${person.pekerjaan || "-"}`,
    `agama: ${person.agama || "-"}`,
    `alamat ${person.alamat || "-"}`
  ];
  return parts.filter((part): part is string => part !== null).join(", ");
}

/** "Korban : ( Nama : ..., Suku / Bangsa : ..., ... ), dengan kerugian : ..." */
export function summaryLine(report: PoliceReportData): string | null {
  const first = report.korban[0];
  const r = report.ringkasan;
  if (!first?.nama && !r.kerugian && !r.motif && !r.sasaran && !r.modus) return null;
  return [
    `Korban : ( Nama : ${first?.nama || "-"}, Suku / Bangsa : ${first?.suku || first?.kewarganegaraan || "-"} , Kelamin : ${
      first?.jenisKelamin || "-"
    } , Pekerjaan : ${first?.pekerjaan || "-"} , Kondisi : ${r.kondisiKorban || "-"} )`,
    `dengan kerugian : ${r.kerugian || "-"} , motif kejahatan : ${r.motif || "-"} , sasaran kejahatan : ${
      r.sasaran || "-"
    } , modus operandi : ${r.modus || "-"} .`
  ].join(", ");
}

/** Jenis kejahatan untuk dropdown LP (diatur admin di Sistem). */
export interface CrimeType {
  name: string;
  pasal: string;
}
