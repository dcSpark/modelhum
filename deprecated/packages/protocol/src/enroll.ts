import { canonicalJson } from "./jcs.ts";
import { concat, fromB64, fromB64Url, sha256, utf8, type Base64, type Base64Url } from "./encoding.ts";
import { sign, verify, verifyBoxKey } from "./crypto.ts";
import type { Email } from "./email.ts";
import type { PasskeyId } from "./ids.ts";
import type { PasskeyPublicKey } from "./webauthn.ts";

export interface DeviceKeysPublic {
  name: string;
  signKey: Base64;
  boxKey: Base64;
  boxKeySig: Base64;
}

export interface PasskeyRecord {
  id: PasskeyId;
  publicKey: PasskeyPublicKey;
  deviceSig: Base64;
}

// What the passkey creation ceremony is bound to, so the relay knows the passkey was made for this device.
export interface EnrollBinding {
  email: Email;
  device: DeviceKeysPublic;
}

export const enrollChallenge = (b: EnrollBinding): Uint8Array =>
  sha256(concat(utf8("modelhum enroll v1"), utf8(canonicalJson(b))));

const passkeyMessage = (id: PasskeyId, key: PasskeyPublicKey) =>
  concat(utf8("modelhum passkey v1"), utf8(id), utf8(canonicalJson(key)));

export const signPasskey = (id: PasskeyId, key: PasskeyPublicKey, signSecret: Uint8Array) => sign(passkeyMessage(id, key), signSecret);

export function verifyPasskeyRecord(p: PasskeyRecord, deviceSignKey: Base64): boolean {
  try {
    return verify(fromB64(p.deviceSig), passkeyMessage(p.id, p.publicKey), fromB64(deviceSignKey));
  } catch {
    return false;
  }
}

export function verifyDeviceKeys(d: { signKey: Base64; boxKey: Base64; boxKeySig: Base64 }): boolean {
  try {
    return verifyBoxKey(fromB64(d.boxKeySig), fromB64(d.boxKey), fromB64(d.signKey));
  } catch {
    return false;
  }
}

export const passkeyIdFromRawId = (rawId: Base64Url): PasskeyId => `pk_${rawId}` as PasskeyId;
export const rawIdFromPasskeyId = (id: PasskeyId): Uint8Array => fromB64Url(id.slice(3));
