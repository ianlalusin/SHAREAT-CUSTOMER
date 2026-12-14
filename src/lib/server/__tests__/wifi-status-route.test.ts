import { describe, it, expect, vi, beforeEach } from "vitest";

const h = vi.hoisted(() => ({
  gate: { ok: true } as any,
  routers: [] as any[],
  queried: 0,
}));

vi.mock("@/lib/server/admin/access", () => ({
  MANAGER_ROLES: ["manager"],
  requireStoreAccess: async () => h.gate,
}));
vi.mock("@/lib/firebase/admin", () => ({
  getAdminDb: () => ({
    collection: () => ({
      where: (_f: string, _o: string, storeId: string) => ({
        get: async () => {
          h.queried++;
          return { docs: h.routers.filter((r) => r.storeId === storeId).map((r) => ({ id: r.gatewayName, data: () => r })) };
        },
      }),
    }),
  }),
}));

import { GET } from "@/app/api/admin/wifi-status/route";

const get = (qs: string) => GET(new Request(`http://x/api/admin/wifi-status${qs}`));
const status = { lastReportAtMs: 1, openndsUp: true, internetOn: true, watchdogOff: false, uptimeSec: 5, clients: [] };

beforeEach(() => {
  h.gate = { ok: true };
  h.queried = 0;
  h.routers = [
    { gatewayName: "a1", storeId: "A", faskey: "FASKEY-A", sweepSecret: "SECRET-A", status },
    { gatewayName: "a2", storeId: "A", faskey: "FASKEY-A2", sweepSecret: "SECRET-A2" },
    { gatewayName: "b1", storeId: "B", faskey: "FASKEY-B", sweepSecret: "SECRET-B", status },
  ];
});

describe("GET /api/admin/wifi-status", () => {
  it("400 without storeId", async () => expect((await get("")).status).toBe(400));

  it("a refused caller gets the gate's status and no database read", async () => {
    h.gate = { ok: false, error: "nope", status: 403 };
    const res = await get("?storeId=A");
    expect(res.status).toBe(403);
    expect(h.queried).toBe(0);
  });

  it("returns only that branch's routers, only name + status, never a secret", async () => {
    const res = await get("?storeId=A");
    const json = await res.json();
    expect(json.ok).toBe(true);
    expect(json.routers).toEqual([
      { gatewayName: "a1", status },
      { gatewayName: "a2", status: null },
    ]);
    const text = JSON.stringify(json);
    expect(text).not.toMatch(/FASKEY|SECRET|"b1"/);
  });
});
