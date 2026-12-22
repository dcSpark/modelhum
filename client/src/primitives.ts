import { createCipheriv, createDecipheriv, createHash, createHmac } from "node:crypto";
export { randomBytes } from "node:crypto";
export * from "./pq.ts";

export const b64 = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64url");
export const raw = (text: string) => Buffer.from(text, "base64url");
export const hash = (data: Uint8Array) => createHash("sha256").update(data).digest();
export const hmac = (key: Uint8Array, data: Uint8Array) => createHmac("sha256", key).update(data).digest();

export function encrypt(algorithm: "aes-128-gcm" | "aes-256-gcm", key: Uint8Array, nonce: Uint8Array, aad: Uint8Array, plain: Uint8Array): Buffer {
  const cipher = createCipheriv(algorithm, key, nonce);
  cipher.setAAD(aad);
  return Buffer.concat([cipher.update(plain), cipher.final(), cipher.getAuthTag()]);
}

export function openCipher(algorithm: "aes-128-gcm" | "aes-256-gcm", key: Uint8Array, nonce: Uint8Array, aad: Uint8Array, sealed: Uint8Array): Buffer {
  const decipher = createDecipheriv(algorithm, key, nonce);
  decipher.setAAD(aad);
  decipher.setAuthTag(sealed.subarray(sealed.length - 16));
  return Buffer.concat([decipher.update(sealed.subarray(0, sealed.length - 16)), decipher.final()]);
}
