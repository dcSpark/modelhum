import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { generateDeviceKeys, fromB64, toB64, sha256Hex } from "@modelhum/protocol";
import { openDb } from "./db.ts";
import { dirMailer } from "./mail.ts";
import { createRelay } from "./relay.ts";
import type { ResponseKey } from "./http.ts";

function env(name: string, fallback?: string): string {
  const v = process.env[name] ?? fallback;
  if (v === undefined) throw new Error(`missing ${name}`);
  return v;
}

function loadKey(path: string): ResponseKey {
  if (!existsSync(path)) {
    const k = generateDeviceKeys();
    writeFileSync(path, JSON.stringify({ publicKey: toB64(k.signPublic), secretKey: toB64(k.signSecret) }), { mode: 0o600 });
  }
  const raw = JSON.parse(readFileSync(path, "utf8")) as { publicKey: string; secretKey: string };
  const publicKey = fromB64(raw.publicKey);
  return { id: sha256Hex(publicKey).slice(0, 16), publicKey, secretKey: fromB64(raw.secretKey) };
}

const key = loadKey(env("MODELHUM_RELAY_KEY_FILE"));
const { server } = createRelay({ db: openDb(env("MODELHUM_DB")), key, mail: dirMailer(env("MODELHUM_DEV_MAIL_DIR")) });
const port = Number(env("MODELHUM_PORT", "8080"));
server.listen(port, () => console.log(`relay listening on ${port}, response key ${toB64(key.publicKey)}`));
