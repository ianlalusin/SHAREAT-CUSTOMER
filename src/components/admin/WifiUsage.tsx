"use client";

import { useCallback, useEffect, useState } from "react";
import { getAuth } from "firebase/auth";
import { Bar, BarChart, CartesianGrid, XAxis, YAxis } from "recharts";

import { Card, CardContent } from "@/components/ui/card";
import { ChartContainer, ChartTooltip, ChartTooltipContent, type ChartConfig } from "@/components/ui/chart";
import type { DaySummary } from "@/lib/server/wifi-usage";

const REFRESH_MS = 120_000;
const config = { connects: { label: "Connections", color: "hsl(var(--primary))" } } satisfies ChartConfig;

const dur = (sec: number) => (sec >= 3600 ? `${Math.floor(sec / 3600)}h ${Math.floor((sec % 3600) / 60)}m` : `${Math.round(sec / 60)}m`);
/** Average download rate of the phones: data received divided by time online. */
const rate = (downKb: number, durSec: number) => {
  if (durSec <= 0) return "—";
  const kbps = (downKb * 8) / durSec;
  return kbps >= 1000 ? `${(kbps / 1000).toFixed(1)} Mbps` : `${Math.round(kbps)} kbps`;
};
const shortDay = (day: string) => `${Number(day.slice(5, 7))}/${Number(day.slice(8, 10))}`;
const hourLabel = (h: number) => (h === 0 ? "12a" : h < 12 ? `${h}a` : h === 12 ? "12p" : `${h - 12}p`);

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-xl border p-3">
      <p className="text-xs uppercase text-muted-foreground">{label}</p>
      <p className="text-xl font-black">{value}</p>
    </div>
  );
}

function Bars({ data, xKey, tick }: { data: Record<string, number | string>[]; xKey: string; tick?: (v: string | number) => string }) {
  return (
    <ChartContainer config={config} className="aspect-auto h-48 w-full">
      <BarChart data={data}>
        <CartesianGrid vertical={false} />
        <XAxis dataKey={xKey} tickLine={false} axisLine={false} interval="preserveStartEnd" tickFormatter={tick} />
        <YAxis allowDecimals={false} width={28} tickLine={false} axisLine={false} />
        <ChartTooltip content={<ChartTooltipContent hideLabel />} />
        <Bar dataKey="connects" fill="var(--color-connects)" radius={4} />
      </BarChart>
    </ChartContainer>
  );
}

export function WifiUsage({ storeId }: { storeId: string }) {
  const [days, setDays] = useState<DaySummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    const user = getAuth().currentUser;
    if (!user || !storeId) return;
    try {
      const res = await fetch(`/api/admin/wifi-usage?storeId=${encodeURIComponent(storeId)}`, {
        headers: { Authorization: `Bearer ${await user.getIdToken()}` },
        cache: "no-store",
      });
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.ok) throw new Error(json?.error || "Could not load Wi-Fi usage.");
      setDays(json.days as DaySummary[]);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not load Wi-Fi usage.");
    }
  }, [storeId]);

  useEffect(() => {
    setDays(null);
    load();
    const t = setInterval(load, REFRESH_MS);
    return () => clearInterval(t);
  }, [load]);

  if (error) return <p role="alert" className="text-sm text-destructive">{error}</p>;
  if (!days) return null;
  return <UsageView days={days} />;
}

export function UsageView({ days }: { days: DaySummary[] }) {
  const today = days[days.length - 1];
  const total = days.reduce((a, d) => ({ c: a.c + d.connects, s: a.s + d.durSec, k: a.k + d.downKb }), { c: 0, s: 0, k: 0 });
  const hourly = today.hours.map((connects, h) => ({ hour: hourLabel(h), connects }));
  const daily = days.map((d) => ({ day: d.day, connects: d.connects }));

  return (
    <Card>
      <CardContent className="space-y-4 p-4">
        <h2 className="text-lg font-black">Usage</h2>
        <div className="grid grid-cols-3 gap-2">
          <Stat label="Connects today" value={String(today.connects)} />
          <Stat label="Avg time online" value={today.connects ? dur(today.durSec / today.connects) : "—"} />
          <Stat label="Avg download rate" value={rate(today.downKb, today.durSec)} />
        </div>
        <div>
          <p className="mb-1 text-sm font-semibold">Connections by hour, today</p>
          <Bars data={hourly} xKey="hour" />
        </div>
        <div>
          <p className="mb-1 text-sm font-semibold">Connections per day, last {days.length} days</p>
          <Bars data={daily} xKey="day" tick={(v) => shortDay(String(v))} />
          <p className="mt-1 text-xs text-muted-foreground">
            {days.length}-day average: {(total.c / days.length).toFixed(1)} connects a day
            {total.c ? ` · ${dur(total.s / total.c)} online · ${rate(total.k, total.s)} download` : ""}. Counting started when this screen went live. Times are Manila time.
          </p>
        </div>
      </CardContent>
    </Card>
  );
}
