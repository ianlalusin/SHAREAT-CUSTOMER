"use client";

import { useState, type FormEvent } from "react";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

const SERVER_ERROR = "Something went wrong, please try again. / May nangyaring mali, pakisubukan ulit.";
const INVALID_LINK = "Wi-Fi login link is invalid. Please disconnect and reconnect to the Wi-Fi.";

export function WifiLoginForm({ fas }: { fas: string }) {
  const [pin, setPin] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const [continueUrl, setContinueUrl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(fas ? null : INVALID_LINK);

  const onSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!fas || !pin || submitting) return;
    setSubmitting(true);
    setError(null);
    try {
      const res = await fetch("/api/wifi/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ fas, pin }),
      });
      const json = await res.json().catch(() => null);
      if (res.ok && json?.ok && typeof json.redirectUrl === "string") {
        setConnecting(true);
        setContinueUrl(json.redirectUrl); // some captive-portal browsers block scripted redirects
        window.location.assign(json.redirectUrl);
        return;
      }
      setError(
        res.status === 404 ? "Invalid or expired PIN."
        : res.status === 429 ? "Too many tries. Please wait a few minutes."
        : res.status >= 500 ? SERVER_ERROR
        : INVALID_LINK
      );
    } catch {
      setError(INVALID_LINK);
    }
    setSubmitting(false);
  };

  return (
    <main className="min-h-screen bg-zinc-50 px-4 py-10">
      <div className="max-w-md mx-auto space-y-5">
        <div className="text-center space-y-2">
          <div className="mx-auto h-24 w-24 rounded-full bg-white p-2 shadow-md">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src="/icons/logo.png" alt="SharEat" className="h-full w-full rounded-full object-contain" />
          </div>
          <h1 className="text-xl font-black">Welcome to SharEat Customer Wifi</h1>
          <p className="text-sm text-muted-foreground">Put your 6-character code from the printed QR</p>
        </div>

        <Card>
          <CardContent className="p-4">
            <form onSubmit={onSubmit} className="space-y-4">
              <div className="space-y-2">
                <Label htmlFor="wifi-pin" className="sr-only">Code from the printed QR</Label>
                <Input
                  id="wifi-pin"
                  value={pin}
                  onChange={(e) => setPin(e.target.value.replace(/[^0-9A-Z]/gi, "").toUpperCase())}
                  autoCapitalize="characters"
                  autoComplete="off"
                  autoCorrect="off"
                  spellCheck={false}
                  inputMode="text"
                  maxLength={6}
                  disabled={!fas || connecting}
                  className="h-14 text-center font-mono text-2xl font-black tracking-widest md:text-2xl"
                />
              </div>

              {error && <p role="alert" className="text-sm text-destructive text-center">{error}</p>}

              {continueUrl && (
                <div className="space-y-2 text-center">
                  <Button asChild size="lg" className="h-12 w-full text-base">
                    <a href={continueUrl}>Tap Here to Continue</a>
                  </Button>
                  <p className="text-sm text-muted-foreground">
                    (or go to{" "}
                    <a href={`https://customer.shareat.net/?pin=${encodeURIComponent(pin)}`} className="font-semibold text-primary underline">
                      customer.shareat.net
                    </a>
                    )
                  </p>
                </div>
              )}

              <Button
                type="submit"
                size="lg"
                className="h-12 w-full text-base"
                disabled={!fas || !pin || submitting || connecting}
              >
                {connecting ? "Connecting…" : submitting ? <Loader2 className="h-4 w-4 animate-spin" /> : "Connect"}
              </Button>
            </form>
          </CardContent>
        </Card>

        <p className="text-center text-xs text-muted-foreground">
          Fair use: free Wi-Fi for guests dining with us. Speed is shared and limited, so please no large downloads
          or illegal use. Access ends about 15 minutes after your table closes.
        </p>
      </div>
    </main>
  );
}
