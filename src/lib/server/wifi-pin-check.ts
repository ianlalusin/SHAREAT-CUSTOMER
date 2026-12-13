import type { Firestore } from "firebase-admin/firestore";
import { loadAndValidateSessionAccess } from "@/lib/server/customer-session-access";

export type WifiPinResult =
  | { ok: true; sessionId: string; sessionExpiresAtMs: number }
  | { ok: false; reason: "invalid" | "wrong_branch" | "expired" };

/**
 * Read-only table-PIN check for the Wi-Fi portal. Unlike exchange-pin it never
 * claims a participant slot, never mints a token and never writes, so Wi-Fi
 * logins are not capped by the app's guest limit.
 */
export async function checkWifiPin(
  db: Firestore,
  a: { pin: string; storeId: string; nowMs: number }
): Promise<WifiPinResult> {
  const pin = (a.pin || "").trim().toUpperCase();
  if (!pin) return { ok: false, reason: "invalid" };

  const snap = await db.doc(`pinRegistry/${pin}`).get();
  if (!snap.exists) return { ok: false, reason: "invalid" };

  const d = snap.data() as Record<string, unknown>;
  const storeId = String(d.storeId || "");
  const sessionId = String(d.sessionId || "");
  if (!storeId || !sessionId || d.status !== "active") return { ok: false, reason: "invalid" };
  if (storeId !== a.storeId) return { ok: false, reason: "wrong_branch" };

  const pinExpiresAtMs = Number(d.expiresAtMs || 0);
  if (!pinExpiresAtMs || pinExpiresAtMs <= a.nowMs) return { ok: false, reason: "expired" };

  try {
    const s = await loadAndValidateSessionAccess(db, storeId, sessionId);
    return { ok: true, sessionId, sessionExpiresAtMs: s.customerAccessExpiresAtMs };
  } catch (e) {
    // Only "session missing/closed/expired" counts as a bad PIN; an outage must surface as an error.
    const status = (e as { httpStatus?: number } | null)?.httpStatus;
    if (status === 404 || status === 403) return { ok: false, reason: "expired" };
    throw e;
  }
}
