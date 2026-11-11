import { concat, sha256, toHex, fromB64, fromB64Url, type Base64, type Base64Url } from "./encoding.ts";

export interface SafetyKeys {
  signKeys: Base64[];
  passkeys: Base64Url[];
}

// First 16 bytes of SHA-256 over both accounts' device signing keys and passkey keys, sorted.
export function safetyNumber(a: SafetyKeys, b: SafetyKeys): string {
  const keys = [...a.signKeys, ...b.signKeys].map(fromB64).concat([...a.passkeys, ...b.passkeys].map(fromB64Url));
  const sorted = keys.map((k) => Buffer.from(k)).sort(Buffer.compare);
  const hex = toHex(sha256(concat(...sorted)).subarray(0, 16));
  return hex.match(/.{4}/g)!.join(" ");
}
