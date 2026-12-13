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

export async function loadRouter(db: Firestore, gatewayName: string): Promise<RouterRecord | null> {
  const snap = await db.doc(`wifiRouters/${gatewayName}`).get();
  return snap.exists ? (snap.data() as RouterRecord) : null;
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
