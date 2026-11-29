import sodium from "libsodium-wrappers";
import { concat, utf8 } from "./encoding.ts";

await sodium.ready;

export interface DeviceKeys {
  signPublic: Uint8Array;
  signSecret: Uint8Array;
  boxPublic: Uint8Array;
  boxSecret: Uint8Array;
}

export function generateDeviceKeys(): DeviceKeys {
  const sign = sodium.crypto_sign_keypair();
  const box = sodium.crypto_box_keypair();
  return { signPublic: sign.publicKey, signSecret: sign.privateKey, boxPublic: box.publicKey, boxSecret: box.privateKey };
}

export const sign = (message: Uint8Array, signSecret: Uint8Array): Uint8Array =>
  sodium.crypto_sign_detached(message, signSecret);

export function verify(signature: Uint8Array, message: Uint8Array, signPublic: Uint8Array): boolean {
  if (signature.length !== sodium.crypto_sign_BYTES || signPublic.length !== sodium.crypto_sign_PUBLICKEYBYTES) return false;
  return sodium.crypto_sign_verify_detached(signature, message, signPublic);
}

const boxKeyMessage = (boxPublic: Uint8Array) => concat(utf8("modelhum box key v1"), boxPublic);
export const signBoxKey = (boxPublic: Uint8Array, signSecret: Uint8Array) => sign(boxKeyMessage(boxPublic), signSecret);
export const verifyBoxKey = (sig: Uint8Array, boxPublic: Uint8Array, signPublic: Uint8Array) =>
  boxPublic.length === sodium.crypto_box_PUBLICKEYBYTES && verify(sig, boxKeyMessage(boxPublic), signPublic);

export const newContentKey = (): Uint8Array => sodium.crypto_aead_xchacha20poly1305_ietf_keygen();

export function aeadEncrypt(plaintext: Uint8Array, ad: Uint8Array, key: Uint8Array) {
  const nonce = sodium.randombytes_buf(sodium.crypto_aead_xchacha20poly1305_ietf_NPUBBYTES);
  const ciphertext = sodium.crypto_aead_xchacha20poly1305_ietf_encrypt(plaintext, ad, null, nonce, key);
  return { nonce, ciphertext };
}

export function aeadDecrypt(ciphertext: Uint8Array, ad: Uint8Array, nonce: Uint8Array, key: Uint8Array): Uint8Array {
  return sodium.crypto_aead_xchacha20poly1305_ietf_decrypt(null, ciphertext, ad, nonce, key);
}

export const seal = (message: Uint8Array, boxPublic: Uint8Array): Uint8Array => sodium.crypto_box_seal(message, boxPublic);
export const openSeal = (sealed: Uint8Array, boxPublic: Uint8Array, boxSecret: Uint8Array): Uint8Array =>
  sodium.crypto_box_seal_open(sealed, boxPublic, boxSecret);

export const secretboxKey = (): Uint8Array => sodium.crypto_secretbox_keygen();

export function secretboxEncrypt(plaintext: Uint8Array, key: Uint8Array): Uint8Array {
  const nonce = sodium.randombytes_buf(sodium.crypto_secretbox_NONCEBYTES);
  return concat(nonce, sodium.crypto_secretbox_easy(plaintext, nonce, key));
}

export function secretboxDecrypt(box: Uint8Array, key: Uint8Array): Uint8Array {
  const n = sodium.crypto_secretbox_NONCEBYTES;
  return sodium.crypto_secretbox_open_easy(box.subarray(n), box.subarray(0, n), key);
}
