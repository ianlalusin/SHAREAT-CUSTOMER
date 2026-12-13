import { NextResponse } from "next/server";
import { getAdminDb } from "@/lib/firebase/admin";
import { buildAuthUrl, computeTok, parseFasParam } from "@/lib/wifi/fas";
import { loadRouter, writeGrant } from "@/lib/server/wifi-routers";
import { checkWifiPin } from "@/lib/server/wifi-pin-check";
import { RATE_RULES, checkRateLimits, recordRateLimitFailures, tooManyAttempts, type RateHit } from "@/lib/server/rate-limit";

export const runtime = "nodejs";

const MAC_RE = /^[0-9a-f]{2}(:[0-9a-f]{2}){5}$/i;
// POS issues 6 characters from A-Z2-9; this allows a little slack either side.
const PIN_RE = /^[A-Z0-9]{4,12}$/;

function bad(msg: string, status = 400) {
  return NextResponse.json({ ok: false, error: msg }, { status });
}

export async function POST(req: Request) {
  let body: { fas?: unknown; pin?: unknown };
  try {
    body = await req.json();
  } catch {
    return bad("Invalid JSON body.");
  }
  if (typeof body?.fas !== "string" || typeof body?.pin !== "string") return bad("Invalid request.");
  const pin = body.pin.trim().toUpperCase();
  if (!pin) return bad("PIN is required.");
  if (body.fas.length > 4096) return bad("Invalid request.");

  // URL query decoding turns base64 "+" into a space.
  const client = parseFasParam(body.fas.replace(/ /g, "+"));
  if (!client || !MAC_RE.test(client.clientmac)) return bad("Invalid request.");

  const db = getAdminDb();
  const router = await loadRouter(db, client.gatewayname);
  if (!router) return bad("Invalid request.");

  // Wrong PINs only, keyed by phone, PIN and branch: every diner shares one public IP.
  const gatewayName = router.gatewayName;
  // A malformed PIN is never used as a bucket key or sent to Firestore; it counts against the phone only.
  const pinWellFormed = PIN_RE.test(pin);
  const clientHit: RateHit = [RATE_RULES.wifiPinClient, `${gatewayName}:${client.clientmac.toLowerCase()}`];
  const hits: RateHit[] = pinWellFormed
    ? [clientHit, [RATE_RULES.wifiPinValue, `${gatewayName}:${pin}`], [RATE_RULES.wifiPinStore, gatewayName]]
    : [clientHit];
  const gate = await checkRateLimits(db, hits);
  if (!gate.ok) {
    const branch = await checkRateLimits(db, [[RATE_RULES.wifiPinStore, gatewayName]]);
    if (!branch.ok) console.error("[wifi] branch wrong-PIN ceiling hit", gatewayName);
    return tooManyAttempts(gate.retryAfterMs);
  }

  if (!pinWellFormed) {
    await recordRateLimitFailures(db, hits);
    return bad("Invalid or expired PIN.", 404);
  }

  const nowMs = Date.now();
  let check;
  try {
    check = await checkWifiPin(db, { pin, storeId: router.storeId, nowMs });
  } catch (e) {
    // Storage trouble is not a wrong PIN: no failure is recorded.
    console.error("[wifi] PIN check failed", e);
    return bad("Something went wrong. Please try again.", 500);
  }
  if (!check.ok) {
    await recordRateLimitFailures(db, hits);
    return bad("Invalid or expired PIN.", 404);
  }

  // Build the URL first so a bad gateway/authdir never leaves a grant behind.
  const redirectUrl = buildAuthUrl(client, computeTok(client.hid, router.faskey));
  if (!redirectUrl) return bad("Invalid request.");

  await writeGrant(db, router, client.clientmac, check.sessionId, check.sessionExpiresAtMs, nowMs);
  return NextResponse.json({ ok: true, redirectUrl });
}
