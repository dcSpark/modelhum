import { createPublicKey, verify as nodeVerify } from "node:crypto";
import { concat, equalBytes, fromB64Url, fromUtf8, sha256, type Base64Url } from "./encoding.ts";

// Passkey public keys travel as SPKI DER from PublicKeyCredential.response.getPublicKey(),
// not as COSE keys, so neither side needs a CBOR parser.
export type PasskeyAlg = -7 | -8;
export interface PasskeyPublicKey {
  spki: Base64Url;
  alg: PasskeyAlg;
}

export const RP_ID = "localhost";
const ORIGIN = /^http:\/\/localhost:(\d{1,5})$/;

export function isApprovalOrigin(origin: unknown): boolean {
  if (typeof origin !== "string") return false;
  const m = ORIGIN.exec(origin);
  return m !== null && Number(m[1]) > 0 && Number(m[1]) < 65536;
}

export interface ParsedAuthData {
  rpIdHash: Uint8Array;
  userPresent: boolean;
  userVerified: boolean;
  signCount: number;
}

export function parseAuthenticatorData(raw: Uint8Array): ParsedAuthData {
  if (raw.length < 37) throw new Error("authenticator data too short");
  const flags = raw[32]!;
  return {
    rpIdHash: raw.subarray(0, 32),
    userPresent: (flags & 0x01) !== 0,
    userVerified: (flags & 0x04) !== 0,
    signCount: new DataView(raw.buffer, raw.byteOffset + 33, 4).getUint32(0),
  };
}

export interface ClientData {
  type: string;
  challenge: string;
  origin: string;
  crossOrigin?: boolean;
}

export function parseClientData(raw: Uint8Array): ClientData {
  const parsed: unknown = JSON.parse(fromUtf8(raw));
  if (typeof parsed !== "object" || parsed === null) throw new Error("client data is not an object");
  const c = parsed as Record<string, unknown>;
  if (typeof c.type !== "string" || typeof c.challenge !== "string" || typeof c.origin !== "string") {
    throw new Error("client data is missing fields");
  }
  return { type: c.type, challenge: c.challenge, origin: c.origin, crossOrigin: c.crossOrigin === true };
}

export type CeremonyRejection =
  | "bad_encoding"
  | "wrong_type"
  | "cross_origin"
  | "wrong_origin"
  | "wrong_challenge"
  | "wrong_rp"
  | "not_present"
  | "not_verified"
  | "bad_signature";

export interface CeremonyInput {
  type: "webauthn.get" | "webauthn.create";
  challenge: Uint8Array;
  authenticatorData: Base64Url;
  clientDataJSON: Base64Url;
}

// The checks MVP-ID-5 lists for client data and authenticator data, shared by enrollment and approval.
export function checkCeremony(input: CeremonyInput): CeremonyRejection | null {
  let client: ClientData;
  let auth: ParsedAuthData;
  try {
    client = parseClientData(fromB64Url(input.clientDataJSON));
    auth = parseAuthenticatorData(fromB64Url(input.authenticatorData));
  } catch {
    return "bad_encoding";
  }
  if (client.type !== input.type) return "wrong_type";
  if (client.crossOrigin) return "cross_origin";
  if (!isApprovalOrigin(client.origin)) return "wrong_origin";
  let challenge: Uint8Array;
  try {
    challenge = fromB64Url(client.challenge);
  } catch {
    return "wrong_challenge";
  }
  if (!equalBytes(challenge, input.challenge)) return "wrong_challenge";
  if (!equalBytes(auth.rpIdHash, sha256(RP_ID))) return "wrong_rp";
  if (!auth.userPresent) return "not_present";
  if (!auth.userVerified) return "not_verified";
  return null;
}

export function verifyAssertionSignature(
  key: PasskeyPublicKey,
  authenticatorData: Base64Url,
  clientDataJSON: Base64Url,
  signature: Base64Url,
): boolean {
  try {
    const publicKey = createPublicKey({ key: Buffer.from(fromB64Url(key.spki)), format: "der", type: "spki" });
    const signed = concat(fromB64Url(authenticatorData), sha256(fromB64Url(clientDataJSON)));
    return nodeVerify(key.alg === -7 ? "sha256" : null, signed, publicKey, fromB64Url(signature));
  } catch {
    return false;
  }
}

export function parsePasskeyPublicKey(raw: unknown): PasskeyPublicKey {
  if (typeof raw !== "object" || raw === null) throw new Error("passkey key is not an object");
  const r = raw as Record<string, unknown>;
  if (typeof r.spki !== "string" || (r.alg !== -7 && r.alg !== -8)) throw new Error("bad passkey key");
  const keyType = createPublicKey({ key: Buffer.from(fromB64Url(r.spki)), format: "der", type: "spki" }).asymmetricKeyType;
  if ((r.alg === -7 && keyType !== "ec") || (r.alg === -8 && keyType !== "ed25519")) throw new Error("passkey alg mismatch");
  return { spki: r.spki, alg: r.alg };
}
