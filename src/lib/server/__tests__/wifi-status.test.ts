import { describe, it, expect } from "vitest";
import { buildStatus, last4 } from "@/lib/server/wifi-status";

const NOW = 1_700_000_000_000;
const good = {
  uptimeSec: 3600, openndsUp: true, internetOn: true, watchdogOff: false,
  clients: [{ mac: "AA:BB:CC:DD:EE:01", durationSec: 60, downKb: 5, upKb: 2 }],
};

describe("last4", () => {
  it("keeps only the last two bytes, lowercase, no colons", () => expect(last4("AA:BB:CC:DD:EE:01")).toBe("ee01"));
});

describe("buildStatus", () => {
  it("maps a full report", () => {
    expect(buildStatus(good, NOW, () => "Table 3")).toEqual({
      lastReportAtMs: NOW, openndsUp: true, internetOn: true, watchdogOff: false, uptimeSec: 3600,
      clients: [{ id: "ee01", table: "Table 3", connectedSec: 60, downKb: 5, upKb: 2 }],
    });
  });
  it.each([["a string", "x"], ["null", null], ["an array", []], ["a number", 42]])("%s is refused", (_n, v) => {
    expect(buildStatus(v, NOW, () => null)).toBeNull();
  });
  it("bad numbers become 0 and non-true booleans false", () => {
    const s = buildStatus({ uptimeSec: -1, openndsUp: "true", internetOn: 1, watchdogOff: "yes",
      clients: [{ mac: "aa:bb:cc:dd:ee:01", durationSec: Infinity, downKb: "5", upKb: -2 }] }, NOW, () => null)!;
    expect(s.uptimeSec).toBe(0);
    expect([s.openndsUp, s.internetOn, s.watchdogOff]).toEqual([false, false, false]);
    expect(s.clients[0]).toEqual({ id: "ee01", table: null, connectedSec: 0, downKb: 0, upKb: 0 });
  });
  it("drops clients with a bad mac and caps at 200", () => {
    const many = Array.from({ length: 250 }, (_, i) => ({ mac: `aa:bb:cc:dd:${(i >> 8).toString(16).padStart(2, "0")}:${(i & 255).toString(16).padStart(2, "0")}` }));
    const s = buildStatus({ clients: [{ mac: "nope" }, 5, null, ...many] }, NOW, () => null)!;
    expect(s.clients).toHaveLength(200);
  });
  it("never keeps a full mac", () => {
    const s = buildStatus(good, NOW, () => null)!;
    expect(JSON.stringify(s)).not.toMatch(/[0-9a-f]{2}(:[0-9a-f]{2}){5}/i);
  });
});
