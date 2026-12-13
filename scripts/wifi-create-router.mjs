// Creates wifiRouters/{gatewayName} and prints the router-side config lines.
// Usage: node scripts/wifi-create-router.mjs <storeId> <gatewayName> [--dry-run]
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";

const argv = process.argv.slice(2);
const dryRun = argv.includes("--dry-run");
const [storeId, gatewayName, ...extra] = argv.filter((a) => a !== "--dry-run");

if (!storeId || !gatewayName || extra.length || !/^[A-Za-z0-9_-]{1,64}$/.test(storeId) || !/^[a-z0-9-]{3,40}$/.test(gatewayName)) {
  console.error("usage: node scripts/wifi-create-router.mjs <storeId: A-Za-z0-9_-> <gatewayName: ^[a-z0-9-]{3,40}$ (subset of ^[A-Za-z0-9_-]{1,64}$)> [--dry-run]");
  process.exit(2);
}

// Same project the app uses (src/lib/firebase/admin.ts), so loadRouter finds the record.
const projectId = process.env.GCLOUD_PROJECT || process.env.FIREBASE_PROJECT_ID || "shareat-hub-v2";
console.error(`Firebase project: ${projectId}`);

if (dryRun) {
  console.log(`DRY RUN: would create wifiRouters/${gatewayName} for store ${storeId}`);
  process.exit(0);
}

const { initializeApp, applicationDefault, cert } = await import("firebase-admin/app");
const { getFirestore } = await import("firebase-admin/firestore");

// Same order as loadCredential() in src/lib/firebase/admin.ts. Never echo key contents or paths.
const CRED_HINT = "No usable credentials: set SERVICE_ACCOUNT_KEY_JSON or SERVICE_ACCOUNT_KEY_PATH / FIREBASE_ADMIN_SA_PATH, or run: gcloud auth application-default login";
function loadCredential() {
  try {
    if (process.env.SERVICE_ACCOUNT_KEY_JSON) return cert(JSON.parse(process.env.SERVICE_ACCOUNT_KEY_JSON));
    const saPath = process.env.SERVICE_ACCOUNT_KEY_PATH || process.env.FIREBASE_ADMIN_SA_PATH;
    if (saPath) return cert(JSON.parse(readFileSync(saPath, "utf8")));
    return applicationDefault();
  } catch {
    console.error(CRED_HINT);
    process.exit(4);
  }
}

// Same generator as generateRouterSecrets() in src/lib/server/wifi-routers.ts.
const faskey = randomBytes(16).toString("hex");
const sweepSecret = randomBytes(16).toString("hex");

try {
  initializeApp({ credential: loadCredential(), projectId });
  // create() fails if the doc exists, so an existing router is never overwritten.
  await getFirestore().doc(`wifiRouters/${gatewayName}`).create({ gatewayName, storeId, faskey, sweepSecret, createdAtMs: Date.now() });
} catch (e) {
  const msg = String(e?.message ?? e);
  if (e?.code === 6 || /ALREADY_EXISTS/.test(msg)) {
    console.error(`wifiRouters/${gatewayName} already exists; not overwritten.`);
    process.exit(3);
  }
  if (/default credentials|Could not load/i.test(msg)) {
    console.error(CRED_HINT);
    process.exit(4);
  }
  console.error(`Failed: ${msg}`);
  process.exit(1);
}

console.error("Copy these three lines into /etc/shareat/router.env on the router now; they are not shown again.");
console.log(`GATEWAY_NAME=${gatewayName}\nFASKEY=${faskey}\nSWEEP_SECRET=${sweepSecret}`);
