import { NextResponse } from "next/server";
import { getAdminDb } from "@/lib/firebase/admin";
import { requireStoreAccess, MANAGER_ROLES } from "@/lib/server/admin/access";
import type { WifiStatus } from "@/lib/server/wifi-status";

export const runtime = "nodejs";

/** Guest Wi-Fi routers of one branch and what each last reported. Secrets never leave this file. */
export async function GET(req: Request) {
  try {
    const storeId = String(new URL(req.url).searchParams.get("storeId") || "");
    if (!storeId) return NextResponse.json({ ok: false, error: "Missing storeId." }, { status: 400 });

    const gate = await requireStoreAccess(req, MANAGER_ROLES, storeId);
    if (!gate.ok) return NextResponse.json({ ok: false, error: gate.error }, { status: gate.status });

    const snap = await getAdminDb().collection("wifiRouters").where("storeId", "==", storeId).get();
    const routers = snap.docs.map((d) => {
      const x = d.data();
      return { gatewayName: String(x.gatewayName ?? d.id), status: (x.status ?? null) as WifiStatus | null };
    });
    return NextResponse.json({ ok: true, routers });
  } catch (e) {
    return NextResponse.json({ ok: false, error: e instanceof Error ? e.message : "Failed to load Wi-Fi status." }, { status: 500 });
  }
}
