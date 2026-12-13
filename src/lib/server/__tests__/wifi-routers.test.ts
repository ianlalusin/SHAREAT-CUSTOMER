import { describe, it, expect, beforeEach } from "vitest";
import type { Firestore } from "firebase-admin/firestore";
import {
  WIFI_GRACE_MS,
  generateRouterSecrets,
  grantId,
  loadRouter,
  writeGrant,
  type RouterRecord,
} from "@/lib/server/wifi-routers";

const docs = new Map<string, any>();
const reads: string[] = [];
const db = {
  doc: (path: string) => ({
    get: async () => {
      reads.push(path);
      return { exists: docs.has(path), data: () => docs.get(path) };
    },
    set: async (d: any) => {
      docs.set(path, d);
    },
  }),
} as unknown as Firestore;

const router: RouterRecord = { gatewayName: "gw1", storeId: "s1", faskey: "fk", sweepSecret: "sw" };
const MAC = "AA:BB:CC:DD:EE:FF";

beforeEach(() => docs.clear());

describe("grantId", () => {
  it("is stable, ignores MAC case, and differs per gateway", () => {
    expect(grantId("gw1", MAC)).toBe(grantId("gw1", MAC));
    expect(grantId("gw1", MAC)).toBe(grantId("gw1", MAC.toLowerCase()));
    expect(grantId("gw1", MAC)).not.toBe(grantId("gw2", MAC));
    expect(grantId("gw1", MAC)).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe("writeGrant", () => {
  it("stores the grant at its hashed id with the grace period, and never the raw MAC", async () => {
    const g = await writeGrant(db, router, MAC, "sess1", 1_000_000, 500_000);
    expect(g.endsAtMs).toBe(1_000_000 + 900_000);
    expect(WIFI_GRACE_MS).toBe(900_000);
    const stored = docs.get(`wifiGrants/${grantId("gw1", MAC)}`);
    expect(stored).toEqual(g);
    expect(stored).toMatchObject({
      gatewayName: "gw1",
      storeId: "s1",
      sessionId: "sess1",
      sessionExpiresAtMs: 1_000_000,
      closedSeenAtMs: null,
      createdAtMs: 500_000,
    });
    expect(JSON.stringify([...docs])).not.toMatch(/aa:bb:cc/i);
  });
});

describe("loadRouter", () => {
  it("returns null for a missing router", async () => {
    expect(await loadRouter(db, "nope")).toBeNull();
  });
  it("accepts names of letters, digits, _ and - up to 64 chars", async () => {
    const name = `Gw_1-${"x".repeat(59)}`;
    docs.set(`wifiRouters/${name}`, { ...router, gatewayName: name });
    expect(await loadRouter(db, name)).toMatchObject({ gatewayName: name });
  });
  it("returns the stored record", async () => {
    docs.set("wifiRouters/gw1", router);
    expect(await loadRouter(db, "gw1")).toEqual(router);
  });
  it.each([
    ["missing faskey and sweepSecret", { gatewayName: "gw1", storeId: "s1" }],
    ["empty faskey", { ...router, faskey: "" }],
    ["non-string sweepSecret", { ...router, sweepSecret: 123 }],
    ["empty storeId", { ...router, storeId: "" }],
    ["different stored gatewayName", { ...router, gatewayName: "other" }],
  ])("returns null for a half-filled doc: %s", async (_label, doc) => {
    docs.set("wifiRouters/gw1", doc);
    expect(await loadRouter(db, "gw1")).toBeNull();
  });
  it.each(["a/b", "", "..", ".", "a.b", "a b", "x".repeat(65)])("returns null for bad name %j without reading Firestore", async (name) => {
    docs.set("wifiRouters/a/b", router);
    reads.length = 0;
    expect(await loadRouter(db, name)).toBeNull();
    expect(reads).toEqual([]);
  });
});

describe("generateRouterSecrets", () => {
  it("returns two different 32-hex-char strings", () => {
    const { faskey, sweepSecret } = generateRouterSecrets();
    expect(faskey).toMatch(/^[0-9a-f]{32}$/);
    expect(sweepSecret).toMatch(/^[0-9a-f]{32}$/);
    expect(faskey).not.toBe(sweepSecret);
  });
});
