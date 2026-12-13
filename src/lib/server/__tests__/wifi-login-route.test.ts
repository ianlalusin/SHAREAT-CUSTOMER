import { describe, it, expect, vi, beforeEach } from "vitest";

/** Wi-Fi portal login: a table PIN opens internet access for one phone, and nothing else. */
const h = vi.hoisted(() => ({
  docs: new Map<string, any>(),
  gate: { ok: true } as any,
  storeGate: { ok: true } as any,
  checks: [] as any[][],
  record: vi.fn(async (...args: unknown[]) => { void args; }),
  claim: vi.fn(),
  errors: [] as any[][],
  failGet: new Set<string>(),
}));

vi.mock("@/lib/firebase/admin", () => ({
  // No way to mint a token: any use of the admin auth fails the test.
  getAdminAuth: () => {
    throw new Error("wifi login must not use admin auth");
  },
  getAdminDb: () => ({
    doc: (path: string) => ({
      get: async () => {
        if (h.failGet.has(path)) throw new Error("UNAVAILABLE");
        return { exists: h.docs.has(path), data: () => h.docs.get(path) };
      },
      set: async (d: any) => {
        h.docs.set(path, d);
      },
    }),
  }),
}));
vi.mock("@/lib/server/customer-participants", () => ({ claimOrReuseParticipantSlot: h.claim }));
vi.mock("@/lib/server/rate-limit", async (orig) => ({
  ...(await orig<any>()),
  checkRateLimits: async (_db: any, hits: any[]) => {
    h.checks.push(hits);
    return hits.length === 1 ? h.storeGate : h.gate;
  },
  recordRateLimitFailures: h.record,
}));

import { POST } from "@/app/api/wifi/login/route";
import { computeTok } from "@/lib/wifi/fas";

const FAR = Date.now() + 3_600_000;
const FASKEY = "faskey-secret";
const fasText = (hid: string, mac = "AA:BB:CC:DD:EE:FF", gw = "shop1", gwAddr = "10.77.1.1:2050") =>
  `clientip=10.77.1.50, clientmac=${mac}, gatewayname=${gw}, hid=${hid}, gatewayaddress=${gwAddr}, authdir=opennds_auth, originurl=http%3A%2F%2Fexample.com`;
const b64 = (t: string) => Buffer.from(t).toString("base64");

const call = (body: unknown) =>
  POST(new Request("http://x", { method: "POST", body: typeof body === "string" ? body : JSON.stringify(body) }));
const login = (over: Record<string, unknown> = {}) => call({ fas: b64(fasText("hid1")), pin: "ABC123", ...over });

beforeEach(() => {
  h.docs.clear();
  h.gate = { ok: true };
  h.storeGate = { ok: true };
  h.checks = [];
  h.record.mockClear();
  h.claim.mockClear();
  h.errors = [];
  h.failGet.clear();
  vi.spyOn(console, "error").mockImplementation((...a: any[]) => void h.errors.push(a));
  h.docs.set("wifiRouters/shop1", { gatewayName: "shop1", storeId: "s1", faskey: FASKEY, sweepSecret: "sweep" });
  h.docs.set("pinRegistry/ABC123", { storeId: "s1", sessionId: "x1", status: "active", expiresAtMs: FAR });
  h.docs.set("stores/s1/activeSessions/x1", { customerAccessEnabled: true, customerAccessExpiresAtMs: FAR });
});

const grants = () => [...h.docs.entries()].filter(([k]) => k.startsWith("wifiGrants/"));

describe("wifi login", () => {
  it("good PIN returns the router auth URL and writes a grant that outlives the table by 15 minutes", async () => {
    const res = await login();
    expect(res.status).toBe(200);
    const j = await res.json();
    expect(j.ok).toBe(true);
    expect(j.redirectUrl.startsWith("http://10.77.1.1:2050/opennds_auth/?tok=")).toBe(true);
    expect(new URL(j.redirectUrl).searchParams.get("tok")).toBe(computeTok("hid1", FASKEY));
    expect(grants()).toHaveLength(1);
    expect(grants()[0][1]).toMatchObject({ gatewayName: "shop1", storeId: "s1", sessionId: "x1", endsAtMs: FAR + 900_000 });
    expect(h.record).not.toHaveBeenCalled();
  });

  it("a lower-case padded PIN still works", async () => {
    expect((await login({ pin: "  abc123 " })).status).toBe(200);
  });

  it("never claims a table slot or mints a token", async () => {
    await login();
    await login({ pin: "WRONG1" });
    expect(h.claim).not.toHaveBeenCalled(); // getAdminAuth would have thrown
  });

  it("a PIN from another branch gets the same 404 as a wrong PIN, and no grant", async () => {
    h.docs.set("pinRegistry/OTHER1", { storeId: "s2", sessionId: "x9", status: "active", expiresAtMs: FAR });
    const other = await login({ pin: "OTHER1" });
    const wrong = await login({ pin: "NOPE99" });
    expect(other.status).toBe(404);
    expect(wrong.status).toBe(404);
    expect(await other.json()).toEqual({ ok: false, error: "Invalid or expired PIN." });
    expect(await wrong.json()).toEqual({ ok: false, error: "Invalid or expired PIN." });
    expect(grants()).toHaveLength(0);
    expect(h.record).toHaveBeenCalledTimes(2);
  });

  it.each(["AB/CD", "AB CD", "A.B", "ABC", "ABCDEFGHIJKLM", "AB-CD"])(
    "malformed PIN %j gets the same 404, never reaches Firestore, and counts against the phone only",
    async (pin) => {
      const res = await login({ pin });
      expect(res.status).toBe(404);
      expect(await res.json()).toEqual({ ok: false, error: "Invalid or expired PIN." });
      expect(grants()).toHaveLength(0);
      expect(h.record).toHaveBeenCalledTimes(1);
      const hits = h.record.mock.calls[0][1] as Array<[{ bucket: string }, string]>;
      expect(hits.map(([r]) => r.bucket)).toEqual(["wifi-pin-client"]);
      expect(hits[0][1]).toBe("shop1:aa:bb:cc:dd:ee:ff");
    },
  );

  it("a real POS-style PIN (digits and letters) passes the format check", async () => {
    h.docs.set("pinRegistry/K7M2X9", { storeId: "s1", sessionId: "x1", status: "active", expiresAtMs: FAR });
    expect((await login({ pin: "k7m2x9" })).status).toBe(200);
  });

  it("a storage error during the PIN check is a 500 and records no PIN failure", async () => {
    h.failGet.add("stores/s1/activeSessions/x1");
    const res = await login();
    expect(res.status).toBe(500);
    expect((await res.json()).ok).toBe(false);
    expect(h.record).not.toHaveBeenCalled();
    expect(grants()).toHaveLength(0);
    expect(h.errors).toHaveLength(1);
  });

  it("a closed table session is still the ordinary 404 and does record a failure", async () => {
    h.docs.set("stores/s1/activeSessions/x1", { customerAccessEnabled: false, customerAccessExpiresAtMs: FAR });
    expect((await login()).status).toBe(404);
    expect(h.record).toHaveBeenCalledTimes(1);
  });

  it("an expired PIN is the same 404", async () => {
    h.docs.set("pinRegistry/OLD111", { storeId: "s1", sessionId: "x1", status: "active", expiresAtMs: Date.now() - 1 });
    const res = await login({ pin: "OLD111" });
    expect(res.status).toBe(404);
    expect((await res.json()).error).toBe("Invalid or expired PIN.");
    expect(grants()).toHaveLength(0);
  });

  it("a wrong PIN records a failure against exactly the three wifi buckets, keyed by router, phone and PIN", async () => {
    await login({ pin: "nope99" });
    expect(h.record).toHaveBeenCalledTimes(1);
    const hits = h.record.mock.calls[0][1] as Array<[{ bucket: string }, string]>;
    expect(hits.map(([r]) => r.bucket)).toEqual(["wifi-pin-client", "wifi-pin-value", "wifi-pin-store"]);
    expect(hits.map(([, k]) => k)).toEqual(["shop1:aa:bb:cc:dd:ee:ff", "shop1:NOPE99", "shop1"]);
    // the gate checks the same hits before the PIN is read
    expect(h.checks[0].map(([r]: any) => r.bucket)).toEqual(["wifi-pin-client", "wifi-pin-value", "wifi-pin-store"]);
  });

  it("a fas whose base64 '+' arrived as a space still parses", async () => {
    const real = b64(fasText("hidþX"));
    expect(real).toContain("+");
    const res = await login({ fas: real.replace(/\+/g, " ") });
    expect(res.status).toBe(200);
    expect(new URL((await res.json()).redirectUrl).searchParams.get("tok")).toBe(computeTok("hidþX", FASKEY));
  });

  it.each([
    ["garbage fas", { fas: "!!not base64!!" }],
    ["fas missing fields", { fas: b64("clientip=1.2.3.4") }],
    ["unknown gateway", { fas: b64(fasText("hid1", "AA:BB:CC:DD:EE:FF", "ghost")) }],
    ["gateway name '..'", { fas: b64(fasText("hid1", "AA:BB:CC:DD:EE:FF", "..")) }],
    ["gateway name too long", { fas: b64(fasText("hid1", "AA:BB:CC:DD:EE:FF", "g".repeat(65))) }],
    ["gateway name with a slash", { fas: b64(fasText("hid1", "AA:BB:CC:DD:EE:FF", "a/b")) }],
    ["bad client mac", { fas: b64(fasText("hid1", "not-a-mac")) }],
    ["gateway outside the router LAN", { fas: b64(fasText("hid1", "AA:BB:CC:DD:EE:FF", "shop1", "evil.example.com")) }],
    ["fas not a string", { fas: 5 }],
    ["fas too long", { fas: "A".repeat(4097) }],
    ["missing pin", { pin: undefined }],
    ["blank pin", { pin: "   " }],
    ["pin not a string", { pin: 123456 }],
  ])("400 for %s, and nothing is written", async (_n, over) => {
    const res = await login(over);
    expect(res.status).toBe(400);
    expect((await res.json()).ok).toBe(false);
    expect(grants()).toHaveLength(0);
    expect(h.record).not.toHaveBeenCalled();
  });

  it("400 for a body that is not JSON", async () => {
    expect((await call("{nope")).status).toBe(400);
  });

  it("429 when the attempt gate is closed, and the PIN is not even looked at", async () => {
    h.gate = { ok: false, retryAfterMs: 60_000 };
    const res = await login();
    expect(res.status).toBe(429);
    expect(res.headers.get("Retry-After")).toBe("60");
    expect(grants()).toHaveLength(0);
    expect(h.record).not.toHaveBeenCalled();
    expect(h.errors).toEqual([]);
  });

  it("logs a branch alert (no PIN or MAC) when the per-branch window is the one that closed", async () => {
    h.gate = { ok: false, retryAfterMs: 60_000 };
    h.storeGate = { ok: false, retryAfterMs: 60_000 };
    expect((await login()).status).toBe(429);
    expect(h.errors).toEqual([["[wifi] branch wrong-PIN ceiling hit", "shop1"]]);
  });
});
