import { describe, it, expect, beforeEach } from "vitest";
import type { Firestore } from "firebase-admin/firestore";
import { checkWifiPin } from "@/lib/server/wifi-pin-check";
import { RATE_RULES } from "@/lib/server/rate-limit";

// Read-only fake: only doc().get() exists, so any write attempt throws and fails the test.
const docs = new Map<string, any>();
const reads: string[] = [];
let failPath: string | null = null;
const db = {
  doc: (path: string) => ({
    get: async () => {
      reads.push(path);
      if (path === failPath) throw new Error("UNAVAILABLE: firestore down");
      return { exists: docs.has(path), data: () => docs.get(path) };
    },
  }),
} as unknown as Firestore;

const NOW = Date.now();
const HOUR = 3_600_000;

function seed(over: { pin?: any; session?: any } = {}) {
  docs.set("pinRegistry/AB12", { storeId: "s1", sessionId: "sess1", status: "active", expiresAtMs: NOW + HOUR, ...over.pin });
  docs.set("stores/s1/activeSessions/sess1", {
    customerAccessEnabled: true,
    customerAccessExpiresAtMs: NOW + 2 * HOUR,
    ...over.session,
  });
}

const check = (pin = "AB12", storeId = "s1") => checkWifiPin(db, { pin, storeId, nowMs: NOW });

beforeEach(() => {
  docs.clear();
  reads.length = 0;
  failPath = null;
});

describe("checkWifiPin", () => {
  it("accepts a valid PIN and returns the session's access expiry", async () => {
    seed();
    expect(await check()).toEqual({ ok: true, sessionId: "sess1", sessionExpiresAtMs: NOW + 2 * HOUR });
  });

  it("normalises case and whitespace", async () => {
    seed();
    expect(await check(" ab12 ")).toMatchObject({ ok: true, sessionId: "sess1" });
  });

  it("is not capped by the participant limit", async () => {
    seed({ session: { guestCount: 2, customerParticipantActiveCount: 9 } });
    expect(await check()).toMatchObject({ ok: true });
  });

  it.each(["", "   "])("rejects an empty PIN (%j) without reading Firestore", async (pin) => {
    expect(await check(pin)).toEqual({ ok: false, reason: "invalid" });
    expect(reads).toEqual([]);
  });

  it("unknown PIN -> invalid", async () => {
    expect(await check("ZZZZ")).toEqual({ ok: false, reason: "invalid" });
  });

  it("inactive PIN -> invalid", async () => {
    seed({ pin: { status: "used" } });
    expect(await check()).toEqual({ ok: false, reason: "invalid" });
  });

  it.each([{ storeId: "" }, { sessionId: "" }, { sessionId: undefined }])("PIN missing fields %j -> invalid", async (pin) => {
    seed({ pin });
    expect(await check()).toEqual({ ok: false, reason: "invalid" });
  });

  it("PIN for another branch -> wrong_branch", async () => {
    seed();
    expect(await check("AB12", "s2")).toEqual({ ok: false, reason: "wrong_branch" });
  });

  it("checks branch before expiry", async () => {
    seed({ pin: { expiresAtMs: NOW - 1 } });
    expect(await check("AB12", "s2")).toEqual({ ok: false, reason: "wrong_branch" });
  });

  it.each([undefined, 0, NOW, NOW - 1])("PIN expiresAtMs %s -> expired", async (expiresAtMs) => {
    seed({ pin: { expiresAtMs } });
    expect(await check()).toEqual({ ok: false, reason: "expired" });
  });

  it("session missing -> expired", async () => {
    seed();
    docs.delete("stores/s1/activeSessions/sess1");
    expect(await check()).toEqual({ ok: false, reason: "expired" });
  });

  it("session access disabled -> expired", async () => {
    seed({ session: { customerAccessEnabled: false } });
    expect(await check()).toEqual({ ok: false, reason: "expired" });
  });

  it("a storage error reading the session propagates instead of looking like a wrong PIN", async () => {
    seed();
    failPath = "stores/s1/activeSessions/sess1";
    await expect(check()).rejects.toThrow("UNAVAILABLE");
  });

  it("session access expired -> expired", async () => {
    seed({ session: { customerAccessExpiresAtMs: Date.now() - 1000 } });
    expect(await check()).toEqual({ ok: false, reason: "expired" });
  });
});

describe("wifi rate rules", () => {
  it("have the agreed buckets, limits and windows", () => {
    expect(RATE_RULES.wifiPinClient).toEqual({ bucket: "wifi-pin-client", limit: 8, windowMs: 600_000 });
    expect(RATE_RULES.wifiPinValue).toEqual({ bucket: "wifi-pin-value", limit: 30, windowMs: 600_000 });
    expect(RATE_RULES.wifiPinStore).toEqual({ bucket: "wifi-pin-store", limit: 150, windowMs: 600_000 });
  });

  it("never share a bucket with the app's PIN rules", () => {
    const wifi = Object.values(RATE_RULES).filter((r) => r.bucket.startsWith("wifi-"));
    expect(wifi).toHaveLength(3);
    for (const r of wifi) expect(["pin-ip", "pin-value"]).not.toContain(r.bucket);
  });
});
