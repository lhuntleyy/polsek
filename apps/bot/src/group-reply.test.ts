import { describe, expect, it } from "vitest";
import { replyToGroupCommand, ticketNoFromQuoted } from "./group-reply.js";

const FORWARD = [
  "🚨 *P1 · Lainnya*",
  "#DEMO-261123-014 — DARURAT Lainnya: kasih sayang",
  "Pelapor: janda muda (62895410342813)",
  "*Balas (reply) untuk menanggapi*"
].join("\n");

describe("ticketNoFromQuoted", () => {
  it("reads the ticket number from a forwarded ticket", () => {
    expect(ticketNoFromQuoted(FORWARD)).toBe("DEMO-261123-014");
  });

  it("reads the ticket number from a group status message", () => {
    expect(ticketNoFromQuoted("🚓 BKS-261125-003 — *Bripka Andi* sedang jalan ke TKP.")).toBe(
      "BKS-261125-003"
    );
  });

  it("ignores phone numbers and plain chat", () => {
    expect(ticketNoFromQuoted("Pelapor: Budi (62895410342813)")).toBeNull();
    expect(ticketNoFromQuoted(undefined)).toBeNull();
  });
});

describe("replyToGroupCommand", () => {
  it.each([
    ["otw", "/otw DEMO-261123-014"],
    ["OTW", "/otw DEMO-261123-014"],
    ["Otw ndan", "/otw DEMO-261123-014 ndan"],
    ["meluncur", "/otw DEMO-261123-014"],
    ["tiba", "/tiba DEMO-261123-014"],
    ["tkp", "/tiba DEMO-261123-014"],
    ["sudah di tkp", "/tiba DEMO-261123-014"],
    ["sampai", "/tiba DEMO-261123-014"],
    ["selesai", "/selesai DEMO-261123-014"],
    ["selesai, warga sudah damai", "/selesai DEMO-261123-014 warga sudah damai"],
    ["status", "/status DEMO-261123-014"],
    ["/otw", "/otw DEMO-261123-014"],
    ["/otw 014", "/otw DEMO-261123-014"],
    ["/selesai 014 aman", "/selesai DEMO-261123-014 aman"]
  ])("maps reply %j", (text, expected) => {
    expect(replyToGroupCommand(text, FORWARD)).toBe(expected);
  });

  it("treats any other reply to a ticket forward as a response (heading there)", () => {
    expect(replyToGroupCommand("siap ndan", FORWARD)).toBe("/tanggap DEMO-261123-014 siap ndan");
    expect(replyToGroupCommand("otwnya siapa?", FORWARD)).toBe(
      "/tanggap DEMO-261123-014 otwnya siapa?"
    );
  });

  it("ignores empty replies and free chat on bot status messages", () => {
    expect(replyToGroupCommand("", FORWARD)).toBeNull();
    // Status ditunda sudah dihapus: "tunda ..." tidak boleh berubah jadi OTW.
    expect(replyToGroupCommand("tunda menunggu unit", FORWARD)).toBeNull();
    expect(
      replyToGroupCommand("mantap", "🚓 DEMO-261123-014 — *Bripka Andi* sedang jalan ke TKP.")
    ).toBeNull();
  });

  it("ignores replies to messages without a ticket number", () => {
    expect(replyToGroupCommand("otw", "Selamat pagi rekan-rekan")).toBeNull();
    expect(replyToGroupCommand("otw", undefined)).toBeNull();
  });
});
