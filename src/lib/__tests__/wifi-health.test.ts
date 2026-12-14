import { describe, it, expect } from "vitest";
import { QUIET_AFTER_MS, routerHealth } from "@/lib/wifi-health";
import type { WifiStatus } from "@/lib/server/wifi-status";

const NOW = 1_700_000_000_000;
const st = (over: Partial<WifiStatus> = {}): WifiStatus => ({
  lastReportAtMs: NOW - 60_000, openndsUp: true, internetOn: true, watchdogOff: false, uptimeSec: 1, clients: [], ...over,
});

describe("routerHealth", () => {
  it("never reported", () => expect(routerHealth(null, NOW)).toBe("never"));
  it("fresh and healthy", () => expect(routerHealth(st(), NOW)).toBe("ok"));
  it("exactly 10 minutes is still ok, 1 ms more is quiet", () => {
    expect(routerHealth(st({ lastReportAtMs: NOW - QUIET_AFTER_MS }), NOW)).toBe("ok");
    expect(routerHealth(st({ lastReportAtMs: NOW - QUIET_AFTER_MS - 1 }), NOW)).toBe("quiet");
  });
  it("quiet wins over a stored healthy status", () => {
    expect(routerHealth(st({ lastReportAtMs: NOW - 3_600_000, openndsUp: true }), NOW)).toBe("quiet");
  });
  it.each([["openndsUp", false], ["internetOn", false], ["watchdogOff", true]])("fresh with %s=%s is a problem", (k, v) => {
    expect(routerHealth(st({ [k]: v } as Partial<WifiStatus>), NOW)).toBe("problem");
  });
});
