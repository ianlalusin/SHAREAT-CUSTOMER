import { describe, it, expect } from "vitest";
import { decideGrant } from "@/lib/server/wifi-grant-decision";
import { WIFI_GRACE_MS, type Grant } from "@/lib/server/wifi-routers";

const NOW = 10_000_000;
const grant = (over: Partial<Grant> = {}): Grant => ({
  gatewayName: "shop1",
  storeId: "s1",
  sessionId: "x1",
  sessionExpiresAtMs: NOW + 60_000,
  endsAtMs: NOW + 60_000 + WIFI_GRACE_MS,
  closedSeenAtMs: null,
  createdAtMs: NOW - 1000,
  ...over,
});
const live = (expiresAtMs: number) => ({ enabled: true, expiresAtMs });

describe("decideGrant", () => {
  it("a missing grant is de-authorised", () => {
    expect(decideGrant(null, live(NOW + 1), NOW)).toEqual({ deauth: true, next: null });
  });

  it("an ended grant is de-authorised, and the boundary endsAtMs === now counts as ended", () => {
    expect(decideGrant(grant({ endsAtMs: NOW - 1 }), live(NOW + 1e9), NOW)).toEqual({ deauth: true, next: null });
    expect(decideGrant(grant({ endsAtMs: NOW }), live(NOW + 1e9), NOW)).toEqual({ deauth: true, next: null });
  });

  it("one millisecond before the end is still live", () => {
    expect(decideGrant(grant({ endsAtMs: NOW + 1 }), live(NOW - 1), NOW).deauth).toBe(false);
  });

  it("a live grant on a still-enabled session with the same expiry is kept untouched", () => {
    const g = grant();
    expect(decideGrant(g, live(g.sessionExpiresAtMs), NOW)).toEqual({ deauth: false, next: null });
  });

  it("an earlier session expiry never shortens the grant", () => {
    expect(decideGrant(grant(), live(NOW + 1000), NOW)).toEqual({ deauth: false, next: null });
  });

  it("an extended session pushes endsAtMs to the new expiry plus grace", () => {
    const newExpiry = NOW + 3_600_000;
    expect(decideGrant(grant(), live(newExpiry), NOW)).toEqual({
      deauth: false,
      next: { endsAtMs: newExpiry + WIFI_GRACE_MS, closedSeenAtMs: null },
    });
  });

  it("an extension also clears a closedSeenAtMs left by an earlier close", () => {
    const newExpiry = NOW + 3_600_000;
    const g = grant({ closedSeenAtMs: NOW - 5000, endsAtMs: NOW + 60_000 });
    expect(decideGrant(g, live(newExpiry), NOW).next).toEqual({ endsAtMs: newExpiry + WIFI_GRACE_MS, closedSeenAtMs: null });
  });

  it("an ended grant stays ended even if the session was extended since", () => {
    expect(decideGrant(grant({ endsAtMs: NOW - 10 }), live(NOW + 3_600_000), NOW)).toEqual({ deauth: true, next: null });
  });

  it.each([
    ["missing", null],
    ["closed", { enabled: false, expiresAtMs: NOW + 3_600_000 }],
  ])("a %s session seen for the first time starts the grace countdown, without de-authorising yet", (_n, session) => {
    const g = grant({ endsAtMs: NOW + 3_600_000 + WIFI_GRACE_MS });
    expect(decideGrant(g, session, NOW)).toEqual({
      deauth: false,
      next: { endsAtMs: NOW + WIFI_GRACE_MS, closedSeenAtMs: NOW },
    });
  });

  it("closing never lengthens a grant that already ends sooner than now + grace", () => {
    const g = grant({ endsAtMs: NOW + 1000 });
    expect(decideGrant(g, null, NOW)).toEqual({ deauth: false, next: { endsAtMs: NOW + 1000, closedSeenAtMs: NOW } });
  });

  it("a session already seen closed is left alone, so the countdown does not restart", () => {
    const g = grant({ closedSeenAtMs: NOW - 60_000, endsAtMs: NOW - 60_000 + WIFI_GRACE_MS });
    expect(decideGrant(g, null, NOW)).toEqual({ deauth: false, next: null });
    expect(decideGrant(g, { enabled: false, expiresAtMs: 0 }, NOW)).toEqual({ deauth: false, next: null });
  });
});
