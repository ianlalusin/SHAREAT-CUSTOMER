import { createHash } from "node:crypto";

export type FasClient = {
  clientip: string;
  clientmac: string;
  gatewayname: string;
  hid: string;
  gatewayaddress: string;
  authdir: string;
  originurl: string;
};

const FIELDS = ["clientip", "clientmac", "gatewayname", "hid", "gatewayaddress", "authdir", "originurl"] as const;

/** Decode the base64 `fas` query param sent by openNDS. Null if malformed or any field is missing. */
export function parseFasParam(b64: string): FasClient | null {
  if (!/^[A-Za-z0-9+/_-]+={0,2}$/.test(b64)) return null;
  const kv: Record<string, string> = {};
  for (const part of Buffer.from(b64, "base64").toString("utf8").split(", ")) {
    const i = part.indexOf("=");
    if (i > 0) kv[part.slice(0, i)] = part.slice(i + 1);
  }
  kv.hid ||= kv.client_hid;
  // openNDS 10.3.1 does not send authdir in the fas blob (seen on a real router); its auth path is the default.
  kv.authdir ||= "opennds_auth";
  if (FIELDS.some((f) => !kv[f])) return null;
  try {
    kv.originurl = decodeURIComponent(kv.originurl);
  } catch {
    return null;
  }
  return Object.fromEntries(FIELDS.map((f) => [f, kv[f]])) as FasClient;
}

export function computeTok(hid: string, faskey: string): string {
  return createHash("sha256").update(hid + faskey).digest("hex");
}

// Router LAN is 10.77.0.0/16 only; optional :port.
const GATEWAY_RE = /^10\.77\.(\d{1,3})\.(\d{1,3})(?::\d+)?$/;

/** Router auth URL, or null if the gateway is outside 10.77.0.0/16 or authdir is unsafe. */
export function buildAuthUrl(c: FasClient, tok: string): string | null {
  const m = GATEWAY_RE.exec(c.gatewayaddress);
  if (!m || Number(m[1]) > 255 || Number(m[2]) > 255) return null;
  if (!/^[a-z_]+$/.test(c.authdir)) return null;
  const redir = /^https?:\/\//i.test(c.originurl) ? `&redir=${encodeURIComponent(c.originurl)}` : "";
  return `http://${c.gatewayaddress}/${c.authdir}/?tok=${encodeURIComponent(tok)}${redir}`;
}
