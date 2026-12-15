import { gcm } from "@noble/ciphers/aes.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { hmac as mac } from "@noble/hashes/hmac.js";
import { ml_dsa65 } from "@noble/post-quantum/ml-dsa.js";
import { ml_kem768 } from "@noble/post-quantum/ml-kem.js";
import { PQ_BYTES, PqError } from "../client/src/pq-parameters.ts";
export { PQ_BYTES, PqError };

export const randomBytes = (length: number) => Buffer.from(crypto.getRandomValues(new Uint8Array(length)));
export const b64 = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64").replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
export const raw = (text: string) => Buffer.from(text, "base64");
export const hash = (data: Uint8Array) => Buffer.from(sha256(data));
export const hmac = (key: Uint8Array, data: Uint8Array) => Buffer.from(mac(sha256, key, data));

type Cipher = "aes-128-gcm" | "aes-256-gcm";
function cipher(algorithm: Cipher, key: Uint8Array, nonce: Uint8Array, aad: Uint8Array) {
  if (key.length !== (algorithm === "aes-256-gcm" ? 32 : 16)) throw new Error("invalid_key");
  return gcm(key, nonce, aad);
}

export function encrypt(algorithm: Cipher, key: Uint8Array, nonce: Uint8Array, aad: Uint8Array, plain: Uint8Array) {
  return Buffer.from(cipher(algorithm, key, nonce, aad).encrypt(plain));
}

export function openCipher(algorithm: Cipher, key: Uint8Array, nonce: Uint8Array, aad: Uint8Array, sealed: Uint8Array) {
  return Buffer.from(cipher(algorithm, key, nonce, aad).decrypt(sealed));
}

export const newKemSeed = () => randomBytes(PQ_BYTES.kemSeed);
export const newSigSeed = () => randomBytes(PQ_BYTES.sigSeed);
export const kemPublic = (seed: Uint8Array) => Buffer.from(ml_kem768.keygen(seed).publicKey);
export const sigPublic = (seed: Uint8Array) => Buffer.from(ml_dsa65.keygen(seed).publicKey);

export function kemEncapsulate(publicKey: Uint8Array, random?: Uint8Array) {
  try {
    const { cipherText, sharedSecret } = ml_kem768.encapsulate(publicKey, random);
    return { ciphertext: Buffer.from(cipherText), shared: Buffer.from(sharedSecret) };
  } catch {
    throw new PqError("invalid_box_key");
  }
}

export function kemDecapsulate(seed: Uint8Array, ciphertext: Uint8Array) {
  return Buffer.from(ml_kem768.decapsulate(ciphertext, ml_kem768.keygen(seed).secretKey));
}

export function sigSign(seed: Uint8Array, message: Uint8Array, random = randomBytes(32)) {
  return Buffer.from(ml_dsa65.sign(message, ml_dsa65.keygen(seed).secretKey, { extraEntropy: random }));
}

export function sigVerify(publicKey: Uint8Array, message: Uint8Array, signature: Uint8Array) {
  if (publicKey.length !== PQ_BYTES.sigPublic || signature.length !== PQ_BYTES.signature) return false;
  return ml_dsa65.verify(signature, message, publicKey);
}
