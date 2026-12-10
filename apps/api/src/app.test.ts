import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { authenticator } from "otplib";
import sharp from "sharp";
import { loadConfig } from "@sigap/config";
import { ticketDateCode } from "@sigap/core";
import { buildApp } from "./app.js";
import { decryptTotpSecret, encryptTotpSecret } from "./lib/crypto.js";
import { hashPassword } from "./lib/auth.js";
import { runEscalations } from "./lib/escalation.js";
import { runConfirmations } from "./lib/confirmation.js";
import { runDailyDigest } from "./lib/digest.js";
import { nextTicketNumber } from "./lib/ticket-number.js";
import { runWilayahAutoSync } from "./lib/wilayah-sync.js";
import { sweepStagedActivityPhotos } from "./lib/activity.js";
import { buildWilayahWorkbook } from "./lib/__fixtures__/wilayah-workbook.js";

let app: FastifyInstance;
let cookie: string;
const mediaDir = mkdtempSync(join(tmpdir(), "sigap-media-test-"));

function sessionCookie(response: { headers: Record<string, unknown> }): string {
  const raw = response.headers["set-cookie"];
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (typeof value !== "string") throw new Error("Set-Cookie tidak ditemukan");
  return value.split(";")[0] as string;
}

beforeAll(async () => {
  const config = loadConfig({
    SIGAP_ENV: "test",
    SIGAP_DB_PATH: ":memory:",
    SIGAP_MEDIA_DIR: mediaDir,
    SIGAP_SEED_DEMO: "true",
    SIGAP_UNIT_CODE: "BKS",
    SIGAP_UNIT_NAME: "Polsek Contoh",
    SIGAP_ADMIN_PASSWORD: "Admin#12345",
    SIGAP_INTERNAL_TOKEN: "test-internal-token-123456",
    SIGAP_WA_GROUP_URC_JID: "120363000000000000@g.us",
    SIGAP_VAPID_PUBLIC_KEY:
      "BOLVg2vmpKz7PGqhI5ARp35rV3rxuNSHzh4r5xrvTHnlEc9QM3czQ9upKeEihpE4rt6wHoT7jL6zJllQtK2_r0A",
    SIGAP_VAPID_PRIVATE_KEY: "oRcYKFTQWaFvkb1x2p3iKrxw-aiupiURHKSUZatEQkg",
    SIGAP_VAPID_SUBJECT: "mailto:test@sigap.local",
    SIGAP_LOG_LEVEL: "silent"
  });
  app = await buildApp(config, { seed: true, logger: false, rateLimit: false });
  const login = await app.inject({
    method: "POST",
    url: "/api/auth/login",
    payload: { username: "piket", password: "Demo#12345" }
  });
  expect(login.statusCode).toBe(200);
  cookie = sessionCookie(login);
}, 60_000);

afterAll(async () => {
  await app.close();
  rmSync(mediaDir, { recursive: true, force: true });
});

describe("API foundation", () => {
  it("serves public unit config", async () => {
    const response = await app.inject({ method: "GET", url: "/api/public/config" });
    expect(response.statusCode).toBe(200);
    const body = response.json();
    expect(body.unit.code).toBe("BKS");
    expect(body.version).toBe("1.2.0");
  });

  it("rejects tickets without a session", async () => {
    const response = await app.inject({ method: "GET", url: "/api/tickets" });
    expect(response.statusCode).toBe(401);
  });

  it("returns seeded tickets for an authenticated piket", async () => {
    const response = await app.inject({
      method: "GET",
      url: "/api/tickets?limit=10",
      headers: { cookie }
    });
    expect(response.statusCode).toBe(200);
    const body = response.json();
    expect(body.items.length).toBeGreaterThan(0);
    expect(body.items[0].reporter.phoneMasked).toContain("•");
  });

  it("lets piket accept a new ticket", async () => {
    const list = await app.inject({
      method: "GET",
      url: "/api/tickets?status=baru&limit=1",
      headers: { cookie }
    });
    const ticket = list.json().items[0];
    expect(ticket).toBeTruthy();

    const response = await app.inject({
      method: "POST",
      url: `/api/tickets/${ticket.id}/transition`,
      headers: { cookie },
      payload: { to: "diterima" }
    });
    expect(response.statusCode).toBe(200);
    expect(response.json().ticket.status).toBe("diterima");
    expect(response.json().events.length).toBeGreaterThan(1);
  });

  it("does not let URC accept a new ticket", async () => {
    const login = await app.inject({
      method: "POST",
      url: "/api/auth/login",
      payload: { username: "urc", password: "Demo#12345" }
    });
    const urcCookie = sessionCookie(login);
    const list = await app.inject({
      method: "GET",
      url: "/api/tickets?status=baru&limit=1",
      headers: { cookie: urcCookie }
    });
    const ticket = list.json().items[0];
    const response = await app.inject({
      method: "POST",
      url: `/api/tickets/${ticket.id}/transition`,
      headers: { cookie: urcCookie },
      payload: { to: "diterima" }
    });
    expect(response.statusCode).toBe(403);
  });

  it("creates a manual ticket with geofence classification", async () => {
    const response = await app.inject({
      method: "POST",
      url: "/api/tickets/manual",
      headers: { cookie },
      payload: {
        reporterName: "Warga Uji",
        reporterPhone: "081200000009",
        category: "tawuran",
        priority: "P1",
        title: "Uji tiket manual",
        description: "Tes pembuatan tiket manual dari API.",
        address: "Pekayon Jaya",
        lat: -6.26,
        lng: 106.982,
        reporterConsent: true,
        source: "telepon"
      }
    });
    expect(response.statusCode).toBe(200);
    const body = response.json();
    expect(body.ticket.status).toBe("baru");
    expect(body.ticket.priority).toBe("P1");
    expect(body.ticket.locationStatus).toBe("verified");
  });

  it("lets admin update an officer WhatsApp JID", async () => {
    const login = await app.inject({
      method: "POST",
      url: "/api/auth/login",
      payload: { username: "admin", password: "Admin#12345" }
    });
    const adminCookie = sessionCookie(login);
    const officers = await app.inject({
      method: "GET",
      url: "/api/officers",
      headers: { cookie: adminCookie }
    });
    const officer = officers
      .json()
      .items.find((item: { username?: string; role: string }) => item.role === "urc");
    const response = await app.inject({
      method: "PATCH",
      url: `/api/officers/${officer.id}`,
      headers: { cookie: adminCookie },
      payload: { waJid: "628000000005@s.whatsapp.net" }
    });
    expect(response.statusCode).toBe(200);
    expect(response.json().ok).toBe(true);
  });

  it("lets admin update settings", async () => {
    const login = await app.inject({
      method: "POST",
      url: "/api/auth/login",
      payload: { username: "admin", password: "Admin#12345" }
    });
    const adminCookie = sessionCookie(login);
    const response = await app.inject({
      method: "PATCH",
      url: "/api/settings",
      headers: { cookie: adminCookie },
      payload: { wa_number: "081200000000", dpo_name: "Project Owner" }
    });
    expect(response.statusCode).toBe(200);
    expect(response.json().settings.waNumber).toBe("081200000000");
  });

  it("lets admin hide menus per role and exposes them on login and /api/me", async () => {
    const login = await app.inject({
      method: "POST",
      url: "/api/auth/login",
      payload: { username: "admin", password: "Admin#12345" }
    });
    const adminCookie = sessionCookie(login);
    expect(login.json().hiddenMenus).toEqual([]);

    const saved = await app.inject({
      method: "PATCH",
      url: "/api/settings",
      headers: { cookie: adminCookie },
      payload: { menu_hidden: { piket: ["analytics", "guide"], urc: ["map"] } }
    });
    expect(saved.statusCode).toBe(200);
    expect(saved.json().settings.menuHidden).toEqual({
      piket: ["analytics", "guide"],
      urc: ["map"]
    });

    const piketLogin = await app.inject({
      method: "POST",
      url: "/api/auth/login",
      payload: { username: "piket", password: "Demo#12345" }
    });
    expect(piketLogin.json().hiddenMenus).toEqual(["analytics", "guide"]);
    const me = await app.inject({
      method: "GET",
      url: "/api/me",
      headers: { cookie: sessionCookie(piketLogin) }
    });
    expect(me.json().hiddenMenus).toEqual(["analytics", "guide"]);

    // Admin tidak boleh mengunci dirinya sendiri dari menu Sistem.
    const lockout = await app.inject({
      method: "PATCH",
      url: "/api/settings",
      headers: { cookie: adminCookie },
      payload: { menu_hidden: { admin: ["system"] } }
    });
    expect(lockout.statusCode).toBe(400);

    // Setiap role wajib punya minimal satu menu yang tampil.
    const empty = await app.inject({
      method: "PATCH",
      url: "/api/settings",
      headers: { cookie: adminCookie },
      payload: { menu_hidden: { bhabin: ["live", "reports", "kegiatan", "map", "wilayah", "analytics", "system", "guide"] } }
    });
    expect(empty.statusCode).toBe(400);

    // Non-admin tidak bisa mengubah pengaturan menu.
    const forbidden = await app.inject({
      method: "PATCH",
      url: "/api/settings",
      headers: { cookie: sessionCookie(piketLogin) },
      payload: { menu_hidden: {} }
    });
    expect(forbidden.statusCode).toBe(403);

    const reset = await app.inject({
      method: "PATCH",
      url: "/api/settings",
      headers: { cookie: adminCookie },
      payload: { menu_hidden: {} }
    });
    expect(reset.json().settings.menuHidden).toEqual({});
  });
});

const INTERNAL_TOKEN = "test-internal-token-123456";
const GROUP_JID = "120363000000000000@g.us";

function internalHeaders() {
  return { "x-sigap-internal-token": INTERNAL_TOKEN };
}

async function loginCookie(username: string, password: string): Promise<string> {
  const response = await app.inject({
    method: "POST",
    url: "/api/auth/login",
    payload: { username, password }
  });
  expect(response.statusCode).toBe(200);
  return sessionCookie(response);
}

async function createManualTicket(
  payload: {
    reporterName: string;
    reporterPhone?: string;
    category?: string;
    priority?: string;
    title: string;
    lat?: number;
    lng?: number;
  },
  authCookie = cookie
) {
  const response = await app.inject({
    method: "POST",
    url: "/api/tickets/manual",
    headers: { cookie: authCookie },
    payload: {
      reporterName: payload.reporterName,
      reporterPhone:
        payload.reporterPhone ??
        `0812${String(Math.floor(Math.random() * 90_000_000) + 10_000_000)}`,
      category: payload.category ?? "tawuran",
      priority: payload.priority,
      title: payload.title,
      description: "Tiket uji Fase 4.",
      address: "Jl. Uji Fase 4 No. 1",
      lat: payload.lat,
      lng: payload.lng,
      reporterConsent: true
    }
  });
  expect(response.statusCode).toBe(200);
  return response.json().ticket as {
    id: string;
    ticketNo: string;
    status: string;
    duplicateOf: string | null;
  };
}

function inbound(
  sender: string,
  type: "text" | "location" | "image" | "video" | "audio" | "unknown",
  payload: {
    text?: string;
    location?: { lat: number; lng: number; accuracyM?: number };
    waMessageId?: string;
    mediaIds?: string[];
    mediaError?: string;
  } = {}
) {
  return {
    waMessageId: payload.waMessageId ?? randomUUID(),
    chatJid: sender,
    senderJid: sender,
    isGroup: false,
    type,
    text: payload.text,
    location: payload.location,
    mediaIds: payload.mediaIds,
    mediaError: payload.mediaError,
    timestamp: new Date().toISOString()
  };
}

describe("WhatsApp conversation engine", () => {
  it("rejects internal calls without a token", async () => {
    const response = await app.inject({
      method: "POST",
      url: "/internal/wa/inbound",
      payload: inbound("6281111111111@s.whatsapp.net", "text", { text: "LAPOR" })
    });
    expect(response.statusCode).toBe(401);
  });

  it("runs the normal report flow and creates a ticket", async () => {
    const sender = "6281111111111@s.whatsapp.net";
    const before = await app.inject({
      method: "GET",
      url: "/api/tickets?limit=100",
      headers: { cookie }
    });
    const beforeCount = before.json().items.length;

    const steps: Array<{ type: "text" | "location"; text?: string; location?: { lat: number; lng: number } }> = [
      { type: "text", text: "LAPOR" },
      { type: "text", text: "Budi Santoso" },
      { type: "text", text: "1" },
      { type: "text", text: "Ada tawuran di depan pasar, sekitar 15 orang." },
      { type: "location", location: { lat: -6.26, lng: 106.982 } },
      { type: "text", text: "SELESAI" },
      { type: "text", text: "1" }
    ];

    for (const step of steps) {
      const response = await app.inject({
        method: "POST",
        url: "/internal/wa/inbound",
        headers: internalHeaders(),
        payload: inbound(sender, step.type, step)
      });
      expect(response.statusCode).toBe(200);
    }

    const after = await app.inject({
      method: "GET",
      url: "/api/tickets?limit=100",
      headers: { cookie }
    });
    const items = after.json().items;
    expect(items.length).toBe(beforeCount + 1);
    const ticket = items.find((item: { reporter: { name: string } }) => item.reporter.name === "Budi Santoso");
    expect(ticket).toBeTruthy();
    expect(ticket.status).toBe("baru");
    expect(ticket.priority).toBe("P2");
    expect(ticket.category).toBe("tawuran");
    expect(ticket.locationStatus).toBe("verified");

    const outbox = await app.inject({
      method: "GET",
      url: "/internal/outbox?limit=50",
      headers: internalHeaders()
    });
    const messages = outbox.json().items as Array<{
      targetJid: string;
      payload: { text?: string };
    }>;
    // Laporan baru belum masuk grup URC sebelum diterima piket.
    expect(
      messages.some(
        (item) => item.targetJid === GROUP_JID && item.payload.text?.includes(ticket.ticketNo)
      )
    ).toBe(false);

    const accept = await app.inject({
      method: "POST",
      url: `/api/tickets/${ticket.id}/transition`,
      headers: { cookie },
      payload: { to: "diterima" }
    });
    expect(accept.statusCode).toBe(200);
    const groupRow = app.sqlite
      .prepare(
        "SELECT payload_json FROM outbound_messages WHERE target_jid = ? AND payload_json LIKE ?"
      )
      .get(GROUP_JID, `%${ticket.ticketNo}%`) as { payload_json: string } | undefined;
    expect(groupRow).toBeTruthy();
    const groupText = (JSON.parse(groupRow!.payload_json) as { text: string }).text;
    expect(groupText).toContain(ticket.ticketNo);
    expect(groupText).toContain("Diterima piket:");
    expect(groupText).toContain("Budi Santoso");
  });

  it("deduplicates the same WhatsApp message id", async () => {
    const sender = "6281111111112@s.whatsapp.net";
    const waMessageId = randomUUID();
    const first = await app.inject({
      method: "POST",
      url: "/internal/wa/inbound",
      headers: internalHeaders(),
      payload: inbound(sender, "text", { text: "LAPOR", waMessageId })
    });
    const second = await app.inject({
      method: "POST",
      url: "/internal/wa/inbound",
      headers: internalHeaders(),
      payload: inbound(sender, "text", { text: "LAPOR", waMessageId })
    });
    expect(first.json().duplicate).toBeUndefined();
    expect(second.json().duplicate).toBe(true);
  });

  it("recognises affixed emergency words such as perampokan / bersenjata", async () => {
    const sender = "6281111111177@s.whatsapp.net";
    await app.inject({
      method: "POST",
      url: "/internal/wa/inbound",
      headers: internalHeaders(),
      payload: inbound(sender, "text", {
        text: "Tolong sedang ada perampokan di rumah saya dan bersenjata"
      })
    });
    const last = app.sqlite
      .prepare(
        "SELECT payload_json FROM outbound_messages WHERE target_jid = ? ORDER BY created_at DESC, rowid DESC LIMIT 1"
      )
      .get(sender) as { payload_json: string };
    expect(JSON.parse(last.payload_json).text).toContain("kejadian DARURAT");
  });

  it("asks for confirmation on emergency keywords, then creates P1 on YA", async () => {
    const sender = "6281111111113@s.whatsapp.net";
    const countP1 = async () =>
      (
        await app.inject({ method: "GET", url: "/api/tickets?limit=100&priority=P1", headers: { cookie } })
      ).json().items.length as number;
    const before = await countP1();

    const response = await app.inject({
      method: "POST",
      url: "/internal/wa/inbound",
      headers: internalHeaders(),
      payload: inbound(sender, "text", {
        text: "TAWURAN di depan sekolah, ada yang bawa senjata"
      })
    });
    expect(response.statusCode).toBe(200);
    // Kata kunci saja belum membuat P1 (mencegah alarm palsu).
    expect(await countP1()).toBe(before);

    for (const step of [
      { type: "text" as const, text: "1" },
      { type: "text" as const, text: "Siti Aminah" }
    ]) {
      await app.inject({
        method: "POST",
        url: "/internal/wa/inbound",
        headers: internalHeaders(),
        payload: inbound(sender, step.type, step)
      });
    }
    // Lokasi wajib: tiket P1 belum dibuat sebelum lokasi dikirim.
    expect(await countP1()).toBe(before);
    await app.inject({
      method: "POST",
      url: "/internal/wa/inbound",
      headers: internalHeaders(),
      payload: inbound(sender, "location", { location: { lat: -6.26, lng: 106.982 } })
    });
    const list = await app.inject({
      method: "GET",
      url: "/api/tickets?limit=100",
      headers: { cookie }
    });
    const ticket = list
      .json()
      .items.find((item: { reporter: { name: string }; priority: string; description: string }) =>
        item.priority === "P1" && item.description?.includes("ada yang bawa senjata")
      );
    expect(ticket).toBeTruthy();
    expect(ticket.priority).toBe("P1");
    expect(ticket.category).toBe("tawuran");
  });

  it("treats a keyword message as a normal report when the reporter answers TIDAK", async () => {
    const sender = "6281111111123@s.whatsapp.net";
    const countP1 = async () =>
      (
        await app.inject({ method: "GET", url: "/api/tickets?limit=100&priority=P1", headers: { cookie } })
      ).json().items.length as number;
    const before = await countP1();
    for (const text of ["Info banjir di RW 3 kemarin sudah surut", "2"]) {
      await app.inject({
        method: "POST",
        url: "/internal/wa/inbound",
        headers: internalHeaders(),
        payload: inbound(sender, "text", { text })
      });
    }
    expect(await countP1()).toBe(before);
    const row = app.sqlite
      .prepare("SELECT state, context_json FROM conversations WHERE wa_jid = ?")
      .get(sender) as { state: string; context_json: string };
    // Nama belum ada → ditanya nama dulu; deskripsi awal dipertahankan.
    expect(row.state).toBe("AWAIT_NAME");
    expect(JSON.parse(row.context_json).description).toContain("banjir");
  });

  it("creates P1 from DARURAT once the reason, name, and location are given", async () => {
    const sender = "6281111111124@s.whatsapp.net";
    const send = (step: { type: "text" | "location"; text?: string; location?: { lat: number; lng: number } }) =>
      app.inject({
        method: "POST",
        url: "/internal/wa/inbound",
        headers: internalHeaders(),
        payload: inbound(sender, step.type, step)
      });
    const ticketFor = () =>
      app.sqlite
        .prepare(
          "SELECT t.priority, t.category, t.title FROM tickets t JOIN reporters r ON r.id = t.reporter_id WHERE r.wa_jid = ?"
        )
        .get(sender) as { priority: string; category: string; title: string } | undefined;
    await send({ type: "text", text: "DARURAT rumah warga terbakar" });
    await send({ type: "text", text: "Warga Darurat" });
    expect(ticketFor()).toBeUndefined();
    await send({ type: "text", text: "LEWATI" });
    expect(ticketFor()).toBeUndefined();
    await send({ type: "location", location: { lat: -6.26, lng: 106.982 } });
    const ticket = ticketFor();
    expect(ticket?.priority).toBe("P1");
    expect(ticket?.category).toBe("kebakaran");
    expect(ticket?.title).toContain("rumah warga terbakar");

    // Darurat di dalam wilkum langsung diteruskan ke grup URC tanpa menunggu piket.
    const dispatched = app.sqlite
      .prepare(
        "SELECT t.status, t.ack_at, t.ticket_no FROM tickets t JOIN reporters r ON r.id = t.reporter_id WHERE r.wa_jid = ?"
      )
      .get(sender) as { status: string; ack_at: string | null; ticket_no: string };
    expect(dispatched.status).toBe("diterima");
    expect(dispatched.ack_at).toBeTruthy();
    const forward = app.sqlite
      .prepare("SELECT payload_json FROM outbound_messages WHERE target_jid = ? AND payload_json LIKE ?")
      .get(GROUP_JID, `%${dispatched.ticket_no}%`) as { payload_json: string } | undefined;
    expect(forward?.payload_json).toContain("Balas (reply) untuk menanggapi");
    expect(forward?.payload_json).not.toContain("TUNDA <alasan>");
  });

  it("does not create P1 when DARURAT is sent without saying what happened", async () => {
    const sender = "6281111111126@s.whatsapp.net";
    for (const text of ["DARURAT", "tolong darurat", "test test"]) {
      await app.inject({
        method: "POST",
        url: "/internal/wa/inbound",
        headers: internalHeaders(),
        payload: inbound(sender, "text", { text })
      });
    }
    const tickets = app.sqlite
      .prepare("SELECT COUNT(*) AS n FROM tickets t JOIN reporters r ON r.id = t.reporter_id WHERE r.wa_jid = ?")
      .get(sender) as { n: number };
    expect(tickets.n).toBe(0);
    const row = app.sqlite
      .prepare("SELECT state FROM conversations WHERE wa_jid = ?")
      .get(sender) as { state: string };
    expect(row.state).toBe("AWAIT_EMERGENCY_DESC");
  });

  it("starts a normal report (not P1) when a location is shared without context", async () => {
    const sender = "6281111111125@s.whatsapp.net";
    await app.inject({
      method: "POST",
      url: "/internal/wa/inbound",
      headers: internalHeaders(),
      payload: inbound(sender, "location", { location: { lat: -6.26, lng: 106.982 } })
    });
    const tickets = app.sqlite
      .prepare("SELECT COUNT(*) AS n FROM tickets t JOIN reporters r ON r.id = t.reporter_id WHERE r.wa_jid = ?")
      .get(sender) as { n: number };
    expect(tickets.n).toBe(0);
    const row = app.sqlite
      .prepare("SELECT state, context_json FROM conversations WHERE wa_jid = ?")
      .get(sender) as { state: string; context_json: string };
    expect(row.state).toBe("AWAIT_NAME");
    expect(JSON.parse(row.context_json).lat).toBeCloseTo(-6.26);
  });

  it("redirects a location outside the wilkum", async () => {
    const sender = "6281111111114@s.whatsapp.net";
    const before = await app.inject({
      method: "GET",
      url: "/api/tickets?limit=100",
      headers: { cookie }
    });
    const beforeCount = before.json().items.length;

    const flow = [
      { type: "text" as const, text: "LAPOR" },
      { type: "text" as const, text: "Warga Luar" },
      { type: "text" as const, text: "1" },
      { type: "text" as const, text: "Laporan di luar wilayah" },
      { type: "location" as const, location: { lat: 0, lng: 0 } }
    ];
    for (const step of flow) {
      await app.inject({
        method: "POST",
        url: "/internal/wa/inbound",
        headers: internalHeaders(),
        payload: inbound(sender, step.type, step)
      });
    }

    const after = await app.inject({
      method: "GET",
      url: "/api/tickets?limit=100",
      headers: { cookie }
    });
    expect(after.json().items.length).toBe(beforeCount);

    const outbox = await app.inject({
      method: "GET",
      url: "/internal/outbox?limit=50",
      headers: internalHeaders()
    });
    expect(outbox.statusCode).toBe(200);
    const texts = (outbox.json().items as Array<{ payload: { text?: string } }>).map(
      (item) => item.payload.text ?? ""
    );
    expect(texts.some((text) => text.includes("di luar wilayah hukum"))).toBe(true);
  });

  it("reveals a group ID before the group is registered", async () => {
    const groupJid = "120363999999999999@g.us";
    const response = await app.inject({
      method: "POST",
      url: "/internal/wa/group-command",
      headers: internalHeaders(),
      payload: {
        waMessageId: randomUUID(),
        groupJid,
        senderJid: "6281111111110@s.whatsapp.net",
        text: "/id",
        timestamp: new Date().toISOString()
      }
    });
    expect(response.statusCode).toBe(200);
    expect(response.json().replies).toBe(1);
    const message = app.sqlite
      .prepare("SELECT payload_json FROM outbound_messages WHERE target_jid = ?")
      .get(groupJid) as { payload_json: string } | undefined;
    expect(message?.payload_json).toContain("120363999999999999");
  });

  it("processes /otw, /tiba, and /selesai from the URC group", async () => {
    const sender = "6281111111115@s.whatsapp.net";
    const flow = [
      { type: "text" as const, text: "LAPOR" },
      { type: "text" as const, text: "Siti Uji" },
      { type: "text" as const, text: "2" },
      { type: "text" as const, text: "Motor hilang di parkiran." },
      { type: "location" as const, location: { lat: -6.241, lng: 106.978 } },
      { type: "text" as const, text: "SELESAI" },
      { type: "text" as const, text: "1" }
    ];
    for (const step of flow) {
      await app.inject({
        method: "POST",
        url: "/internal/wa/inbound",
        headers: internalHeaders(),
        payload: inbound(sender, step.type, step)
      });
    }

    const list = await app.inject({
      method: "GET",
      url: "/api/tickets?limit=100",
      headers: { cookie }
    });
    const ticket = list
      .json()
      .items.find((item: { reporter: { name: string } }) => item.reporter.name === "Siti Uji");
    expect(ticket).toBeTruthy();
    const seq = ticket.ticketNo.split("-").at(-1) as string;

    await app.inject({
      method: "POST",
      url: `/api/tickets/${ticket.id}/transition`,
      headers: { cookie },
      payload: { to: "diterima" }
    });

    const lastGroupReply = () =>
      app.sqlite
        .prepare(
          "SELECT payload_json FROM outbound_messages WHERE target_jid = ? ORDER BY created_at DESC LIMIT 1"
        )
        .get(GROUP_JID) as { payload_json: string } | undefined;
    const lastReporterReply = () =>
      app.sqlite
        .prepare(
          "SELECT payload_json FROM outbound_messages WHERE target_jid = ? ORDER BY created_at DESC LIMIT 1"
        )
        .get(sender) as { payload_json: string } | undefined;

    expect(lastReporterReply()?.payload_json).toContain("sudah diterima petugas");

    const bhabinAttempt = await app.inject({
      method: "POST",
      url: "/internal/wa/group-command",
      headers: internalHeaders(),
      payload: {
        waMessageId: randomUUID(),
        groupJid: GROUP_JID,
        senderJid: "628000000007@s.whatsapp.net",
        text: `/otw ${seq}`,
        timestamp: new Date().toISOString()
      }
    });
    expect(bhabinAttempt.json().replies).toBe(1);
    const bhabinReply = lastGroupReply();
    expect(bhabinReply?.payload_json).toContain("tidak berhak");
    expect(bhabinReply?.payload_json).toContain("piket, urc, pawas, admin");

    const unknownAttempt = await app.inject({
      method: "POST",
      url: "/internal/wa/group-command",
      headers: internalHeaders(),
      payload: {
        waMessageId: randomUUID(),
        groupJid: GROUP_JID,
        senderJid: "6289999999999@s.whatsapp.net",
        text: `/otw ${seq}`,
        timestamp: new Date().toISOString()
      }
    });
    expect(unknownAttempt.json().reason).toBe("unknown_officer");
    expect(lastGroupReply()?.payload_json).toContain("belum terdaftar sebagai petugas");

    for (const [command, note] of [
      ["otw", ""],
      ["tiba", ""],
      ["selesai", "Ditangani URC"]
    ] as const) {
      const response = await app.inject({
        method: "POST",
        url: "/internal/wa/group-command",
        headers: internalHeaders(),
        payload: {
          waMessageId: randomUUID(),
          groupJid: GROUP_JID,
          senderJid: "628000000005@s.whatsapp.net",
          text: `/${command} ${seq} ${note}`.trim(),
          timestamp: new Date().toISOString()
        }
      });
      expect(response.statusCode).toBe(200);
      const reporterText = lastReporterReply()?.payload_json ?? "";
      const officerName = (
        app.sqlite
          .prepare("SELECT name FROM officers WHERE wa_jid = ?")
          .get("628000000005@s.whatsapp.net") as { name: string }
      ).name;
      // Nama petugas pengirim command tampil di grup dan di pesan pelapor.
      expect(reporterText).toContain(officerName);
      expect(lastGroupReply()?.payload_json ?? "").toContain(officerName);
      if (command === "otw") expect(reporterText).toContain("sedang jalan ke TKP");
      if (command === "tiba") expect(reporterText).toContain("sudah tiba di TKP");
      if (command === "selesai") {
        expect(reporterText).toContain("sudah selesai ditangani");
        expect(reporterText).toContain("Ditangani URC");
      }
    }

    const detail = await app.inject({
      method: "GET",
      url: `/api/tickets/${ticket.id}`,
      headers: { cookie }
    });
    expect(detail.json().ticket.status).toBe("selesai");
    expect(detail.json().ticket.closeNote).toBe("Ditangani URC");
  });

  it("treats a free-text reply (/tanggap) as the officer heading out and tells the reporter", async () => {
    const sender = "6281111111127@s.whatsapp.net";
    const flow = [
      { type: "text" as const, text: "LAPOR" },
      { type: "text" as const, text: "Rina Tanggap" },
      { type: "text" as const, text: "2" },
      { type: "text" as const, text: "Helm dicuri di warung." },
      { type: "location" as const, location: { lat: -6.241, lng: 106.978 } },
      { type: "text" as const, text: "SELESAI" },
      { type: "text" as const, text: "1" }
    ];
    for (const step of flow) {
      await app.inject({
        method: "POST",
        url: "/internal/wa/inbound",
        headers: internalHeaders(),
        payload: inbound(sender, step.type, step)
      });
    }
    const row = app.sqlite
      .prepare(
        "SELECT t.id, t.ticket_no, t.status FROM tickets t JOIN reporters r ON r.id = t.reporter_id WHERE r.wa_jid = ?"
      )
      .get(sender) as { id: string; ticket_no: string; status: string };
    // Laporan biasa tetap menunggu ACC piket/admin dan belum masuk grup.
    expect(row.status).toBe("baru");
    const beforeAccept = app.sqlite
      .prepare("SELECT COUNT(*) AS n FROM outbound_messages WHERE target_jid = ? AND payload_json LIKE ?")
      .get(GROUP_JID, `%${row.ticket_no}%`) as { n: number };
    expect(beforeAccept.n).toBe(0);

    await app.inject({
      method: "POST",
      url: `/api/tickets/${row.id}/transition`,
      headers: { cookie },
      payload: { to: "diterima" }
    });

    const groupCommand = (text: string) =>
      app.inject({
        method: "POST",
        url: "/internal/wa/group-command",
        headers: internalHeaders(),
        payload: {
          waMessageId: randomUUID(),
          groupJid: GROUP_JID,
          senderJid: "628000000005@s.whatsapp.net",
          text,
          timestamp: new Date().toISOString()
        }
      });
    const first = await groupCommand(`/tanggap ${row.ticket_no} siap meluncur ndan`);
    expect(first.statusCode).toBe(200);
    const status = app.sqlite.prepare("SELECT status, assigned_to FROM tickets WHERE id = ?").get(row.id) as {
      status: string;
      assigned_to: string | null;
    };
    expect(status.status).toBe("otw");
    expect(status.assigned_to).toBeTruthy();
    const reporterText = (
      app.sqlite
        .prepare(
          "SELECT payload_json FROM outbound_messages WHERE target_jid = ? ORDER BY created_at DESC LIMIT 1"
        )
        .get(sender) as { payload_json: string }
    ).payload_json;
    expect(reporterText).toContain("sedang jalan ke TKP");
    // Obrolan anggota tidak diteruskan ke pelapor.
    expect(reporterText).not.toContain("ndan");

    // Reply berikutnya (tiket sudah OTW) diam saja, tidak membanjiri grup.
    const second = await groupCommand(`/tanggap ${row.ticket_no} saya juga merapat`);
    expect(second.json().reason).toBe("response_ignored");
    expect(second.json().replies).toBe(0);
  });

  it("filters the ticket list by category and date range", async () => {
    const all = await app.inject({ method: "GET", url: "/api/tickets?limit=100", headers: { cookie } });
    const items = all.json().items as Array<{ category: string; createdAt: string }>;
    const category = items[0]!.category;
    const byCategory = await app.inject({
      method: "GET",
      url: `/api/tickets?limit=100&category=${category}`,
      headers: { cookie }
    });
    expect(byCategory.statusCode).toBe(200);
    const filtered = byCategory.json().items as Array<{ category: string }>;
    expect(filtered.length).toBe(items.filter((item) => item.category === category).length);
    expect(filtered.every((item) => item.category === category)).toBe(true);

    const future = await app.inject({
      method: "GET",
      url: `/api/tickets?limit=100&from=${encodeURIComponent(new Date(Date.now() + 86_400_000).toISOString())}`,
      headers: { cookie }
    });
    expect(future.json().items).toHaveLength(0);
  });

  it("updates gateway status through the internal endpoint", async () => {
    const response = await app.inject({
      method: "POST",
      url: "/internal/wa/status",
      headers: internalHeaders(),
      payload: { status: "connected", phone: "6281111111111" }
    });
    expect(response.statusCode).toBe(200);
    expect(response.json().gateway.status).toBe("connected");
  });
});

function multipartBody(
  boundary: string,
  fields: Record<string, string>,
  files: Array<{ name: string; filename: string; contentType: string; data: Buffer }>
): Buffer {
  const chunks: Buffer[] = [];
  for (const [key, value] of Object.entries(fields)) {
    chunks.push(
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="${key}"\r\n\r\n${value}\r\n`
      )
    );
  }
  for (const file of files) {
    chunks.push(
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="${file.name}"; filename="${file.filename}"\r\nContent-Type: ${file.contentType}\r\n\r\n`
      )
    );
    chunks.push(file.data);
    chunks.push(Buffer.from("\r\n"));
  }
  chunks.push(Buffer.from(`--${boundary}--\r\n`));
  return Buffer.concat(chunks);
}

async function testImage(): Promise<Buffer> {
  return sharp({
    create: {
      width: 72,
      height: 48,
      channels: 3,
      background: { r: 180, g: 40, b: 40 }
    }
  })
    .jpeg({ quality: 80 })
    .toBuffer();
}

async function uploadImage(options: {
  chatJid?: string;
  waMessageId?: string;
  mime?: string;
  kind?: string;
  data?: Buffer;
  thumb?: Buffer;
  durationS?: number;
  exifGps?: { lat: number; lng: number };
} = {}) {
  const data = options.data ?? (await testImage());
  const mime = options.mime ?? "image/jpeg";
  const fields: Record<string, string> = {
    mime,
    kind: options.kind ?? "image",
    waChatJid: options.chatJid ?? "6281111111111@s.whatsapp.net",
    waMessageId: options.waMessageId ?? randomUUID()
  };
  if (options.durationS !== undefined) fields.durationS = String(options.durationS);
  if (options.exifGps) {
    fields.exifLat = String(options.exifGps.lat);
    fields.exifLng = String(options.exifGps.lng);
  }
  const files = [
    {
      name: "file",
      filename: mime.startsWith("image/") ? "bukti.jpg" : "media.bin",
      contentType: mime,
      data
    }
  ];
  if (options.thumb) {
    files.push({
      name: "thumb",
      filename: "thumb.jpg",
      contentType: "image/jpeg",
      data: options.thumb
    });
  }
  const boundary = `----sigap-${randomUUID()}`;
  const body = multipartBody(boundary, fields, files);
  const response = await app.inject({
    method: "POST",
    url: "/internal/media",
    headers: {
      ...internalHeaders(),
      "content-type": `multipart/form-data; boundary=${boundary}`
    },
    payload: body
  });
  return { response, data };
}

describe("WhatsApp media pipeline", () => {
  it("rejects internal media uploads without the internal token", async () => {
    const boundary = `----sigap-${randomUUID()}`;
    const body = multipartBody(
      boundary,
      { mime: "image/jpeg" },
      [
        {
          name: "file",
          filename: "bukti.jpg",
          contentType: "image/jpeg",
          data: await testImage()
        }
      ]
    );
    const response = await app.inject({
      method: "POST",
      url: "/internal/media",
      headers: { "content-type": `multipart/form-data; boundary=${boundary}` },
      payload: body
    });
    expect(response.statusCode).toBe(401);
  });

  it("stores an image, builds a thumbnail, and serves it with range support", async () => {
    const { response, data } = await uploadImage();
    expect(response.statusCode).toBe(200);
    const media = response.json().media;
    expect(media.kind).toBe("image");
    expect(media.sha256).toHaveLength(64);
    expect(media.width).toBe(72);
    expect(media.height).toBe(48);
    expect(media.thumbUrl).toContain("/thumb");

    const original = await app.inject({
      method: "GET",
      url: media.url,
      headers: { cookie }
    });
    expect(original.statusCode).toBe(200);
    expect(original.headers["content-type"]).toContain("image/jpeg");
    expect(original.rawPayload.length).toBe(data.length);

    const thumb = await app.inject({
      method: "GET",
      url: media.thumbUrl,
      headers: { cookie }
    });
    expect(thumb.statusCode).toBe(200);
    expect(thumb.headers["content-type"]).toContain("image/jpeg");

    const range = await app.inject({
      method: "GET",
      url: media.url,
      headers: { cookie, range: "bytes=0-9" }
    });
    expect(range.statusCode).toBe(206);
    expect(range.rawPayload.length).toBe(10);
    expect(range.headers["content-range"]).toBe(`bytes 0-9/${data.length}`);

    const download = await app.inject({
      method: "GET",
      url: `${media.url}?download=1`,
      headers: { cookie }
    });
    expect(download.statusCode).toBe(200);
    expect(download.headers["content-disposition"]).toContain("attachment");

    const anonymous = await app.inject({ method: "GET", url: media.url });
    expect(anonymous.statusCode).toBe(401);
  });

  it("stores video thumbnails and audio duration metadata", async () => {
    const thumb = await testImage();
    const video = await uploadImage({
      mime: "video/mp4",
      kind: "video",
      data: Buffer.concat([
        Buffer.from([0x00, 0x00, 0x00, 0x18]),
        Buffer.from("ftypmp42\x00\x00\x00\x00mp42isom")
      ]),
      thumb
    });
    expect(video.response.statusCode).toBe(200);
    const videoMedia = video.response.json().media;
    expect(videoMedia.kind).toBe("video");
    expect(videoMedia.width).toBeNull();
    expect(videoMedia.thumbUrl).toContain("/thumb");
    const videoThumb = await app.inject({
      method: "GET",
      url: videoMedia.thumbUrl,
      headers: { cookie }
    });
    expect(videoThumb.statusCode).toBe(200);
    expect(videoThumb.headers["content-type"]).toContain("image/jpeg");

    const audio = await uploadImage({
      mime: "audio/ogg",
      kind: "audio",
      data: Buffer.from("OggS-fake-voice-note"),
      durationS: 12
    });
    expect(audio.response.statusCode).toBe(200);
    const audioMedia = audio.response.json().media;
    expect(audioMedia.kind).toBe("audio");
    expect(audioMedia.durationS).toBe(12);
    expect(audioMedia.thumbUrl).toBeNull();
    const served = await app.inject({
      method: "GET",
      url: audioMedia.url,
      headers: { cookie }
    });
    expect(served.statusCode).toBe(200);
    expect(served.headers["content-type"]).toContain("audio/ogg");
  });

  it("blocks bhabin from accessing staged media", async () => {
    const uploaded = await uploadImage({ chatJid: "6281111111130@s.whatsapp.net" });
    const media = uploaded.response.json().media;
    const login = await app.inject({
      method: "POST",
      url: "/api/auth/login",
      payload: { username: "bhabin_pekyon", password: "Demo#12345" }
    });
    const bhabinCookie = sessionCookie(login);
    const denied = await app.inject({
      method: "GET",
      url: media.url,
      headers: { cookie: bhabinCookie }
    });
    expect(denied.statusCode).toBe(403);
  });

  it("deduplicates media by WhatsApp message id", async () => {
    const waMessageId = randomUUID();
    const first = await uploadImage({ waMessageId });
    const second = await uploadImage({ waMessageId });
    expect(first.response.statusCode).toBe(200);
    expect(second.response.statusCode).toBe(200);
    expect(second.response.json().media.id).toBe(first.response.json().media.id);
  });

  it("rejects images above the 16 MB image limit", async () => {
    const { response } = await uploadImage({ data: Buffer.alloc(16 * 1024 * 1024 + 1) });
    expect(response.statusCode).toBe(400);
    expect(response.json().error.message).toContain("16 MB");
  });

  it("rejects unsupported media types", async () => {
    const { response } = await uploadImage({
      mime: "text/plain",
      data: Buffer.from("bukan media")
    });
    expect(response.statusCode).toBe(400);
    expect(response.json().error.code).toBe("bad_request");
  });

  it("attaches staged media when the WhatsApp report creates a ticket", async () => {
    const sender = "6281111111120@s.whatsapp.net";
    const flow = [
      { type: "text" as const, text: "LAPOR" },
      { type: "text" as const, text: "Warga Media" },
      { type: "text" as const, text: "1" },
      { type: "text" as const, text: "Ada keributan dengan foto bukti." },
      { type: "location" as const, location: { lat: -6.26, lng: 106.982 } }
    ];
    for (const step of flow) {
      const response = await app.inject({
        method: "POST",
        url: "/internal/wa/inbound",
        headers: internalHeaders(),
        payload: inbound(sender, step.type, step)
      });
      expect(response.statusCode).toBe(200);
    }

    const uploaded = await uploadImage({ chatJid: sender });
    const mediaId = uploaded.response.json().media.id;
    const mediaMessage = await app.inject({
      method: "POST",
      url: "/internal/wa/inbound",
      headers: internalHeaders(),
      payload: inbound(sender, "image", { mediaIds: [mediaId] })
    });
    expect(mediaMessage.statusCode).toBe(200);

    for (const step of [
      { type: "text" as const, text: "SELESAI" },
      { type: "text" as const, text: "1" }
    ]) {
      const response = await app.inject({
        method: "POST",
        url: "/internal/wa/inbound",
        headers: internalHeaders(),
        payload: inbound(sender, step.type, step)
      });
      expect(response.statusCode).toBe(200);
    }

    const list = await app.inject({
      method: "GET",
      url: "/api/tickets?limit=100",
      headers: { cookie }
    });
    const ticket = list
      .json()
      .items.find((item: { reporter: { name: string } }) => item.reporter.name === "Warga Media");
    expect(ticket).toBeTruthy();

    const detail = await app.inject({
      method: "GET",
      url: `/api/tickets/${ticket.id}`,
      headers: { cookie }
    });
    expect(detail.statusCode).toBe(200);
    expect(detail.json().media).toHaveLength(1);
    expect(detail.json().media[0].id).toBe(mediaId);
    expect(detail.json().media[0].thumbUrl).toContain("/thumb");

    const groupMediaQuery = () =>
      app.sqlite
        .prepare(
          "SELECT target_jid, payload_json FROM outbound_messages WHERE kind = 'media' AND target_jid = ?"
        )
        .all(GROUP_JID) as Array<{ target_jid: string; payload_json: string }>;
    expect(groupMediaQuery().some((row) => row.payload_json.includes(mediaId))).toBe(false);
    const accept = await app.inject({
      method: "POST",
      url: `/api/tickets/${ticket.id}/transition`,
      headers: { cookie },
      payload: { to: "diterima" }
    });
    expect(accept.statusCode).toBe(200);
    const groupMedia = groupMediaQuery();
    expect(groupMedia.length).toBeGreaterThan(0);
    expect(groupMedia.some((row) => row.payload_json.includes(mediaId))).toBe(true);

    const internalMedia = await app.inject({
      method: "GET",
      url: `/internal/media/${mediaId}`,
      headers: internalHeaders()
    });
    expect(internalMedia.statusCode).toBe(200);
    expect(internalMedia.headers["content-type"]).toContain("image/jpeg");
    expect(internalMedia.headers["cache-control"]).toContain("no-store");

    const otherRegion = await app.inject({
      method: "POST",
      url: "/api/auth/login",
      payload: { username: "bhabin_jakasetia", password: "Demo#12345" }
    });
    const otherCookie = sessionCookie(otherRegion);
    const denied = await app.inject({
      method: "GET",
      url: detail.json().media[0].url,
      headers: { cookie: otherCookie }
    });
    expect(denied.statusCode).toBe(403);
  });

  it("uses EXIF GPS from a photo when the reporter skips location", async () => {
    const sender = "6281111111121@s.whatsapp.net";
    for (const step of [
      { type: "text" as const, text: "LAPOR" },
      { type: "text" as const, text: "Warga GPS Foto" },
      { type: "text" as const, text: "3" },
      { type: "text" as const, text: "Pohon tumbang menutup jalan, foto ada GPS." }
    ]) {
      await app.inject({
        method: "POST",
        url: "/internal/wa/inbound",
        headers: internalHeaders(),
        payload: inbound(sender, step.type, step)
      });
    }

    const uploaded = await uploadImage({
      chatJid: sender,
      exifGps: { lat: -6.26, lng: 106.982 }
    });
    const mediaId = uploaded.response.json().media.id;
    const gpsMessage = await app.inject({
      method: "POST",
      url: "/internal/wa/inbound",
      headers: internalHeaders(),
      payload: inbound(sender, "image", { mediaIds: [mediaId] })
    });
    expect(gpsMessage.statusCode).toBe(200);

    for (const step of [
      { type: "text" as const, text: "SELESAI" },
      { type: "text" as const, text: "1" }
    ]) {
      await app.inject({
        method: "POST",
        url: "/internal/wa/inbound",
        headers: internalHeaders(),
        payload: inbound(sender, step.type, step)
      });
    }

    const list = await app.inject({
      method: "GET",
      url: "/api/tickets?limit=100",
      headers: { cookie }
    });
    const ticket = list
      .json()
      .items.find((item: { reporter: { name: string } }) => item.reporter.name === "Warga GPS Foto");
    expect(ticket).toBeTruthy();
    expect(ticket.lat).toBeCloseTo(-6.26, 4);
    expect(ticket.lng).toBeCloseTo(106.982, 4);
    expect(ticket.locationStatus).toBe("verified");
  });

  it("attaches a /selesai group photo to the ticket", async () => {
    const created = await app.inject({
      method: "POST",
      url: "/api/tickets/manual",
      headers: { cookie },
      payload: {
        reporterName: "Pelapor Grup",
        reporterPhone: "081200000099",
        category: "lain",
        title: "Tiket bukti grup URC",
        description: "Untuk uji lampiran foto grup.",
        address: "Jl. Uji Grup No. 2",
        reporterConsent: true
      }
    });
    expect(created.statusCode).toBe(200);
    const ticket = created.json().ticket;
    const seq = ticket.ticketNo.split("-").at(-1) as string;

    const accepted = await app.inject({
      method: "POST",
      url: `/api/tickets/${ticket.id}/transition`,
      headers: { cookie },
      payload: { to: "diterima" }
    });
    expect(accepted.statusCode).toBe(200);

    const uploaded = await uploadImage({
      chatJid: GROUP_JID,
      waMessageId: randomUUID()
    });
    const mediaId = uploaded.response.json().media.id;

    for (const [command, note] of [
      ["otw", ""],
      ["tiba", ""]
    ] as const) {
      const response = await app.inject({
        method: "POST",
        url: "/internal/wa/group-command",
        headers: internalHeaders(),
        payload: {
          waMessageId: randomUUID(),
          groupJid: GROUP_JID,
          senderJid: "628000000005@s.whatsapp.net",
          text: `/${command} ${seq} ${note}`.trim(),
          timestamp: new Date().toISOString()
        }
      });
      expect(response.statusCode).toBe(200);
    }

    const finished = await app.inject({
      method: "POST",
      url: "/internal/wa/group-command",
      headers: internalHeaders(),
      payload: {
        waMessageId: randomUUID(),
        groupJid: GROUP_JID,
        senderJid: "628000000005@s.whatsapp.net",
        text: `/selesai ${seq} Ditangani dengan bukti foto`,
        mediaIds: [mediaId],
        timestamp: new Date().toISOString()
      }
    });
    expect(finished.statusCode).toBe(200);

    const detail = await app.inject({
      method: "GET",
      url: `/api/tickets/${ticket.id}`,
      headers: { cookie }
    });
    expect(detail.json().ticket.status).toBe("selesai");
    expect(detail.json().media).toHaveLength(1);
    expect(detail.json().media[0].id).toBe(mediaId);
  });
});

describe("Phase 4 operations", () => {
  it("reveals a reporter phone with an audit trail", async () => {
    const list = await app.inject({
      method: "GET",
      url: "/api/tickets?limit=5",
      headers: { cookie }
    });
    const ticket = list.json().items[0] as { id: string };
    const response = await app.inject({
      method: "POST",
      url: `/api/tickets/${ticket.id}/reveal-phone`,
      headers: { cookie }
    });
    expect(response.statusCode).toBe(200);
    expect(response.json().phone).toMatch(/^0?8\d{8,}$/);

    const audits = app.sqlite
      .prepare("SELECT action FROM audit_logs WHERE action = ? AND entity_id = ?")
      .all("reporter.phone.reveal", ticket.id) as Array<{ action: string }>;
    expect(audits.length).toBe(1);

    const bhabinCookie = await loginCookie("bhabin_pekyon", "Demo#12345");
    const denied = await app.inject({
      method: "POST",
      url: `/api/tickets/${ticket.id}/reveal-phone`,
      headers: { cookie: bhabinCookie }
    });
    expect(denied.statusCode).toBe(403);
  });

  it("builds and submits a shift handover", async () => {
    const summary = await app.inject({
      method: "GET",
      url: "/api/handover",
      headers: { cookie }
    });
    expect(summary.statusCode).toBe(200);
    expect(summary.json().counts.active).toBeGreaterThan(0);
    expect(summary.json().checks).toHaveProperty("p1Acknowledged");

    const created = await app.inject({
      method: "POST",
      url: "/api/handover",
      headers: { cookie },
      payload: {
        shift: "siang",
        incomingName: "Bripka Pengganti",
        notes: "Antrean sudah dibaca. P1 dan tunda sudah dicek.",
        signedByName: "Bripka Andi Saputra",
        checklist: {
          p1Acknowledged: true,
          delayedReasons: true,
          namesComplete: true,
          mediaChecked: true,
          queueReviewed: true
        }
      }
    });
    expect(created.statusCode).toBe(200);
    const body = created.json();
    expect(body.ok).toBe(true);
    expect(body.summary.lastHandover.incomingName).toBe("Bripka Pengganti");
    expect(body.summary.lastHandover.signedByName).toBe("Bripka Andi Saputra");
    expect(body.summary.lastHandover.checklist.queueReviewed).toBe(true);

    const invalid = await app.inject({
      method: "POST",
      url: "/api/handover",
      headers: { cookie },
      payload: {
        shift: "siang",
        incomingName: "AB",
        notes: "x",
        signedByName: "AB",
        checklist: {}
      }
    });
    expect(invalid.statusCode).toBe(400);
  });

  it("detects nearby duplicate tickets and merges them", async () => {
    const primary = await createManualTicket({
      reporterName: "Duplikat Utama",
      title: "Tawuran depan pasar malam",
      lat: -6.261,
      lng: 106.982
    });
    const duplicate = await createManualTicket({
      reporterName: "Duplikat Kedua",
      title: "Tawuran di depan pasar malam juga",
      lat: -6.2614,
      lng: 106.9823
    });

    const found = await app.inject({
      method: "GET",
      url: `/api/tickets/${primary.id}/duplicates`,
      headers: { cookie }
    });
    expect(found.statusCode).toBe(200);
    const item = found
      .json()
      .items.find((row: { id: string }) => row.id === duplicate.id);
    expect(item).toBeTruthy();
    expect(item.distanceM).toBeLessThan(100);

    const merged = await app.inject({
      method: "POST",
      url: `/api/tickets/${primary.id}/merge`,
      headers: { cookie },
      payload: { sourceIds: [duplicate.id], note: "Lokasi dan waktu sama" }
    });
    expect(merged.statusCode).toBe(200);
    expect(merged.json().merged).toBe(1);

    const detail = await app.inject({
      method: "GET",
      url: `/api/tickets/${duplicate.id}`,
      headers: { cookie }
    });
    expect(detail.json().ticket.status).toBe("dibatalkan");
    expect(detail.json().ticket.duplicateOf).toBe(primary.id);
    expect(detail.json().ticket.closeNote).toContain(primary.ticketNo);

    const audits = app.sqlite
      .prepare("SELECT action FROM audit_logs WHERE action = ? AND entity_id = ?")
      .all("ticket.merge", duplicate.id) as Array<{ action: string }>;
    expect(audits.length).toBe(1);
  });

  it("escalates an unacknowledged P1 once to Pawas and Kapolsek", async () => {
    const ticket = await createManualTicket({
      reporterName: "Pelapor Eskalasi",
      category: "tawuran",
      priority: "P1",
      title: "P1 untuk uji eskalasi otomatis",
      lat: -6.26,
      lng: 106.982
    });
    const old = new Date(Date.now() - 11 * 60_000).toISOString();
    app.sqlite
      .prepare("UPDATE tickets SET created_at = ?, ack_at = NULL, otw_at = NULL WHERE id = ?")
      .run(old, ticket.id);

    const first = runEscalations(app);
    expect(first.pawas).toBe(1);
    expect(first.kapolsek).toBe(1);

    const targets = app.sqlite
      .prepare("SELECT target_jid, payload_json FROM outbound_messages WHERE payload_json LIKE ?")
      .all(`%${ticket.ticketNo}%`) as Array<{ target_jid: string; payload_json: string }>;
    const jids = targets.map((row) => row.target_jid);
    expect(jids).toContain("628000000003@s.whatsapp.net");
    expect(jids).toContain("628000000004@s.whatsapp.net");
    // Tiket belum diterima piket: eskalasi tidak dikirim ke grup URC.
    expect(jids).not.toContain(GROUP_JID);
    expect(targets.some((row) => row.payload_json.includes("ESKALASI PAWAS"))).toBe(true);
    expect(targets.some((row) => row.payload_json.includes("ESKALASI KAPOLSEK"))).toBe(true);

    const row = app.sqlite
      .prepare("SELECT escalated_pawas_at, escalated_kapolsek_at FROM tickets WHERE id = ?")
      .get(ticket.id) as {
      escalated_pawas_at: string | null;
      escalated_kapolsek_at: string | null;
    };
    expect(row.escalated_pawas_at).toBeTruthy();
    expect(row.escalated_kapolsek_at).toBeTruthy();

    const second = runEscalations(app);
    expect(second.pawas).toBe(0);
    expect(second.kapolsek).toBe(0);
  });
});

describe("Phase 5 analytics, export, and admin", () => {
  it("returns volume, heatmap, hotspots, SLA, and p90 analytics", async () => {
    const response = await app.inject({
      method: "GET",
      url: "/api/analytics/summary",
      headers: { cookie }
    });
    expect(response.statusCode).toBe(200);
    const body = response.json();
    expect(body.daily).toHaveLength(14);
    expect(body.heatmap.days).toHaveLength(7);
    expect(body.heatmap.values).toHaveLength(7);
    expect(body.heatmap.values[0]).toHaveLength(24);
    expect(Array.isArray(body.hotspots)).toBe(true);
    expect(body.response).toHaveProperty("p90AckSeconds");
    expect(body.sla).toHaveProperty("p1AckWithinTarget");
    expect(body.targets.ackSeconds).toBeGreaterThan(0);
    expect(typeof body.processing).toBe("number");
    expect(typeof body.waiting).toBe("number");
    expect(body.processing + body.waiting).toBeLessThanOrEqual(body.active);
    expect(Array.isArray(body.topLocations)).toBe(true);
    expect(body.topLocations.length).toBeGreaterThan(0);
    const firstLoc = body.topLocations[0];
    expect(firstLoc.count).toBeGreaterThanOrEqual(body.topLocations.at(-1).count);
    expect(firstLoc.categories.reduce((sum: number, c: { count: number }) => sum + c.count, 0)).toBe(
      firstLoc.count
    );
  });

  it("exports CSV, XLSX, and PDF monthly reports", async () => {
    const month = new Intl.DateTimeFormat("en-CA", {
      timeZone: "Asia/Jakarta",
      year: "numeric",
      month: "2-digit"
    })
      .format(new Date())
      .slice(0, 7);
    const list = await app.inject({
      method: "GET",
      url: "/api/tickets?limit=1",
      headers: { cookie }
    });
    const ticketNo = list.json().items[0]?.ticketNo as string | undefined;
    expect(ticketNo).toBeTruthy();

    const csv = await app.inject({
      method: "GET",
      url: `/api/export/tickets.csv?month=${month}`,
      headers: { cookie }
    });
    expect(csv.statusCode).toBe(200);
    expect(csv.headers["content-type"]).toContain("text/csv");
    expect(csv.headers["content-disposition"]).toContain("attachment");
    expect(csv.rawPayload.toString("utf8")).toContain("No Tiket");
    expect(csv.rawPayload.toString("utf8")).toContain(ticketNo as string);

    const xlsx = await app.inject({
      method: "GET",
      url: `/api/export/tickets.xlsx?month=${month}`,
      headers: { cookie }
    });
    expect(xlsx.statusCode).toBe(200);
    expect(xlsx.headers["content-type"]).toContain("spreadsheetml");
    expect(xlsx.rawPayload.subarray(0, 2).toString("utf8")).toBe("PK");
    expect(xlsx.rawPayload.length).toBeGreaterThan(1000);

    const pdf = await app.inject({
      method: "GET",
      url: `/api/export/monthly.pdf?month=${month}`,
      headers: { cookie }
    });
    expect(pdf.statusCode).toBe(200);
    expect(pdf.headers["content-type"]).toContain("application/pdf");
    expect(pdf.rawPayload.subarray(0, 4).toString("utf8")).toBe("%PDF");

    const audits = app.sqlite
      .prepare("SELECT action FROM audit_logs WHERE action LIKE 'export.%'")
      .all() as Array<{ action: string }>;
    expect(audits.length).toBeGreaterThanOrEqual(3);
  });

  it("queues a daily digest and deduplicates the scheduled run", async () => {
    const adminCookie = await loginCookie("admin", "Admin#12345");
    const response = await app.inject({
      method: "POST",
      url: "/api/system/digest",
      headers: { cookie: adminCookie }
    });
    expect(response.statusCode).toBe(200);
    expect(response.json().queued).toBeGreaterThan(0);

    const digestMessages = app.sqlite
      .prepare(
        "SELECT target_jid, payload_json FROM outbound_messages WHERE payload_json LIKE ?"
      )
      .all("%DIGEST SIGAP%") as Array<{ target_jid: string; payload_json: string }>;
    expect(digestMessages.length).toBeGreaterThan(0);
    expect(digestMessages.some((row) => row.target_jid === "628000000004@s.whatsapp.net")).toBe(true);
    expect(digestMessages.some((row) => row.target_jid === GROUP_JID)).toBe(true);

    const wibNow = new Date(Date.now() + 7 * 60 * 60 * 1000);
    const scheduledNow = new Date(
      Date.UTC(wibNow.getUTCFullYear(), wibNow.getUTCMonth(), wibNow.getUTCDate(), 1, 0, 0)
    );
    const scheduled = runDailyDigest(app, {
      now: scheduledNow
    });
    expect(scheduled.skipped).toBe("already_sent");
  });

  it("lets only admin permanently delete a reporter together with their tickets", async () => {
    const sender = "6281111111166@s.whatsapp.net";
    const send = (step: { type: "text" | "location"; text?: string; location?: { lat: number; lng: number } }) =>
      app.inject({
        method: "POST",
        url: "/internal/wa/inbound",
        headers: internalHeaders(),
        payload: inbound(sender, step.type, step)
      });
    await send({ type: "text", text: "DARURAT gudang terbakar besar" });
    await send({ type: "text", text: "Pelapor Hapus" });
    await send({ type: "text", text: "LEWATI" });
    await send({ type: "location", location: { lat: -6.26, lng: 106.982 } });
    const reporter = app.sqlite
      .prepare("SELECT id FROM reporters WHERE wa_jid = ?")
      .get(sender) as { id: string };
    const countTickets = () =>
      (
        app.sqlite
          .prepare("SELECT COUNT(*) AS n FROM tickets WHERE reporter_id = ?")
          .get(reporter.id) as { n: number }
      ).n;
    expect(countTickets()).toBe(1);

    const pawasCookie = await loginCookie("pawas", "Demo#12345");
    const denied = await app.inject({
      method: "DELETE",
      url: `/api/reporters/${reporter.id}`,
      headers: { cookie: pawasCookie }
    });
    expect(denied.statusCode).toBe(403);

    const adminCookie = await loginCookie("admin", "Admin#12345");
    const removed = await app.inject({
      method: "DELETE",
      url: `/api/reporters/${reporter.id}`,
      headers: { cookie: adminCookie }
    });
    expect(removed.statusCode).toBe(200);
    expect(removed.json().tickets).toBe(1);
    expect(countTickets()).toBe(0);
    expect(app.sqlite.prepare("SELECT id FROM reporters WHERE id = ?").get(reporter.id)).toBeUndefined();
    expect(
      app.sqlite.prepare("SELECT id FROM conversations WHERE wa_jid = ?").get(sender)
    ).toBeUndefined();
    expect(
      app.sqlite.prepare("SELECT id FROM outbound_messages WHERE target_jid = ?").get(sender)
    ).toBeUndefined();
    const audit = app.sqlite
      .prepare("SELECT action FROM audit_logs WHERE action = 'reporter.delete' AND entity_id = ?")
      .get(reporter.id);
    expect(audit).toBeTruthy();
  });

  it("enforces reporter block on WhatsApp reports", async () => {
    const sender = "6281111111199@s.whatsapp.net";
    for (const step of [
      { type: "text" as const, text: "LAPOR" },
      { type: "text" as const, text: "Pelapor Blokir" }
    ]) {
      const response = await app.inject({
        method: "POST",
        url: "/internal/wa/inbound",
        headers: internalHeaders(),
        payload: inbound(sender, step.type, step)
      });
      expect(response.statusCode).toBe(200);
    }

    const adminCookie = await loginCookie("admin", "Admin#12345");
    const reporters = await app.inject({
      method: "GET",
      url: "/api/reporters?q=Pelapor%20Blokir",
      headers: { cookie: adminCookie }
    });
    const reporter = reporters
      .json()
      .items.find((item: { name: string }) => item.name === "Pelapor Blokir") as {
      id: string;
    };
    expect(reporter).toBeTruthy();
    const blocked = await app.inject({
      method: "POST",
      url: `/api/reporters/${reporter.id}/block`,
      headers: { cookie: adminCookie },
      payload: { reason: "Spam laporan" }
    });
    expect(blocked.statusCode).toBe(200);

    const attempt = await app.inject({
      method: "POST",
      url: "/internal/wa/inbound",
      headers: internalHeaders(),
      payload: inbound(sender, "text", { text: "LAPOR" })
    });
    expect(attempt.statusCode).toBe(200);

    const lastReply = app.sqlite
      .prepare(
        "SELECT payload_json FROM outbound_messages WHERE target_jid = ? ORDER BY created_at DESC LIMIT 1"
      )
      .get(sender) as { payload_json: string } | undefined;
    expect(lastReply?.payload_json).toContain("diblokir");
  });

  it("blocks cross-region ticket access for bhabin", async () => {
    const bhabinCookie = await loginCookie("bhabin_jakasetia", "Demo#12345");
    const list = await app.inject({
      method: "GET",
      url: "/api/tickets?limit=100",
      headers: { cookie: bhabinCookie }
    });
    const ownTicketId = list.json().items[0]?.id as string | undefined;
    expect(ownTicketId).toBeTruthy();

    const all = await app.inject({
      method: "GET",
      url: "/api/tickets?limit=100",
      headers: { cookie }
    });
    const other = all
      .json()
      .items.find(
        (item: { regionId: string | null; region: string | null }) =>
          item.regionId && item.regionId !== "region_jakasetia"
      ) as { id: string } | undefined;
    expect(other).toBeTruthy();

    const denied = await app.inject({
      method: "GET",
      url: `/api/tickets/${other?.id}`,
      headers: { cookie: bhabinCookie }
    });
    expect(denied.statusCode).toBe(403);
  });

  it("denies bhabin without a region from ticket and media access", async () => {
    const adminCookie = await loginCookie("admin", "Admin#12345");
    const created = await app.inject({
      method: "POST",
      url: "/api/officers",
      headers: { cookie: adminCookie },
      payload: {
        username: "bhabin_noregion",
        name: "Bhabin Tanpa Wilayah",
        role: "bhabin",
        password: "Demo#12345"
      }
    });
    // API sekarang menolak bhabin tanpa wilayah.
    expect(created.statusCode).toBe(400);

    // Data lama yang terlanjur salah konfigurasi tetap harus diblokir aksesnya.
    const now = new Date().toISOString();
    app.sqlite
      .prepare(
        `INSERT INTO officers (id, unit_id, username, password_hash, name, role, active, created_at, updated_at)
         SELECT ?, unit_id, 'bhabin_noregion', ?, 'Bhabin Tanpa Wilayah', 'bhabin', 1, ?, ? FROM officers WHERE username = 'admin'`
      )
      .run(randomUUID(), await hashPassword("Demo#12345"), now, now);
    const bhabinCookie = await loginCookie("bhabin_noregion", "Demo#12345");
    const tickets = await app.inject({
      method: "GET",
      url: "/api/tickets?limit=5",
      headers: { cookie: bhabinCookie }
    });
    expect(tickets.statusCode).toBe(403);

    const media = await app.inject({
      method: "GET",
      url: "/api/media/does-not-exist",
      headers: { cookie: bhabinCookie }
    });
    expect(media.statusCode).toBe(404);

    const uploaded = await uploadImage();
    const mediaId = uploaded.response.json().media.id as string;
    const deniedMedia = await app.inject({
      method: "GET",
      url: `/api/media/${mediaId}`,
      headers: { cookie: bhabinCookie }
    });
    expect(deniedMedia.statusCode).toBe(403);
  });

  it("lets admin manage wa groups and block reporters", async () => {
    const adminCookie = await loginCookie("admin", "Admin#12345");

    const groups = await app.inject({
      method: "GET",
      url: "/api/wa-groups",
      headers: { cookie: adminCookie }
    });
    expect(groups.statusCode).toBe(200);
    expect(groups.json().items.length).toBeGreaterThan(0);

    const created = await app.inject({
      method: "POST",
      url: "/api/wa-groups",
      headers: { cookie: adminCookie },
      payload: {
        name: "Grup Uji Fase 5",
        jid: "120363999999999999@g.us",
        purpose: "lain",
        active: true
      }
    });
    expect(created.statusCode).toBe(200);
    const groupId = created.json().id as string;

    const patched = await app.inject({
      method: "PATCH",
      url: `/api/wa-groups/${groupId}`,
      headers: { cookie: adminCookie },
      payload: { active: false }
    });
    expect(patched.statusCode).toBe(200);

    const reporters = await app.inject({
      method: "GET",
      url: "/api/reporters?limit=5",
      headers: { cookie: adminCookie }
    });
    expect(reporters.statusCode).toBe(200);
    const reporter = reporters.json().items[0] as { id: string };
    expect(reporter).toBeTruthy();

    const blocked = await app.inject({
      method: "POST",
      url: `/api/reporters/${reporter.id}/block`,
      headers: { cookie: adminCookie },
      payload: { reason: "Uji blokir Fase 5" }
    });
    expect(blocked.statusCode).toBe(200);

    const blockedList = await app.inject({
      method: "GET",
      url: "/api/reporters?limit=200",
      headers: { cookie: adminCookie }
    });
    const blockedReporter = blockedList
      .json()
      .items.find((item: { id: string }) => item.id === reporter.id);
    expect(blockedReporter.blockedReason).toBe("Uji blokir Fase 5");

    const unblocked = await app.inject({
      method: "POST",
      url: `/api/reporters/${reporter.id}/unblock`,
      headers: { cookie: adminCookie }
    });
    expect(unblocked.statusCode).toBe(200);
  });

  it("edits and deletes officers and regions", async () => {
    const adminCookie = await loginCookie("admin", "Admin#12345");

    const createdOfficer = await app.inject({
      method: "POST",
      url: "/api/officers",
      headers: { cookie: adminCookie },
      payload: {
        username: "officer_hapus",
        name: "Petugas Hapus",
        role: "piket",
        password: "Demo#12345"
      }
    });
    expect(createdOfficer.statusCode).toBe(200);
    const officerId = createdOfficer.json().id as string;

    const patchedOfficer = await app.inject({
      method: "PATCH",
      url: `/api/officers/${officerId}`,
      headers: { cookie: adminCookie },
      payload: { name: "Petugas Diubah", rank: "Bripka" }
    });
    expect(patchedOfficer.statusCode).toBe(200);

    const officerList = await app.inject({
      method: "GET",
      url: "/api/officers",
      headers: { cookie: adminCookie }
    });
    const edited = officerList
      .json()
      .items.find((item: { id: string }) => item.id === officerId);
    expect(edited.name).toBe("Petugas Diubah");
    expect(edited.rank).toBe("Bripka");

    const deletedOfficer = await app.inject({
      method: "DELETE",
      url: `/api/officers/${officerId}`,
      headers: { cookie: adminCookie }
    });
    expect(deletedOfficer.statusCode).toBe(200);
    // Selalu soft delete: jejak audit tetap menunjuk ke petugas yang ada.
    expect(deletedOfficer.json().mode).toBe("deactivated");

    const afterDelete = await app.inject({
      method: "GET",
      url: "/api/officers",
      headers: { cookie: adminCookie }
    });
    const softDeleted = afterDelete
      .json()
      .items.find((item: { id: string }) => item.id === officerId);
    expect(softDeleted?.active).toBe(false);

    // Petugas dengan riwayat tiket tidak dihapus permanen; dinonaktifkan.
    const historyOfficer = await app.inject({
      method: "POST",
      url: "/api/officers",
      headers: { cookie: adminCookie },
      payload: {
        username: "officer_riwayat",
        name: "Petugas Riwayat",
        role: "urc",
        password: "Demo#12345",
        waJid: "6281111111999"
      }
    });
    const historyId = historyOfficer.json().id as string;
    const ticketRow = app.sqlite
      .prepare("SELECT id, assigned_to FROM tickets LIMIT 1")
      .get() as { id: string; assigned_to: string | null };
    app.sqlite
      .prepare("UPDATE tickets SET assigned_to = ? WHERE id = ?")
      .run(historyId, ticketRow.id);

    const deactivated = await app.inject({
      method: "DELETE",
      url: `/api/officers/${historyId}`,
      headers: { cookie: adminCookie }
    });
    expect(deactivated.statusCode).toBe(200);
    expect(deactivated.json().mode).toBe("deactivated");

    const historyList = await app.inject({
      method: "GET",
      url: "/api/officers",
      headers: { cookie: adminCookie }
    });
    const inactive = historyList
      .json()
      .items.find((item: { id: string }) => item.id === historyId);
    expect(inactive.active).toBe(false);
    expect(inactive.waJid).toBeNull();
    app.sqlite
      .prepare("UPDATE tickets SET assigned_to = ? WHERE id = ?")
      .run(ticketRow.assigned_to, ticketRow.id);

    const createdRegion = await app.inject({
      method: "POST",
      url: "/api/regions",
      headers: { cookie: adminCookie },
      payload: {
        name: "Wilayah Uji Hapus",
        geojson: {
          type: "Polygon",
          coordinates: [
            [
              [106.97, -6.27],
              [106.98, -6.27],
              [106.98, -6.26],
              [106.97, -6.26],
              [106.97, -6.27]
            ]
          ]
        },
        active: true
      }
    });
    expect(createdRegion.statusCode).toBe(200);
    const regionId = createdRegion.json().id as string;

    const deletedRegion = await app.inject({
      method: "DELETE",
      url: `/api/regions/${regionId}`,
      headers: { cookie: adminCookie }
    });
    expect(deletedRegion.statusCode).toBe(200);
    expect(deletedRegion.json().mode).toBe("deleted");

    const regionsAfter = await app.inject({
      method: "GET",
      url: "/api/regions",
      headers: { cookie: adminCookie }
    });
    expect(
      regionsAfter.json().items.some((item: { id: string }) => item.id === regionId)
    ).toBe(false);
  });
});

describe("Phase 6 hardening", () => {
  it("rejects mutating requests from a foreign origin", async () => {
    const response = await app.inject({
      method: "POST",
      url: "/api/auth/login",
      headers: { origin: "https://evil.example" },
      payload: { username: "piket", password: "Demo#12345" }
    });
    expect(response.statusCode).toBe(403);
    expect(response.json().error.code).toBe("csrf_origin");
  });

  it("revokes the session after logout", async () => {
    const session = await loginCookie("piket2", "Demo#12345");
    const logout = await app.inject({
      method: "POST",
      url: "/api/auth/logout",
      headers: { cookie: session }
    });
    expect(logout.statusCode).toBe(200);
    const after = await app.inject({
      method: "GET",
      url: "/api/tickets",
      headers: { cookie: session }
    });
    expect(after.statusCode).toBe(401);
  });

  it("stores phone encrypted and hashed, never plaintext", async () => {
    const row = app.sqlite
      .prepare("SELECT phone_enc, phone_hash FROM reporters WHERE name = ?")
      .get("Rizky Maulana") as { phone_enc: string; phone_hash: string } | undefined;
    expect(row).toBeTruthy();
    expect(row?.phone_enc).not.toContain("0812");
    expect(row?.phone_hash).not.toContain("0812");
    expect(row?.phone_hash).toHaveLength(64);
  });

  it("encrypts TOTP secrets at rest", () => {
    const secret = "JBSWY3DPEHPK3PXP";
    const encrypted = encryptTotpSecret(secret, app.config.SIGAP_PHONE_KEY);
    expect(encrypted).not.toContain(secret);
    expect(decryptTotpSecret(encrypted, app.config.SIGAP_PHONE_KEY)).toBe(secret);
    // Legacy plaintext remains readable until the next setup/enable.
    expect(decryptTotpSecret(secret, app.config.SIGAP_PHONE_KEY)).toBe(secret);
  });

  it("rejects MIME spoofing and traversal media ids", async () => {
    const spoofed = await uploadImage({
      mime: "image/jpeg",
      data: Buffer.from("<html><script>alert(1)</script></html>")
    });
    expect(spoofed.response.statusCode).toBe(400);

    const traversal = await app.inject({
      method: "GET",
      url: "/api/media/..%2F..%2Fetc%2Fpasswd",
      headers: { cookie }
    });
    expect(traversal.statusCode).toBe(404);
  });

  it("registers and removes a Web Push subscription", async () => {
    const key = await app.inject({
      method: "GET",
      url: "/api/push/public-key",
      headers: { cookie }
    });
    expect(key.statusCode).toBe(200);
    expect(key.json().configured).toBe(true);
    expect(key.json().publicKey.length).toBeGreaterThan(80);

    const blocked = await app.inject({
      method: "POST",
      url: "/api/push/subscribe",
      headers: { cookie },
      payload: {
        endpoint: "https://127.0.0.1/internal",
        keys: { p256dh: "BAbcdefghijklmnopqrstuvwxyz0123456789", auth: "abcdefghij" }
      }
    });
    expect(blocked.statusCode).toBe(400);

    const endpoint = "https://push.example.test/subscription-1";
    const subscribe = await app.inject({
      method: "POST",
      url: "/api/push/subscribe",
      headers: { cookie },
      payload: {
        endpoint,
        keys: { p256dh: "BAbcdefghijklmnopqrstuvwxyz0123456789", auth: "abcdefghij" }
      }
    });
    expect(subscribe.statusCode).toBe(200);
    const row = app.sqlite
      .prepare("SELECT officer_id FROM push_subscriptions WHERE endpoint = ?")
      .get(endpoint) as { officer_id: string } | undefined;
    expect(row?.officer_id).toBeTruthy();

    const unsubscribe = await app.inject({
      method: "POST",
      url: "/api/push/unsubscribe",
      headers: { cookie },
      payload: { endpoint }
    });
    expect(unsubscribe.statusCode).toBe(200);
    const gone = app.sqlite
      .prepare("SELECT COUNT(*) AS n FROM push_subscriptions WHERE endpoint = ?")
      .get(endpoint) as { n: number };
    expect(gone.n).toBe(0);
  });

  it("rate-limits repeated login attempts", async () => {
    const limited = await buildApp(
      loadConfig({
        SIGAP_ENV: "test",
        SIGAP_DB_PATH: ":memory:",
        SIGAP_MEDIA_DIR: mediaDir,
        SIGAP_SEED_DEMO: "false",
        SIGAP_ADMIN_PASSWORD: "Admin#12345",
        SIGAP_INTERNAL_TOKEN: "test-internal-token-123456",
        SIGAP_LOG_LEVEL: "silent"
      }),
      { seed: true, logger: false, rateLimit: true }
    );
    try {
      const statuses: number[] = [];
      for (let attempt = 0; attempt < 6; attempt += 1) {
        const response = await limited.inject({
          method: "POST",
          url: "/api/auth/login",
          payload: { username: "admin", password: "Salah#12345" }
        });
        statuses.push(response.statusCode);
      }
      expect(statuses.slice(0, 5).every((status) => status === 401)).toBe(true);
      expect(statuses[5]).toBe(429);
    } finally {
      await limited.close();
    }
  }, 60_000);

  it("normalizes plain phone numbers and group IDs into WhatsApp JIDs", async () => {
    const login = await app.inject({
      method: "POST",
      url: "/api/auth/login",
      payload: { username: "admin", password: "Admin#12345" }
    });
    const adminCookie = sessionCookie(login);

    const officer = await app.inject({
      method: "POST",
      url: "/api/officers",
      headers: { cookie: adminCookie },
      payload: {
        username: "petugas_jid",
        name: "Petugas Uji JID",
        role: "urc",
        password: "Demo#12345",
        waJid: "0812-3456-7890"
      }
    });
    expect(officer.statusCode).toBe(200);

    const officers = await app.inject({
      method: "GET",
      url: "/api/officers",
      headers: { cookie: adminCookie }
    });
    const createdOfficer = officers
      .json()
      .items.find((item: { waJid?: string }) => item.waJid === "6281234567890@s.whatsapp.net");
    expect(createdOfficer).toBeTruthy();

    const group = await app.inject({
      method: "POST",
      url: "/api/wa-groups",
      headers: { cookie: adminCookie },
      payload: {
        name: "Grup Normalisasi",
        jid: "120363012345678901",
        purpose: "urc",
        active: true
      }
    });
    expect(group.statusCode).toBe(200);

    const groups = await app.inject({
      method: "GET",
      url: "/api/wa-groups",
      headers: { cookie: adminCookie }
    });
    const createdGroup = groups
      .json()
      .items.find((item: { jid: string }) => item.jid === "120363012345678901@g.us");
    expect(createdGroup).toBeTruthy();
  });

  it("controls the WhatsApp gateway from the admin API and bot channel", async () => {
    const adminCookie = await loginCookie("admin", "Admin#12345");
    const denied = await app.inject({
      method: "POST",
      url: "/api/system/gateway/connect",
      headers: { cookie }
    });
    expect(denied.statusCode).toBe(403);

    const connect = await app.inject({
      method: "POST",
      url: "/api/system/gateway/connect",
      headers: { cookie: adminCookie }
    });
    expect(connect.statusCode).toBe(200);
    expect(connect.json().gateway.pendingCommand).toBe("connect");

    const control = await app.inject({
      method: "GET",
      url: "/internal/wa/control",
      headers: internalHeaders()
    });
    expect(control.statusCode).toBe(200);
    const command = control.json().command as { id: string; command: string };
    expect(command.command).toBe("connect");

    const ack = await app.inject({
      method: "POST",
      url: "/internal/wa/control/ack",
      headers: internalHeaders(),
      payload: { id: command.id }
    });
    expect(ack.statusCode).toBe(200);
    expect(ack.json().ok).toBe(true);

    const png =
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9Z1ZkAAAAASUVORK5CYII=";
    const qr = await app.inject({
      method: "POST",
      url: "/internal/wa/qr",
      headers: internalHeaders(),
      payload: { qrDataUrl: `data:image/png;base64,${png}` }
    });
    expect(qr.statusCode).toBe(200);
    expect(qr.json().gateway.status).toBe("qr");

    const adminState = await app.inject({
      method: "GET",
      url: "/api/system/gateway",
      headers: { cookie: adminCookie }
    });
    expect(adminState.json().gateway.qr).toContain("data:image/png;base64,");

    const piketState = await app.inject({
      method: "GET",
      url: "/api/system/gateway",
      headers: { cookie }
    });
    expect(piketState.statusCode).toBe(200);
    expect(piketState.json().gateway.qr).toBeNull();
    expect(piketState.json().gateway.botOnline).toBe(true);
  });

  it("accepts Baileys payload variations for 1:1 text", async () => {
    const response = await app.inject({
      method: "POST",
      url: "/internal/wa/inbound",
      headers: internalHeaders(),
      payload: {
        waMessageId: randomUUID(),
        chatJid: "6281111111122@s.whatsapp.net",
        senderJid: "",
        senderName: 12345,
        isGroup: false,
        type: "text-variant",
        text: "Halo",
        timestamp: 1760000000
      }
    });
    expect(response.statusCode).toBe(200);
    expect(response.json().replies).toBeGreaterThan(0);
  });

  it("reclaims outbox messages stuck in sending", async () => {
    const id = randomUUID();
    const past = new Date(Date.now() - 5 * 60_000).toISOString();
    app.sqlite
      .prepare(
        "INSERT INTO outbound_messages (id, unit_id, target_jid, kind, payload_json, status, attempts, next_attempt_at, last_error, created_at, sent_at) VALUES (?, 'unit_main', ?, 'text', ?, 'sending', 1, ?, NULL, ?, NULL)"
      )
      .run(id, "6281111111111@s.whatsapp.net", JSON.stringify({ text: "uji reclaim" }), past, past);

    const response = await app.inject({
      method: "GET",
      url: "/internal/outbox?limit=50",
      headers: internalHeaders()
    });
    expect(response.statusCode).toBe(200);
    const item = response
      .json()
      .items.find((row: { id: string }) => row.id === id);
    expect(item).toBeTruthy();
    expect(item.attempts).toBe(2);
  });
});

describe("Audit hardening regressions", () => {
  it("rejects invalid timezones and SIGAP_SEED_DEMO=true in production config", () => {
    expect(() =>
      loadConfig({
        SIGAP_ENV: "test",
        SIGAP_UNIT_TIMEZONE: "Invalid/Zone"
      })
    ).toThrow();

    expect(() =>
      loadConfig({
        SIGAP_ENV: "production",
        SIGAP_PUBLIC_ORIGIN: "https://sigap.example.go.id",
        SIGAP_API_URL: "https://sigap.example.go.id",
        SIGAP_INTERNAL_TOKEN: "prod-internal-token-very-long-1234",
        SIGAP_SESSION_SECRET: "prod-session-secret-minimum-32-characters-long",
        SIGAP_ADMIN_PASSWORD: "StrongProdPassword#987",
        SIGAP_PHONE_PEPPER: "prod-phone-pepper-minimum-16-chars",
        SIGAP_PHONE_KEY: Buffer.alloc(32, 9).toString("base64"),
        SIGAP_COOKIE_SECURE: "true",
        SIGAP_SEED_DEMO: "true"
      })
    ).toThrow(/SIGAP_SEED_DEMO/i);
  });

  it("ignores client TOTP secret on enable and blocks overwrite once active", async () => {
    const pawasCookie = await loginCookie("pawas", "Demo#12345");
    try {
      const setup = await app.inject({
        method: "POST",
        url: "/api/auth/totp/setup",
        headers: { cookie: pawasCookie }
      });
      expect(setup.statusCode).toBe(200);
      const { secret } = setup.json() as { secret: string; uri: string };
      expect(secret).toBeTruthy();

      const fakeSecret = "JBSWY3DPEHPK3PXQ";
      const wrongEnable = await app.inject({
        method: "POST",
        url: "/api/auth/totp/enable",
        headers: { cookie: pawasCookie },
        payload: {
          secret: fakeSecret,
          code: authenticator.generate(fakeSecret)
        }
      });
      expect(wrongEnable.statusCode).toBe(401);

      const validCode = authenticator.generate(secret);
      const okEnable = await app.inject({
        method: "POST",
        url: "/api/auth/totp/enable",
        headers: { cookie: pawasCookie },
        payload: { code: validCode }
      });
      expect(okEnable.statusCode).toBe(200);

      const secondSetup = await app.inject({
        method: "POST",
        url: "/api/auth/totp/setup",
        headers: { cookie: pawasCookie }
      });
      expect(secondSetup.statusCode).toBe(400);

      const secondEnable = await app.inject({
        method: "POST",
        url: "/api/auth/totp/enable",
        headers: { cookie: pawasCookie },
        payload: { code: authenticator.generate(secret) }
      });
      expect(secondEnable.statusCode).toBe(400);
    } finally {
      app.sqlite
        .prepare("UPDATE officers SET totp_enabled = 0, totp_secret = NULL WHERE username = 'pawas'")
        .run();
    }
  });

  it("masks gateway QR in /api/system/status for non-admin roles", async () => {
    const pngDataUrl = `data:image/png;base64,${Buffer.from("fake-qr-png").toString("base64")}`;
    const setQr = await app.inject({
      method: "POST",
      url: "/internal/wa/qr",
      headers: internalHeaders(),
      payload: { qrDataUrl: pngDataUrl }
    });
    expect(setQr.statusCode).toBe(200);

    const adminCookie = await loginCookie("admin", "Admin#12345");
    const adminStatus = await app.inject({
      method: "GET",
      url: "/api/system/status",
      headers: { cookie: adminCookie }
    });
    expect(adminStatus.statusCode).toBe(200);
    expect(adminStatus.json().gatewayState.qr).toBe(pngDataUrl);

    const kapolsekCookie = await loginCookie("kapolsek", "Demo#12345");
    const kapolsekStatus = await app.inject({
      method: "GET",
      url: "/api/system/status",
      headers: { cookie: kapolsekCookie }
    });
    expect(kapolsekStatus.statusCode).toBe(200);
    expect(kapolsekStatus.json().gatewayState.qr).toBeNull();

    const pawasCookie = await loginCookie("pawas", "Demo#12345");
    const pawasStatus = await app.inject({
      method: "GET",
      url: "/api/system/status",
      headers: { cookie: pawasCookie }
    });
    expect(pawasStatus.statusCode).toBe(200);
    expect(pawasStatus.json().gatewayState.qr).toBeNull();
  });

  it("enforces bhabin region isolation on events, duplicates, and analytics", async () => {
    const adminCookie = await loginCookie("admin", "Admin#12345");
    const jakasetiaTicket = await createManualTicket({
      reporterName: "Warga Jakasetia",
      title: "Tiket Jakasetia",
      lat: -6.24,
      lng: 106.977
    });
    const bhabinPekyonCookie = await loginCookie("bhabin_pekyon", "Demo#12345");

    const ev = await app.inject({
      method: "GET",
      url: `/api/tickets/${jakasetiaTicket.id}/events`,
      headers: { cookie: bhabinPekyonCookie }
    });
    expect(ev.statusCode).toBe(403);

    const dup = await app.inject({
      method: "GET",
      url: `/api/tickets/${jakasetiaTicket.id}/duplicates`,
      headers: { cookie: bhabinPekyonCookie }
    });
    expect(dup.statusCode).toBe(403);

    const noRegionUsername = `bhabin_noreg_${randomUUID().slice(0, 6)}`;
    const createRes = await app.inject({
      method: "POST",
      url: "/api/officers",
      headers: { cookie: adminCookie },
      payload: {
        username: noRegionUsername,
        password: "Password#12345",
        name: "Bhabin Tanpa Wilayah",
        role: "bhabin"
      }
    });
    // API menolak bhabin tanpa wilayah; uji akses memakai baris lama yang
    // dimasukkan langsung (simulasi data salah konfigurasi sebelum perbaikan).
    expect(createRes.statusCode).toBe(400);
    const noRegionId = randomUUID();
    const nowIso = new Date().toISOString();
    app.sqlite
      .prepare(
        `INSERT INTO officers (id, unit_id, username, password_hash, name, role, active, created_at, updated_at)
         SELECT ?, unit_id, ?, ?, 'Bhabin Tanpa Wilayah', 'bhabin', 1, ?, ? FROM officers WHERE username = 'admin'`
      )
      .run(noRegionId, noRegionUsername, await hashPassword("Password#12345"), nowIso, nowIso);

    try {
      const noRegionCookie = await loginCookie(noRegionUsername, "Password#12345");
      const analyticsRes = await app.inject({
        method: "GET",
        url: "/api/analytics/summary",
        headers: { cookie: noRegionCookie }
      });
      expect(analyticsRes.statusCode).toBe(403);
    } finally {
      app.sqlite.prepare("DELETE FROM sessions WHERE officer_id = ?").run(noRegionId);
      app.sqlite.prepare("DELETE FROM officers WHERE id = ?").run(noRegionId);
    }
  });

  it("blocks IPv6/non-443 Web Push SSRF endpoints and prevents cross-officer takeover", async () => {
    const badEndpoints = [
      "https://[::1]/push",
      "https://[::ffff:127.0.0.1]/push",
      "https://[fc00::1]/push",
      "https://push.example.test:8443/sub"
    ];
    for (const endpoint of badEndpoints) {
      const res = await app.inject({
        method: "POST",
        url: "/api/push/subscribe",
        headers: { cookie },
        payload: {
          endpoint,
          keys: { p256dh: "BAbcdefghijklmnopqrstuvwxyz0123456789", auth: "abcdefghij" }
        }
      });
      expect(res.statusCode).toBe(400);
    }

    const ownedEndpoint = `https://push.example.test/owned-${randomUUID()}`;
    try {
      const sub1 = await app.inject({
        method: "POST",
        url: "/api/push/subscribe",
        headers: { cookie },
        payload: {
          endpoint: ownedEndpoint,
          keys: { p256dh: "BAbcdefghijklmnopqrstuvwxyz0123456789", auth: "abcdefghij" }
        }
      });
      expect(sub1.statusCode).toBe(200);

      const piket2Cookie = await loginCookie("piket2", "Demo#12345");
      const hijack = await app.inject({
        method: "POST",
        url: "/api/push/subscribe",
        headers: { cookie: piket2Cookie },
        payload: {
          endpoint: ownedEndpoint,
          keys: { p256dh: "BAbcdefghijklmnopqrstuvwxyz0123456789", auth: "abcdefghij" }
        }
      });
      expect(hijack.statusCode).toBe(409);
    } finally {
      app.sqlite.prepare("DELETE FROM push_subscriptions WHERE endpoint = ?").run(ownedEndpoint);
    }
  });

  it("blocks admin self-deactivation/demotion and immediately revokes deactivated officer sessions", async () => {
    const adminCookie = await loginCookie("admin", "Admin#12345");
    const meRes = await app.inject({
      method: "GET",
      url: "/api/me",
      headers: { cookie: adminCookie }
    });
    const adminId = meRes.json().user.id as string;

    const selfDeactivate = await app.inject({
      method: "PATCH",
      url: `/api/officers/${adminId}`,
      headers: { cookie: adminCookie },
      payload: { active: false }
    });
    expect(selfDeactivate.statusCode).toBe(400);

    const selfDemote = await app.inject({
      method: "PATCH",
      url: `/api/officers/${adminId}`,
      headers: { cookie: adminCookie },
      payload: { role: "piket" }
    });
    expect(selfDemote.statusCode).toBe(400);

    const tempUsername = `temp_off_${randomUUID().slice(0, 6)}`;
    const createRes = await app.inject({
      method: "POST",
      url: "/api/officers",
      headers: { cookie: adminCookie },
      payload: {
        username: tempUsername,
        password: "Password#12345",
        name: "Petugas Sementara",
        role: "piket"
      }
    });
    expect(createRes.statusCode).toBe(200);
    const tempId = createRes.json().id as string;

    try {
      const tempCookie = await loginCookie(tempUsername, "Password#12345");
      const before = await app.inject({
        method: "GET",
        url: "/api/me",
        headers: { cookie: tempCookie }
      });
      expect(before.statusCode).toBe(200);

      const deactivate = await app.inject({
        method: "PATCH",
        url: `/api/officers/${tempId}`,
        headers: { cookie: adminCookie },
        payload: { active: false }
      });
      expect(deactivate.statusCode).toBe(200);

      const after = await app.inject({
        method: "GET",
        url: "/api/me",
        headers: { cookie: tempCookie }
      });
      expect(after.statusCode).toBe(401);
    } finally {
      app.sqlite.prepare("DELETE FROM sessions WHERE officer_id = ?").run(tempId);
      app.sqlite.prepare("DELETE FROM officers WHERE id = ?").run(tempId);
    }
  });

  it("rejects video magic-byte spoofing and sanitizes tab-prefixed CSV formulas", async () => {
    const spoofedVideo = await uploadImage({
      mime: "video/mp4",
      kind: "video",
      data: Buffer.from("<html>not-mp4</html>")
    });
    expect(spoofedVideo.response.statusCode).toBe(400);

    const formulaTicket = await createManualTicket({
      reporterName: "Pelapor Formula",
      title: "=CMD|' /C calc'!A0"
    });
    const csvRes = await app.inject({
      method: "GET",
      url: "/api/export/tickets.csv",
      headers: { cookie }
    });
    expect(csvRes.statusCode).toBe(200);
    expect(csvRes.body).toContain(formulaTicket.ticketNo);
    expect(csvRes.body).toContain("\"'=CMD|' /C calc'!A0\"");

    app.sqlite
      .prepare("UPDATE tickets SET title = ? WHERE id = ?")
      .run("\t+SUM(1,1)", formulaTicket.id);
    const tabCsvRes = await app.inject({
      method: "GET",
      url: "/api/export/tickets.csv",
      headers: { cookie }
    });
    expect(tabCsvRes.statusCode).toBe(200);
    expect(tabCsvRes.body).toContain("\"'\t+SUM(1,1)\"");
  });

  it("allocates sequential ticket numbers atomically past 999 -> 1000 -> 1001", async () => {
    const cfgRes = await app.inject({ method: "GET", url: "/api/public/config" });
    const unitCode = (cfgRes.json().unit.code as string)
      .toUpperCase()
      .replace(/[^A-Z0-9]/g, "")
      .slice(0, 12);
    const timeZone = cfgRes.json().unit.timezone as string;
    const dateCode = ticketDateCode(new Date(), timeZone);
    const prefix = `${unitCode}-${dateCode}-`;

    const existingCounter = app.sqlite
      .prepare("SELECT last_seq FROM ticket_counters WHERE unit_id = 'unit_main' AND date_code = ?")
      .get(dateCode) as { last_seq: number } | undefined;
    const reporterRow = app.sqlite
      .prepare("SELECT id FROM reporters LIMIT 1")
      .get() as { id: string };
    const synthId = randomUUID();
    const synthNo = `${prefix}999`;
    const now = new Date().toISOString();

    try {
      app.sqlite
        .prepare("DELETE FROM ticket_counters WHERE unit_id = 'unit_main' AND date_code = ?")
        .run(dateCode);
      app.sqlite
        .prepare(
          "INSERT INTO tickets (id, unit_id, ticket_no, reporter_id, category, priority, status, title, source, is_demo, created_at, updated_at) VALUES (?, 'unit_main', ?, ?, 'kamtibmas', 'P3', 'baru', 'Synthetic 999', 'telepon', 0, ?, ?)"
        )
        .run(synthId, synthNo, reporterRow.id, now, now);

      const n1000 = nextTicketNumber(app.db, app.config, app.sqlite);
      const n1001 = nextTicketNumber(app.db, app.config, app.sqlite);
      expect(n1000).toBe(`${prefix}1000`);
      expect(n1001).toBe(`${prefix}1001`);
    } finally {
      app.sqlite.prepare("DELETE FROM tickets WHERE id = ?").run(synthId);
      app.sqlite
        .prepare("DELETE FROM ticket_counters WHERE unit_id = 'unit_main' AND date_code = ?")
        .run(dateCode);
      if (existingCounter) {
        app.sqlite
          .prepare("INSERT INTO ticket_counters (unit_id, date_code, last_seq) VALUES ('unit_main', ?, ?)")
          .run(dateCode, existingCounter.last_seq);
      }
    }
  });

  it("preserves ackAt on reopen, logs internalNote on ditunda, and skips outbox for demo tickets", async () => {
    const manual = await createManualTicket({
      reporterName: "Warga Transisi",
      reporterPhone: "081277700011",
      title: "Uji Reopen dan Tunda"
    });
    const acceptRes = await app.inject({
      method: "POST",
      url: `/api/tickets/${manual.id}/transition`,
      headers: { cookie },
      payload: { to: "diterima" }
    });
    expect(acceptRes.statusCode).toBe(200);
    const firstAckAt = acceptRes.json().ticket.ackAt as string;
    expect(firstAckAt).toBeTruthy();

    const otwRes = await app.inject({
      method: "POST",
      url: `/api/tickets/${manual.id}/transition`,
      headers: { cookie },
      payload: { to: "otw" }
    });
    expect(otwRes.statusCode).toBe(200);

    const ditkpRes = await app.inject({
      method: "POST",
      url: `/api/tickets/${manual.id}/transition`,
      headers: { cookie },
      payload: { to: "ditkp" }
    });
    expect(ditkpRes.statusCode).toBe(200);

    const closeRes = await app.inject({
      method: "POST",
      url: `/api/tickets/${manual.id}/transition`,
      headers: { cookie },
      payload: { to: "selesai", note: "Selesai awal" }
    });
    expect(closeRes.statusCode).toBe(200);

    const reporterValid = app.sqlite
      .prepare("SELECT r.valid_count FROM reporters r JOIN tickets t ON t.reporter_id = r.id WHERE t.id = ?")
      .get(manual.id) as { valid_count: number };
    expect(reporterValid.valid_count).toBeGreaterThanOrEqual(1);

    const pawasCookie = await loginCookie("pawas", "Demo#12345");
    const reopenRes = await app.inject({
      method: "POST",
      url: `/api/tickets/${manual.id}/transition`,
      headers: { cookie: pawasCookie },
      payload: { to: "diterima", note: "Buka ulang" }
    });
    expect(reopenRes.statusCode).toBe(200);
    expect(reopenRes.json().ticket.ackAt).toBe(firstAckAt);
    expect(reopenRes.json().ticket.closedAt).toBeNull();

    // Status ditunda sudah dihapus: transisi ke ditunda ditolak.
    const tundaRes = await app.inject({
      method: "POST",
      url: `/api/tickets/${manual.id}/transition`,
      headers: { cookie },
      payload: { to: "ditunda", note: "Menunggu saksi kunci" }
    });
    expect(tundaRes.statusCode).toBe(403);

    const demoRow = app.sqlite
      .prepare("SELECT t.id, t.ticket_no, r.phone_enc FROM tickets t JOIN reporters r ON r.id = t.reporter_id WHERE t.is_demo = 1 AND t.status = 'baru' LIMIT 1")
      .get() as { id: string; ticket_no: string; phone_enc: string } | undefined;
    expect(demoRow).toBeTruthy();
    if (demoRow) {
      const beforeOutbox = app.sqlite
        .prepare("SELECT COUNT(*) AS n FROM outbound_messages WHERE payload_json LIKE ?")
        .get(`%${demoRow.ticket_no}%`) as { n: number };
      const demoTransition = await app.inject({
        method: "POST",
        url: `/api/tickets/${demoRow.id}/transition`,
        headers: { cookie },
        payload: { to: "diterima" }
      });
      expect(demoTransition.statusCode).toBe(200);
      const afterOutbox = app.sqlite
        .prepare("SELECT COUNT(*) AS n FROM outbound_messages WHERE payload_json LIKE ?")
        .get(`%${demoRow.ticket_no}%`) as { n: number };
      expect(afterOutbox.n).toBe(beforeOutbox.n);
    }
  });

  it("hardens bot regex boundaries, emergency lifecycle, expired confirm, rename intent, device JIDs, and dead outbox", async () => {
    // 1. Word-boundary check: "melakukan" / "sapi" must NOT false-trigger emergency P1 ticket
    const boundarySender = "6281900000001@s.whatsapp.net";
    const beforeBoundaryTickets = app.sqlite
      .prepare("SELECT COUNT(*) AS n FROM tickets")
      .get() as { n: number };
    const boundaryRes = await app.inject({
      method: "POST",
      url: "/internal/wa/inbound",
      headers: internalHeaders(),
      payload: inbound(boundarySender, "text", {
        text: "Saya mau melakukan laporan sapi hilang"
      })
    });
    expect(boundaryRes.statusCode).toBe(200);
    const afterBoundaryTickets = app.sqlite
      .prepare("SELECT COUNT(*) AS n FROM tickets")
      .get() as { n: number };
    expect(afterBoundaryTickets.n).toBe(beforeBoundaryTickets.n);

    // 2. Emergency completion clears emergencyTicketId so subsequent LAPOR creates a fresh session/ticket
    const emergSender = "6281900000002@s.whatsapp.net";
    await app.inject({
      method: "POST",
      url: "/internal/wa/inbound",
      headers: internalHeaders(),
      payload: inbound(emergSender, "text", { text: "TOLONG ADA BEGAL" })
    });
    // Kata kunci perlu dikonfirmasi warga sebelum menjadi P1.
    await app.inject({
      method: "POST",
      url: "/internal/wa/inbound",
      headers: internalHeaders(),
      payload: inbound(emergSender, "text", { text: "1" })
    });
    await app.inject({
      method: "POST",
      url: "/internal/wa/inbound",
      headers: internalHeaders(),
      payload: inbound(emergSender, "text", { text: "Slamet Emergency" })
    });
    await app.inject({
      method: "POST",
      url: "/internal/wa/inbound",
      headers: internalHeaders(),
      payload: inbound(emergSender, "location", {
        location: { lat: -6.26, lng: 106.982, accuracyM: 10 }
      })
    });
    await app.inject({
      method: "POST",
      url: "/internal/wa/inbound",
      headers: internalHeaders(),
      payload: inbound(emergSender, "text", { text: "SELESAI" })
    });
    const convAfterEmerg = app.sqlite
      .prepare("SELECT state, context_json FROM conversations WHERE wa_jid = ?")
      .get(emergSender) as { state: string; context_json: string };
    expect(convAfterEmerg.state).toBe("DONE");
    expect(JSON.parse(convAfterEmerg.context_json).emergencyTicketId).toBeUndefined();

    await app.inject({
      method: "POST",
      url: "/internal/wa/inbound",
      headers: internalHeaders(),
      payload: inbound(emergSender, "text", { text: "LAPOR" })
    });
    const convAfterLapor = app.sqlite
      .prepare("SELECT state, context_json FROM conversations WHERE wa_jid = ?")
      .get(emergSender) as { state: string; context_json: string };
    expect(convAfterLapor.state).toBe("AWAIT_CATEGORY");
    expect(JSON.parse(convAfterLapor.context_json).emergencyTicketId).toBeUndefined();

    // 3. Lokasi darurat di luar wilkum TIDAK menolak tiket otomatis: tiket
    //    tetap aktif, lokasi ditandai "outside", piket yang memutuskan.
    const outsideSender = "6281900000003@s.whatsapp.net";
    await app.inject({
      method: "POST",
      url: "/internal/wa/inbound",
      headers: internalHeaders(),
      payload: inbound(outsideSender, "text", { text: "DARURAT ADA BEGAL" })
    });
    // Tiket darurat baru dibuat setelah nama + lokasi lengkap.
    const outsideConvBefore = app.sqlite
      .prepare("SELECT context_json FROM conversations WHERE wa_jid = ?")
      .get(outsideSender) as { context_json: string };
    expect(JSON.parse(outsideConvBefore.context_json).emergencyTicketId).toBeUndefined();

    await app.inject({
      method: "POST",
      url: "/internal/wa/inbound",
      headers: internalHeaders(),
      payload: inbound(outsideSender, "text", { text: "Budi Luar" })
    });
    await app.inject({
      method: "POST",
      url: "/internal/wa/inbound",
      headers: internalHeaders(),
      payload: inbound(outsideSender, "location", {
        location: { lat: -6.9, lng: 107.6, accuracyM: 12 }
      })
    });
    const orphanId = (
      app.sqlite
        .prepare(
          "SELECT t.id FROM tickets t JOIN reporters r ON r.id = t.reporter_id WHERE r.wa_jid = ?"
        )
        .get(outsideSender) as { id: string }
    ).id;
    expect(orphanId).toBeTruthy();
    const outsideTicket = app.sqlite
      .prepare("SELECT status, reject_reason, location_status, lat FROM tickets WHERE id = ?")
      .get(orphanId) as {
      status: string;
      reject_reason: string | null;
      location_status: string;
      lat: number;
    };
    // Darurat selalu langsung diteruskan ke grup URC, walau di luar wilkum.
    expect(outsideTicket.status).toBe("diterima");
    expect(outsideTicket.reject_reason).toBeNull();
    expect(outsideTicket.location_status).toBe("outside");
    expect(outsideTicket.lat).toBeCloseTo(-6.9);
    const outsideEvent = app.sqlite
      .prepare("SELECT note FROM ticket_events WHERE ticket_id = ? AND note LIKE '%DI LUAR wilkum%'")
      .get(orphanId) as { note: string } | undefined;
    expect(outsideEvent).toBeTruthy();

    // 4. Expired CONFIRM session rejects "1" and resets cleanly without creating ticket
    const expireSender = "6281900000004@s.whatsapp.net";
    for (const msg of [
      "LAPOR",
      "Warga Kadaluarsa",
      "2",
      "Gangguan kamtibmas di ujung gang",
      "Jl. Ujung Gang RT 01",
      "SELESAI"
    ]) {
      await app.inject({
        method: "POST",
        url: "/internal/wa/inbound",
        headers: internalHeaders(),
        payload: inbound(expireSender, "text", { text: msg })
      });
    }
    const confirmConv = app.sqlite
      .prepare("SELECT state FROM conversations WHERE wa_jid = ?")
      .get(expireSender) as { state: string };
    expect(confirmConv.state).toBe("CONFIRM");

    const oneHourAgo = new Date(Date.now() - 3600_000).toISOString();
    app.sqlite
      .prepare("UPDATE conversations SET expires_at = ? WHERE wa_jid = ?")
      .run(oneHourAgo, expireSender);
    const ticketsBeforeExpire = app.sqlite
      .prepare("SELECT COUNT(*) AS n FROM tickets")
      .get() as { n: number };

    await app.inject({
      method: "POST",
      url: "/internal/wa/inbound",
      headers: internalHeaders(),
      payload: inbound(expireSender, "text", { text: "1" })
    });
    const ticketsAfterExpire = app.sqlite
      .prepare("SELECT COUNT(*) AS n FROM tickets")
      .get() as { n: number };
    expect(ticketsAfterExpire.n).toBe(ticketsBeforeExpire.n);
    const expiredConvAfter = app.sqlite
      .prepare("SELECT state FROM conversations WHERE wa_jid = ?")
      .get(expireSender) as { state: string };
    expect(expiredConvAfter.state).toBe("IDLE");

    // 5. NAMA rename updates reporter name and returns to IDLE
    const renameSender = "6281900000005@s.whatsapp.net";
    await app.inject({
      method: "POST",
      url: "/internal/wa/inbound",
      headers: internalHeaders(),
      payload: inbound(renameSender, "text", { text: "NAMA" })
    });
    await app.inject({
      method: "POST",
      url: "/internal/wa/inbound",
      headers: internalHeaders(),
      payload: inbound(renameSender, "text", { text: "Siti Rename" })
    });
    const renameConv = app.sqlite
      .prepare("SELECT state, reporter_id FROM conversations WHERE wa_jid = ?")
      .get(renameSender) as { state: string; reporter_id: string };
    expect(renameConv.state).toBe("IDLE");
    const renamedReporter = app.sqlite
      .prepare("SELECT name FROM reporters WHERE id = ?")
      .get(renameConv.reporter_id) as { name: string };
    expect(renamedReporter.name).toBe("Siti Rename");

    // 6. Group command with :12 device suffix resolves officer and executes /otw
    const groupTicket = await createManualTicket({
      reporterName: "Warga Grup Device",
      title: "Uji Group Device Suffix"
    });
    await app.inject({
      method: "POST",
      url: `/api/tickets/${groupTicket.id}/transition`,
      headers: { cookie },
      payload: { to: "diterima" }
    });
    const shortNo = groupTicket.ticketNo.split("-").at(-1)!;
    const cmdRes = await app.inject({
      method: "POST",
      url: "/internal/wa/group-command",
      headers: internalHeaders(),
      payload: {
        waMessageId: randomUUID(),
        groupJid: GROUP_JID,
        senderJid: "628000000005:12@s.whatsapp.net",
        text: `/otw ${shortNo}`,
        timestamp: new Date().toISOString()
      }
    });
    expect(cmdRes.statusCode).toBe(200);
    const updatedGroupTicket = app.sqlite
      .prepare("SELECT status FROM tickets WHERE id = ?")
      .get(groupTicket.id) as { status: string };
    expect(updatedGroupTicket.status).toBe("otw");

    // 7. Poison outbox row with attempts >= 8 transitions to 'dead'
    const poisonId = randomUUID();
    const past = new Date(Date.now() - 5 * 60_000).toISOString();
    app.sqlite
      .prepare(
        "INSERT INTO outbound_messages (id, unit_id, target_jid, kind, payload_json, status, attempts, next_attempt_at, last_error, created_at, sent_at) VALUES (?, 'unit_main', ?, 'text', ?, 'sending', 8, ?, NULL, ?, NULL)"
      )
      .run(poisonId, "6281111111111@s.whatsapp.net", JSON.stringify({ text: "poison" }), past, past);

    const outboxFetch = await app.inject({
      method: "GET",
      url: "/internal/outbox?limit=50",
      headers: internalHeaders()
    });
    expect(outboxFetch.statusCode).toBe(200);
    expect(
      outboxFetch.json().items.some((row: { id: string }) => row.id === poisonId)
    ).toBe(false);
    const poisonRow = app.sqlite
      .prepare("SELECT status FROM outbound_messages WHERE id = ?")
      .get(poisonId) as { status: string };
    expect(poisonRow.status).toBe("dead");
  });
});


describe("Laporan Polisi (LP) & kop surat", () => {
  const person = (nama: string, nik: string) => ({
    nama,
    nik,
    kewarganegaraan: "Indonesia",
    jenisKelamin: "Laki-laki",
    tempatLahir: "Tangerang",
    tanggalLahir: "2000-01-15",
    pekerjaan: "Karyawan Swasta",
    agama: "Islam",
    alamat: "Jl. Contoh No. 1, Teluknaga"
  });
  const regionId = () =>
    (app.sqlite.prepare("SELECT id FROM regions ORDER BY name LIMIT 1").get() as { id: string }).id;
  const draft = (reportNo: string) => ({
    model: "B",
    reportNo,
    regionId: regionId(),
    jenisKejahatan: "Pencurian dengan Kekerasan (Curas)",
    pelapor: { ...person("Warga Uji Pelapor", "3600000000000001"), hp: "081200000001" },
    peristiwa: {
      waktuKejadian: "2026-11-20T04:00",
      tempatKejadian: "Jl. Contoh, Teluknaga",
      apaYangTerjadi: "PENCURIAN DENGAN KEKERASAN",
      terlapor: "DALAM LIDIK",
      waktuDilaporkan: "2026-11-20T08:08"
    },
    korban: [person("Warga Uji Korban", "3600000000000002")],
    saksi: [person("Warga Uji Saksi", "3600000000000003")],
    tindakPidana: "Pencurian Dengan Kekerasan, Pasal 479 UU 1/2023",
    barangBukti: ["1 lembar fotokopi STNK"],
    uraian: "Uraian singkat kejadian untuk pengujian.",
    ringkasan: { kerugian: "Rp 30.000.000", motif: "EKONOMI" },
    penandatangan: { kota: "Tangerang", tanggal: "2026-11-20", penerimaNama: "Petugas Uji" }
  });

  it("lets admin set the letterhead, and only admin", async () => {
    const piket = await loginCookie("piket", "Demo#12345");
    const admin = await loginCookie("admin", "Admin#12345");
    const letterhead = {
      lines: ["KEPOLISIAN NEGARA REPUBLIK INDONESIA", "DAERAH UJI", "SEKTOR UJI"],
      logoDataUrl: "data:image/png;base64,iVBORw0KGgo=",
      numberSuffix: "SPKT/POLSEK UJI/POLRES UJI/POLDA UJI",
      city: "Tangerang",
      officeName: "Polsek Uji",
      signerTitle: "a.n. KA SPKT POLSEK UJI",
      signerName: "Penandatangan Uji",
      signerRank: "IPDA NRP 00000000",
      receiverName: "Penerima Uji",
      receiverRank: "AIPTU NRP 00000001"
    };
    const denied = await app.inject({
      method: "PUT",
      url: "/api/letterhead",
      headers: { cookie: piket },
      payload: letterhead
    });
    expect(denied.statusCode).toBe(403);
    const saved = await app.inject({
      method: "PUT",
      url: "/api/letterhead",
      headers: { cookie: admin },
      payload: letterhead
    });
    expect(saved.statusCode).toBe(200);
    const read = await app.inject({ method: "GET", url: "/api/letterhead", headers: { cookie: piket } });
    expect(read.json().letterhead.lines[2]).toBe("SEKTOR UJI");

    const badLogo = await app.inject({
      method: "PUT",
      url: "/api/letterhead",
      headers: { cookie: admin },
      payload: { ...letterhead, logoDataUrl: "data:text/html;base64,PHNjcmlwdD4=" }
    });
    expect(badLogo.statusCode).toBe(400);

    const next = await app.inject({
      method: "GET",
      url: "/api/police-reports/next-number?model=B",
      headers: { cookie: piket }
    });
    expect(next.json().reportNo).toMatch(
      /^LP\/B\/1\/[IVX]+\/\d{4}\/SPKT\/POLSEK UJI\/POLRES UJI\/POLDA UJI$/
    );
  });

  it("creates, encrypts, lists, updates and deletes an LP with role checks", async () => {
    const piket = await loginCookie("piket", "Demo#12345");
    const kapolsek = await loginCookie("kapolsek", "Demo#12345");
    const admin = await loginCookie("admin", "Admin#12345");

    const created = await app.inject({
      method: "POST",
      url: "/api/police-reports",
      headers: { cookie: piket },
      payload: draft("LP/B/77/XI/2026/SPKT/POLSEK UJI")
    });
    expect(created.statusCode).toBe(201);
    const id = created.json().id as string;

    // NIK tidak tersimpan sebagai teks biasa.
    const stored = app.sqlite
      .prepare("SELECT data_enc FROM police_reports WHERE id = ?")
      .get(id) as { data_enc: string };
    expect(stored.data_enc).not.toContain("3600000000000002");

    const duplicate = await app.inject({
      method: "POST",
      url: "/api/police-reports",
      headers: { cookie: piket },
      payload: draft("LP/B/77/XI/2026/SPKT/POLSEK UJI")
    });
    expect(duplicate.statusCode).toBe(409);

    const kapolsekCreate = await app.inject({
      method: "POST",
      url: "/api/police-reports",
      headers: { cookie: kapolsek },
      payload: draft("LP/B/78/XI/2026/SPKT/POLSEK UJI")
    });
    expect(kapolsekCreate.statusCode).toBe(403);

    const list = await app.inject({
      method: "GET",
      url: "/api/police-reports?q=Pelapor",
      headers: { cookie: kapolsek }
    });
    expect(list.statusCode).toBe(200);
    expect(list.json().items.some((item: { id: string }) => item.id === id)).toBe(true);

    const detail = await app.inject({
      method: "GET",
      url: `/api/police-reports/${id}`,
      headers: { cookie: kapolsek }
    });
    expect(detail.json().report.data.korban[0].nik).toBe("3600000000000002");
    expect(detail.json().report.data.tindakan).toContain("Membuat Laporan Polisi");
    expect(
      app.sqlite
        .prepare("SELECT id FROM audit_logs WHERE action = 'lp.view' AND entity_id = ?")
        .get(id)
    ).toBeTruthy();

    const updated = await app.inject({
      method: "PUT",
      url: `/api/police-reports/${id}`,
      headers: { cookie: piket },
      payload: { ...draft("LP/B/77/XI/2026/SPKT/POLSEK UJI"), uraian: "Uraian diperbarui." }
    });
    expect(updated.statusCode).toBe(200);
    const after = await app.inject({
      method: "GET",
      url: `/api/police-reports/${id}`,
      headers: { cookie: piket }
    });
    expect(after.json().report.data.uraian).toBe("Uraian diperbarui.");

    const piketDelete = await app.inject({
      method: "DELETE",
      url: `/api/police-reports/${id}`,
      headers: { cookie: piket }
    });
    // Piket hanya bisa MENGAJUKAN hapus; LP tetap ada sampai disetujui admin.
    expect(piketDelete.statusCode).toBe(202);
    expect(piketDelete.json().pending).toBe(true);
    const stillThere = await app.inject({ method: "GET", url: `/api/police-reports/${id}`, headers: { cookie: admin } });
    expect(stillThere.statusCode).toBe(200);
    const adminDelete = await app.inject({
      method: "DELETE",
      url: `/api/police-reports/${id}`,
      headers: { cookie: admin }
    });
    expect(adminDelete.statusCode).toBe(200);
    // Permintaan piket ikut tertutup karena admin langsung menghapus.
    const pending = await app.inject({ method: "GET", url: "/api/deletion-requests", headers: { cookie: admin } });
    expect(pending.json().pending).toBe(0);
  });

  it("creates a missing-person report (kehilangan orang) with its own numbering", async () => {
    const piket = await loginCookie("piket", "Demo#12345");
    const next = await app.inject({
      method: "GET",
      url: "/api/police-reports/next-number?kind=kehilangan_orang",
      headers: { cookie: piket }
    });
    expect(next.json().reportNo).toMatch(/^B\/1\/[IVX]+\/\d{4}/);
    const payload = {
      kind: "kehilangan_orang",
      reportNo: next.json().reportNo,
      waktuLapor: "2026-11-28T10:00",
      pelapor: { ...person("Warga Uji Pelapor Hilang", "3600000000000011"), hp: "081200000011" },
      orangHilang: {
        ...person("Warga Uji Hilang", "3600000000000012"),
        jenisKelamin: "Perempuan",
        ciri: "Tinggi badan 155 cm",
        keterangan: "Meninggalkan rumah sejak dua hari lalu.",
        fotoDataUrl: "data:image/jpeg;base64,/9j/4AAQSkZJRg=="
      },
      penandatangan: { kota: "Teluknaga", tanggal: "2026-11-28", jabatan: "An. KAPOLSEK UJI", nama: "Petugas Uji" }
    };
    const created = await app.inject({
      method: "POST",
      url: "/api/police-reports",
      headers: { cookie: piket },
      payload
    });
    expect(created.statusCode).toBe(201);
    const id = created.json().id as string;

    const list = await app.inject({
      method: "GET",
      url: "/api/police-reports?q=Hilang",
      headers: { cookie: piket }
    });
    const row = list.json().items.find((item: { id: string }) => item.id === id);
    expect(row.kind).toBe("kehilangan_orang");
    expect(row.incident).toContain("KEHILANGAN ORANG");

    const detail = await app.inject({
      method: "GET",
      url: `/api/police-reports/${id}`,
      headers: { cookie: piket }
    });
    expect(detail.json().report.data.kind).toBe("kehilangan_orang");
    expect(detail.json().report.data.orangHilang.ciri).toBe("Tinggi badan 155 cm");
    expect(detail.json().report.data.orangHilang.fotoDataUrl).toContain("data:image/jpeg");

    const second = await app.inject({
      method: "GET",
      url: "/api/police-reports/next-number?kind=kehilangan_orang",
      headers: { cookie: piket }
    });
    expect(second.json().reportNo).toMatch(/^B\/2\//);

    const badPhoto = await app.inject({
      method: "POST",
      url: "/api/police-reports",
      headers: { cookie: piket },
      payload: {
        ...payload,
        reportNo: "B/99/XI/2026",
        orangHilang: { ...payload.orangHilang, fotoDataUrl: "data:text/html;base64,PGgxPg==" }
      }
    });
    expect(badPhoto.statusCode).toBe(400);
  });

  it("requires a registered kelurahan/desa and stores it with the crime type for mapping", async () => {
    const piket = await loginCookie("piket", "Demo#12345");
    const noRegion = await app.inject({
      method: "POST",
      url: "/api/police-reports",
      headers: { cookie: piket },
      payload: { ...draft("LP/B/501/XI/2026/UJI"), regionId: null }
    });
    expect(noRegion.statusCode).toBe(400);
    expect(noRegion.json().error.message).toContain("Kelurahan/desa");
    const unknown = await app.inject({
      method: "POST",
      url: "/api/police-reports",
      headers: { cookie: piket },
      payload: { ...draft("LP/B/502/XI/2026/UJI"), regionId: "region_tidak_ada" }
    });
    expect(unknown.statusCode).toBe(400);
    const ok = await app.inject({
      method: "POST",
      url: "/api/police-reports",
      headers: { cookie: piket },
      payload: draft("LP/B/503/XI/2026/UJI")
    });
    expect(ok.statusCode).toBe(201);
    const row = app.sqlite
      .prepare("SELECT region_id, crime_type FROM police_reports WHERE id = ?")
      .get(ok.json().id) as { region_id: string; crime_type: string };
    expect(row.region_id).toBe(regionId());
    expect(row.crime_type).toBe("Pencurian dengan Kekerasan (Curas)");
  });

  it("lets admin manage the crime type dropdown", async () => {
    const admin = await loginCookie("admin", "Admin#12345");
    const piket = await loginCookie("piket", "Demo#12345");
    const initial = await app.inject({ method: "GET", url: "/api/crime-types", headers: { cookie: piket } });
    expect(initial.json().items.length).toBeGreaterThan(5);
    const items = [
      { name: "Curanmor", pasal: "Pasal 477 UU 1/2023" },
      { name: "Penipuan Online", pasal: "" }
    ];
    expect(
      (await app.inject({ method: "PUT", url: "/api/crime-types", headers: { cookie: piket }, payload: { items } }))
        .statusCode
    ).toBe(403);
    const saved = await app.inject({ method: "PUT", url: "/api/crime-types", headers: { cookie: admin }, payload: { items } });
    expect(saved.statusCode).toBe(200);
    expect(saved.json().items.map((item: { name: string }) => item.name)).toEqual(["Curanmor", "Penipuan Online"]);
    const dup = await app.inject({
      method: "PUT",
      url: "/api/crime-types",
      headers: { cookie: admin },
      payload: { items: [...items, { name: "curanmor", pasal: "" }] }
    });
    expect(dup.statusCode).toBe(400);
  });

  it("prefills an LP draft from a SIGAP ticket", async () => {
    const piket = await loginCookie("piket", "Demo#12345");
    const ticketList = await app.inject({
      method: "GET",
      url: "/api/tickets?limit=1",
      headers: { cookie: piket }
    });
    const ticket = ticketList.json().items[0] as { id: string; ticketNo: string };
    const prefill = await app.inject({
      method: "GET",
      url: `/api/police-reports/prefill/${ticket.id}`,
      headers: { cookie: piket }
    });
    expect(prefill.statusCode).toBe(200);
    expect(prefill.json().ticketNo).toBe(ticket.ticketNo);
    expect(prefill.json().prefill.ticketId).toBe(ticket.id);
    expect(prefill.json().prefill.peristiwa.waktuKejadian).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/);
  });
});

describe("Deteksi spam laporan darurat", () => {
  let admin: string;
  const send = (sender: string, text: string) =>
    app.inject({
      method: "POST",
      url: "/internal/wa/inbound",
      headers: internalHeaders(),
      payload: inbound(sender, "text", { text })
    });
  const sendLocation = (sender: string) =>
    app.inject({
      method: "POST",
      url: "/internal/wa/inbound",
      headers: internalHeaders(),
      payload: inbound(sender, "location", { location: { lat: -6.26, lng: 106.982 } })
    });
  const reporterRow = (sender: string) =>
    app.sqlite
      .prepare("SELECT id, blocked_at, blocked_until, blocked_reason FROM reporters WHERE wa_jid = ?")
      .get(sender) as
      | { id: string; blocked_at: string | null; blocked_until: string | null; blocked_reason: string | null }
      | undefined;
  const lastReply = (sender: string) =>
    (
      app.sqlite
        .prepare(
          "SELECT payload_json FROM outbound_messages WHERE target_jid = ? ORDER BY created_at DESC, rowid DESC LIMIT 1"
        )
        .get(sender) as { payload_json: string } | undefined
    )?.payload_json ?? "";
  const setGuard = (enabled: boolean) =>
    app.inject({
      method: "PATCH",
      url: "/api/settings",
      headers: { cookie: admin },
      payload: { emergency_spam_guard: enabled, emergency_spam_block_days: 7 }
    });
  const junkRounds = async (sender: string, rounds: number) => {
    for (let i = 0; i < rounds; i += 1) {
      await send(sender, "DARURAT");
      await send(sender, "tes");
      await send(sender, "BATAL");
    }
  };
  const fullEmergency = async (sender: string, name: string) => {
    await send(sender, "DARURAT gudang terbakar besar di belakang pasar");
    await send(sender, name);
    await send(sender, "LEWATI");
    await sendLocation(sender);
  };

  beforeAll(async () => {
    admin = await loginCookie("admin", "Admin#12345");
  });
  afterAll(async () => {
    await setGuard(false);
  });

  it("never blocks while the guard is off", async () => {
    expect((await setGuard(false)).statusCode).toBe(200);
    const sender = "6281299900001@s.whatsapp.net";
    await junkRounds(sender, 4);
    expect(reporterRow(sender)?.blocked_at).toBeNull();
  });

  it("auto-blocks a number that keeps sending junk emergencies, then stays silent", async () => {
    expect((await setGuard(true)).statusCode).toBe(200);
    const sender = "6281299900002@s.whatsapp.net";
    await junkRounds(sender, 4);
    const row = reporterRow(sender)!;
    expect(row.blocked_at).toBeTruthy();
    expect(row.blocked_reason).toContain("Otomatis");
    expect(new Date(row.blocked_until!).getTime()).toBeGreaterThan(Date.now() + 6 * 86_400_000);
    expect(lastReply(sender)).toContain("110");
    expect(
      app.sqlite
        .prepare("SELECT id FROM audit_logs WHERE action = 'reporter.auto_block' AND entity_id = ?")
        .get(row.id)
    ).toBeTruthy();
    const before = (
      app.sqlite.prepare("SELECT COUNT(*) AS n FROM outbound_messages WHERE target_jid = ?").get(sender) as {
        n: number;
      }
    ).n;
    const again = await send(sender, "DARURAT");
    expect(again.json().replies).toBe(0);
    const after = (
      app.sqlite.prepare("SELECT COUNT(*) AS n FROM outbound_messages WHERE target_jid = ?").get(sender) as {
        n: number;
      }
    ).n;
    expect(after).toBe(before);
  });

  it("does not block a genuine first emergency", async () => {
    await setGuard(true);
    const sender = "6281299900003@s.whatsapp.net";
    await fullEmergency(sender, "Warga Asli");
    expect(reporterRow(sender)?.blocked_at).toBeNull();
    const tickets = app.sqlite
      .prepare("SELECT COUNT(*) AS n FROM tickets WHERE reporter_id = ?")
      .get(reporterRow(sender)!.id) as { n: number };
    expect(tickets.n).toBe(1);
  });

  it("blocks after the second emergency rejected as palsu, and unblock resets the score", async () => {
    await setGuard(true);
    const piket = await loginCookie("piket", "Demo#12345");
    const sender = "6281299900004@s.whatsapp.net";
    const reject = async () => {
      const ticket = app.sqlite
        .prepare(
          "SELECT t.id FROM tickets t JOIN reporters r ON r.id = t.reporter_id WHERE r.wa_jid = ? AND t.status != 'ditolak' ORDER BY t.created_at DESC LIMIT 1"
        )
        .get(sender) as { id: string };
      const res = await app.inject({
        method: "POST",
        url: `/api/tickets/${ticket.id}/transition`,
        headers: { cookie: piket },
        payload: { to: "ditolak", reason: "palsu" }
      });
      expect(res.statusCode).toBe(200);
    };
    await fullEmergency(sender, "Pelapor Iseng");
    await reject();
    expect(reporterRow(sender)?.blocked_at).toBeNull();
    await send(sender, "SELESAI");
    await fullEmergency(sender, "Pelapor Iseng");
    await reject();
    const row = reporterRow(sender)!;
    expect(row.blocked_at).toBeTruthy();
    expect(row.blocked_reason).toContain("palsu");
    expect(lastReply(sender)).toContain("terdeteksi");

    const unblock = await app.inject({
      method: "POST",
      url: `/api/reporters/${row.id}/unblock`,
      headers: { cookie: admin }
    });
    expect(unblock.statusCode).toBe(200);
    await send(sender, "DARURAT ada kebakaran rumah warga sekarang");
    expect(reporterRow(sender)?.blocked_at).toBeNull();
  });

  it("exempts trusted reporters and lifts an expired auto-block", async () => {
    await setGuard(true);
    const trusted = "6281299900005@s.whatsapp.net";
    await send(trusted, "LAPOR");
    app.sqlite.prepare("UPDATE reporters SET valid_count = 3 WHERE wa_jid = ?").run(trusted);
    await junkRounds(trusted, 4);
    expect(reporterRow(trusted)?.blocked_at).toBeNull();

    const expired = "6281299900006@s.whatsapp.net";
    await send(expired, "LAPOR");
    app.sqlite
      .prepare(
        "UPDATE reporters SET blocked_at = ?, blocked_reason = 'Otomatis: uji', blocked_until = ? WHERE wa_jid = ?"
      )
      .run(new Date(Date.now() - 8 * 86_400_000).toISOString(), new Date(Date.now() - 1000).toISOString(), expired);
    const res = await send(expired, "BANTU");
    expect(res.statusCode).toBe(200);
    await send(expired, "LAPOR");
    expect(reporterRow(expired)?.blocked_at).toBeNull();
  });
});

describe("Konfirmasi aduan tertangani", () => {
  const send = (sender: string, step: { type: "text" | "location"; text?: string; location?: { lat: number; lng: number } }) =>
    app.inject({
      method: "POST",
      url: "/internal/wa/inbound",
      headers: internalHeaders(),
      payload: inbound(sender, step.type, step)
    });
  const outbound = (jid: string) =>
    app.sqlite
      .prepare("SELECT payload_json FROM outbound_messages WHERE target_jid = ? ORDER BY created_at, rowid")
      .all(jid)
      .map((row) => JSON.parse((row as { payload_json: string }).payload_json).text as string);
  const urc = () =>
    app.sqlite.prepare("SELECT id, wa_jid FROM officers WHERE username = 'urc'").get() as {
      id: string;
      wa_jid: string;
    };
  /** Aduan darurat (langsung diterima & ke grup) lalu OTW oleh anggota URC. */
  const otwTicket = async (sender: string) => {
    await send(sender, { type: "text", text: "DARURAT gudang terbakar besar di belakang pasar" });
    await send(sender, { type: "text", text: "Warga Konfirmasi" });
    await send(sender, { type: "text", text: "LEWATI" });
    await send(sender, { type: "location", location: { lat: -6.26, lng: 106.982 } });
    await send(sender, { type: "text", text: "SELESAI" });
    const ticket = app.sqlite
      .prepare("SELECT t.id, t.status FROM tickets t JOIN reporters r ON r.id = t.reporter_id WHERE r.wa_jid = ? ORDER BY t.created_at DESC LIMIT 1")
      .get(sender) as { id: string; status: string };
    const piket = await loginCookie("piket", "Demo#12345");
    const res = await app.inject({
      method: "POST",
      url: `/api/tickets/${ticket.id}/transition`,
      headers: { cookie: piket },
      payload: { to: "otw", assigneeId: urc().id }
    });
    expect(res.statusCode).toBe(200);
    return ticket.id;
  };
  const status = (id: string) =>
    (app.sqlite.prepare("SELECT status FROM tickets WHERE id = ?").get(id) as { status: string }).status;

  it("escalation button asks reporter AND responder; slang 'iy' closes the ticket", async () => {
    const sender = "6281288800001@s.whatsapp.net";
    const id = await otwTicket(sender);
    const piket = await loginCookie("piket", "Demo#12345");
    const officerBefore = outbound(urc().wa_jid).length;
    const res = await app.inject({
      method: "POST",
      url: `/api/tickets/${id}/confirmation`,
      headers: { cookie: piket }
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().reporter).toBe(true);
    expect(res.json().responder).toBeTruthy();
    expect(outbound(sender).at(-1)).toContain("apakah aduan ini sudah tertangani");
    expect(outbound(sender).at(-1)).toContain("dianggap selesai");
    expect(outbound(urc().wa_jid).length).toBe(officerBefore + 1);

    await send(sender, { type: "text", text: "iy" });
    expect(status(id)).toBe("selesai");
    expect(outbound(sender).at(-1)).toContain("kami tutup sebagai selesai");
  });

  it("'tdk' keeps the ticket open and alerts the group", async () => {
    const sender = "6281288800002@s.whatsapp.net";
    const id = await otwTicket(sender);
    const piket = await loginCookie("piket", "Demo#12345");
    await app.inject({ method: "POST", url: `/api/tickets/${id}/confirmation`, headers: { cookie: piket } });
    await send(sender, { type: "text", text: "tdk" });
    expect(status(id)).toBe("otw");
    const note = app.sqlite
      .prepare("SELECT note FROM ticket_events WHERE ticket_id = ? AND note LIKE '%BELUM tertangani%'")
      .get(id);
    expect(note).toBeTruthy();
    expect(outbound(sender).at(-1)).toContain("ditindaklanjuti");
  });

  it("sends automatically 12h after OTW to the reporter only, then closes when unanswered", async () => {
    const sender = "6281288800003@s.whatsapp.net";
    const id = await otwTicket(sender);
    const officerBefore = outbound(urc().wa_jid).length;
    app.sqlite
      .prepare("UPDATE tickets SET otw_at = ? WHERE id = ?")
      .run(new Date(Date.now() - 13 * 3_600_000).toISOString(), id);
    const first = runConfirmations(app);
    expect(first.sent).toBeGreaterThanOrEqual(1);
    expect(outbound(sender).at(-1)).toContain("apakah aduan ini sudah tertangani");
    // Pengingat terjadwal TIDAK dikirim ke anggota yang menanggapi.
    expect(outbound(urc().wa_jid).length).toBe(officerBefore);
    // Tidak dikirim dua kali.
    runConfirmations(app);
    expect(outbound(sender).filter((t) => t.includes("sudah tertangani?")).length).toBe(1);

    app.sqlite
      .prepare("UPDATE ticket_confirmations SET expires_at = ? WHERE ticket_id = ? AND status = 'pending'")
      .run(new Date(Date.now() - 1000).toISOString(), id);
    const second = runConfirmations(app);
    expect(second.closed).toBeGreaterThanOrEqual(1);
    expect(status(id)).toBe("selesai");
    expect(outbound(sender).at(-1)).toContain("anggap selesai");
  });

  it("does not hijack a new report in progress", async () => {
    const sender = "6281288800004@s.whatsapp.net";
    const id = await otwTicket(sender);
    const piket = await loginCookie("piket", "Demo#12345");
    await app.inject({ method: "POST", url: `/api/tickets/${id}/confirmation`, headers: { cookie: piket } });
    await send(sender, { type: "text", text: "LAPOR" });
    // Jawaban menu "1" saat membuat laporan baru bukan jawaban konfirmasi.
    await send(sender, { type: "text", text: "1" });
    expect(status(id)).toBe("otw");
  });
});

describe("Routing aduan ke banyak grup per jenis", () => {
  const FIRE = "120363000000000111@g.us";
  const CRIME = "120363000000000222@g.us";
  let admin: string;
  let urcGroupId: string;
  let urcGroupJid: string;
  let original: Array<{ id: string; categories: string }> = [];
  const send = (sender: string, step: { type: "text" | "location"; text?: string; location?: { lat: number; lng: number } }) =>
    app.inject({
      method: "POST",
      url: "/internal/wa/inbound",
      headers: internalHeaders(),
      payload: inbound(sender, step.type, step)
    });
  const emergency = async (sender: string, text: string) => {
    await send(sender, { type: "text", text });
    await send(sender, { type: "text", text: "Warga Routing" });
    await send(sender, { type: "text", text: "LEWATI" });
    await send(sender, { type: "location", location: { lat: -6.26, lng: 106.982 } });
    return app.sqlite
      .prepare("SELECT t.id, t.ticket_no AS ticketNo, t.category FROM tickets t JOIN reporters r ON r.id = t.reporter_id WHERE r.wa_jid = ? ORDER BY t.created_at DESC LIMIT 1")
      .get(sender) as { id: string; ticketNo: string; category: string };
  };
  const groupMessages = (jid: string, ticketNo: string) =>
    (
      app.sqlite.prepare("SELECT payload_json FROM outbound_messages WHERE target_jid = ?").all(jid) as Array<{
        payload_json: string;
      }>
    ).filter((row) => row.payload_json.includes(ticketNo)).length;

  beforeAll(async () => {
    admin = await loginCookie("admin", "Admin#12345");
    urcGroupJid = (
      app.sqlite.prepare("SELECT value FROM settings WHERE key = 'wa_group_urc_jid'").get() as { value: string }
    ).value;
    const groups = await app.inject({ method: "GET", url: "/api/wa-groups", headers: { cookie: admin } });
    const urc = groups.json().items.find((group: { jid: string }) => group.jid === urcGroupJid);
    urcGroupId = urc.id;
    expect(urc.categories).toEqual(["*"]);
    // Kondisi terkendali: grup utama hanya laka, grup lain dari test sebelumnya
    // tidak menerima apa pun; kebakaran & pidana punya grup sendiri.
    original = app.sqlite.prepare("SELECT id, categories FROM wa_groups").all() as typeof original;
    app.sqlite.prepare("UPDATE wa_groups SET categories = '[]'").run();
    await app.inject({
      method: "PATCH",
      url: `/api/wa-groups/${urcGroupId}`,
      headers: { cookie: admin },
      payload: { categories: ["laka"] }
    });
    for (const [name, jid, categories] of [
      ["Grup Damkar", FIRE, ["kebakaran"]],
      ["Grup Reskrim", CRIME, ["pidana"]]
    ] as const) {
      const res = await app.inject({
        method: "POST",
        url: "/api/wa-groups",
        headers: { cookie: admin },
        payload: { name, jid, purpose: "lain", categories }
      });
      expect(res.statusCode).toBe(200);
    }
  });
  afterAll(() => {
    const restore = app.sqlite.prepare("UPDATE wa_groups SET categories = ? WHERE id = ?");
    for (const row of original) restore.run(row.categories, row.id);
    app.sqlite.prepare("UPDATE wa_groups SET active = 0 WHERE jid IN (?, ?)").run(FIRE, CRIME);
  });

  it("rejects unknown categories", async () => {
    const res = await app.inject({
      method: "PATCH",
      url: `/api/wa-groups/${urcGroupId}`,
      headers: { cookie: admin },
      payload: { categories: ["narkoba"] }
    });
    expect(res.statusCode).toBe(400);
  });

  it("forwards a fire emergency only to the group that picked kebakaran", async () => {
    const ticket = await emergency("6281277700001@s.whatsapp.net", "DARURAT gudang terbakar besar di belakang pasar");
    expect(ticket.category).toBe("kebakaran");
    expect(groupMessages(FIRE, ticket.ticketNo)).toBeGreaterThan(0);
    expect(groupMessages(CRIME, ticket.ticketNo)).toBe(0);
    expect(groupMessages(urcGroupJid, ticket.ticketNo)).toBe(0);
  });

  it("falls back to the main URC group when no group picked the category", async () => {
    const ticket = await emergency("6281277700002@s.whatsapp.net", "DARURAT banjir besar rumah warga terendam");
    expect(["bencana", "lain", "tawuran"]).toContain(ticket.category);
    expect(groupMessages(urcGroupJid, ticket.ticketNo)).toBeGreaterThan(0);
    expect(groupMessages(FIRE, ticket.ticketNo)).toBe(0);
  });

  it("accepts commands from any routed group and reports to all of them", async () => {
    const ticket = await emergency("6281277700003@s.whatsapp.net", "DARURAT rumah warga terbakar api besar");
    // Grup reskrim ikut menerima kebakaran: satu aduan masuk ke dua grup.
    const groups = await app.inject({ method: "GET", url: "/api/wa-groups", headers: { cookie: admin } });
    const crime = groups.json().items.find((group: { jid: string }) => group.jid === CRIME);
    await app.inject({
      method: "PATCH",
      url: `/api/wa-groups/${crime.id}`,
      headers: { cookie: admin },
      payload: { categories: ["pidana", "kebakaran"] }
    });
    const urcOfficer = app.sqlite.prepare("SELECT wa_jid FROM officers WHERE username = 'urc'").get() as {
      wa_jid: string;
    };
    const res = await app.inject({
      method: "POST",
      url: "/internal/wa/group-command",
      headers: internalHeaders(),
      payload: {
        waMessageId: randomUUID(),
        groupJid: FIRE,
        senderJid: urcOfficer.wa_jid,
        text: `/tanggap ${ticket.ticketNo} siap meluncur`,
        timestamp: new Date().toISOString()
      }
    });
    expect(res.statusCode).toBe(200);
    const status = app.sqlite.prepare("SELECT status FROM tickets WHERE id = ?").get(ticket.id) as { status: string };
    expect(status.status).toBe("otw");
    const crimeStatus = (
      app.sqlite.prepare("SELECT payload_json FROM outbound_messages WHERE target_jid = ?").all(CRIME) as Array<{
        payload_json: string;
      }>
    ).some((row) => row.payload_json.includes(ticket.ticketNo) && row.payload_json.includes("jalan ke TKP"));
    expect(crimeStatus).toBe(true);
  });
});

describe("Izin lihat nomor pelapor & edit grup", () => {
  it("only roles chosen in settings can reveal reporter phone numbers", async () => {
    const admin = await loginCookie("admin", "Admin#12345");
    const piket = await loginCookie("piket", "Demo#12345");
    const pawas = await loginCookie("pawas", "Demo#12345");
    const ticket = app.sqlite
      .prepare("SELECT t.id, t.reporter_id FROM tickets t JOIN reporters r ON r.id = t.reporter_id WHERE r.phone_verified = 1 AND t.is_demo = 0 LIMIT 1")
      .get() as { id: string; reporter_id: string };
    const revealTicket = (cookie: string) =>
      app.inject({ method: "POST", url: `/api/tickets/${ticket.id}/reveal-phone`, headers: { cookie } });
    const revealData = (cookie: string) =>
      app.inject({ method: "POST", url: `/api/reporters/${ticket.reporter_id}/reveal-phone`, headers: { cookie } });

    // Default: piket & pawas boleh.
    expect((await revealTicket(piket)).statusCode).toBe(200);
    expect((await revealData(pawas)).statusCode).toBe(200);
    const me = await app.inject({ method: "GET", url: "/api/me", headers: { cookie: piket } });
    expect(me.json().canViewPhone).toBe(true);

    const saved = await app.inject({
      method: "PATCH",
      url: "/api/settings",
      headers: { cookie: admin },
      payload: { phone_view_roles: ["kapolsek"] }
    });
    expect(saved.statusCode).toBe(200);
    // Admin selalu ikut walau tidak dicentang.
    expect(saved.json().settings.phoneViewRoles).toEqual(["admin", "kapolsek"]);

    expect((await revealTicket(piket)).statusCode).toBe(403);
    expect((await revealData(pawas)).statusCode).toBe(403);
    expect((await revealData(admin)).statusCode).toBe(200);
    const meAfter = await app.inject({ method: "GET", url: "/api/me", headers: { cookie: piket } });
    expect(meAfter.json().canViewPhone).toBe(false);

    await app.inject({
      method: "PATCH",
      url: "/api/settings",
      headers: { cookie: admin },
      payload: { phone_view_roles: ["admin", "kapolsek", "pawas", "piket", "urc"] }
    });
  });

  it("edits a group's name, ID, purpose and categories, rejecting a duplicate ID", async () => {
    const admin = await loginCookie("admin", "Admin#12345");
    const create = (jid: string) =>
      app.inject({
        method: "POST",
        url: "/api/wa-groups",
        headers: { cookie: admin },
        payload: { name: "Grup Edit", jid, purpose: "lain", categories: [] }
      });
    const first = await create("120363000000000777");
    await create("120363000000000888");
    const id = first.json().id as string;
    const updated = await app.inject({
      method: "PATCH",
      url: `/api/wa-groups/${id}`,
      headers: { cookie: admin },
      payload: { name: "Grup Lantas", jid: "120363000000000999", purpose: "urc", categories: ["laka"] }
    });
    expect(updated.statusCode).toBe(200);
    const row = app.sqlite.prepare("SELECT name, jid, purpose, categories, active FROM wa_groups WHERE id = ?").get(id) as {
      name: string;
      jid: string;
      purpose: string;
      categories: string;
    };
    expect(row).toMatchObject({ name: "Grup Lantas", jid: "120363000000000999@g.us", purpose: "urc" });
    expect(JSON.parse(row.categories)).toEqual(["laka"]);
    const duplicate = await app.inject({
      method: "PATCH",
      url: `/api/wa-groups/${id}`,
      headers: { cookie: admin },
      payload: { jid: "120363000000000888" }
    });
    expect(duplicate.statusCode).toBe(400);
    app.sqlite.prepare("UPDATE wa_groups SET active = 0 WHERE jid IN (?, ?)").run("120363000000000999@g.us", "120363000000000888@g.us");
  });
});

describe("Statistik peta aduan & LP", () => {
  type MapStats = {
    total: number;
    selesai: number;
    proses: number;
    baru: number;
    types: Array<{ key: string; count: number }>;
    regions: Array<{ regionId: string; total: number; selesai: number; proses: number; baru: number }>;
  };

  it("counts aduan per region with selesai/proses/baru, matching the date range", async () => {
    const piket = await loginCookie("piket", "Demo#12345");
    const response = await app.inject({ method: "GET", url: "/api/map-stats?mode=aduan", headers: { cookie: piket } });
    expect(response.statusCode).toBe(200);
    const stats = response.json() as MapStats;
    const expected = app.sqlite.prepare("SELECT COUNT(*) AS n FROM tickets").get() as { n: number };
    expect(stats.total).toBe(expected.n);
    const selesai = app.sqlite.prepare("SELECT COUNT(*) AS n FROM tickets WHERE status = 'selesai'").get() as { n: number };
    expect(stats.selesai).toBe(selesai.n);
    expect(stats.types.reduce((sum, type) => sum + type.count, 0)).toBe(stats.total);
    for (const region of stats.regions) {
      expect(region.selesai + region.proses + region.baru).toBeLessThanOrEqual(region.total);
    }

    const future = await app.inject({
      method: "GET",
      url: "/api/map-stats?mode=aduan&from=2099-01-01T00:00:00.000Z",
      headers: { cookie: piket }
    });
    expect((future.json() as MapStats).total).toBe(0);
  });

  it("limits bhabin to their own region and hides the LP map from them", async () => {
    const bhabin = await loginCookie("bhabin_pekyon", "Demo#12345");
    const aduan = await app.inject({ method: "GET", url: "/api/map-stats?mode=aduan", headers: { cookie: bhabin } });
    expect(aduan.statusCode).toBe(200);
    for (const region of (aduan.json() as MapStats).regions) expect(region.regionId).toBe("region_pekyon");
    const lp = await app.inject({ method: "GET", url: "/api/map-stats?mode=lp", headers: { cookie: bhabin } });
    expect(lp.statusCode).toBe(403);
  });

  it("counts LP per kelurahan by jenis kejahatan", async () => {
    const admin = await loginCookie("admin", "Admin#12345");
    const regionId = "region_margajaya";
    const before = (
      await app.inject({ method: "GET", url: "/api/map-stats?mode=lp", headers: { cookie: admin } })
    ).json() as MapStats;
    const created = await app.inject({
      method: "POST",
      url: "/api/police-reports",
      headers: { cookie: admin },
      payload: {
        model: "B",
        reportNo: "LP/B/999/XI/2026/PETA",
        regionId,
        jenisKejahatan: "Uji Peta",
        pelapor: { nama: "Warga Uji Peta" },
        peristiwa: { apaYangTerjadi: "UJI PETA" },
        penandatangan: { kota: "Tangerang", tanggal: "2026-11-20", penerimaNama: "Petugas Uji" }
      }
    });
    expect(created.statusCode, created.body).toBe(201);
    const after = (
      await app.inject({ method: "GET", url: "/api/map-stats?mode=lp", headers: { cookie: admin } })
    ).json() as MapStats;
    expect(after.total).toBe(before.total + 1);
    expect(after.types.find((type) => type.key === "uji peta")?.count).toBe(1);
    expect(after.regions.find((region) => region.regionId === regionId)?.total).toBeGreaterThanOrEqual(1);
  });
});

describe("Data wilayah dari Google Sheets", () => {
  const SHEET_URL = "https://docs.google.com/spreadsheets/d/FIKTIF0000000000000000000/edit#gid=1";
  const xlsxResponse = (buffer: Buffer) =>
    new Response(new Uint8Array(buffer), {
      status: 200,
      headers: { "content-type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }
    });

  it("lets only admin configure the source and run a sync", async () => {
    const piket = await loginCookie("piket", "Demo#12345");
    const admin = await loginCookie("admin", "Admin#12345");
    const payload = { url: SHEET_URL, sheet: "TELUKNAGA", autoSync: true };
    expect(
      (await app.inject({ method: "PUT", url: "/api/wilayah/source", headers: { cookie: piket }, payload })).statusCode
    ).toBe(403);
    expect(
      (await app.inject({ method: "POST", url: "/api/wilayah/sync", headers: { cookie: piket } })).statusCode
    ).toBe(403);
    const bad = await app.inject({
      method: "PUT",
      url: "/api/wilayah/source",
      headers: { cookie: admin },
      payload: { ...payload, url: "https://example.com/data.xlsx" }
    });
    expect(bad.statusCode).toBe(400);
    const saved = await app.inject({ method: "PUT", url: "/api/wilayah/source", headers: { cookie: admin }, payload });
    expect(saved.statusCode).toBe(200);
  });

  it("downloads the sheet in memory, stores desa data and encrypts contacts", async () => {
    const admin = await loginCookie("admin", "Admin#12345");
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(xlsxResponse(await buildWilayahWorkbook()));
    try {
      const sync = await app.inject({ method: "POST", url: "/api/wilayah/sync", headers: { cookie: admin } });
      expect(sync.statusCode).toBe(200);
      expect(sync.json().state).toMatchObject({ status: "ok", summary: { desa: 3, toga: 3, sekolah: 3, ibadah: 3 } });
      expect(String(fetchSpy.mock.calls[0]?.[0])).toBe(
        "https://docs.google.com/spreadsheets/d/FIKTIF0000000000000000000/export?format=xlsx"
      );
    } finally {
      fetchSpy.mockRestore();
    }

    const raw = app.sqlite.prepare("SELECT contacts_enc FROM wilayah_desa").all() as Array<{ contacts_enc: string }>;
    expect(raw.every((row) => !row.contacts_enc.includes("0812") && !row.contacts_enc.includes("FIKTIF"))).toBe(true);

    const urc = await loginCookie("urc", "Demo#12345");
    const list = await app.inject({ method: "GET", url: "/api/wilayah", headers: { cookie: urc } });
    expect(list.statusCode).toBe(200);
    const body = list.json() as {
      items: Array<{ id: string; name: string; total: number; counts: { toga: number } }>;
      source: { configured: boolean; url?: string };
    };
    expect(body.source.configured).toBe(true);
    expect(body.source.url).toBeUndefined();
    const barat = body.items.find((item) => item.name === "Kp. Contoh Barat");
    expect(barat).toMatchObject({ total: 3100, counts: { toga: 2 } });

    const detail = await app.inject({ method: "GET", url: `/api/wilayah/${barat?.id}`, headers: { cookie: urc } });
    expect(detail.json().item.contacts.toga[0]).toEqual({
      nama: "UST. FIKTIF SATU",
      hp: "081200000001",
      alamat: "KP. CONTOH BARAT"
    });
  });

  it("keeps existing data when a download fails and removes desa dropped from the sheet", async () => {
    const admin = await loginCookie("admin", "Admin#12345");
    const failing = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(new Response("<html>login</html>", { status: 200, headers: { "content-type": "text/html" } }));
    try {
      const sync = await app.inject({ method: "POST", url: "/api/wilayah/sync", headers: { cookie: admin } });
      expect(sync.json().state).toMatchObject({ status: "error" });
      expect(sync.json().state.lastError).toContain("bukan file xlsx");
    } finally {
      failing.mockRestore();
    }
    const count = () => (app.sqlite.prepare("SELECT COUNT(*) AS n FROM wilayah_desa").get() as { n: number }).n;
    expect(count()).toBe(3);

    const smaller = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(xlsxResponse(await buildWilayahWorkbook({ withDummyJaya: false })));
    try {
      const sync = await app.inject({ method: "POST", url: "/api/wilayah/sync", headers: { cookie: admin } });
      expect(sync.json().state.status).toBe("ok");
    } finally {
      smaller.mockRestore();
    }
    expect(count()).toBe(2);
  });

  it("generates the wilkum PDF report for all kecamatan or one kecamatan", async () => {
    const urc = await loginCookie("urc", "Demo#12345");
    const all = await app.inject({ method: "GET", url: "/api/wilayah/report.pdf?isi=lengkap", headers: { cookie: urc } });
    expect(all.statusCode).toBe(200);
    expect(all.headers["content-type"]).toContain("application/pdf");
    expect(all.headers["content-disposition"]).toContain("data-wilkum-semua-kecamatan-lengkap");
    expect(all.rawPayload.subarray(0, 5).toString()).toBe("%PDF-");

    const one = await app.inject({
      method: "GET",
      url: "/api/wilayah/report.pdf?kecamatan=teluknaga&isi=ringkas",
      headers: { cookie: urc }
    });
    expect(one.statusCode).toBe(200);
    expect(one.headers["content-disposition"]).toContain("data-wilkum-teluknaga-ringkas");
    expect(one.rawPayload.length).toBeLessThan(all.rawPayload.length);

    const missing = await app.inject({
      method: "GET",
      url: "/api/wilayah/report.pdf?kecamatan=Antah%20Berantah",
      headers: { cookie: urc }
    });
    expect(missing.statusCode).toBe(404);
  });

  it("runs the daily auto sync once per day after 02:00 local time", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(xlsxResponse(await buildWilayahWorkbook()));
    try {
      app.sqlite
        .prepare("UPDATE settings SET value = json_set(value, '$.lastSyncAt', ?) WHERE key = 'wilayah_sync_state'")
        .run("2026-01-01T10:00:00.000Z");
      // 01.00 WIB: belum waktunya.
      expect(runWilayahAutoSync(app, new Date("2026-01-02T18:00:00.000Z"))).toBe(false);
      // 03.00 WIB hari berikutnya: jalan.
      expect(runWilayahAutoSync(app, new Date("2026-01-02T20:00:00.000Z"))).toBe(true);
      await vi.waitFor(() => {
        const state = app.sqlite.prepare("SELECT value FROM settings WHERE key = 'wilayah_sync_state'").get() as {
          value: string;
        };
        expect(JSON.parse(state.value).status).toBe("ok");
      });
      expect(fetchSpy).toHaveBeenCalledTimes(1);
    } finally {
      fetchSpy.mockRestore();
    }
  });
});

describe("Laporan Kegiatan", () => {
  const upload = async (cookie: string, data: Buffer, contentType = "image/jpeg") => {
    const boundary = `----sigap${randomUUID()}`;
    return app.inject({
      method: "POST",
      url: "/api/activity-photos",
      headers: { cookie, "content-type": `multipart/form-data; boundary=${boundary}` },
      payload: multipartBody(boundary, {}, [{ name: "file", filename: "foto.jpg", contentType, data }])
    });
  };
  const photoWithGps = () =>
    sharp({ create: { width: 900, height: 600, channels: 3, background: { r: 30, g: 90, b: 160 } } })
      .withExif({ IFD0: { Make: "KameraUji", Model: "HP Uji" } })
      .jpeg()
      .toBuffer();

  it("lets admin choose which roles can open the menu", async () => {
    const admin = await loginCookie("admin", "Admin#12345");
    const urc = await loginCookie("urc", "Demo#12345");
    expect((await app.inject({ method: "GET", url: "/api/activities", headers: { cookie: urc } })).statusCode).toBe(200);
    const saved = await app.inject({
      method: "PATCH",
      url: "/api/settings",
      headers: { cookie: admin },
      payload: { activity_report_roles: ["piket", "pawas", "kapolsek", "bhabin"] }
    });
    expect(saved.statusCode).toBe(200);
    expect((await app.inject({ method: "GET", url: "/api/activities", headers: { cookie: urc } })).statusCode).toBe(403);
    const me = await app.inject({ method: "GET", url: "/api/me", headers: { cookie: urc } });
    expect(me.json().hiddenMenus).toContain("kegiatan");
    expect((await app.inject({ method: "GET", url: "/api/activities", headers: { cookie: admin } })).statusCode).toBe(200);
    await app.inject({
      method: "PATCH",
      url: "/api/settings",
      headers: { cookie: admin },
      payload: { activity_report_roles: ["admin", "kapolsek", "pawas", "piket", "urc", "bhabin"] }
    });
  });

  it("creates a report with photos, strips photo metadata and exports PDFs", async () => {
    const piket = await loginCookie("piket", "Demo#12345");
    const piket2 = await loginCookie("piket2", "Demo#12345");
    const admin = await loginCookie("admin", "Admin#12345");

    expect((await upload(piket, Buffer.from("bukan gambar"), "image/jpeg")).statusCode).toBe(400);
    expect((await upload(piket, Buffer.from("teks"), "text/plain")).statusCode).toBe(400);
    const first = await upload(piket, await photoWithGps());
    expect(first.statusCode).toBe(201);
    const second = await upload(piket, await photoWithGps());
    const photoIds = [first.json().photo.id as string, second.json().photo.id as string];

    const stored = await app.inject({ method: "GET", url: `/api/activity-photos/${photoIds[0]}/full`, headers: { cookie: piket } });
    expect(stored.statusCode).toBe(200);
    expect(stored.headers["content-type"]).toBe("image/jpeg");
    expect((await sharp(stored.rawPayload).metadata()).exif).toBeUndefined();

    // Foto milik piket tidak boleh dipakai akun lain.
    const stolen = await app.inject({
      method: "POST",
      url: "/api/activities",
      headers: { cookie: piket2 },
      payload: { kegiatan: "Coba curi foto", lokasi: "Uji", tanggal: "2026-12-01", photoIds }
    });
    expect(stolen.statusCode).toBe(403);

    const created = await app.inject({
      method: "POST",
      url: "/api/activities",
      headers: { cookie: piket },
      payload: {
        kegiatan: "Patroli dialogis uji",
        lokasi: "Pos kamling uji",
        tanggal: "2026-12-01",
        detail: "Uraian kegiatan uji.",
        photoIds
      }
    });
    expect(created.statusCode).toBe(201);
    const item = created.json().item as { id: string; photos: Array<{ id: string }>; canEdit: boolean };
    expect(item.photos.map((photo) => photo.id)).toEqual(photoIds);
    expect(item.canEdit).toBe(true);

    const list = await app.inject({ method: "GET", url: "/api/activities?from=2026-12-01&to=2026-12-07", headers: { cookie: piket2 } });
    const listed = (list.json().items as Array<{ id: string; canEdit: boolean }>).find((row) => row.id === item.id);
    expect(listed?.canEdit).toBe(false);

    const forbiddenEdit = await app.inject({
      method: "PUT",
      url: `/api/activities/${item.id}`,
      headers: { cookie: piket2 },
      payload: { kegiatan: "Diubah orang lain", lokasi: "x", tanggal: "2026-12-01" }
    });
    expect(forbiddenEdit.statusCode).toBe(403);

    // Hapus satu foto lewat ubah laporan: file foto ikut terhapus.
    const edited = await app.inject({
      method: "PUT",
      url: `/api/activities/${item.id}`,
      headers: { cookie: piket },
      payload: { kegiatan: "Patroli dialogis uji (revisi)", lokasi: "Pos kamling uji", tanggal: "2026-12-02", photoIds: [photoIds[1]] }
    });
    expect(edited.statusCode).toBe(200);
    expect(edited.json().item.photos).toHaveLength(1);
    expect(
      (await app.inject({ method: "GET", url: `/api/activity-photos/${photoIds[0]}/thumb`, headers: { cookie: piket } })).statusCode
    ).toBe(404);

    const pdf = await app.inject({ method: "GET", url: `/api/activities/${item.id}/pdf`, headers: { cookie: piket2 } });
    expect(pdf.statusCode).toBe(200);
    expect(pdf.rawPayload.subarray(0, 5).toString()).toBe("%PDF-");
    expect(pdf.headers["content-disposition"]).toContain("laporan-kegiatan-2026-12-02");

    const recap = await app.inject({
      method: "GET",
      url: "/api/activities/report.pdf?from=2026-11-30&to=2026-12-06&periode=mingguan",
      headers: { cookie: piket }
    });
    expect(recap.statusCode).toBe(200);
    expect(recap.rawPayload.subarray(0, 5).toString()).toBe("%PDF-");
    const badRange = await app.inject({
      method: "GET",
      url: "/api/activities/report.pdf?from=2026-12-06&to=2026-11-30",
      headers: { cookie: piket }
    });
    expect(badRange.statusCode).toBe(400);

    const removed = await app.inject({ method: "DELETE", url: `/api/activities/${item.id}`, headers: { cookie: admin } });
    expect(removed.statusCode).toBe(200);
    const left = app.sqlite.prepare("SELECT COUNT(*) AS n FROM activity_photos WHERE id IN (?, ?)").get(...photoIds) as { n: number };
    expect(left.n).toBe(0);
  });

  it("turns demo data on and off for admin only", async () => {
    const piket = await loginCookie("piket", "Demo#12345");
    const admin = await loginCookie("admin", "Admin#12345");
    expect(
      (await app.inject({ method: "POST", url: "/api/activities/demo", headers: { cookie: piket }, payload: { enabled: true } })).statusCode
    ).toBe(403);
    const on = await app.inject({ method: "POST", url: "/api/activities/demo", headers: { cookie: admin }, payload: { enabled: true } });
    expect(on.statusCode).toBe(200);
    expect(on.json().demoCount).toBe(12);
    const list = await app.inject({ method: "GET", url: "/api/activities?limit=100", headers: { cookie: piket } });
    expect(list.json().demoCount).toBe(12);
    expect((list.json().items as Array<{ isDemo: boolean; photos: unknown[] }>).filter((row) => row.isDemo)[0]?.photos.length).toBeGreaterThan(0);
    const off = await app.inject({ method: "POST", url: "/api/activities/demo", headers: { cookie: admin }, payload: { enabled: false } });
    expect(off.json().demoCount).toBe(0);
    expect((app.sqlite.prepare("SELECT COUNT(*) AS n FROM activity_reports WHERE is_demo = 1").get() as { n: number }).n).toBe(0);
  }, 60_000);

  it("sweeps photos that were uploaded but never saved", async () => {
    const piket = await loginCookie("piket", "Demo#12345");
    const staged = await upload(piket, await photoWithGps());
    const id = staged.json().photo.id as string;
    app.sqlite.prepare("UPDATE activity_photos SET created_at = ? WHERE id = ?").run("2020-01-01T00:00:00.000Z", id);
    expect(sweepStagedActivityPhotos(app)).toBeGreaterThanOrEqual(1);
    expect(app.sqlite.prepare("SELECT id FROM activity_photos WHERE id = ?").get(id)).toBeUndefined();
  });
});

describe("Mode aduan langsung & balasan operator", () => {
  const settingsPatch = async (payload: Record<string, unknown>) => {
    const admin = await loginCookie("admin", "Admin#12345");
    const response = await app.inject({ method: "PATCH", url: "/api/settings", headers: { cookie: admin }, payload });
    expect(response.statusCode).toBe(200);
  };
  const send = (sender: string, text: string, extra: { mediaIds?: string[]; location?: { lat: number; lng: number } } = {}) =>
    app.inject({
      method: "POST",
      url: "/internal/wa/inbound",
      headers: internalHeaders(),
      payload: inbound(sender, extra.location ? "location" : "text", { text, ...extra })
    });
  const ticketsOf = (sender: string) =>
    app.sqlite
      .prepare(
        `SELECT t.id, t.ticket_no, t.status, t.priority FROM tickets t JOIN reporters r ON r.id = t.reporter_id
         WHERE r.wa_jid = ? ORDER BY t.created_at`
      )
      .all(sender) as Array<{ id: string; ticket_no: string; status: string; priority: string }>;
  const outboxTo = (jid: string) =>
    (app.sqlite.prepare("SELECT payload_json FROM outbound_messages WHERE target_jid = ? ORDER BY created_at, rowid").all(jid) as Array<{
      payload_json: string;
    }>).map((row) => (JSON.parse(row.payload_json) as { text?: string }).text ?? "");

  afterAll(async () => {
    await settingsPatch({ operator_mode: false, emergency_auto_forward: true, operator_auto_ack: true });
  });

  it("turns every message into an aduan thread and lets operators reply from the dashboard", async () => {
    await settingsPatch({ operator_mode: true, operator_auto_ack: true });
    const sender = "6281399990001@s.whatsapp.net";
    expect((await send(sender, "Ada parkir liar menutup jalan di depan pasar")).statusCode).toBe(200);
    expect((await send(sender, "Sudah sejak pagi pak")).statusCode).toBe(200);
    const list = ticketsOf(sender);
    expect(list).toHaveLength(1);
    const ticket = list[0]!;
    expect(ticket.status).toBe("baru");

    const outbox = outboxTo(sender);
    expect(outbox).toHaveLength(1);
    expect(outbox[0]).toContain(ticket.ticket_no);
    expect(outbox[0]).not.toContain("Balas STATUS");

    const piket = await loginCookie("piket", "Demo#12345");
    const unread = await app.inject({ method: "GET", url: "/api/ticket-messages/unread", headers: { cookie: piket } });
    expect(unread.json().counts[ticket.id]).toBe(2);

    const thread = await app.inject({ method: "GET", url: `/api/tickets/${ticket.id}/messages`, headers: { cookie: piket } });
    expect(thread.statusCode).toBe(200);
    const body = thread.json() as { items: Array<{ direction: string; kind: string; body: string }>; canReply: boolean; operatorMode: boolean };
    expect(body.canReply).toBe(true);
    expect(body.operatorMode).toBe(true);
    expect(body.items.map((item) => `${item.direction}:${item.kind}`)).toEqual(["in:text", "out:auto", "in:text"]);

    const urc = await loginCookie("urc", "Demo#12345");
    const denied = await app.inject({
      method: "POST",
      url: `/api/tickets/${ticket.id}/messages`,
      headers: { cookie: urc },
      payload: { body: "Coba balas" }
    });
    expect(denied.statusCode).toBe(403);

    const sent = await app.inject({
      method: "POST",
      url: `/api/tickets/${ticket.id}/messages`,
      headers: { cookie: piket },
      payload: { body: "Petugas sedang menuju lokasi.", templateId: "otw" }
    });
    expect(sent.statusCode).toBe(201);
    expect(outboxTo(sender).at(-1)).toBe("Petugas sedang menuju lokasi.");
    const after = await app.inject({ method: "GET", url: "/api/ticket-messages/unread", headers: { cookie: piket } });
    expect(after.json().counts[ticket.id]).toBeUndefined();

    // Balasan pelapor berikutnya menyambung ke aduan yang sama, tanpa balasan otomatis.
    await send(sender, "Terima kasih pak");
    expect(ticketsOf(sender)).toHaveLength(1);
    expect(outboxTo(sender)).toHaveLength(2);

    // Aduan ditutup → pesan berikutnya membuat aduan baru.
    app.sqlite.prepare("UPDATE tickets SET status = 'selesai' WHERE id = ?").run(ticket.id);
    await send(sender, "Ada aduan lain, lampu jalan mati");
    expect(ticketsOf(sender)).toHaveLength(2);
  });

  it("respects the emergency auto-forward toggle", async () => {
    await settingsPatch({ operator_mode: true, emergency_auto_forward: false });
    const offSender = "6281399990002@s.whatsapp.net";
    await send(offSender, "Tolong ada begal di jalan raya, korban luka");
    const off = ticketsOf(offSender)[0]!;
    expect(off.priority).toBe("P1");
    expect(off.status).toBe("baru");

    await settingsPatch({ emergency_auto_forward: true });
    const onSender = "6281399990003@s.whatsapp.net";
    await send(onSender, "Tolong ada begal di jalan raya, korban luka");
    const on = ticketsOf(onSender)[0]!;
    expect(on.priority).toBe("P1");
    expect(on.status).toBe("diterima");
  });

  it("lets admin/pawas manage reply templates", async () => {
    const piket = await loginCookie("piket", "Demo#12345");
    const pawas = await loginCookie("pawas", "Demo#12345");
    const defaults = await app.inject({ method: "GET", url: "/api/reply-templates", headers: { cookie: piket } });
    expect(defaults.json().items.length).toBeGreaterThanOrEqual(5);
    const items = [{ id: "uji", title: "Template uji", body: "Halo {nama}, aduan {tiket} kami terima." }];
    expect(
      (await app.inject({ method: "PUT", url: "/api/reply-templates", headers: { cookie: piket }, payload: { items } })).statusCode
    ).toBe(403);
    const saved = await app.inject({ method: "PUT", url: "/api/reply-templates", headers: { cookie: pawas }, payload: { items } });
    expect(saved.statusCode).toBe(200);
    expect(saved.json().items).toEqual(items);
    const duplicate = await app.inject({
      method: "PUT",
      url: "/api/reply-templates",
      headers: { cookie: pawas },
      payload: { items: [...items, items[0]] }
    });
    expect(duplicate.statusCode).toBe(400);
  });
});

describe("Jenis user dinamis", () => {
  it("adds a user type with its own base role and menu visibility, and guards deletion", async () => {
    const admin = await loginCookie("admin", "Admin#12345");
    const piket = await loginCookie("piket", "Demo#12345");
    expect(
      (await app.inject({ method: "POST", url: "/api/user-types", headers: { cookie: piket }, payload: { name: "X", baseRole: "piket" } }))
        .statusCode
    ).toBe(403);

    const created = await app.inject({
      method: "POST",
      url: "/api/user-types",
      headers: { cookie: admin },
      payload: { name: "Kanit Reskrim", baseRole: "pawas" }
    });
    expect(created.statusCode).toBe(201);
    const type = created.json().item as { id: string; baseRole: string; isSystem: boolean };
    expect(type).toMatchObject({ id: "kanit-reskrim", baseRole: "pawas", isSystem: false });
    const duplicate = await app.inject({
      method: "POST",
      url: "/api/user-types",
      headers: { cookie: admin },
      payload: { name: "kanit reskrim", baseRole: "piket" }
    });
    expect(duplicate.statusCode).toBe(400);

    const officer = await app.inject({
      method: "POST",
      url: "/api/officers",
      headers: { cookie: admin },
      payload: { username: "kanit1", name: "Iptu Kanit Uji", userTypeId: type.id, password: "Kanit#123456" }
    });
    expect(officer.statusCode).toBe(200);
    const officerId = officer.json().id as string;
    const row = app.sqlite.prepare("SELECT role, user_type_id FROM officers WHERE id = ?").get(officerId) as { role: string; user_type_id: string };
    expect(row).toEqual({ role: "pawas", user_type_id: "kanit-reskrim" });

    // Menu disembunyikan khusus jenis ini, tidak memengaruhi Pawas bawaan.
    const hide = await app.inject({
      method: "PATCH",
      url: "/api/settings",
      headers: { cookie: admin },
      payload: { menu_hidden: { "kanit-reskrim": ["map", "analytics"] } }
    });
    expect(hide.statusCode).toBe(200);
    app.sqlite.prepare("UPDATE officers SET must_change_password = 0 WHERE id = ?").run(officerId);
    const login = await app.inject({ method: "POST", url: "/api/auth/login", payload: { username: "kanit1", password: "Kanit#123456" } });
    expect(login.statusCode).toBe(200);
    expect(login.json().user).toMatchObject({ role: "pawas", userTypeId: "kanit-reskrim", userTypeName: "Kanit Reskrim" });
    expect(login.json().hiddenMenus).toEqual(expect.arrayContaining(["map", "analytics"]));
    const pawasLogin = await app.inject({ method: "POST", url: "/api/auth/login", payload: { username: "pawas", password: "Demo#12345" } });
    expect(pawasLogin.json().hiddenMenus).not.toContain("map");

    const allHidden = await app.inject({
      method: "PATCH",
      url: "/api/settings",
      headers: { cookie: admin },
      payload: {
        menu_hidden: {
          "kanit-reskrim": ["live", "reports", "lp", "kegiatan", "map", "wilayah", "analytics", "data", "handover", "system", "guide"]
        }
      }
    });
    expect(allHidden.statusCode).toBe(400);

    // Ganti hak akses dasar → role petugas ikut berubah.
    const changed = await app.inject({
      method: "PATCH",
      url: `/api/user-types/${type.id}`,
      headers: { cookie: admin },
      payload: { baseRole: "piket" }
    });
    expect(changed.statusCode).toBe(200);
    expect((app.sqlite.prepare("SELECT role FROM officers WHERE id = ?").get(officerId) as { role: string }).role).toBe("piket");

    const blocked = await app.inject({ method: "DELETE", url: `/api/user-types/${type.id}`, headers: { cookie: admin } });
    expect(blocked.statusCode).toBe(400);
    expect(
      (await app.inject({ method: "DELETE", url: "/api/user-types/admin", headers: { cookie: admin } })).statusCode
    ).toBe(400);

    await app.inject({ method: "PATCH", url: `/api/officers/${officerId}`, headers: { cookie: admin }, payload: { userTypeId: "piket" } });
    const removed = await app.inject({ method: "DELETE", url: `/api/user-types/${type.id}`, headers: { cookie: admin } });
    expect(removed.statusCode).toBe(200);
    const settings = await app.inject({ method: "GET", url: "/api/settings", headers: { cookie: admin } });
    expect(settings.json().settings.menuHidden["kanit-reskrim"]).toBeUndefined();
    await app.inject({ method: "PATCH", url: "/api/settings", headers: { cookie: admin }, payload: { menu_hidden: {} } });
  });
});

describe("Laporan Kegiatan — jam mulai/selesai", () => {
  it("stores the activity time range and validates the format", async () => {
    const piket = await loginCookie("piket", "Demo#12345");
    const bad = await app.inject({
      method: "POST",
      url: "/api/activities",
      headers: { cookie: piket },
      payload: { kegiatan: "Patroli jam uji", lokasi: "Lokasi uji", tanggal: "2026-12-03", jamMulai: "25:00", jamSelesai: "02:00" }
    });
    expect(bad.statusCode).toBe(400);
    const created = await app.inject({
      method: "POST",
      url: "/api/activities",
      headers: { cookie: piket },
      payload: { kegiatan: "Patroli jam uji", lokasi: "Lokasi uji", tanggal: "2026-12-03", jamMulai: "22:00", jamSelesai: "02:00" }
    });
    expect(created.statusCode).toBe(201);
    const item = created.json().item as { id: string; jamMulai: string; jamSelesai: string };
    expect(item).toMatchObject({ jamMulai: "22:00", jamSelesai: "02:00" });
    const edited = await app.inject({
      method: "PUT",
      url: `/api/activities/${item.id}`,
      headers: { cookie: piket },
      payload: { kegiatan: "Patroli jam uji", lokasi: "Lokasi uji", tanggal: "2026-12-03", jamMulai: "08:00", jamSelesai: "10:30" }
    });
    expect(edited.json().item).toMatchObject({ jamMulai: "08:00", jamSelesai: "10:30" });
    const pdf = await app.inject({ method: "GET", url: `/api/activities/${item.id}/pdf`, headers: { cookie: piket } });
    expect(pdf.statusCode).toBe(200);
    await app.inject({ method: "DELETE", url: `/api/activities/${item.id}`, headers: { cookie: piket } });
  });
});

describe("Laporan Kegiatan — lokasi & peta", () => {
  const tilePng = () => sharp({ create: { width: 256, height: 256, channels: 3, background: { r: 200, g: 220, b: 200 } } }).png().toBuffer();

  it("stores coordinates, address and maps link, renders the street map and exports it", async () => {
    const piket = await loginCookie("piket", "Demo#12345");
    const half = await app.inject({
      method: "POST",
      url: "/api/activities",
      headers: { cookie: piket },
      payload: { kegiatan: "Patroli lokasi uji", lokasi: "Lokasi uji", tanggal: "2026-12-07", lat: -6.0684 }
    });
    expect(half.statusCode).toBe(400);

    const created = await app.inject({
      method: "POST",
      url: "/api/activities",
      headers: { cookie: piket },
      payload: {
        kegiatan: "Patroli lokasi uji",
        lokasi: "Lokasi uji",
        tanggal: "2026-12-07",
        jamMulai: "06:05",
        jamSelesai: "07:45",
        lat: -6.06841,
        lng: 106.646752,
        namaDaerah: "Jl. Uji, Kec. Teluknaga",
        linkMaps: "https://maps.app.goo.gl/contohLinkUji"
      }
    });
    expect(created.statusCode).toBe(201);
    const item = created.json().item as { id: string; mapUrl: string | null; lat: number; namaDaerah: string };
    expect(item).toMatchObject({ lat: -6.06841, namaDaerah: "Jl. Uji, Kec. Teluknaga" });
    expect(item.mapUrl).toContain(`/api/activities/${item.id}/map.png`);

    const tile = await tilePng();
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response(new Uint8Array(tile), { status: 200 }));
    try {
      const map = await app.inject({ method: "GET", url: `/api/activities/${item.id}/map.png`, headers: { cookie: piket } });
      expect(map.statusCode).toBe(200);
      expect(map.headers["content-type"]).toBe("image/png");
      const meta = await sharp(map.rawPayload).metadata();
      expect(meta.width).toBe(800);
      const pdf = await app.inject({ method: "GET", url: `/api/activities/${item.id}/pdf`, headers: { cookie: piket } });
      expect(pdf.statusCode).toBe(200);
      expect(pdf.rawPayload.subarray(0, 5).toString()).toBe("%PDF-");
      expect(fetchSpy.mock.calls.some((call) => String(call[0]).includes("tile.openstreetmap.org"))).toBe(true);
    } finally {
      fetchSpy.mockRestore();
    }

    // Peta gagal dimuat (offline) → PDF tetap jadi.
    const offline = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("offline"));
    try {
      app.sqlite.prepare("UPDATE activity_reports SET lat = -7.1, lng = 110.1 WHERE id = ?").run(item.id);
      const pdf = await app.inject({ method: "GET", url: `/api/activities/${item.id}/pdf`, headers: { cookie: piket } });
      expect(pdf.statusCode).toBe(200);
    } finally {
      offline.mockRestore();
    }
    await app.inject({ method: "DELETE", url: `/api/activities/${item.id}`, headers: { cookie: piket } });
  });

  it("reads coordinates from Google Maps links, following short-link redirects only within Google", async () => {
    const piket = await loginCookie("piket", "Demo#12345");
    const direct = await app.inject({
      method: "POST",
      url: "/api/activities/maps-link",
      headers: { cookie: piket },
      payload: { url: "https://www.google.com/maps/place/Uji/@-6.068410,106.646752,17z" }
    });
    expect(direct.json()).toEqual({ lat: -6.06841, lng: 106.646752 });

    const redirect = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(null, { status: 302, headers: { location: "https://www.google.com/maps/search/-6.068410,+106.646752?entry=tts" } })
    );
    try {
      const short = await app.inject({
        method: "POST",
        url: "/api/activities/maps-link",
        headers: { cookie: piket },
        payload: { url: "https://maps.app.goo.gl/contohLinkUji" }
      });
      expect(short.statusCode).toBe(200);
      expect(short.json()).toEqual({ lat: -6.06841, lng: 106.646752 });
    } finally {
      redirect.mockRestore();
    }

    const foreign = await app.inject({
      method: "POST",
      url: "/api/activities/maps-link",
      headers: { cookie: piket },
      payload: { url: "http://127.0.0.1:4000/internal" }
    });
    expect(foreign.statusCode).toBe(400);
  });
});

describe("Laporan Kegiatan — personel pelaksana", () => {
  it("stores free-text personnel lines (not linked to accounts)", async () => {
    const piket = await loginCookie("piket", "Demo#12345");
    const base = { kegiatan: "Sambang personel uji", lokasi: "Lokasi uji", tanggal: "2026-12-07", jamMulai: "06:05", jamSelesai: "07:45" };
    const created = await app.inject({
      method: "POST",
      url: "/api/activities",
      headers: { cookie: piket },
      payload: { ...base, personel: ["KAPOLSEK UJI. AKP NAMA FIKTIF", "  ", "IPTU FIKTIF ( KANIT BINMAS )"] }
    });
    expect(created.statusCode).toBe(201);
    const item = created.json().item as { id: string; personel: string[] };
    expect(item.personel).toEqual(["KAPOLSEK UJI. AKP NAMA FIKTIF", "IPTU FIKTIF ( KANIT BINMAS )"]);
    const tooMany = await app.inject({
      method: "PUT",
      url: `/api/activities/${item.id}`,
      headers: { cookie: piket },
      payload: { ...base, personel: Array.from({ length: 41 }, (_, index) => `Personel ${index}`) }
    });
    expect(tooMany.statusCode).toBe(400);
    const pdf = await app.inject({ method: "GET", url: `/api/activities/${item.id}/pdf`, headers: { cookie: piket } });
    expect(pdf.statusCode).toBe(200);
    await app.inject({ method: "DELETE", url: `/api/activities/${item.id}`, headers: { cookie: piket } });
  });
});

describe("Persetujuan penghapusan data", () => {
  const base = { kegiatan: "Kegiatan uji hapus", lokasi: "Lokasi uji", tanggal: "2026-12-08", jamMulai: "08:00", jamSelesai: "09:00" };
  const create = async (cookie: string, kegiatan: string) => {
    const created = await app.inject({ method: "POST", url: "/api/activities", headers: { cookie }, payload: { ...base, kegiatan } });
    expect(created.statusCode).toBe(201);
    return created.json().item.id as string;
  };
  const exists = (id: string) => Boolean(app.sqlite.prepare("SELECT 1 FROM activity_reports WHERE id = ?").get(id));

  it("turns non-admin deletes into pending requests that admin (or Kapolsek when enabled) decides", async () => {
    const admin = await loginCookie("admin", "Admin#12345");
    const piket = await loginCookie("piket", "Demo#12345");
    const kapolsek = await loginCookie("kapolsek", "Demo#12345");

    const id = await create(piket, "Uji hapus disetujui");
    const asked = await app.inject({
      method: "DELETE",
      url: `/api/activities/${id}`,
      headers: { cookie: piket },
      payload: { reason: "Laporan ganda" }
    });
    expect(asked.statusCode).toBe(202);
    expect(asked.json()).toMatchObject({ pending: true });
    expect(exists(id)).toBe(true);
    // Mengajukan dua kali tidak membuat permintaan ganda.
    const again = await app.inject({ method: "DELETE", url: `/api/activities/${id}`, headers: { cookie: piket } });
    expect(again.json().requestId).toBe(asked.json().requestId);

    const detail = await app.inject({ method: "GET", url: `/api/activities/${id}`, headers: { cookie: piket } });
    expect(detail.json().item.deletionPending).toMatchObject({ reason: "Laporan ganda" });

    const mine = await app.inject({ method: "GET", url: "/api/deletion-requests", headers: { cookie: piket } });
    const requestId = asked.json().requestId as string;
    expect(mine.json().canApprove).toBe(false);
    expect(mine.json().items.map((item: { id: string }) => item.id)).toContain(requestId);
    const piketApprove = await app.inject({ method: "POST", url: `/api/deletion-requests/${requestId}/approve`, headers: { cookie: piket } });
    expect(piketApprove.statusCode).toBe(403);

    // Toggle mati → Kapolsek belum berwenang.
    const kapolsekDenied = await app.inject({ method: "POST", url: `/api/deletion-requests/${requestId}/approve`, headers: { cookie: kapolsek } });
    expect(kapolsekDenied.statusCode).toBe(403);
    const toggle = await app.inject({ method: "PATCH", url: "/api/settings", headers: { cookie: admin }, payload: { deletion_kapolsek_approve: true } });
    expect(toggle.statusCode).toBe(200);
    expect(toggle.json().settings.deletionKapolsekApprove).toBe(true);
    const list = await app.inject({ method: "GET", url: "/api/deletion-requests", headers: { cookie: kapolsek } });
    expect(list.json().canApprove).toBe(true);
    expect(list.json().items.some((item: { id: string }) => item.id === requestId)).toBe(true);
    const approved = await app.inject({
      method: "POST",
      url: `/api/deletion-requests/${requestId}/approve`,
      headers: { cookie: kapolsek },
      payload: { note: "OK" }
    });
    expect(approved.statusCode).toBe(200);
    expect(approved.json()).toMatchObject({ status: "approved", item: { status: "approved", deciderName: expect.any(String) } });
    expect(exists(id)).toBe(false);
    const twice = await app.inject({ method: "POST", url: `/api/deletion-requests/${requestId}/approve`, headers: { cookie: admin } });
    expect(twice.statusCode).toBe(409);

    await app.inject({ method: "PATCH", url: "/api/settings", headers: { cookie: admin }, payload: { deletion_kapolsek_approve: false } });
  });

  it("supports reject, cancel, failed approvals and direct admin deletes with a history", async () => {
    const admin = await loginCookie("admin", "Admin#12345");
    const piket = await loginCookie("piket", "Demo#12345");

    const kept = await create(piket, "Uji hapus ditolak");
    const rejectReq = (await app.inject({ method: "DELETE", url: `/api/activities/${kept}`, headers: { cookie: piket } })).json().requestId;
    const rejected = await app.inject({
      method: "POST",
      url: `/api/deletion-requests/${rejectReq}/reject`,
      headers: { cookie: admin },
      payload: { note: "Masih diperlukan" }
    });
    expect(rejected.json().item).toMatchObject({ status: "rejected", decisionNote: "Masih diperlukan" });
    expect(exists(kept)).toBe(true);

    const cancelReq = (await app.inject({ method: "DELETE", url: `/api/activities/${kept}`, headers: { cookie: piket } })).json().requestId;
    const cancelled = await app.inject({ method: "POST", url: `/api/deletion-requests/${cancelReq}/cancel`, headers: { cookie: piket } });
    expect(cancelled.json().item.status).toBe("cancelled");

    // Data sudah hilang saat disetujui → gagal, bukan error server.
    const failReq = (await app.inject({ method: "DELETE", url: `/api/activities/${kept}`, headers: { cookie: piket } })).json().requestId;
    app.sqlite.prepare("DELETE FROM activity_reports WHERE id = ?").run(kept);
    const failed = await app.inject({ method: "POST", url: `/api/deletion-requests/${failReq}/approve`, headers: { cookie: admin } });
    expect(failed.statusCode).toBe(200);
    expect(failed.json()).toMatchObject({ ok: false, status: "failed" });

    const direct = await create(admin, "Uji hapus admin langsung");
    const removed = await app.inject({ method: "DELETE", url: `/api/activities/${direct}`, headers: { cookie: admin } });
    expect(removed.statusCode).toBe(200);
    expect(exists(direct)).toBe(false);
    const history = await app.inject({ method: "GET", url: "/api/deletion-requests?status=history", headers: { cookie: admin } });
    const items = history.json().items as Array<{ entityId: string; status: string; entity: string }>;
    expect(items.find((item) => item.entityId === direct)).toMatchObject({ status: "approved", entity: "activity" });
    expect(items.some((item) => item.entityId === kept && item.status === "rejected")).toBe(true);
  });
});

describe("Laporan Kegiatan — jenis kegiatan & divisi/unit", () => {
  it("lets admin manage the lists and stores the choice on reports", async () => {
    const admin = await loginCookie("admin", "Admin#12345");
    const piket = await loginCookie("piket", "Demo#12345");
    const options = await app.inject({ method: "GET", url: "/api/activity-options", headers: { cookie: piket } });
    expect(options.statusCode).toBe(200);
    expect(options.json().jenis.map((row: { name: string }) => row.name)).toContain("Patroli");
    expect(options.json().divisi.map((row: { name: string }) => row.name)).toContain("Unit Samapta");

    const denied = await app.inject({ method: "POST", url: "/api/activity-options", headers: { cookie: piket }, payload: { kind: "jenis", name: "X uji" } });
    expect(denied.statusCode).toBe(403);
    const added = await app.inject({ method: "POST", url: "/api/activity-options", headers: { cookie: admin }, payload: { kind: "jenis", name: "Razia Uji" } });
    expect(added.statusCode).toBe(201);
    const jenisId = added.json().item.id as string;
    const dup = await app.inject({ method: "POST", url: "/api/activity-options", headers: { cookie: admin }, payload: { kind: "jenis", name: "razia uji" } });
    expect(dup.statusCode).toBe(400);

    const payload = { kegiatan: "Razia knalpot uji", lokasi: "Jl. Uji", tanggal: "2026-12-08", jamMulai: "20:00", jamSelesai: "22:00" };
    const wrongKind = await app.inject({
      method: "POST",
      url: "/api/activities",
      headers: { cookie: piket },
      payload: { ...payload, jenisId: "divisi-samapta" }
    });
    expect(wrongKind.statusCode).toBe(400);
    const created = await app.inject({
      method: "POST",
      url: "/api/activities",
      headers: { cookie: piket },
      payload: { ...payload, jenisId, divisiId: "divisi-lantas" }
    });
    expect(created.statusCode).toBe(201);
    const item = created.json().item as { id: string };
    expect(created.json().item).toMatchObject({ jenisName: "Razia Uji", divisiName: "Unit Lantas" });

    const renamed = await app.inject({ method: "PATCH", url: `/api/activity-options/${jenisId}`, headers: { cookie: admin }, payload: { name: "Razia Gabungan Uji" } });
    expect(renamed.statusCode).toBe(200);
    const filtered = await app.inject({ method: "GET", url: `/api/activities?jenisId=${jenisId}`, headers: { cookie: piket } });
    expect(filtered.json().total).toBe(1);
    expect(filtered.json().items[0].jenisName).toBe("Razia Gabungan Uji");

    // Sudah dipakai → hanya dinonaktifkan; laporan lama tetap menampilkan nama.
    const removed = await app.inject({ method: "DELETE", url: `/api/activity-options/${jenisId}`, headers: { cookie: admin } });
    expect(removed.json()).toMatchObject({ ok: true, mode: "deactivated" });
    const after = await app.inject({ method: "GET", url: "/api/activity-options", headers: { cookie: piket } });
    expect(after.json().jenis.some((row: { id: string }) => row.id === jenisId)).toBe(false);
    const old = await app.inject({ method: "GET", url: `/api/activities/${item.id}`, headers: { cookie: piket } });
    expect(old.json().item.jenisName).toBe("Razia Gabungan Uji");
    const keep = await app.inject({ method: "PUT", url: `/api/activities/${item.id}`, headers: { cookie: piket }, payload: { ...payload, jenisId } });
    expect(keep.statusCode).toBe(200);
    const reuse = await app.inject({ method: "POST", url: "/api/activities", headers: { cookie: piket }, payload: { ...payload, jenisId } });
    expect(reuse.statusCode).toBe(400);

    const pdf = await app.inject({ method: "GET", url: `/api/activities/report.pdf?from=2026-12-01&to=2026-12-31&foto=0&divisiId=divisi-lantas`, headers: { cookie: piket } });
    expect(pdf.statusCode).toBe(200);
    expect(pdf.rawPayload.subarray(0, 5).toString()).toBe("%PDF-");

    const unused = await app.inject({ method: "POST", url: "/api/activity-options", headers: { cookie: admin }, payload: { kind: "divisi", name: "Unit Uji Kosong" } });
    const hardDelete = await app.inject({ method: "DELETE", url: `/api/activity-options/${unused.json().item.id}`, headers: { cookie: admin } });
    expect(hardDelete.json().mode).toBe("deleted");
  });
});

describe("Laporan Kegiatan — cakupan wilayah", () => {
  const now = new Date().toISOString();
  const desa = [
    ["cov-a", "Kp. Ujicoba Barat", "desa", "Kecuji"],
    ["cov-b", "Tj. Ujicoba", "desa", "Kecuji"],
    ["cov-c", "Kecuji", "kelurahan", "Kecuji"],
    ["cov-d", "Poligon Ujicoba", "desa", "Kecuji"],
    ["cov-e", "Belum Ujicoba", "desa", "Kecuji"],
    ["cov-f", "Rawakidangan", "desa", "Kecuji"]
  ];
  const tilePng = () => sharp({ create: { width: 256, height: 256, channels: 3, background: { r: 200, g: 220, b: 200 } } }).png().toBuffer();

  beforeAll(() => {
    const insert = app.sqlite.prepare(
      "INSERT INTO wilayah_desa (id, unit_id, key, name, jenis, kecamatan, source_name, synced_at) VALUES (?, 'unit_main', ?, ?, ?, ?, ?, ?)"
    );
    for (const [key, name, jenis, kecamatan] of desa) insert.run(randomUUID(), key, name, jenis, kecamatan, name, now);
    const ring = [
      [106.7, -6.0],
      [106.71, -6.0],
      [106.71, -6.01],
      [106.7, -6.01],
      [106.7, -6.0]
    ];
    app.sqlite
      .prepare(
        "INSERT INTO regions (id, unit_id, name, level, geojson, centroid_lat, centroid_lng, active, is_demo, version, created_at, updated_at) VALUES ('region-cov', 'unit_main', 'Poligon Ujicoba', 'kelurahan', ?, -6.005, 106.705, 1, 0, 1, ?, ?)"
      )
      .run(JSON.stringify({ type: "Polygon", coordinates: [ring] }), now, now);
    app.sqlite.prepare("UPDATE wilayah_desa SET region_id = 'region-cov' WHERE key = 'cov-d'").run();
  });

  afterAll(() => {
    app.sqlite.prepare("DELETE FROM wilayah_desa WHERE key LIKE 'cov-%'").run();
    app.sqlite.prepare("DELETE FROM regions WHERE id = 'region-cov'").run();
  });

  it("maps activities to desa/kelurahan by name or boundary and exports a coverage PDF with a map", async () => {
    const piket = await loginCookie("piket", "Demo#12345");
    const base = { tanggal: "2031-01-10", jamMulai: "08:00", jamSelesai: "09:00", jenisId: "jenis-patroli" };
    const reports = [
      { kegiatan: "Patroli A", lokasi: "Pos ronda", namaDaerah: "Kampung Ujicoba Barat, Kec. Kecuji, Kabupaten Tangerang" },
      { kegiatan: "Patroli B", lokasi: "Pantai Tanjung Ujicoba", lat: -6.1, lng: 106.8 },
      { kegiatan: "Patroli C", lokasi: "Kantor kecamatan", namaDaerah: "Kec. Kecuji, Kabupaten Tangerang" },
      { kegiatan: "Patroli D", lokasi: "Kantor Kel. Kecuji" },
      { kegiatan: "Patroli E", lokasi: "Titik tanpa nama", lat: -6.005, lng: 106.705 },
      // Alamat otomatis OSM menulis nama desa dengan spasi berbeda.
      { kegiatan: "Patroli F", lokasi: "Pos", namaDaerah: "Jalan Uji, Rawa Kidangan, Kec. Kecuji, Kabupaten Tangerang" }
    ];
    for (const report of reports) {
      const created = await app.inject({ method: "POST", url: "/api/activities", headers: { cookie: piket }, payload: { ...base, ...report } });
      expect(created.statusCode).toBe(201);
    }
    {
      const coverage = await app.inject({ method: "GET", url: "/api/activities/coverage?from=2031-01-01&to=2031-01-31", headers: { cookie: piket } });
      expect(coverage.statusCode).toBe(200);
      const body = coverage.json() as { total: number; mapped: number; areas: Array<{ key: string; count: number }> };
      const count = (key: string) => body.areas.find((area) => area.key === `w:${key}`)?.count;
      expect(body.total).toBe(6);
      expect(count("cov-f")).toBe(1);
      expect(count("cov-a")).toBe(1);
      expect(count("cov-b")).toBe(1);
      // Nama desa = nama kecamatan: "Kec. Kecuji" tidak dihitung, "Kel. Kecuji" dihitung.
      expect(count("cov-c")).toBe(1);
      expect(count("cov-d")).toBe(1);
      expect(count("cov-e")).toBe(0);
      expect(body.mapped).toBe(5);

      const tile = await tilePng();
      const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response(new Uint8Array(tile), { status: 200 }));
      try {
        const pdf = await app.inject({ method: "GET", url: "/api/activities/coverage.pdf?from=2031-01-01&to=2031-01-31", headers: { cookie: piket } });
        expect(pdf.statusCode).toBe(200);
        expect(pdf.rawPayload.subarray(0, 5).toString()).toBe("%PDF-");
        expect(fetchSpy.mock.calls.some((call) => String(call[0]).includes("tile.openstreetmap.org"))).toBe(true);
      } finally {
        fetchSpy.mockRestore();
      }
      const offline = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("offline"));
      try {
        const pdf = await app.inject({ method: "GET", url: "/api/activities/coverage.pdf?from=2031-01-01&to=2031-01-31", headers: { cookie: piket } });
        expect(pdf.statusCode).toBe(200);
      } finally {
        offline.mockRestore();
      }
    }
  });
});

describe("Laporan Kegiatan — jenis & divisi lebih dari satu", () => {
  it("stores several jenis/divisi per report, filters by any of them and counts each in summaries", async () => {
    const piket = await loginCookie("piket", "Demo#12345");
    const payload = {
      kegiatan: "Patroli gabungan sambang uji",
      lokasi: "Desa uji ganda",
      tanggal: "2032-02-02",
      jamMulai: "08:00",
      jamSelesai: "10:00",
      jenisIds: ["jenis-patroli", "jenis-sambang", "jenis-patroli"],
      divisiIds: ["divisi-samapta", "divisi-binmas"]
    };
    const created = await app.inject({ method: "POST", url: "/api/activities", headers: { cookie: piket }, payload });
    expect(created.statusCode).toBe(201);
    const item = created.json().item as { id: string };
    expect(created.json().item).toMatchObject({
      jenisIds: ["jenis-patroli", "jenis-sambang"],
      jenisNames: ["Patroli", "Sambang / DDS"],
      divisiNames: ["Unit Samapta", "Unit Binmas"],
      jenisName: "Patroli, Sambang / DDS"
    });
    for (const jenisId of ["jenis-patroli", "jenis-sambang"]) {
      const list = await app.inject({ method: "GET", url: `/api/activities?from=2032-02-01&to=2032-02-28&jenisId=${jenisId}`, headers: { cookie: piket } });
      expect(list.json().total).toBe(1);
    }
    const byDivisi = await app.inject({ method: "GET", url: "/api/activities?from=2032-02-01&to=2032-02-28&divisiId=divisi-binmas", headers: { cookie: piket } });
    expect(byDivisi.json().total).toBe(1);
    const search = await app.inject({ method: "GET", url: "/api/activities?from=2032-02-01&to=2032-02-28&q=Sambang%20%2F%20DDS", headers: { cookie: piket } });
    expect(search.json().total).toBe(1);

    const tooMany = await app.inject({
      method: "PUT",
      url: `/api/activities/${item.id}`,
      headers: { cookie: piket },
      payload: { ...payload, jenisIds: Array.from({ length: 11 }, (_, index) => `jenis-${index}`) }
    });
    expect(tooMany.statusCode).toBe(400);
    const wrongKind = await app.inject({
      method: "PUT",
      url: `/api/activities/${item.id}`,
      headers: { cookie: piket },
      payload: { ...payload, divisiIds: ["divisi-samapta", "jenis-apel"] }
    });
    expect(wrongKind.statusCode).toBe(400);
    const reduced = await app.inject({
      method: "PUT",
      url: `/api/activities/${item.id}`,
      headers: { cookie: piket },
      payload: { ...payload, jenisIds: ["jenis-sambang"], divisiIds: [] }
    });
    expect(reduced.json().item).toMatchObject({ jenisNames: ["Sambang / DDS"], divisiNames: [], divisiName: null });

    await app.inject({ method: "PUT", url: `/api/activities/${item.id}`, headers: { cookie: piket }, payload });
    const coverage = await app.inject({ method: "GET", url: "/api/activities/coverage?from=2032-02-01&to=2032-02-28", headers: { cookie: piket } });
    expect(coverage.json().total).toBe(1);
    const recap = await app.inject({ method: "GET", url: "/api/activities/report.pdf?from=2032-02-01&to=2032-02-28&foto=0", headers: { cookie: piket } });
    expect(recap.statusCode).toBe(200);
    const options = await app.inject({ method: "GET", url: "/api/activity-options", headers: { cookie: piket } });
    expect(options.json().jenis.find((row: { id: string }) => row.id === "jenis-sambang").used).toBeGreaterThanOrEqual(1);
  });
});

describe("Laporan Kegiatan — nama daerah otomatis dari koordinat", () => {
  it("formats an Indonesian address from OpenStreetMap, caches it and fails gracefully offline", async () => {
    const piket = await loginCookie("piket", "Demo#12345");
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async () =>
      Response.json({
        display_name: "fallback",
        address: {
          road: "Jalan Raya Kampung Melayu",
          village: "Kampung Melayu Timur",
          city_district: "Teluknaga",
          county: "Kabupaten Tangerang",
          state: "Banten",
          postcode: "15510"
        }
      })
    );
    try {
      const body = { lat: -6.068411, lng: 106.646751 };
      const first = await app.inject({ method: "POST", url: "/api/activities/reverse-geocode", headers: { cookie: piket }, payload: body });
      expect(first.statusCode).toBe(200);
      expect(first.json().namaDaerah).toBe(
        "Jalan Raya Kampung Melayu, Kampung Melayu Timur, Kec. Teluknaga, Kabupaten Tangerang, Banten 15510"
      );
      const call = String(fetchSpy.mock.calls[0]?.[0]);
      expect(call).toContain("nominatim.openstreetmap.org/reverse");
      expect(call).toContain("accept-language=id");
      const again = await app.inject({ method: "POST", url: "/api/activities/reverse-geocode", headers: { cookie: piket }, payload: body });
      expect(again.json().namaDaerah).toBe(first.json().namaDaerah);
      expect(fetchSpy).toHaveBeenCalledTimes(1);
    } finally {
      fetchSpy.mockRestore();
    }
    const offline = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("offline"));
    try {
      const failed = await app.inject({
        method: "POST",
        url: "/api/activities/reverse-geocode",
        headers: { cookie: piket },
        payload: { lat: -6.1, lng: 106.7 }
      });
      expect(failed.statusCode).toBe(404);
    } finally {
      offline.mockRestore();
    }
    const invalid = await app.inject({ method: "POST", url: "/api/activities/reverse-geocode", headers: { cookie: piket }, payload: { lat: 200, lng: 0 } });
    expect(invalid.statusCode).toBe(400);
  });
});

describe("Laporan Kegiatan — role yang boleh mengedit semua laporan", () => {
  it("lets admin allow chosen roles to edit reports made by others", async () => {
    const admin = await loginCookie("admin", "Admin#12345");
    const piket = await loginCookie("piket", "Demo#12345");
    const kapolsek = await loginCookie("kapolsek", "Demo#12345");
    const payload = { kegiatan: "Laporan milik piket", lokasi: "Lokasi uji", tanggal: "2026-12-08", jamMulai: "18:00", jamSelesai: "19:15" };
    const created = await app.inject({ method: "POST", url: "/api/activities", headers: { cookie: piket }, payload });
    const id = created.json().item.id as string;

    const before = await app.inject({ method: "GET", url: `/api/activities/${id}`, headers: { cookie: kapolsek } });
    expect(before.json().item.canEdit).toBe(false);
    const denied = await app.inject({ method: "PUT", url: `/api/activities/${id}`, headers: { cookie: kapolsek }, payload });
    expect(denied.statusCode).toBe(403);

    const allow = await app.inject({ method: "PATCH", url: "/api/settings", headers: { cookie: admin }, payload: { activity_edit_roles: ["kapolsek"] } });
    expect(allow.statusCode).toBe(200);
    expect(allow.json().settings.activityEditRoles).toEqual(["admin", "kapolsek"]);
    const after = await app.inject({ method: "GET", url: `/api/activities?q=Laporan%20milik%20piket`, headers: { cookie: kapolsek } });
    expect(after.json().items[0].canEdit).toBe(true);
    const edited = await app.inject({
      method: "PUT",
      url: `/api/activities/${id}`,
      headers: { cookie: kapolsek },
      payload: { ...payload, detail: "Dilengkapi Kapolsek" }
    });
    expect(edited.statusCode).toBe(200);
    expect(edited.json().item.detail).toBe("Dilengkapi Kapolsek");
    // Hapus tetap lewat persetujuan admin.
    const removal = await app.inject({ method: "DELETE", url: `/api/activities/${id}`, headers: { cookie: kapolsek } });
    expect(removal.statusCode).toBe(202);
    await app.inject({ method: "POST", url: `/api/deletion-requests/${removal.json().requestId}/cancel`, headers: { cookie: kapolsek } });

    await app.inject({ method: "PATCH", url: "/api/settings", headers: { cookie: admin }, payload: { activity_edit_roles: [] } });
    const revoked = await app.inject({ method: "PUT", url: `/api/activities/${id}`, headers: { cookie: kapolsek }, payload });
    expect(revoked.statusCode).toBe(403);
  });
});
