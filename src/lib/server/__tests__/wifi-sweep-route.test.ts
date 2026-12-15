import { describe, it, expect, vi, beforeEach } from "vitest";

/** Router cron: lists the phones it has online, gets back the ones to kick off. */
const h = vi.hoisted(() => ({
  docs: new Map<string, any>(),
  reads: [] as string[],
  updates: [] as [string, any][],
  sets: [] as [string, any][],
  errors: [] as any[][],
}));

vi.mock("@/lib/firebase/admin", () => ({
  getAdminDb: () => ({
    doc: (path: string) => ({
      get: async () => {
        h.reads.push(path);
        return { exists: h.docs.has(path), data: () => h.docs.get(path) };
      },
      update: async (d: any) => {
        h.updates.push([path, d]);
        h.docs.set(path, { ...h.docs.get(path), ...d });
      },
      set: async (d: any) => {
        h.sets.push([path, d]);
      },
    }),
  }),
}));

import { POST } from "@/app/api/wifi/sweep/route";
import { grantId, WIFI_GRACE_MS } from "@/lib/server/wifi-routers";

const SECRET = "sweep-secret-0123";
const MAC1 = "aa:bb:cc:dd:ee:01";
const MAC2 = "aa:bb:cc:dd:ee:02";
const grantPath = (mac: string, gw = "shop1") => `wifiGrants/${grantId(gw, mac)}`;
const SESSION = "stores/s1/activeSessions/x1";

const call = (body: unknown, auth: string | null = `Bearer ${SECRET}`) =>
  POST(
    new Request("http://x", {
      method: "POST",
      headers: auth === null ? {} : { Authorization: auth },
      body: typeof body === "string" ? body : JSON.stringify(body),
    }),
  );
const sweep = (macs: unknown, over: Record<string, unknown> = {}, auth?: string | null) =>
  call({ gatewayName: "shop1", macs, ...over }, auth);
const grantReads = () => h.reads.filter((p) => p.startsWith("wifiGrants/"));

function seedGrant(mac: string, over: Record<string, unknown> = {}) {
  h.docs.set(grantPath(mac), {
    gatewayName: "shop1",
    storeId: "s1",
    sessionId: "x1",
    sessionExpiresAtMs: Date.now() + 600_000,
    endsAtMs: Date.now() + 600_000 + WIFI_GRACE_MS,
    closedSeenAtMs: null,
    createdAtMs: Date.now() - 1000,
    ...over,
  });
}

beforeEach(() => {
  h.docs.clear();
  h.reads = [];
  h.updates = [];
  h.sets = [];
  h.errors = [];
  vi.spyOn(console, "error").mockImplementation((...a: any[]) => void h.errors.push(a));
  vi.spyOn(console, "log").mockImplementation((...a: any[]) => void h.errors.push(a));
  h.docs.set("wifiRouters/shop1", { gatewayName: "shop1", storeId: "s1", faskey: "fas", sweepSecret: SECRET });
  h.docs.set(SESSION, { customerAccessEnabled: true, customerAccessExpiresAtMs: Date.now() + 600_000 });
});

describe("wifi sweep", () => {
  it.each([
    ["no Authorization header", null],
    ["a wrong secret of the same length", `Bearer ${"x".repeat(SECRET.length)}`],
    ["a wrong secret of another length", "Bearer nope"],
    ["a non-Bearer scheme", `Basic ${SECRET}`],
    ["an empty bearer", "Bearer "],
  ])("401 for %s, and no grant is read", async (_n, auth) => {
    seedGrant(MAC1);
    const res = await sweep([MAC1], {}, auth);
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ ok: false, error: "Unauthorized" });
    expect(grantReads()).toEqual([]);
    expect(h.updates).toEqual([]);
  });

  it("an unknown gateway gets the identical 401 as a wrong secret", async () => {
    const unknown = await sweep([MAC1], { gatewayName: "ghost" });
    const wrong = await sweep([MAC1], {}, "Bearer nope");
    expect(unknown.status).toBe(401);
    expect(wrong.status).toBe(401);
    expect(await unknown.json()).toEqual(await wrong.json());
    expect(grantReads()).toEqual([]);
  });

  it.each(["..", "a/b", "a.b", "x".repeat(65)])("gateway name %j is 401 without touching Firestore", async (gw) => {
    const res = await sweep([MAC1], { gatewayName: gw });
    expect(res.status).toBe(401);
    expect(h.reads).toEqual([]);
  });

  it("an empty list is {deauth: []}, but still needs the secret", async () => {
    const res = await sweep([]);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ deauth: [] });
    expect((await sweep([], {}, "Bearer nope")).status).toBe(401);
  });

  it.each([
    ["more than 200 macs", Array.from({ length: 201 }, (_, i) => `aa:bb:cc:dd:${(i >> 8).toString(16).padStart(2, "0")}:${(i & 255).toString(16).padStart(2, "0")}`)],
    ["a malformed mac", [MAC1, "not-a-mac"]],
    ["a mac that is not a string", [MAC1, 5]],
    ["macs that is not an array", MAC1],
    ["macs missing", undefined],
  ])("400 for %s, and nothing is read", async (_n, macs) => {
    const res = await sweep(macs);
    expect(res.status).toBe(400);
    expect((await res.json()).ok).toBe(false);
    expect(h.reads).toEqual([]);
  });

  it("200 macs is still allowed", async () => {
    const macs = Array.from({ length: 200 }, (_, i) => `aa:bb:cc:dd:00:${i.toString(16).padStart(2, "0")}`);
    expect((await sweep(macs)).status).toBe(200);
  });

  it.each([
    ["gatewayName not a string", { gatewayName: 5 }],
    ["gatewayName missing", { gatewayName: undefined }],
  ])("400 for %s", async (_n, over) => {
    expect((await sweep([MAC1], over)).status).toBe(400);
  });

  it("400 for a body that is not JSON or not an object", async () => {
    expect((await call("{nope")).status).toBe(400);
    expect((await call("null")).status).toBe(400);
    expect((await call("[]")).status).toBe(400);
    expect(h.reads).toEqual([]);
  });

  it("a mac with no grant is returned in deauth (fail closed)", async () => {
    const res = await sweep([MAC1]);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ deauth: [MAC1] });
  });

  it("an ended grant is de-authorised and not rewritten", async () => {
    seedGrant(MAC1, { endsAtMs: Date.now() - 1 });
    expect(await (await sweep([MAC1])).json()).toEqual({ deauth: [MAC1] });
    expect(h.updates).toEqual([]);
  });

  it("a live grant with a still-enabled session stays online, with no write", async () => {
    seedGrant(MAC1);
    expect(await (await sweep([MAC1])).json()).toEqual({ deauth: [] });
    expect(h.updates).toEqual([]);
  });

  it("an extended session extends the grant and writes only endsAtMs and closedSeenAtMs", async () => {
    const expiry = Date.now() + 7_200_000;
    seedGrant(MAC1, { closedSeenAtMs: Date.now() - 1000 });
    h.docs.set(SESSION, { customerAccessEnabled: true, customerAccessExpiresAtMs: expiry });
    expect(await (await sweep([MAC1])).json()).toEqual({ deauth: [] });
    expect(h.updates).toEqual([[grantPath(MAC1), { endsAtMs: expiry + WIFI_GRACE_MS, closedSeenAtMs: null }]]);
  });

  it.each([
    ["flipped off", { customerAccessEnabled: false, customerAccessExpiresAtMs: null }],
    ["deleted", null],
  ])("a table closed early (%s) starts the countdown but is not de-authorised yet", async (_n, session) => {
    seedGrant(MAC1);
    if (session) h.docs.set(SESSION, session);
    else h.docs.delete(SESSION);
    const before = Date.now();
    expect(await (await sweep([MAC1])).json()).toEqual({ deauth: [] });
    expect(h.updates).toHaveLength(1);
    const [path, patch] = h.updates[0];
    expect(path).toBe(grantPath(MAC1));
    expect(Object.keys(patch).sort()).toEqual(["closedSeenAtMs", "endsAtMs"]);
    expect(patch.closedSeenAtMs).toBeGreaterThanOrEqual(before);
    expect(patch.endsAtMs).toBe(patch.closedSeenAtMs + WIFI_GRACE_MS);
  });

  it("two macs of the same session cause exactly one read of that session", async () => {
    seedGrant(MAC1);
    seedGrant(MAC2);
    expect(await (await sweep([MAC1, MAC2])).json()).toEqual({ deauth: [] });
    expect(h.reads.filter((p) => p === SESSION)).toHaveLength(1);
  });

  it("mixed-case and duplicate macs are normalised and answered in lower case", async () => {
    seedGrant(MAC1, { endsAtMs: Date.now() - 1 });
    const res = await sweep(["AA:BB:CC:DD:EE:01", MAC1, "Aa:bB:cC:dD:eE:01"]);
    expect(await res.json()).toEqual({ deauth: [MAC1] });
    expect(grantReads()).toEqual([grantPath(MAC1)]);
  });

  it("answers per mac: one ended, one live, one unknown", async () => {
    seedGrant(MAC1, { endsAtMs: Date.now() - 1 });
    seedGrant(MAC2);
    const unknown = "aa:bb:cc:dd:ee:03";
    expect((await (await sweep([MAC1, MAC2, unknown])).json()).deauth.sort()).toEqual([MAC1, unknown]);
  });

  it("never logs the secret or a mac", async () => {
    await sweep([MAC1]);
    await sweep([MAC1], {}, "Bearer nope");
    expect(JSON.stringify(h.errors)).not.toMatch(new RegExp(`${SECRET}|${MAC1}`, "i"));
  });
});

describe("wifi sweep status report (monitor)", () => {
  const stats = (over: Record<string, unknown> = {}) => ({
    uptimeSec: 100, openndsUp: true, internetOn: true, watchdogOff: false,
    clients: [{ mac: MAC1, durationSec: 60, downKb: 5, upKb: 2 }], ...over,
  });
  const statusWrites = () => h.updates.filter(([p]) => p === "wifiRouters/shop1");

  it("0 phones online still stores a fresh report and answers {deauth: []}", async () => {
    const res = await sweep([], { stats: stats({ clients: [] }) });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ deauth: [] });
    const w = statusWrites();
    expect(w).toHaveLength(1);
    expect(w[0][1].status).toMatchObject({ openndsUp: true, internetOn: true, clients: [] });
    expect(typeof w[0][1].status.lastReportAtMs).toBe("number");
  });

  it("stores the table name and short device id, and leaves the deauth answer alone", async () => {
    seedGrant(MAC1);
    h.docs.set(SESSION, { customerAccessEnabled: true, customerAccessExpiresAtMs: Date.now() + 600_000, tableDisplayName: "Table 3" });
    const res = await sweep([MAC1], { stats: stats() });
    expect(await res.json()).toEqual({ deauth: [] });
    expect(statusWrites()[0][1].status.clients).toEqual([{ id: "ee01", table: "Table 3", connectedSec: 60, downKb: 5, upKb: 2 }]);
    expect(JSON.stringify(statusWrites())).not.toContain(MAC1);
  });

  it("garbage stats: same answer as without stats, nothing stored", async () => {
    seedGrant(MAC2, { endsAtMs: Date.now() - 1 });
    const res = await sweep([MAC2], { stats: "garbage" });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ deauth: [MAC2] });
    expect(statusWrites()).toEqual([]);
  });

  it("a failing status write does not change the answer", async () => {
    seedGrant(MAC2, { endsAtMs: Date.now() - 1 });
    const orig = h.docs.set.bind(h.docs);
    const spy = vi.spyOn(h.docs, "set").mockImplementation((k: string, v: any) => {
      if (k === "wifiRouters/shop1" && v?.status) throw new Error("boom");
      return orig(k, v);
    });
    const res = await sweep([MAC2], { stats: stats({ clients: [] }) });
    spy.mockRestore();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ deauth: [MAC2] });
  });

  it("saves the connection for the usage graphs, with no MAC in it", async () => {
    seedGrant(MAC1);
    h.docs.set(SESSION, { customerAccessEnabled: true, customerAccessExpiresAtMs: Date.now() + 600_000, tableDisplayName: "Table 3" });
    await sweep([MAC1], { stats: stats() });
    const w = h.sets.filter(([p]) => p.startsWith("wifiUsage/s1_"));
    expect(w).toHaveLength(1);
    const sessions = Object.values(w[0][1].sessions) as any[];
    expect(sessions).toHaveLength(1);
    expect(sessions[0]).toMatchObject({ d: 60, dn: 5, up: 2, t: "Table 3" });
    expect(JSON.stringify(w)).not.toContain(MAC1);
  });

  it("a failing usage write does not change the answer or stop the status write", async () => {
    seedGrant(MAC2, { endsAtMs: Date.now() - 1 });
    const spy = vi.spyOn(h.sets, "push").mockImplementation(() => { throw new Error("boom"); });
    const res = await sweep([MAC2], { stats: stats({ clients: [{ mac: MAC2, durationSec: 30, downKb: 1, upKb: 1 }] }) });
    spy.mockRestore();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ deauth: [MAC2] });
    expect(statusWrites()).toHaveLength(1);
  });

  it("a wrong secret stores nothing", async () => {
    const res = await sweep([], { stats: stats() }, "Bearer nope");
    expect(res.status).toBe(401);
    expect(statusWrites()).toEqual([]);
  });
});
