/** What the router last told us about itself. Stored on the router's own (server-only) doc. */
export type WifiClientStatus = { id: string; table: string | null; connectedSec: number; downKb: number; upKb: number };
export type WifiStatus = {
  lastReportAtMs: number;
  openndsUp: boolean;
  internetOn: boolean;
  watchdogOff: boolean;
  uptimeSec: number;
  clients: WifiClientStatus[];
};

const MAC_RE = /^[0-9a-f]{2}(:[0-9a-f]{2}){5}$/i;
const MAX_CLIENTS = 200;

/** Short device label: the last two bytes only, so the full MAC address is never stored. */
export const last4 = (mac: string): string => mac.toLowerCase().split(":").slice(-2).join("");

const num = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : 0);
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

/** Lenient on purpose: anything odd becomes 0/false/dropped; only a non-object is refused (null). */
export function buildStatus(rawStats: unknown, nowMs: number, tableForMac: (mac: string) => string | null): WifiStatus | null {
  if (!isObj(rawStats)) return null;
  const rows = Array.isArray(rawStats.clients) ? rawStats.clients : [];
  const clients: WifiClientStatus[] = [];
  for (const c of rows) {
    if (clients.length >= MAX_CLIENTS) break;
    if (!isObj(c) || typeof c.mac !== "string" || !MAC_RE.test(c.mac)) continue;
    clients.push({
      id: last4(c.mac),
      table: tableForMac(c.mac.toLowerCase()),
      connectedSec: num(c.durationSec),
      downKb: num(c.downKb),
      upKb: num(c.upKb),
    });
  }
  return {
    lastReportAtMs: nowMs,
    openndsUp: rawStats.openndsUp === true,
    internetOn: rawStats.internetOn === true,
    watchdogOff: rawStats.watchdogOff === true,
    uptimeSec: num(rawStats.uptimeSec),
    clients,
  };
}
