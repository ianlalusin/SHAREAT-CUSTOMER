"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { getAuth } from "firebase/auth";
import { ArrowLeft, Loader2, Wifi } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useStaffSession } from "@/components/admin/useStaffSession";
import { WifiUsage } from "@/components/admin/WifiUsage";
import { routerHealth, type Health } from "@/lib/wifi-health";
import type { WifiStatus } from "@/lib/server/wifi-status";

type RouterRow = { gatewayName: string; status: WifiStatus | null };

const POLL_MS = 30_000;
const mins = (ms: number) => Math.max(0, Math.floor(ms / 60_000));
const mb = (kb: number) => (kb / 1024).toFixed(1);
const dur = (sec: number) => (sec >= 3600 ? `${Math.floor(sec / 3600)}h ${Math.floor((sec % 3600) / 60)}m` : `${Math.floor(sec / 60)}m`);

function badge(h: Health, s: WifiStatus | null, now: number) {
  if (h === "ok") return <Badge className="bg-green-600 hover:bg-green-600">Online</Badge>;
  if (h === "problem") return <Badge variant="destructive">Problem: login program or guest internet is off</Badge>;
  if (h === "quiet") return <Badge variant="destructive">No report for {mins(now - (s?.lastReportAtMs ?? now))} min</Badge>;
  return <Badge variant="secondary">No report yet</Badge>;
}

export default function AdminWifiPage() {
  const router = useRouter();
  const { loading, stores, storeId, setStoreId } = useStaffSession();
  const [routers, setRouters] = useState<RouterRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());

  const load = useCallback(async () => {
    const user = getAuth().currentUser;
    if (!user || !storeId) return;
    try {
      const res = await fetch(`/api/admin/wifi-status?storeId=${encodeURIComponent(storeId)}`, {
        headers: { Authorization: `Bearer ${await user.getIdToken()}` },
        cache: "no-store",
      });
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.ok) throw new Error(json?.error || "Could not load Wi-Fi status.");
      setRouters(json.routers as RouterRow[]);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not load Wi-Fi status.");
    }
    setNow(Date.now());
  }, [storeId]);

  useEffect(() => {
    setRouters(null);
    load();
    const t = setInterval(load, POLL_MS);
    return () => clearInterval(t);
  }, [load]);

  if (loading) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-zinc-50">
        <Loader2 className="h-10 w-10 animate-spin text-primary" />
      </div>
    );
  }

  return (
    <main className="mx-auto min-h-screen max-w-[980px] space-y-6 p-6">
      <div className="flex items-center gap-3">
        <Button variant="ghost" size="icon" className="h-11 w-11" onClick={() => router.push("/admin")}>
          <ArrowLeft className="h-5 w-5" />
        </Button>
        <h1 className="flex items-center gap-2 text-2xl font-black">
          <Wifi className="h-6 w-6" /> Wi-Fi monitor
        </h1>
      </div>

      {stores.length > 1 && (
        <Select value={storeId} onValueChange={setStoreId}>
          <SelectTrigger className="h-12 w-full rounded-2xl">
            <SelectValue placeholder="Select store" />
          </SelectTrigger>
          <SelectContent>
            {stores.map((s) => (
              <SelectItem key={s.storeId} value={s.storeId}>
                {s.name || s.storeId}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      )}

      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      {!routers && !error && <Loader2 className="h-6 w-6 animate-spin text-primary" />}
      {routers?.length === 0 && <p className="text-sm text-muted-foreground">No Wi-Fi router is set up for this branch.</p>}

      {routers?.map((r) => {
        const h = routerHealth(r.status, now);
        const s = r.status;
        return (
          <Card key={r.gatewayName}>
            <CardContent className="space-y-3 p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-lg font-black">{r.gatewayName}</h2>
                {badge(h, s, now)}
              </div>
              {s ? (
                <>
                  <p className="text-sm text-muted-foreground">
                    Last report {mins(now - s.lastReportAtMs)} min ago · router up {dur(s.uptimeSec)} · {s.clients.length} phone
                    {s.clients.length === 1 ? "" : "s"} connected
                  </p>
                  {s.clients.length === 0 ? (
                    <p className="text-sm text-muted-foreground">No phones connected.</p>
                  ) : (
                    <div className="overflow-x-auto">
                      <table className="w-full text-left text-sm">
                        <thead className="text-xs uppercase text-muted-foreground">
                          <tr><th className="py-1 pr-3">Device</th><th className="pr-3">Table</th><th className="pr-3">Connected</th><th>Data (down / up)</th></tr>
                        </thead>
                        <tbody>
                          {s.clients.map((c, i) => (
                            <tr key={`${c.id}-${i}`} className="border-t">
                              <td className="py-1.5 pr-3 font-mono">…{c.id}</td>
                              <td className="pr-3">{c.table ?? "—"}</td>
                              <td className="pr-3">{dur(c.connectedSec)}</td>
                              <td>{mb(c.downKb)} / {mb(c.upKb)} MB</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </>
              ) : (
                <p className="text-sm text-muted-foreground">The router has not sent a report yet.</p>
              )}
            </CardContent>
          </Card>
        );
      })}
      {storeId && <WifiUsage storeId={storeId} />}
    </main>
  );
}
