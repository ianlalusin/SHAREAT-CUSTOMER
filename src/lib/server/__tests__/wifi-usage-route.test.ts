import { describe, it, expect, vi, beforeEach } from "vitest";

const h = vi.hoisted(() => ({ gate: { ok: true } as any, docs: [] as any[], bounds: [] as string[] }));

vi.mock("@/lib/server/admin/access", () => ({ MANAGER_ROLES: ["manager"], requireStoreAccess: async () => h.gate }));
vi.mock("firebase-admin/firestore", () => ({ FieldPath: { documentId: () => "__name__" } }));
vi.mock("@/lib/firebase/admin", () => ({
  getAdminDb: () => ({
    collection: () => {
      const q: any = {
        where: (_f: string, _o: string, v: string) => { h.bounds.push(v); return q; },
        get: async () => ({ docs: h.docs.map((d) => ({ data: () => d })) }),
      };
      return q;
    },
  }),
}));

import { GET } from "@/app/api/admin/wifi-usage/route";
import { manilaDay } from "@/lib/server/wifi-usage";

const get = (qs: string) => GET(new Request(`http://x/api/admin/wifi-usage${qs}`));
const today = manilaDay(Date.now());
const sess = (s: number) => ({ m: "m", s, d: 120, dn: 60, up: 6, t: null });

beforeEach(() => {
  h.gate = { ok: true };
  h.bounds = [];
  h.docs = [
    { storeId: "A", gatewayName: "a1", day: today, sessions: { x: sess(Date.now()), y: sess(Date.now()) } },
    { storeId: "A", gatewayName: "a2", day: today, sessions: { z: sess(Date.now()) } },
    { storeId: "A_B", gatewayName: "q", day: today, sessions: { w: sess(Date.now()) } }, // look-alike store id
  ];
});

describe("GET /api/admin/wifi-usage", () => {
  it("needs a storeId", async () => {
    expect((await get("")).status).toBe(400);
  });
  it("passes the access refusal through", async () => {
    h.gate = { ok: false, status: 403, error: "Forbidden" };
    const res = await get("?storeId=A");
    expect(res.status).toBe(403);
  });
  it("returns 14 days, today summed over the store's routers only", async () => {
    const res = await get("?storeId=A");
    const json = await res.json();
    expect(json.ok).toBe(true);
    expect(json.days).toHaveLength(14);
    expect(json.days[13]).toMatchObject({ day: today, connects: 3, durSec: 360, downKb: 180 });
    expect(json.days[0].connects).toBe(0);
  });
  it("asks only for this store's id range", async () => {
    await get("?storeId=A");
    expect(h.bounds[0]).toMatch(/^A_\d{4}-\d{2}-\d{2}_$/);
    expect(h.bounds[1]).toMatch(/^A_\d{4}-\d{2}-\d{2}_$/);
  });
  it("never returns a MAC hash or secrets", async () => {
    const text = JSON.stringify(await (await get("?storeId=A")).json());
    expect(text).not.toContain('"m"');
  });
});
