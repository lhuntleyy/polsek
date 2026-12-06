import ExcelJS from "exceljs";

/**
 * Workbook fiktif berformat "REKAPITULASI DATA DEMOGRAFI PER WILAYAH" untuk test.
 * Semua nama, alamat, dan nomor telepon rekaan.
 */
export async function buildWilayahWorkbook(options: { withDummyJaya?: boolean } = {}): Promise<Buffer> {
  const withDummyJaya = options.withDummyJaya ?? true;
  const workbook = new ExcelJS.Workbook();
  workbook.addWorksheet("PETUNJUK").getCell("A1").value = "FORMAT PERMINTAAN DATA DEMOGRAFI";
  const sheet = workbook.addWorksheet("TELUKNAGA");
  const put = (address: string, value: ExcelJS.CellValue) => {
    sheet.getCell(address).value = value;
  };

  put("A6", "REKAPITULASI DATA DEMOGRAFI PER WILAYAH");
  put("A7", "NO");
  put("B7", "KECAMATAN / LUAS WILAYAH");
  put("C7", "KELURAHAN/DESA");
  put("P7", "TOTAL PENDUDUK");
  put("R7", "JUMLAH KELOMPOK RENTAN");
  put("D8", "RT");
  sheet.mergeCells("D8:E8");
  put("F8", "RW");
  put("J8", "KARTU KELUARGA ( KK)");
  put("L8", "LAKI-LAKI");
  put("N8", "PEREMPUAN");
  put("R9", "LANSIA");
  put("S9", "BALITA");
  put("T9", "IBU HAMIL");

  const rekap: Array<[number, string, string, number, number, number, number, number, number]> = [
    [1, "TELUKNAGA", "DS. KP. CONTOH BARAT", 10, 4, 1000, 1500, 1600, 3100],
    [2, "", "DS. TJ. UJI", 12, 5, 1.234, 2000, 2100, 4.1]
  ];
  if (withDummyJaya) rekap.push([1, "KOSAMBI", "KEL. DUMMY JAYA", 8, 3, 900, 1200, 1100, 2300]);
  let row = 10;
  for (const [no, kec, desa, rt, rw, kk, l, p, total] of rekap) {
    if (no === 1 && row > 10) row += 2;
    put(`A${row}`, no);
    if (kec) put(`B${row}`, kec);
    put(`C${row}`, desa);
    put(`D${row}`, rt);
    sheet.mergeCells(`D${row}:E${row}`);
    put(`F${row}`, rw);
    put(`J${row}`, kk);
    put(`L${row}`, l);
    put(`N${row}`, p);
    put(`P${row}`, total);
    if (row === 10) {
      put(`R${row}`, 50);
      put(`S${row}`, 30);
      put(`T${row}`, 5);
    }
    row += 1;
  }

  put("A20", "DATA FASILITAS UMUM DAN SOSIAL");
  put("A21", "NO");
  put("B21", "KECAMATAN");
  put("C21", "KELURAHAN/DESA");
  put("D21", "RT");
  put("E21", "JUMLAH SEKOLAH");
  put("Q21", "JUMLAH TEMPAT IBADAH");
  const levels: Array<[string, string]> = [
    ["E", "TK"],
    ["G", "SD"],
    ["I", "SMP"],
    ["K", "SMA"],
    ["M", "SMK"],
    ["O", "UNIVERSITAS"],
    ["Q", "MASJID "],
    ["R", "GEREJA"],
    ["S", "VIHARA"],
    ["T", "Dll"]
  ];
  for (const [col, label] of levels) put(`${col}22`, label);
  for (const col of ["E", "G", "I", "K", "M", "O"]) {
    put(`${col}23`, "NEGERI ");
    put(`${String.fromCharCode(col.charCodeAt(0) + 1)}23`, "SWASTA");
  }
  put("A24", 1);
  put("B24", "TELUKNAGA");
  put("C24", "DS. KP. CONTOH BARAT");
  put("G24", 2);
  put("H24", 1);
  put("Q24", 3);
  put("R24", 1);
  put("A25", 2);
  put("C25", "DS. TJ. UJI");
  put("G25", 1);
  put("Q25", 2);

  put("A28", "1. TOGA / TOMAS BERPENGARUH DI MASYARAKAT DESA KP. CONTOH BARAT");
  put("K28", "TEMPAT IBADAH GEREJA");
  for (const [address, value] of [
    ["A29", "NO"],
    ["B29", "NAMA TOGA / TOMAS BERPENGARUH"],
    ["D29", "NO. HP"],
    ["F29", "ALAMAT TOGA / TOMAS"],
    ["K29", "NO"],
    ["L29", "NAMA TEMPAT IBADAH"],
    ["N29", "ALAMAT TEMPAT IBADAH "],
    ["Q29", "NAMA NO. HP PENGURUS"]
  ] as const) {
    put(address, value);
  }
  put("A30", 1);
  put("B30", "UST. FIKTIF SATU");
  put("D30", 81200000001);
  put("F30", "KP. CONTOH BARAT");
  put("K30", "DESA TJ. UJI");
  put("A31", 2);
  put("B31", "H. FIKTIF DUA");
  put("D31", "0813-0000-0002");
  put("F31", "KP. CONTOH BARAT");
  put("K31", 1);
  put("L31", "GBI CONTOH");
  put("N31", "Kp. Uji Rt. 01/01 Desa Tj. Uji Kec. Teluknaga");
  put("Q31", "BP. Fiktif : 081200000009");

  // Tabel TOGA tanpa judul desa: desa ditebak dari alamat.
  put("A34", "NO");
  put("B34", "NAMA TOGA / TOMAS BERPENGARUH");
  put("D34", "NO. HP");
  put("F34", "ALAMAT TOGA / TOMAS");
  put("A35", 1);
  put("B35", "TOKOH TANPA JUDUL");
  put("D35", 85700000003);
  put("F35", "DESA TANJUNG UJI");

  put("A38", "1. NAMA SEKOLAH DESA KP. CONTOH BARAT");
  put("A39", "NO");
  put("B39", "NAMA SEKOLAH");
  put("D39", "ALAMAT");
  put("F39", "NAMA KEPALA SEKOLAH / KESISWAAN (NO HP)");
  put("A40", "TINGKAT SD");
  put("A41", 1);
  put("B41", "SDN 1 CONTOH");
  put("D41", "Jl. Uji Rt 01/01");
  put("F41", "Ibu Fiktif, S.Pd, 081300000004");
  put("A42", "Tingkat SMA/ SMK");
  put("A43", 1);
  put("B43", "SMK CONTOH");
  put("D43", "Jl. Uji 2");
  put("F43", "Pak Fiktif 081300000005");

  put("A44", "2. NAMA SEKOLAH DESA TJ. UJI");
  put("A45", "NO");
  put("B45", "NAMA SEKOLAH");
  put("F45", "NAMA KEPALA SEKOLAH / KESISWAAN (NO HP)");
  put("A46", "TINGKAT SD");
  put("A47", 1);
  put("B47", "SDN TANPA JUDUL ALAMAT");
  put("D47", "Kp. Uji Rt 09/09");
  put("F47", "Guru Fiktif 081300000007");

  put("A50", "TEMPAT IBADAH ");
  put("A51", "NO");
  put("B51", "NAMA TEMPAT IBADAH");
  put("D51", "ALAMAT");
  put("F51", "NO HP PENGURUS");
  put("A52", "MASJID");
  put("A53", 1);
  put("B53", "Masjid Al Fiktif");
  put("D53", "Kp. Contoh RT 01/02 Desa Kp. Contoh Barat");
  put("F53", 81300000006);
  put("G53", "Ust. Fiktif");
  put("A54", 2);
  put("B54", "Masjid Salah Ketik");
  put("D54", "Kp. Uji RT 03/01 Kel. Dumy Jaya");
  put("G54", "Pengurus Rekaan");

  return Buffer.from(await workbook.xlsx.writeBuffer());
}
