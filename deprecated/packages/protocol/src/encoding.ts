import { createHash, randomBytes as nodeRandomBytes } from "node:crypto";

export type Base64 = string;
export type Base64Url = string;
export type Hex = string;

export const utf8 = (s: string): Uint8Array => new TextEncoder().encode(s);
export const fromUtf8 = (b: Uint8Array): string => new TextDecoder("utf-8", { fatal: true }).decode(b);

export const toB64 = (b: Uint8Array): Base64 => Buffer.from(b).toString("base64");
export const toB64Url = (b: Uint8Array): Base64Url => Buffer.from(b).toString("base64url");
export const toHex = (b: Uint8Array): Hex => Buffer.from(b).toString("hex");

const B64 = /^[A-Za-z0-9+/]*={0,2}$/;
const B64URL = /^[A-Za-z0-9_-]*$/;

export function fromB64(s: string): Uint8Array {
  if (!B64.test(s) || s.length % 4 !== 0) throw new Error("bad base64");
  return new Uint8Array(Buffer.from(s, "base64"));
}

export function fromB64Url(s: string): Uint8Array {
  if (!B64URL.test(s)) throw new Error("bad base64url");
  return new Uint8Array(Buffer.from(s, "base64url"));
}

export const concat = (...parts: Uint8Array[]): Uint8Array => new Uint8Array(Buffer.concat(parts));
export const sha256 = (b: Uint8Array | string): Uint8Array =>
  new Uint8Array(createHash("sha256").update(typeof b === "string" ? utf8(b) : b).digest());
export const sha256Hex = (b: Uint8Array | string): Hex => toHex(sha256(b));
export const randomBytes = (n: number): Uint8Array => new Uint8Array(nodeRandomBytes(n));

export function equalBytes(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && Buffer.compare(a, b) === 0;
}
