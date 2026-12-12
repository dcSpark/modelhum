import assert from "node:assert/strict";
import { createPrivateKey, createPublicKey, decapsulate, encapsulate, randomBytes, sign, verify, type KeyObject } from "node:crypto";
import { test } from "node:test";
import { kemDecapsulate, kemEncapsulate, kemPublic, newKemSeed, newSigSeed, PQ_BYTES, PqError, sigPublic, sigSign, sigVerify } from "../client/src/pq.ts";

// What stands before a seed, and before a public key, in the forms that node:crypto reads.
const DER = {
  kemSeed: Buffer.from("3054020100300b060960864801650304040204428040", "hex"),
  kemPublic: Buffer.from("308204b2300b0609608648016503040402038204a100", "hex"),
  sigSeed: Buffer.from("3034020100300b060960864801650304031204228020", "hex"),
  sigPublic: Buffer.from("308207b2300b0609608648016503040312038207a100", "hex"),
};

const nodePrivate = (prefix: Buffer, seed: Uint8Array) => createPrivateKey({ key: Buffer.concat([prefix, seed]), format: "der", type: "pkcs8" });
const nodePublic = (prefix: Buffer, bytes: Uint8Array) => createPublicKey({ key: Buffer.concat([prefix, bytes]), format: "der", type: "spki" });
const rawPublic = (key: KeyObject, length: number) => createPublicKey(key).export({ format: "der", type: "spki" }).subarray(-length);

test("ML-KEM-768 gives the keys and the shared secrets that node:crypto gives", () => {
  for (let i = 0; i < 20; i++) {
    const seed = newKemSeed();
    const node = nodePrivate(DER.kemSeed, seed);
    const publicKey = kemPublic(seed);
    assert.deepEqual(publicKey, rawPublic(node, PQ_BYTES.kemPublic), "the public key of a seed");

    const ours = kemEncapsulate(publicKey);
    assert.deepEqual(decapsulate(node, ours.ciphertext), ours.shared, "Node opens what this code sealed");

    const theirs = encapsulate(nodePublic(DER.kemPublic, publicKey));
    assert.deepEqual(kemDecapsulate(seed, theirs.ciphertext), theirs.sharedKey, "this code opens what Node sealed");
  }
});

test("ML-KEM-768 gives a secret that matches nothing for another key or a changed ciphertext", () => {
  const seed = newKemSeed();
  const { ciphertext, shared } = kemEncapsulate(kemPublic(seed));
  assert.notDeepEqual(kemDecapsulate(newKemSeed(), ciphertext), shared);
  const changed = Buffer.from(ciphertext);
  changed[100]! ^= 1;
  assert.notDeepEqual(kemDecapsulate(seed, changed), shared);
  assert.deepEqual(kemDecapsulate(seed, changed), decapsulate(nodePrivate(DER.kemSeed, seed), changed), "the same secret as Node gives for it");
});

test("ML-KEM-768 refuses a public key that fails the check of FIPS 203, and inputs of other sizes", () => {
  assert.throws(() => kemEncapsulate(Buffer.alloc(PQ_BYTES.kemPublic, 0xff)), PqError);
  assert.throws(() => kemEncapsulate(Buffer.alloc(PQ_BYTES.kemPublic - 1)), PqError);
  assert.throws(() => kemPublic(Buffer.alloc(32)), PqError);
  assert.throws(() => kemDecapsulate(newKemSeed(), Buffer.alloc(PQ_BYTES.kemCiphertext + 1)), PqError);
});

test("ML-DSA-65 gives the keys that node:crypto gives, and each checks the other's signatures", () => {
  for (const length of [0, 1, 200, 100_000]) {
    const seed = newSigSeed();
    const node = nodePrivate(DER.sigSeed, seed);
    const publicKey = sigPublic(seed);
    assert.deepEqual(publicKey, rawPublic(node, PQ_BYTES.sigPublic), "the public key of a seed");

    const message = randomBytes(length);
    const ours = sigSign(seed, message);
    assert.equal(ours.length, PQ_BYTES.signature);
    assert.equal(verify(null, message, nodePublic(DER.sigPublic, publicKey), ours), true, "Node accepts this code's signature");
    assert.equal(sigVerify(publicKey, message, sign(null, message, node)), true, "this code accepts Node's signature");
    assert.equal(sigVerify(publicKey, message, ours), true);
  }
});

test("ML-DSA-65 refuses a signature of other bytes, by another key, or that was changed", () => {
  const seed = newSigSeed();
  const publicKey = sigPublic(seed);
  const message = Buffer.from("the message");
  const signature = sigSign(seed, message);
  assert.equal(sigVerify(publicKey, Buffer.from("the massage"), signature), false);
  assert.equal(sigVerify(sigPublic(newSigSeed()), message, signature), false);
  const changed = Buffer.from(signature);
  changed[1000]! ^= 1;
  assert.equal(sigVerify(publicKey, message, changed), false);
  assert.equal(sigVerify(publicKey, message, signature.subarray(1)), false);
  assert.equal(sigVerify(publicKey.subarray(1), message, signature), false);
  assert.throws(() => sigSign(Buffer.alloc(31), message), PqError);
});

test("a signature is new each time, and the same for the same random input", () => {
  const seed = newSigSeed();
  const message = Buffer.from("the message");
  assert.notDeepEqual(sigSign(seed, message), sigSign(seed, message));
  const random = randomBytes(32);
  assert.deepEqual(sigSign(seed, message, random), sigSign(seed, message, random));
});
