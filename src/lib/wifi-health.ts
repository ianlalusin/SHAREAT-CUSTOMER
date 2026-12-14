import type { WifiStatus } from "@/lib/server/wifi-status";

/** The router reports every 2 minutes; this many minutes of silence is "gone quiet". */
export const QUIET_AFTER_MS = 600_000;

export type Health = "ok" | "problem" | "quiet" | "never";

export function routerHealth(status: WifiStatus | null, nowMs: number): Health {
  if (!status) return "never";
  if (nowMs - status.lastReportAtMs > QUIET_AFTER_MS) return "quiet";
  return !status.openndsUp || !status.internetOn || status.watchdogOff ? "problem" : "ok";
}
