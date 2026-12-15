import { createHmac } from "node:crypto";
import type { Firestore } from "firebase-admin/firestore";

/** One guest connection. Times in ms, durations in seconds, data in kB. `m` is a keyed hash of the phone, never the MAC. */
export type UsageSession = { m: string; s: number; d: number; dn: number; up: number; t: string | null };
export type UsageDay = { storeId: string; gatewayName: string; day: string; sessions: Record<string, UsageSession> };
export type DaySummary = { day: string; connects: number; hours: number[]; durSec: number; downKb: number; upKb: number };

type Client = { mac: string; durationSec: number; downKb: number; upKb: number };

const MANILA_OFFSET_MS = 8 * 3_600_000; // Philippines has no daylight saving.
/** Router start times drift a few seconds between reports; this much drift is still the same connection. */
const MATCH_MS = 120_000;
/** Keeps one day's document far below Firestore's 1 MB limit. */
const MAX_SESSIONS_PER_DAY = 3000;
const MAX_CLIENTS = 200;
const MAC_RE = /^[0-9a-f]{2}(:[0-9a-f]{2}){5}$/i;
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const num = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : 0);

export const manilaDay = (ms: number): string => new Date(ms + MANILA_OFFSET_MS).toISOString().slice(0, 10);
export const manilaHour = (ms: number): number => new Date(ms + MANILA_OFFSET_MS).getUTCHours();
/** Newest last, ending with the day of `nowMs`. */
export function recentDays(nowMs: number, n: number): string[] {
  return Array.from({ length: n }, (_, i) => manilaDay(nowMs - (n - 1 - i) * 86_400_000));
}

const safe = (s: string) => s.replace(/[^A-Za-z0-9_-]/g, "-");
/** Store first, so one store's days can be fetched with a document-id range (no extra index needed). */
export const usageDocId = (storeId: string, day: string, gatewayName: string) => `${safe(storeId)}_${day}_${safe(gatewayName)}`;

/** Keyed hash: counts one phone once without storing anything that leads back to its MAC address. */
export const deviceKey = (secret: string, mac: string): string =>
  createHmac("sha256", secret).update(mac.toLowerCase()).digest("hex").slice(0, 12);

/** Lenient: bad rows are dropped. A phone that just joined (0 s) is picked up on the next report. */
export function parseUsageClients(rawStats: unknown): Client[] {
  if (!isObj(rawStats) || !Array.isArray(rawStats.clients)) return [];
  const out: Client[] = [];
  for (const c of rawStats.clients) {
    if (out.length >= MAX_CLIENTS) break;
    if (!isObj(c) || typeof c.mac !== "string" || !MAC_RE.test(c.mac)) continue;
    const durationSec = num(c.durationSec);
    if (durationSec <= 0) continue;
    out.push({ mac: c.mac.toLowerCase(), durationSec, downKb: num(c.downKb), upKb: num(c.upKb) });
  }
  return out;
}

/** Returns only the sessions that are new or changed. Numbers never go down; a connection keeps its first start time. */
export function mergeSessions(
  existing: Record<string, UsageSession>,
  incoming: UsageSession[],
): Record<string, UsageSession> {
  const changes: Record<string, UsageSession> = {};
  let count = Object.keys(existing).length;
  for (const n of incoming) {
    const pool = { ...existing, ...changes };
    const key = Object.keys(pool).find((k) => pool[k].m === n.m && Math.abs(pool[k].s - n.s) <= MATCH_MS);
    if (key) {
      const o = pool[key];
      changes[key] = { ...o, d: Math.max(o.d, n.d), dn: Math.max(o.dn, n.dn), up: Math.max(o.up, n.up), t: n.t ?? o.t };
    } else if (count < MAX_SESSIONS_PER_DAY) {
      changes[`${n.m}${n.s.toString(36)}`] = n;
      count++;
    }
  }
  return changes;
}

/** Saves this report's connections into the day documents they started on. Best effort: the caller catches. */
export async function recordUsage(
  db: Firestore,
  router: { gatewayName: string; storeId: string; sweepSecret: string },
  rawStats: unknown,
  nowMs: number,
  tableForMac: (mac: string) => string | null,
): Promise<void> {
  const byDay = new Map<string, UsageSession[]>();
  for (const c of parseUsageClients(rawStats)) {
    const s = nowMs - Math.round(c.durationSec * 1000);
    const list = byDay.get(manilaDay(s)) ?? [];
    list.push({ m: deviceKey(router.sweepSecret, c.mac), s, d: Math.round(c.durationSec), dn: c.downKb, up: c.upKb, t: tableForMac(c.mac) });
    byDay.set(manilaDay(s), list);
  }
  for (const [day, incoming] of byDay) {
    const ref = db.doc(`wifiUsage/${usageDocId(router.storeId, day, router.gatewayName)}`);
    const snap = await ref.get();
    const existing = snap.exists ? ((snap.data() as { sessions?: Record<string, UsageSession> }).sessions ?? {}) : {};
    const changes = mergeSessions(existing, incoming);
    if (Object.keys(changes).length) {
      await ref.set({ storeId: router.storeId, gatewayName: router.gatewayName, day, sessions: changes }, { merge: true });
    }
  }
}

export function summarizeDay(day: string, docs: UsageDay[]): DaySummary {
  const out: DaySummary = { day, connects: 0, hours: Array(24).fill(0), durSec: 0, downKb: 0, upKb: 0 };
  for (const doc of docs) {
    for (const s of Object.values(doc.sessions ?? {})) {
      out.connects++;
      out.hours[manilaHour(s.s)]++;
      out.durSec += s.d;
      out.downKb += s.dn;
      out.upKb += s.up;
    }
  }
  return out;
}
