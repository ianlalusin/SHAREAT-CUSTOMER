import { createHash, randomBytes } from "node:crypto";
import type { Firestore } from "firebase-admin/firestore";

/** How long a phone stays online after its table session ends. */
export const WIFI_GRACE_MS = 15 * 60_000;

export type RouterRecord = { gatewayName: string; storeId: string; faskey: string; sweepSecret: string };

export type Grant = {
  gatewayName: string;
  storeId: string;
  sessionId: string;
  sessionExpiresAtMs: number;
  endsAtMs: number;
  closedSeenAtMs: number | null;
  createdAtMs: number;
};

/** Router names go into a Firestore path, so only plain characters are allowed (no "." or "/"). */
export const GATEWAY_NAME_RE = /^[A-Za-z0-9_-]{1,64}$/;

export async function loadRouter(db: Firestore, gatewayName: string): Promise<RouterRecord | null> {
  // The name comes from router query params and goes into a Firestore path.
  if (!GATEWAY_NAME_RE.test(gatewayName)) return null;
  const snap = await db.doc(`wifiRouters/${gatewayName}`).get();
  if (!snap.exists) return null;
  const d = snap.data();
  const ok = (v: unknown) => typeof v === "string" && v !== "";
  if (!d || d.gatewayName !== gatewayName || !ok(d.storeId) || !ok(d.faskey) || !ok(d.sweepSecret)) return null;
  return { gatewayName: d.gatewayName, storeId: d.storeId, faskey: d.faskey, sweepSecret: d.sweepSecret };
}

/** Hashed so the raw MAC address is never stored. */
export function grantId(gatewayName: string, mac: string): string {
  return createHash("sha256").update(`${gatewayName}:${mac.toLowerCase()}`).digest("hex");
}

export async function writeGrant(
  db: Firestore,
  r: RouterRecord,
  mac: string,
  sessionId: string,
  sessionExpiresAtMs: number,
  nowMs: number,
): Promise<Grant> {
  const grant: Grant = {
    gatewayName: r.gatewayName,
    storeId: r.storeId,
    sessionId,
    sessionExpiresAtMs,
    endsAtMs: sessionExpiresAtMs + WIFI_GRACE_MS,
    closedSeenAtMs: null,
    createdAtMs: nowMs,
  };
  await db.doc(`wifiGrants/${grantId(r.gatewayName, mac)}`).set(grant);
  return grant;
}

export function generateRouterSecrets(): { faskey: string; sweepSecret: string } {
  return { faskey: randomBytes(16).toString("hex"), sweepSecret: randomBytes(16).toString("hex") };
}
