import { describe, it, expect, vi, beforeEach } from "vitest";
import { createHash } from "node:crypto";

/** Cross-module contracts: what the provisioning script writes must work in the login route, and login/sweep must agree on MAC case. */
const h = vi.hoisted(() => ({ docs: new Map<string, any>() }));

vi.mock("@/lib/firebase/admin", () => ({
  getAdminDb: () => ({
    doc: (path: string) => ({
      get: async () => ({ exists: h.docs.has(path), data: () => h.docs.get(path) }),
      set: async (d: any) => void h.docs.set(path, d),
      update: async (d: any) => void h.docs.set(path, { ...h.docs.get(path), ...d }),
    }),
  }),
}));
vi.mock("@/lib/server/rate-limit", async (orig) => ({
  ...(await orig<any>()),
  checkRateLimits: async () => ({ ok: true }),
  recordRateLimitFailures: async () => {},
}));

import { POST as login } from "@/app/api/wifi/login/route";
import { POST as sweep } from "@/app/api/wifi/sweep/route";

const FAR = Date.now() + 3_600_000;
const SWEEP_SECRET = "0123456789abcdef0123456789abcdef";
const sha256hex = (s: string) => createHash("sha256").update(s).digest("hex");
const fas = (mac: string, hid: string) =>
  Buffer.from(
    `clientip=10.77.1.50, clientmac=${mac}, gatewayname=shop-1, hid=${hid}, gatewayaddress=10.77.1.1:2050, authdir=opennds_auth, originurl=http%3A%2F%2Fexample.com`,
  ).toString("base64");
const doLogin = (mac: string, hid = "hid-abc") =>
  login(new Request("http://x", { method: "POST", body: JSON.stringify({ fas: fas(mac, hid), pin: "K7M2X9" }) }));
const doSweep = (macs: string[]) =>
  sweep(
    new Request("http://x", {
      method: "POST",
      headers: { Authorization: `Bearer ${SWEEP_SECRET}` },
      body: JSON.stringify({ gatewayName: "shop-1", macs }),
    }),
  );

beforeEach(() => {
  h.docs.clear();
  // Exactly the fields scripts/wifi-create-router.mjs writes (32-hex secrets from randomBytes(16)).
  h.docs.set("wifiRouters/shop-1", {
    gatewayName: "shop-1",
    storeId: "s1",
    faskey: "00112233445566778899aabbccddeeff",
    sweepSecret: SWEEP_SECRET,
    createdAtMs: Date.now(),
  });
  h.docs.set("pinRegistry/K7M2X9", { storeId: "s1", sessionId: "x1", status: "active", expiresAtMs: FAR });
  h.docs.set("stores/s1/activeSessions/x1", { customerAccessEnabled: true, customerAccessExpiresAtMs: FAR });
});

describe("wifi contracts", () => {
  it("login token is sha256hex(hid + faskey) for a router doc shaped like the provisioning script's", async () => {
    const res = await doLogin("AA:BB:CC:DD:EE:FF", "hid-abc");
    expect(res.status).toBe(200);
    const url = new URL((await res.json()).redirectUrl);
    expect(url.searchParams.get("tok")).toBe(sha256hex("hid-abc" + "00112233445566778899aabbccddeeff"));
  });

  it("a phone that logged in with an UPPER-CASE MAC is kept by a lower-case sweep; one that never logged in is not", async () => {
    expect((await doLogin("AA:BB:CC:DD:EE:FF")).status).toBe(200);
    const res = await doSweep(["aa:bb:cc:dd:ee:ff", "11:22:33:44:55:66"]);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ deauth: ["11:22:33:44:55:66"] });
  });
});
