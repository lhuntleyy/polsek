import { describe, expect, it } from "vitest";
import { parseYesNo } from "./confirmation.js";

describe("parseYesNo", () => {
  it.each([
    "y", "Y", "ya", "Ya.", "iya", "IYA", "iy", "iyaaa", "iyaa sudah", "iye", "yoi", "yes", "ok", "oke",
    "okee", "okey", "sip", "siiip", "siap", "sudah", "sdh", "udah", "udh", "udh pak", "dah", "beres",
    "sudah ditangani", "sudah tertangani pak", "selesai", "alhamdulillah sudah", "makasih pak",
    "terima kasih", "👍", "✅", "1", "iya pak terima kasih banyak"
  ])("reads %j as YES", (text) => {
    expect(parseYesNo(text)).toBe("yes");
  });

  it.each([
    "t", "T", "tdk", "tidak", "TIDAK", "tidaaak", "tdkkk", "ga", "gak", "gk", "g", "ngga", "nggak",
    "enggak", "engga", "kagak", "no", "belum", "blm", "blom", "belom", "belum pak", "belum ada yang datang",
    "petugas belum datang", "👎", "❌", "2", "ya belum", "sudah tapi belum selesai", "gk ada yg dtg"
  ])("reads %j as NO", (text) => {
    expect(parseYesNo(text)).toBe("no");
  });

  it.each([
    "", "halo", "kapan petugas datang?", "LAPOR",
    "saya mau lapor ada kejadian lain di dekat rumah saya tadi malam sekitar jam sepuluh"
  ])("does not treat %j as an answer", (text) => {
    expect(parseYesNo(text)).toBeNull();
  });
});
