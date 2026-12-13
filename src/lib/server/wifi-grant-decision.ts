import { WIFI_GRACE_MS, type Grant } from "@/lib/server/wifi-routers";

export type GrantSession = { enabled: boolean; expiresAtMs: number };
export type GrantDecision = { deauth: boolean; next: Pick<Grant, "endsAtMs" | "closedSeenAtMs"> | null };

/** Decides whether a phone stays online. `next` is what to write back, or null when nothing changed. */
export function decideGrant(g: Grant | null, session: GrantSession | null, nowMs: number): GrantDecision {
  if (!g || g.endsAtMs <= nowMs) return { deauth: true, next: null }; // an ended grant stays ended, even if the table was extended

  if (!session || session.enabled !== true) {
    if (g.closedSeenAtMs !== null) return { deauth: false, next: null }; // the countdown must not restart
    return { deauth: false, next: { endsAtMs: Math.min(g.endsAtMs, nowMs + WIFI_GRACE_MS), closedSeenAtMs: nowMs } };
  }

  const wanted = session.expiresAtMs + WIFI_GRACE_MS;
  if (wanted > g.endsAtMs) return { deauth: false, next: { endsAtMs: wanted, closedSeenAtMs: null } };
  return { deauth: false, next: null };
}
