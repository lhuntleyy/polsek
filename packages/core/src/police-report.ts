import { z } from "zod";

/**
 * Laporan Polisi (LP) Model A/B: dokumen resmi SPKT yang dicetak/di-PDF-kan.
 * Model A dibuat atas temuan petugas sendiri, Model B atas laporan masyarakat.
 */

export const LP_MODELS = ["A", "B"] as const;
export type LpModel = (typeof LP_MODELS)[number];

export const LP_GENDERS = ["Laki-laki", "Perempuan"] as const;

export const LP_DEFAULT_ACTIONS = [
  "Membuat Laporan Polisi",
  "Membuat tanda bukti laporan",
  "Menerima barang bukti"
];

const text = (max: number) => z.string().trim().max(max).default("");

/** Tanggal (YYYY-MM-DD) atau kosong. */
const dateText = z
  .string()
  .trim()
  .regex(/^(\d{4}-\d{2}-\d{2})?$/, "Format tanggal harus YYYY-MM-DD")
  .default("");

/** Waktu lokal (YYYY-MM-DDTHH:mm, jam dinding unit) atau kosong. */
const localDateTime = z
  .string()
  .trim()
  .regex(/^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2})?$/, "Format waktu harus YYYY-MM-DDTHH:mm")
  .default("");

export const lpPersonSchema = z.object({
  nama: text(120),
  nik: text(32),
  kewarganegaraan: z.string().trim().max(60).default("Indonesia"),
  suku: text(60),
  jenisKelamin: z.union([z.enum(LP_GENDERS), z.literal("")]).default(""),
  tempatLahir: text(80),
  tanggalLahir: dateText,
  pekerjaan: text(80),
  agama: text(40),
  alamat: text(400)
});

export const lpReporterSchema = lpPersonSchema.extend({
  hp: text(40),
  telp: text(40),
  email: text(120),
  medsos: text(120)
});

export const policeReportInputSchema = z.object({
  model: z.enum(LP_MODELS).default("B"),
  reportNo: z.string().trim().min(3, "Nomor LP wajib diisi").max(160),
  ticketId: z.string().trim().min(1).nullable().optional(),
  /** Kelurahan/desa TKP dari daftar wilayah (polygon); wajib untuk LP baru (pemetaan LP). */
  regionId: z.string().trim().min(1).nullable().default(null),
  /** Jenis kejahatan dari daftar yang diatur admin di Sistem. */
  jenisKejahatan: text(120),
  pelapor: lpReporterSchema,
  peristiwa: z.object({
    waktuKejadian: localDateTime,
    tempatKejadian: text(400),
    lat: z.number().min(-90).max(90).nullable().default(null),
    lng: z.number().min(-180).max(180).nullable().default(null),
    apaYangTerjadi: text(200),
    terlapor: z.string().trim().max(400).default("DALAM LIDIK"),
    waktuDilaporkan: localDateTime
  }),
  korban: z.array(lpPersonSchema).max(10).default([]),
  saksi: z.array(lpPersonSchema).max(20).default([]),
  tindakPidana: text(1000),
  barangBukti: z.array(z.string().trim().min(1).max(300)).max(40).default([]),
  uraian: text(8000),
  /** Ringkasan kerugian di akhir uraian ("Korban : ( Nama ... ), dengan kerugian ..."). */
  ringkasan: z
    .object({
      kondisiKorban: text(120),
      kerugian: text(60),
      motif: text(120),
      sasaran: text(120),
      modus: text(120)
    })
    .prefault({}),
  tindakan: z.array(z.string().trim().min(1).max(200)).max(20).default(() => [...LP_DEFAULT_ACTIONS]),
  penandatangan: z.object({
    kota: text(80),
    tanggal: dateText,
    mengetahuiJabatan: text(300),
    mengetahuiNama: text(120),
    mengetahuiPangkat: text(120),
    penerimaNama: text(120),
    penerimaPangkat: text(120),
    /** Blok "MENGETAHUI KAPOLSEK" di tengah bawah; kosong = tidak dicetak. */
    kapolsekJabatan: text(300),
    kapolsekNama: text(120),
    kapolsekPangkat: text(120)
  })
});

export type LpPerson = z.infer<typeof lpPersonSchema>;

/** Satu jenis kejahatan untuk dropdown LP; pasal mengisi "Tindak pidana apa" otomatis. */
export const crimeTypeSchema = z.object({
  name: z.string().trim().min(2, "Nama jenis kejahatan minimal 2 karakter").max(120),
  pasal: z.string().trim().max(500).default("")
});
export const crimeTypesSchema = z
  .array(crimeTypeSchema)
  .max(100)
  .refine(
    (items) => new Set(items.map((item) => item.name.toLowerCase())).size === items.length,
    "Nama jenis kejahatan tidak boleh dobel"
  );
export type CrimeType = z.infer<typeof crimeTypeSchema>;

/** Daftar awal; admin bisa menambah, mengubah, atau menghapus di Sistem. */
export const DEFAULT_CRIME_TYPES: CrimeType[] = [
  { name: "Pencurian Biasa", pasal: "Pencurian sebagaimana dimaksud dalam Pasal 476 UU 1/2023 tentang KUHP" },
  { name: "Pencurian dengan Pemberatan (Curat)", pasal: "Pencurian dengan pemberatan sebagaimana dimaksud dalam Pasal 477 UU 1/2023 tentang KUHP" },
  { name: "Pencurian dengan Kekerasan (Curas)", pasal: "Pencurian dengan kekerasan sebagaimana dimaksud dalam Pasal 479 UU 1/2023 tentang KUHP" },
  { name: "Pencurian Kendaraan Bermotor (Curanmor)", pasal: "" },
  { name: "Penganiayaan", pasal: "" },
  { name: "Pengeroyokan", pasal: "" },
  { name: "Penipuan", pasal: "" },
  { name: "Penggelapan", pasal: "" },
  { name: "Pengancaman", pasal: "" },
  { name: "Perusakan", pasal: "" },
  { name: "Narkotika", pasal: "" },
  { name: "Kekerasan Dalam Rumah Tangga (KDRT)", pasal: "" },
  { name: "Perjudian", pasal: "" },
  { name: "Lainnya", pasal: "" }
];

/** Jenis dokumen yang bisa dibuat dari menu LP. */
export const REPORT_KINDS = ["lp", "kehilangan_orang"] as const;
export type ReportKind = (typeof REPORT_KINDS)[number];

/** Foto orang hilang: JPEG/PNG/WEBP kecil (diperkecil di browser), maks ±500 KB. */
const photoDataUrl = z
  .string()
  .max(700_000, "Foto terlalu besar (maks ±500 KB)")
  .regex(/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/, "Foto harus PNG, JPG, atau WEBP");

/**
 * Surat Tanda Penerimaan Laporan Kehilangan Orang / Keluarga atau
 * Meninggalkan Rumah.
 */
export const missingPersonReportSchema = z.object({
  kind: z.literal("kehilangan_orang"),
  reportNo: z.string().trim().min(3, "Nomor surat wajib diisi").max(160),
  ticketId: z.string().trim().min(1).nullable().optional(),
  /** Waktu pelapor datang ke kantor (jam dinding unit). */
  waktuLapor: localDateTime,
  pelapor: lpReporterSchema,
  orangHilang: lpPersonSchema.extend({
    ciri: text(1000),
    keterangan: text(2000),
    fotoDataUrl: photoDataUrl.nullable().default(null)
  }),
  penandatangan: z.object({
    kota: text(80),
    tanggal: dateText,
    jabatan: text(300),
    nama: text(120),
    pangkat: text(120)
  })
});

export type MissingPersonReportInput = z.infer<typeof missingPersonReportSchema>;
export type PoliceReportInput = z.infer<typeof policeReportInputSchema>;

export const policeReportQuerySchema = z.object({
  q: z.string().trim().max(120).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(100)
});

/** Logo kop: gambar kecil (PNG/JPEG/WEBP) sebagai data URL, maks ±300 KB. */
const logoDataUrl = z
  .string()
  .max(420_000, "Logo terlalu besar (maks ±300 KB)")
  .regex(/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/, "Logo harus PNG, JPG, atau WEBP");

export const letterheadSchema = z.object({
  /** Baris kop kiri atas, mis. KEPOLISIAN NEGARA REPUBLIK INDONESIA / DAERAH ... / RESOR ... */
  lines: z.array(z.string().trim().max(80)).min(1).max(5),
  logoDataUrl: logoDataUrl.nullable(),
  /** Bagian nomor LP setelah tahun, mis. SPKT/POLSEK TELUKNAGA/POLRES METRO TANGERANG KOTA/POLDA METRO JAYA */
  numberSuffix: z.string().trim().max(160),
  /** Akhiran nomor surat kehilangan orang, mis. SPKT/Sek Tl. Naga/Restro Tgr Kota/PMJ */
  lostNumberSuffix: z.string().trim().max(160).default(""),
  /** Jabatan penanda tangan surat kehilangan, mis. An. KEPALA KEPOLISIAN SEKTOR ...\nSPKT "A" */
  lostSignerTitle: z.string().trim().max(300).default(""),
  /** Kota tempat penandatanganan, mis. Tangerang. */
  city: z.string().trim().max(80),
  /** Kalimat "Pelapor datang melaporkan ke ..." untuk uraian. */
  officeName: z.string().trim().max(120),
  signerTitle: z.string().trim().max(300),
  signerName: z.string().trim().max(120),
  signerRank: z.string().trim().max(120),
  receiverName: z.string().trim().max(120),
  receiverRank: z.string().trim().max(120),
  kapolsekTitle: z.string().trim().max(300).default(""),
  kapolsekName: z.string().trim().max(120).default(""),
  kapolsekRank: z.string().trim().max(120).default("")
});

export type Letterhead = z.infer<typeof letterheadSchema>;

export const DEFAULT_LETTERHEAD: Letterhead = {
  lines: ["KEPOLISIAN NEGARA REPUBLIK INDONESIA", "DAERAH ...", "RESOR ..."],
  logoDataUrl: null,
  numberSuffix: "SPKT/POLSEK .../POLRES .../POLDA ...",
  lostNumberSuffix: "SPKT/...",
  lostSignerTitle: "An. KEPALA KEPOLISIAN SEKTOR ...\nSPKT \"A\"",
  city: "",
  officeName: "",
  signerTitle: "a.n. KA SPKT ...",
  signerName: "",
  signerRank: "",
  receiverName: "",
  receiverRank: "",
  kapolsekTitle: "",
  kapolsekName: "",
  kapolsekRank: ""
};

const ROMAN_MONTHS = ["I", "II", "III", "IV", "V", "VI", "VII", "VIII", "IX", "X", "XI", "XII"];

/** Bulan 1–12 → angka Romawi (VI untuk Juni). */
export function romanMonth(month: number): string {
  return ROMAN_MONTHS[month - 1] ?? String(month);
}

/** Nomor LP: LP/B/1208/VI/2026/SPKT/POLSEK .../POLRES .../POLDA ... */
export function formatLpNumber(
  model: LpModel,
  sequence: number,
  month: number,
  year: number,
  suffix: string
): string {
  return [`LP/${model}/${sequence}/${romanMonth(month)}/${year}`, suffix.trim()]
    .filter(Boolean)
    .join("/");
}

/** Nomor surat kehilangan orang: B/18/XI/2026/SPKT/Sek .../Restro .../PMJ */
export function formatLostNumber(sequence: number, month: number, year: number, suffix: string): string {
  return [`B/${sequence}/${romanMonth(month)}/${year}`, suffix.trim()].filter(Boolean).join("/");
}
