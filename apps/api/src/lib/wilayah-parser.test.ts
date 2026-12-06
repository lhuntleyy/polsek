import { describe, expect, it } from "vitest";
import { buildWilayahWorkbook } from "./__fixtures__/wilayah-workbook.js";
import { classifyWorship, desaKey, parseCount, parsePhone } from "./wilayah-parser.js";
import { parseWorkbook, spreadsheetId } from "./wilayah-sync.js";

describe("wilayah parser helpers", () => {
  it("normalizes desa names so headings, rekap and addresses match", () => {
    expect(desaKey("DS. KP. MELAYU BARAT")).toBe("kampungmelayubarat");
    expect(desaKey("DESA KAMPUNG MELAYU BARAT")).toBe("kampungmelayubarat");
    expect(desaKey("DESATANJUNG BURUNG")).toBe(desaKey("DS. TJ. BURUNG"));
    expect(desaKey("KEL. DADAP")).toBe("dadap");
  });

  it("reads phone numbers stored as numbers or text", () => {
    expect(parsePhone(81285230678)).toBe("081285230678");
    expect(parsePhone("Rosidah, S.Pd,  0859-2148-0469")).toBe("085921480469");
    expect(parsePhone("+62 812 0000 0001")).toBe("081200000001");
    expect(parsePhone("tidak ada")).toBeNull();
  });

  it("reinterprets thousands written as decimals", () => {
    expect(parseCount(2.902)).toMatchObject({ value: 2902, exact: true });
    expect(parseCount(10.11)).toMatchObject({ value: 10110, exact: false });
    expect(parseCount("13.180")).toMatchObject({ value: 13180, exact: true });
    expect(parseCount(6052)).toMatchObject({ value: 6052, reinterpreted: false });
  });

  it("classifies places of worship by name", () => {
    expect(classifyWorship("GPDI – Bethlehem", "masjid")).toBe("gereja");
    expect(classifyWorship("Masjid Nurul Contoh", "gereja")).toBe("masjid");
    expect(classifyWorship("Vihara Contoh", "gereja")).toBe("vihara");
  });

  it("extracts the spreadsheet id from a Google Sheets link", () => {
    expect(spreadsheetId("https://docs.google.com/spreadsheets/d/AbcdefghijKLMNOPQRST_-123/edit?gid=1#gid=1")).toBe(
      "AbcdefghijKLMNOPQRST_-123"
    );
    expect(spreadsheetId("https://example.com/file.xlsx")).toBeNull();
  });
});

describe("wilayah workbook parsing", () => {
  it("parses rekap, fasilitas, TOGA, sekolah and tempat ibadah per desa", async () => {
    const result = await parseWorkbook(await buildWilayahWorkbook(), "teluknaga");
    expect(result.desa.map((desa) => desa.name)).toEqual(["Kp. Contoh Barat", "Tj. Uji", "Dummy Jaya"]);
    const [barat, uji, jaya] = result.desa;

    expect(barat).toMatchObject({ jenis: "desa", kecamatan: "Teluknaga", rt: 10, rw: 4, kk: 1000, total: 3100 });
    expect(barat?.lansia).toBe(50);
    expect(barat?.fasilitas.sekolah.sd).toEqual({ negeri: 2, swasta: 1 });
    expect(barat?.fasilitas.ibadah).toMatchObject({ masjid: 3, gereja: 1 });
    expect(barat?.contacts.toga).toEqual([
      { nama: "UST. FIKTIF SATU", hp: "081200000001", alamat: "KP. CONTOH BARAT" },
      { nama: "H. FIKTIF DUA", hp: "081300000002", alamat: "KP. CONTOH BARAT" }
    ]);
    expect(barat?.contacts.sekolah).toEqual([
      { tingkat: "SD", nama: "SDN 1 CONTOH", alamat: "Jl. Uji Rt 01/01", kepala: "Ibu Fiktif, S.Pd", hp: "081300000004" },
      { tingkat: "SMK", nama: "SMK CONTOH", alamat: "Jl. Uji 2", kepala: "Pak Fiktif", hp: "081300000005" }
    ]);
    expect(barat?.contacts.ibadah).toEqual([
      {
        jenis: "masjid",
        nama: "Masjid Al Fiktif",
        alamat: "Kp. Contoh RT 01/02 Desa Kp. Contoh Barat",
        pengurus: "Ust. Fiktif",
        hp: "081300000006"
      }
    ]);

    // "4.1" ambigu → dihitung ulang dari L + P; "1.234" dibaca 1234 tanpa peringatan.
    expect(uji).toMatchObject({ kk: 1234, laki: 2000, perempuan: 2100, total: 4100 });
    expect(uji?.warnings).toHaveLength(1);
    expect(uji?.warnings[0]).toContain("dihitung ulang");
    expect(uji?.contacts.toga.map((item) => item.nama)).toEqual(["TOKOH TANPA JUDUL"]);
    expect(uji?.contacts.sekolah).toEqual([
      { tingkat: "SD", nama: "SDN TANPA JUDUL ALAMAT", alamat: "Kp. Uji Rt 09/09", kepala: "Guru Fiktif", hp: "081300000007" }
    ]);
    expect(uji?.contacts.ibadah[0]).toMatchObject({
      jenis: "gereja",
      nama: "GBI CONTOH",
      pengurus: "BP. Fiktif",
      hp: "081200000009"
    });

    expect(jaya).toMatchObject({ jenis: "kelurahan", kecamatan: "Kosambi" });
    expect(jaya?.contacts.ibadah.map((item) => item.nama)).toEqual(["Masjid Salah Ketik"]);
    expect(result.unmatched).toEqual([]);
  });

  it("explains which sheets exist when the sheet name is wrong", async () => {
    await expect(parseWorkbook(await buildWilayahWorkbook(), "SEPATAN")).rejects.toThrow(/PETUNJUK, TELUKNAGA/);
  });
});
