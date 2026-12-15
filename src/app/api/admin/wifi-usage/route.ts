import { NextResponse } from "next/server";
import { FieldPath } from "firebase-admin/firestore";
import { getAdminDb } from "@/lib/firebase/admin";
import { requireStoreAccess, MANAGER_ROLES } from "@/lib/server/admin/access";
import { recentDays, summarizeDay, usageDocId, type UsageDay } from "@/lib/server/wifi-usage";

export const runtime = "nodejs";

const DAYS = 14;

/** Connections per hour and per day for one branch, from the day records the router reports build up. */
export async function GET(req: Request) {
  try {
    const storeId = String(new URL(req.url).searchParams.get("storeId") || "");
    if (!storeId) return NextResponse.json({ ok: false, error: "Missing storeId." }, { status: 400 });

    const gate = await requireStoreAccess(req, MANAGER_ROLES, storeId);
    if (!gate.ok) return NextResponse.json({ ok: false, error: gate.error }, { status: gate.status });

    const days = recentDays(Date.now(), DAYS);
    // Document ids start with the store, then the day, so a range on the id finds this store's days.
    const snap = await getAdminDb()
      .collection("wifiUsage")
      .where(FieldPath.documentId(), ">=", usageDocId(storeId, days[0], ""))
      .where(FieldPath.documentId(), "<=", `${usageDocId(storeId, days[DAYS - 1], "")}`)
      .get();
    const docs = snap.docs.map((d) => d.data() as UsageDay).filter((d) => d.storeId === storeId);
    return NextResponse.json({
      ok: true,
      days: days.map((day) => summarizeDay(day, docs.filter((d) => d.day === day))),
    });
  } catch (e) {
    return NextResponse.json({ ok: false, error: e instanceof Error ? e.message : "Failed to load Wi-Fi usage." }, { status: 500 });
  }
}
