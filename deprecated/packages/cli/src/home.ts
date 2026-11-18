import { chmodSync, closeSync, existsSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, statSync, writeFileSync, appendFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import {
  fromB64,
  generateDeviceKeys,
  secretboxDecrypt,
  secretboxEncrypt,
  secretboxKey,
  toB64,
  utf8,
  fromUtf8,
  type AccountId,
  type DeviceId,
  type DeviceKeys,
  type Email,
  type PasskeyId,
  type PasskeyPublicKey,
} from "@handoff/protocol";
import type { StoreData } from "./model.ts";
import { emptyStore } from "./model.ts";

export const home = () => join(homedir(), ".handoff");
export const path = (...p: string[]) => join(home(), ...p);

export function ensureHome() {
  mkdirSync(home(), { recursive: true, mode: 0o700 });
  mkdirSync(path("jobs"), { recursive: true, mode: 0o700 });
}

export interface Config {
  relayUrl: string;
  email?: Email;
  account?: AccountId;
  device?: DeviceId;
  passkey?: { id: PasskeyId; publicKey: PasskeyPublicKey };
}

export function readConfig(): Config | null {
  if (!existsSync(path("config.json"))) return null;
  return JSON.parse(readFileSync(path("config.json"), "utf8")) as Config;
}

export function writeConfig(c: Config) {
  ensureHome();
  atomicWrite(path("config.json"), JSON.stringify(c, null, 2) + "\n");
}

// Readers in other processes see the old file or the new one, never a half-written one.
export function atomicWrite(file: string, data: string | Uint8Array) {
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, data, { mode: 0o600 });
  renameSync(tmp, file);
}

// MVP-ID-2 fallback: no keychain in this environment, so keys live in a 0600 file and every
// approval page shows a warning. The macOS Keychain backend is not built yet.
interface KeyFile {
  signPublic: string;
  signSecret: string;
  boxPublic: string;
  boxSecret: string;
  storeKey: string;
}

export const keyBackend = (): "file" => "file";

export function readKeys(): (DeviceKeys & { storeKey: Uint8Array }) | null {
  if (!existsSync(path("keys.json"))) return null;
  const k = JSON.parse(readFileSync(path("keys.json"), "utf8")) as KeyFile;
  return { signPublic: fromB64(k.signPublic), signSecret: fromB64(k.signSecret), boxPublic: fromB64(k.boxPublic), boxSecret: fromB64(k.boxSecret), storeKey: fromB64(k.storeKey) };
}

export function writeKeys(k: DeviceKeys, storeKey: Uint8Array) {
  ensureHome();
  const file: KeyFile = { signPublic: toB64(k.signPublic), signSecret: toB64(k.signSecret), boxPublic: toB64(k.boxPublic), boxSecret: toB64(k.boxSecret), storeKey: toB64(storeKey) };
  atomicWrite(path("keys.json"), JSON.stringify(file));
  chmodSync(path("keys.json"), 0o600);
}


export const newStoreKey = secretboxKey;

// MVP-READ-7: the store is one secretbox under a key that lives with the device keys, so a
// search of ~/.handoff finds no message text, and an edit on disk fails to open.
export function readStore(storeKey: Uint8Array): StoreData {
  if (!existsSync(path("store.bin"))) return emptyStore();
  const box = new Uint8Array(readFileSync(path("store.bin")));
  return JSON.parse(fromUtf8(secretboxDecrypt(box, storeKey))) as StoreData;
}

export function writeStore(storeKey: Uint8Array, data: StoreData) {
  atomicWrite(path("store.bin"), secretboxEncrypt(utf8(JSON.stringify(data)), storeKey));
}

function sleep(ms: number) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

// A lock file holding the owner's pid. A lock whose owner died is taken over.
export function withLock<T>(name: string, fn: () => T, timeoutMs = 10_000): T {
  ensureHome();
  const file = path(`${name}.lock`);
  const start = Date.now();
  for (;;) {
    try {
      const fd = openSync(file, "wx", 0o600);
      writeFileSync(fd, String(process.pid));
      closeSync(fd);
      break;
    } catch {
      let owner = NaN;
      try {
        owner = Number(readFileSync(file, "utf8"));
      } catch {}
      if (Number.isFinite(owner) && owner > 0 && !pidAlive(owner)) rmSync(file, { force: true });
      else if (!Number.isFinite(owner) && existsSync(file) && Date.now() - statSync(file).mtimeMs > 5000) rmSync(file, { force: true });
      if (Date.now() - start > timeoutMs) throw new Error(`timed out waiting for ${name} lock`);
      sleep(25);
    }
  }
  try {
    return fn();
  } finally {
    rmSync(file, { force: true });
  }
}

export interface AuditEvent {
  at: string;
  kind: "draft" | "approve" | "send" | "receive" | "reject" | "read" | "release" | "override" | "key_change" | "trust" | "contact";
  ref: string;
  detail: string;
}

export function audit(kind: AuditEvent["kind"], ref: string, detail = "") {
  ensureHome();
  const e: AuditEvent = { at: new Date().toISOString(), kind, ref, detail };
  appendFileSync(path("audit.log"), JSON.stringify(e) + "\n", { mode: 0o600 });
}
