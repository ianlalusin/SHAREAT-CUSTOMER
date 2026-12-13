import { NextResponse } from "next/server";
import { getAdminDb } from "@/lib/firebase/admin";
import { buildAuthUrl, computeTok, parseFasParam } from "@/lib/wifi/fas";
import { loadRouter, writeGrant } from "@/lib/server/wifi-routers";
import { checkWifiPin } from "@/lib/server/wifi-pin-check";
import { RATE_RULES, checkRateLimits, recordRateLimitFailures, tooManyAttempts, type RateHit } from "@/lib/server/rate-limit";

export const runtime = "nodejs";

const MAC_RE = /^[0-9a-f]{2}(:[0-9a-f]{2}){5}$/i;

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
  const hits: RateHit[] = [
    [RATE_RULES.wifiPinClient, `${gatewayName}:${client.clientmac.toLowerCase()}`],
    [RATE_RULES.wifiPinValue, `${gatewayName}:${pin}`],
    [RATE_RULES.wifiPinStore, gatewayName],
  ];
  const gate = await checkRateLimits(db, hits);
  if (!gate.ok) {
    const branch = await checkRateLimits(db, [[RATE_RULES.wifiPinStore, gatewayName]]);
    if (!branch.ok) console.error("[wifi] branch wrong-PIN ceiling hit", gatewayName);
    return tooManyAttempts(gate.retryAfterMs);
  }

  const nowMs = Date.now();
  const check = await checkWifiPin(db, { pin, storeId: router.storeId, nowMs });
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
