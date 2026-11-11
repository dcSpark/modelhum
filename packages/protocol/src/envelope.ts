import { canonicalJson } from "./jcs.ts";
import { aeadDecrypt, aeadEncrypt, newContentKey, openSeal, seal, sign, verify } from "./crypto.ts";
import { fromB64, toB64, utf8, fromUtf8, type Base64 } from "./encoding.ts";
import type { AccountId, DeviceId, MessageId, ThreadId } from "./ids.ts";
import { isId } from "./ids.ts";
import type { Approval } from "./approval.ts";
import type { Payload } from "./payload.ts";

export interface EnvelopeHeader {
  v: 1;
  id: MessageId;
  thread: ThreadId;
  from: { account: AccountId; device: DeviceId };
  to: AccountId;
  createdAt: string;
}

export interface KeyEntry {
  kind: "device";
  id: DeviceId;
  sealedKey: Base64;
}

export interface SealedEnvelope extends EnvelopeHeader {
  keys: KeyEntry[];
  nonce: Base64;
  ciphertext: Base64;
  re?: MessageId;
}

export interface Envelope extends SealedEnvelope {
  approval: Approval;
  sig: Base64;
}

const header = (e: EnvelopeHeader): EnvelopeHeader => ({
  v: e.v,
  id: e.id,
  thread: e.thread,
  from: { account: e.from.account, device: e.from.device },
  to: e.to,
  createdAt: e.createdAt,
});

const additionalData = (e: EnvelopeHeader) => utf8(canonicalJson(header(e)));

export function sealEnvelope(
  head: EnvelopeHeader,
  payload: Payload,
  recipients: { id: DeviceId; boxKey: Uint8Array }[],
  re?: MessageId,
): SealedEnvelope {
  const key = newContentKey();
  const { nonce, ciphertext } = aeadEncrypt(utf8(canonicalJson(payload)), additionalData(head), key);
  return {
    ...header(head),
    keys: recipients.map((r) => ({ kind: "device", id: r.id, sealedKey: toB64(seal(key, r.boxKey)) })),
    nonce: toB64(nonce),
    ciphertext: toB64(ciphertext),
    re,
  };
}

// The approval for a send covers exactly these fields: the envelope without approval and sig.
export function sendFields(e: SealedEnvelope): SealedEnvelope {
  return {
    ...header(e),
    keys: e.keys.map((k) => ({ kind: k.kind, id: k.id, sealedKey: k.sealedKey })),
    nonce: e.nonce,
    ciphertext: e.ciphertext,
    re: e.re,
  };
}

const sigMessage = (e: SealedEnvelope, approval: Approval) => utf8(canonicalJson({ ...sendFields(e), approval }));

export function signEnvelope(e: SealedEnvelope, approval: Approval, signSecret: Uint8Array): Envelope {
  return { ...sendFields(e), approval, sig: toB64(sign(sigMessage(e, approval), signSecret)) };
}

export function verifyEnvelopeSig(e: Envelope, signPublic: Uint8Array): boolean {
  try {
    return verify(fromB64(e.sig), sigMessage(e, e.approval), signPublic);
  } catch {
    return false;
  }
}

export function openEnvelope(e: SealedEnvelope, device: DeviceId, boxPublic: Uint8Array, boxSecret: Uint8Array): unknown {
  const entry = e.keys.find((k) => k.id === device);
  if (!entry) throw new Error("not sealed to this device");
  const key = openSeal(fromB64(entry.sealedKey), boxPublic, boxSecret);
  return JSON.parse(fromUtf8(aeadDecrypt(fromB64(e.ciphertext), additionalData(e), fromB64(e.nonce), key)));
}

export const envelopeBytes = (e: Envelope): number => Buffer.byteLength(canonicalJson(e), "utf8");

// Shape check at the network boundary. Cryptographic checks happen later, against pinned keys.
export function parseEnvelope(raw: unknown): Envelope {
  const fail = (what: string): never => {
    throw new Error(`bad envelope: ${what}`);
  };
  if (typeof raw !== "object" || raw === null) fail("not an object");
  const r = raw as Record<string, unknown>;
  if (r.v !== 1) fail("v");
  if (!isId("msg", r.id) || !isId("thr", r.thread) || !isId("acc", r.to)) fail("ids");
  const from = r.from as Record<string, unknown> | null;
  if (typeof from !== "object" || from === null || !isId("acc", from.account) || !isId("dev", from.device)) fail("from");
  if (typeof r.createdAt !== "string" || !Number.isFinite(Date.parse(r.createdAt))) fail("createdAt");
  if (!Array.isArray(r.keys) || r.keys.length === 0 || r.keys.length > 16) fail("keys");
  for (const k of r.keys as unknown[]) {
    const kk = k as Record<string, unknown> | null;
    if (typeof kk !== "object" || kk === null || kk.kind !== "device" || !isId("dev", kk.id) || typeof kk.sealedKey !== "string") {
      fail("key entry");
    }
  }
  if (typeof r.nonce !== "string" || typeof r.ciphertext !== "string" || typeof r.sig !== "string") fail("bytes");
  if (r.re !== undefined && !isId("msg", r.re)) fail("re");
  const a = r.approval as Record<string, unknown> | null;
  if (typeof a !== "object" || a === null) fail("approval");
  for (const f of ["kind", "action", "device", "nonce", "issuedAt", "passkey", "authenticatorData", "clientDataJSON", "signature"]) {
    if (typeof a![f] !== "string") fail(`approval.${f}`);
  }
  return raw as Envelope;
}
