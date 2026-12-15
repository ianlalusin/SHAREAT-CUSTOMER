import { NextResponse } from "next/server";
import { timingSafeEqual } from "node:crypto";
import { getAdminDb } from "@/lib/firebase/admin";
import { grantId, loadRouter, type Grant } from "@/lib/server/wifi-routers";
import { decideGrant, type GrantSession } from "@/lib/server/wifi-grant-decision";
import { buildStatus } from "@/lib/server/wifi-status";
import { recordUsage } from "@/lib/server/wifi-usage";

export const runtime = "nodejs";

const MAC_RE = /^[0-9a-f]{2}(:[0-9a-f]{2}){5}$/i;
const MAX_MACS = 200;

const bad = (msg: string, status = 400) => NextResponse.json({ ok: false, error: msg }, { status });
const unauthorized = () => bad("Unauthorized", 401);

function secretMatches(header: string | null, secret: string): boolean {
  const m = /^Bearer (.*)$/.exec(header ?? "");
  if (!m) return false;
  const a = Buffer.from(m[1]);
  const b = Buffer.from(secret);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** The router cron posts the phones it has online; the answer is the ones to de-authorise. */
export async function POST(req: Request) {
  let body: { gatewayName?: unknown; macs?: unknown; stats?: unknown };
  try {
    body = await req.json();
  } catch {
    return bad("Invalid JSON body.");
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) return bad("Invalid request.");
  const { gatewayName, macs } = body;
  if (typeof gatewayName !== "string" || !Array.isArray(macs) || macs.length > MAX_MACS) return bad("Invalid request.");
  if (!macs.every((m) => typeof m === "string" && MAC_RE.test(m))) return bad("Invalid request.");

  const db = getAdminDb();
  const router = await loadRouter(db, gatewayName);
  // Unknown gateway and wrong secret look the same.
  if (!router || !secretMatches(req.headers.get("authorization"), router.sweepSecret)) return unauthorized();

  const list = [...new Set((macs as string[]).map((m) => m.toLowerCase()))];
  const nowMs = Date.now();
  // The monitor screen's data. Best effort: it must never change the answer the router gets.
  const saveStatus = async (tableForMac: (mac: string) => string | null) => {
    try {
      const status = buildStatus(body.stats, nowMs, tableForMac);
      if (status) await db.doc(`wifiRouters/${router.gatewayName}`).update({ status });
    } catch (e) {
      console.error("wifi status write failed", e instanceof Error ? e.message : "unknown");
    }
    // The usage graphs' data, kept separately so one failing never blocks the other.
    try {
      await recordUsage(db, router, body.stats, nowMs, tableForMac);
    } catch (e) {
      console.error("wifi usage write failed", e instanceof Error ? e.message : "unknown");
    }
  };
  if (list.length === 0) {
    await saveStatus(() => null);
    return NextResponse.json({ deauth: [] });
  }

  const grantRefs = list.map((mac) => db.doc(`wifiGrants/${grantId(router.gatewayName, mac)}`));
  const grants = await Promise.all(grantRefs.map(async (r) => {
    const s = await r.get();
    return s.exists ? (s.data() as Grant) : null;
  }));

  // One read per distinct table session, however many phones share it.
  const sessionIds = [...new Set(grants.flatMap((g) => (g ? [g.sessionId] : [])))];
  const sessions = new Map<string, GrantSession | null>();
  const tables = new Map<string, string | null>();
  await Promise.all(sessionIds.map(async (id) => {
    const s = await db.doc(`stores/${router.storeId}/activeSessions/${id}`).get();
    const d = s.exists ? s.data() : null;
    tables.set(id, d && typeof d.tableDisplayName === "string" && d.tableDisplayName ? d.tableDisplayName : null);
    sessions.set(id, d ? { enabled: d.customerAccessEnabled === true, expiresAtMs: typeof d.customerAccessExpiresAtMs === "number" ? d.customerAccessExpiresAtMs : 0 } : null);
  }));

  const decisions = grants.map((g) => decideGrant(g, g ? (sessions.get(g.sessionId) ?? null) : null, nowMs));
  await Promise.all(decisions.map((d, i) => (d.next ? grantRefs[i].update(d.next) : null)));
  await saveStatus((mac) => {
    const g = grants[list.indexOf(mac)];
    return g ? (tables.get(g.sessionId) ?? null) : null;
  });
  return NextResponse.json({ deauth: list.filter((_, i) => decisions[i].deauth) });
}
