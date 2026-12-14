// ML-KEM-768 (FIPS 203) and ML-DSA-65 (FIPS 204), from libcrux, compiled to WebAssembly from
// client/pq by build-pq.sh. Bun, which the client is compiled with, has neither in node:crypto.
//
// A private key is its seed: 64 bytes for ML-KEM, 32 bytes for ML-DSA. The random bytes are
// from node:crypto, and the WebAssembly has no source of its own.

import { randomBytes } from "node:crypto";
import { PQ_WASM } from "./pq-wasm.ts";

export const PQ_BYTES = {
  kemSeed: 64,
  kemPublic: 1184,
  kemCiphertext: 1088,
  kemShared: 32,
  sigSeed: 32,
  sigPublic: 1952,
  signature: 3309,
} as const;

const RANDOM = 32;

export class PqError extends Error {}

interface Exports {
  memory: WebAssembly.Memory;
  pq_alloc(len: number): number;
  pq_free(ptr: number, len: number): void;
  pq_kem_public(seed: number, pub: number): void;
  pq_kem_encapsulate(pub: number, random: number, ciphertext: number, shared: number): number;
  pq_kem_decapsulate(seed: number, ciphertext: number, shared: number): void;
  pq_sig_public(seed: number, pub: number): void;
  pq_sig_sign(seed: number, message: number, messageLength: number, random: number, signature: number): number;
  pq_sig_verify(pub: number, message: number, messageLength: number, signature: number): number;
}

let loaded: Exports | undefined;
const wasm = (): Exports => (loaded ??= new WebAssembly.Instance(new WebAssembly.Module(Buffer.from(PQ_WASM, "base64")), {}).exports as unknown as Exports);

function sized(bytes: Uint8Array, length: number, what: string): Uint8Array {
  if (bytes.length !== length) throw new PqError(`${what} is not ${length} bytes`);
  return bytes;
}

/**
 * Calls the WebAssembly with `inputs` copied into its memory and room for `outputs`, and gives
 * back the outputs. Each region is cleared before it is freed, because some hold private keys.
 */
function call<T>(inputs: readonly Uint8Array[], outputs: readonly number[], run: (x: Exports, pointers: number[]) => T): { result: T; out: Buffer[] } {
  const x = wasm();
  const lengths = [...inputs.map((bytes) => bytes.length), ...outputs];
  const pointers = lengths.map((length) => x.pq_alloc(length));
  // A view is made after the last allocation, because memory that grows gets a new buffer.
  const memory = () => new Uint8Array(x.memory.buffer);
  try {
    inputs.forEach((bytes, i) => memory().set(bytes, pointers[i]!));
    const result = run(x, pointers);
    const view = memory();
    const out = outputs.map((length, i) => Buffer.from(view.slice(pointers[inputs.length + i]!, pointers[inputs.length + i]! + length)));
    return { result, out };
  } finally {
    const view = memory();
    lengths.forEach((length, i) => {
      view.fill(0, pointers[i]!, pointers[i]! + length);
      x.pq_free(pointers[i]!, length);
    });
  }
}

export const newKemSeed = (): Buffer => randomBytes(PQ_BYTES.kemSeed);
export const newSigSeed = (): Buffer => randomBytes(PQ_BYTES.sigSeed);

/** The ML-KEM-768 public key of a seed. */
export const kemPublic = (seed: Uint8Array): Buffer =>
  call([sized(seed, PQ_BYTES.kemSeed, "an ML-KEM seed")], [PQ_BYTES.kemPublic], (x, [s, p]) => x.pq_kem_public(s!, p!)).out[0]!;

/**
 * A new shared secret and its ciphertext for the holder of `publicKey`. `random` is for the
 * tests, which compare with known values.
 */
export function kemEncapsulate(publicKey: Uint8Array, random: Uint8Array = randomBytes(RANDOM)): { ciphertext: Buffer; shared: Buffer } {
  const { result, out } = call(
    [sized(publicKey, PQ_BYTES.kemPublic, "an ML-KEM public key"), sized(random, RANDOM, "the random input")],
    [PQ_BYTES.kemCiphertext, PQ_BYTES.kemShared],
    (x, [p, r, c, s]) => x.pq_kem_encapsulate(p!, r!, c!, s!),
  );
  if (result !== 1) throw new PqError("an ML-KEM public key is not valid");
  return { ciphertext: out[0]!, shared: out[1]! };
}

/** The shared secret of a ciphertext. A ciphertext that was not made for this key gives a secret that matches nothing. */
export const kemDecapsulate = (seed: Uint8Array, ciphertext: Uint8Array): Buffer =>
  call([sized(seed, PQ_BYTES.kemSeed, "an ML-KEM seed"), sized(ciphertext, PQ_BYTES.kemCiphertext, "an ML-KEM ciphertext")], [PQ_BYTES.kemShared], (x, [s, c, o]) =>
    x.pq_kem_decapsulate(s!, c!, o!),
  ).out[0]!;

/** The ML-DSA-65 public key of a seed. */
export const sigPublic = (seed: Uint8Array): Buffer =>
  call([sized(seed, PQ_BYTES.sigSeed, "an ML-DSA seed")], [PQ_BYTES.sigPublic], (x, [s, p]) => x.pq_sig_public(s!, p!)).out[0]!;

/** The ML-DSA-65 signature of `message`, with no context string. `random` is for the tests. */
export function sigSign(seed: Uint8Array, message: Uint8Array, random: Uint8Array = randomBytes(RANDOM)): Buffer {
  const { result, out } = call(
    [sized(seed, PQ_BYTES.sigSeed, "an ML-DSA seed"), message, sized(random, RANDOM, "the random input")],
    [PQ_BYTES.signature],
    (x, [s, m, r, o]) => x.pq_sig_sign(s!, m!, message.length, r!, o!),
  );
  if (result !== 1) throw new PqError("no signature was made");
  return out[0]!;
}

/** Whether `signature` is the ML-DSA-65 signature of `message` by the holder of `publicKey`. */
export function sigVerify(publicKey: Uint8Array, message: Uint8Array, signature: Uint8Array): boolean {
  if (publicKey.length !== PQ_BYTES.sigPublic || signature.length !== PQ_BYTES.signature) return false;
  return call([publicKey, message, signature], [], (x, [p, m, s]) => x.pq_sig_verify(p!, m!, message.length, s!)).result === 1;
}
