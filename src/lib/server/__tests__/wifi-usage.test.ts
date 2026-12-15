import { describe, it, expect } from "vitest";
import {
  deviceKey, manilaDay, manilaHour, mergeSessions, parseUsageClients, recentDays, recordUsage, summarizeDay, usageDocId,
  type UsageSession,
} from "@/lib/server/wifi-usage";

const MAC = "aa:bb:cc:dd:ee:01";
const sess = (over: Partial<UsageSession> = {}): UsageSession => ({ m: "m1", s: 1_000_000, d: 60, dn: 10, up: 5, t: "Table 1", ...over });

describe("Manila time", () => {
  it("rolls the day over at 16:00 UTC", () => {
    expect(manilaDay(Date.UTC(2026, 11, 14, 15, 59))).toBe("2026-12-14");
    expect(manilaDay(Date.UTC(2026, 11, 14, 16, 0))).toBe("2026-12-15");
    expect(manilaHour(Date.UTC(2026, 11, 14, 16, 30))).toBe(0);
  });
  it("lists the last days, newest last", () => {
    expect(recentDays(Date.UTC(2026, 11, 14, 4), 3)).toEqual(["2026-12-12", "2026-12-13", "2026-12-14"]);
  });
});

describe("ids", () => {
  it("document id starts with the store and has no path characters", () => {
    expect(usageDocId("TEST", "2026-12-14", "shop-1")).toBe("TEST_2026-12-14_shop-1");
    expect(usageDocId("a/b", "2026-12-14", "g")).toBe("a-b_2026-12-14_g");
  });
  it("device key is stable, keyed, and does not contain the MAC", () => {
    const k = deviceKey("secret-1", MAC);
    expect(k).toBe(deviceKey("secret-1", MAC.toUpperCase()));
    expect(k).not.toBe(deviceKey("secret-2", MAC));
    expect(k).toMatch(/^[0-9a-f]{12}$/);
  });
});

describe("parseUsageClients", () => {
  it("keeps good rows, drops bad macs and rows with no time online", () => {
    const rows = parseUsageClients({ clients: [
      { mac: MAC, durationSec: 90, downKb: 100, upKb: 20 },
      { mac: "nope", durationSec: 90 },
      { mac: "aa:bb:cc:dd:ee:02", durationSec: 0 },
      { mac: "aa:bb:cc:dd:ee:03", durationSec: -5 },
      "junk",
    ] });
    expect(rows).toEqual([{ mac: MAC, durationSec: 90, downKb: 100, upKb: 20 }]);
  });
  it("garbage in, nothing out", () => {
    expect(parseUsageClients(null)).toEqual([]);
    expect(parseUsageClients({ clients: "x" })).toEqual([]);
  });
});

describe("mergeSessions", () => {
  it("adds a new connection", () => {
    const out = mergeSessions({}, [sess()]);
    expect(Object.values(out)).toHaveLength(1);
  });
  it("the same connection a bit later is one connection, with bigger numbers and the first start", () => {
    const first = mergeSessions({}, [sess()]);
    const later = mergeSessions(first, [sess({ s: 1_005_000, d: 180, dn: 50, up: 9 })]);
    const [k] = Object.keys(later);
    expect(Object.keys(later)).toEqual(Object.keys(first));
    expect(later[k]).toMatchObject({ s: 1_000_000, d: 180, dn: 50, up: 9 });
  });
  it("numbers never go down (counters reset)", () => {
    const first = mergeSessions({}, [sess({ d: 600, dn: 500 })]);
    const later = mergeSessions(first, [sess({ d: 10, dn: 1 })]);
    expect(Object.values(later)[0]).toMatchObject({ d: 600, dn: 500 });
  });
  it("same phone reconnecting much later is a second connection", () => {
    const first = mergeSessions({}, [sess()]);
    const second = mergeSessions(first, [sess({ s: 1_000_000 + 3_600_000 })]);
    expect(Object.keys(second)).toHaveLength(1);
    expect(Object.keys(second)[0]).not.toBe(Object.keys(first)[0]);
  });
  it("two different phones are two connections", () => {
    expect(Object.keys(mergeSessions({}, [sess({ m: "a" }), sess({ m: "b" })]))).toHaveLength(2);
  });
  it("stops adding new ones when the day is full, still updates old ones", () => {
    const full: Record<string, UsageSession> = {};
    for (let i = 0; i < 3000; i++) full[`k${i}`] = sess({ m: `m${i}`, s: i * 1_000_000 });
    expect(mergeSessions(full, [sess({ m: "new" })])).toEqual({});
    expect(Object.keys(mergeSessions(full, [sess({ m: "m5", s: 5_000_000, d: 999 })]))).toEqual(["k5"]);
  });
});

describe("summarizeDay", () => {
  it("counts connects per Manila hour and totals time and data", () => {
    const at = (h: number) => Date.UTC(2026, 11, 14, h - 8, 5); // Manila hour h
    const doc = { storeId: "S", gatewayName: "g", day: "2026-12-14", sessions: { a: sess({ s: at(12), d: 100, dn: 10, up: 1 }), b: sess({ s: at(12), d: 200, dn: 20, up: 2 }), c: sess({ s: at(19), d: 300, dn: 30, up: 3 }) } };
    const out = summarizeDay("2026-12-14", [doc]);
    expect(out.connects).toBe(3);
    expect(out.hours[12]).toBe(2);
    expect(out.hours[19]).toBe(1);
    expect(out).toMatchObject({ durSec: 600, downKb: 60, upKb: 6 });
  });
  it("empty day is all zeros", () => {
    expect(summarizeDay("2026-12-14", [])).toMatchObject({ connects: 0, durSec: 0, hours: Array(24).fill(0) });
  });
});

describe("recordUsage", () => {
  const store = new Map<string, any>();
  const db: any = {
    doc: (p: string) => ({
      get: async () => ({ exists: store.has(p), data: () => store.get(p) }),
      set: async (d: any, o: any) => {
        expect(o).toEqual({ merge: true });
        const cur = store.get(p) ?? { sessions: {} };
        store.set(p, { ...cur, ...d, sessions: { ...cur.sessions, ...d.sessions } });
      },
    }),
  };
  const router = { gatewayName: "g1", storeId: "S1", sweepSecret: "sec" };
  const now = Date.UTC(2026, 11, 14, 4, 0, 0);
  const stats = (durationSec: number, downKb: number) => ({ clients: [{ mac: MAC, durationSec, downKb, upKb: 1 }] });

  it("two reports of one phone make one connection that grows; stores no MAC", async () => {
    store.clear();
    await recordUsage(db, router, stats(120, 100), now, () => "Table 5");
    await recordUsage(db, router, stats(240, 300), now + 120_000, () => "Table 5");
    const [[path, doc]] = [...store.entries()];
    expect(path).toBe("wifiUsage/S1_2026-12-14_g1");
    const sessions = Object.values(doc.sessions) as UsageSession[];
    expect(sessions).toHaveLength(1);
    expect(sessions[0]).toMatchObject({ d: 240, dn: 300, t: "Table 5" });
    expect(JSON.stringify(doc)).not.toContain(MAC);
  });
  it("a connection that started before midnight lands on the earlier day", async () => {
    store.clear();
    const justAfterMidnightManila = Date.UTC(2026, 11, 14, 16, 5); // 00:05 on the 15th
    await recordUsage(db, router, stats(600, 5), justAfterMidnightManila, () => null);
    expect([...store.keys()]).toEqual(["wifiUsage/S1_2026-12-14_g1"]);
  });
  it("nothing to save writes nothing", async () => {
    store.clear();
    await recordUsage(db, router, { clients: [] }, now, () => null);
    expect(store.size).toBe(0);
  });
});
