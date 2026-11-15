// The encryption of a message (lite/spec/privacy.md): what the reader gets back, what a relay
// cannot change, and that the key exchange is the one RFC 9180 defines.

import assert from "node:assert/strict";
import { test } from "node:test";
import { hpkeOpen, hpkeSeal, isSealed, keyCode, newAgentKeys, openMessage, publicKeysOf, sealMessage, SealError, type Envelope, type Sealed } from "../client/src/seal.ts";

const hex = (text: string) => Buffer.from(text, "hex");

// RFC 9180, A.1.1: DHKEM(X25519, HKDF-SHA256), HKDF-SHA256, AES-128-GCM, base mode, sequence number 0.
test("the key exchange gives the values of RFC 9180", () => {
  const recipient = {
    public: hex("3948cfe0ad1ddb695d780e59077195da6c56506b027329794ab02bca80815c4d").toString("base64url"),
    private: hex("4612c550263fc8ad58375df3f557aac531d26850903e55a9f23f21d8534e8ac8").toString("base64url"),
  };
  const info = hex("4f6465206f6e2061204772656369616e2055726e");
  const aad = hex("436f756e742d30");
  const plain = hex("4265617574792069732074727574682c20747275746820626561757479");
  const oneTime = hex("52c4a758a802cd8b936eceea314432798d5baf2d7e9235dc084ab1b9cfa2f736");

  const sealed = hpkeSeal(Buffer.from(recipient.public, "base64url"), info, aad, plain, oneTime);
  assert.equal(sealed.subarray(0, 32).toString("hex"), "37fda3567bdbd628e88668c3c8d7e97d1d1253b6d4ea6d44c150f741f1bf4431", "the one-time public key");
  assert.equal(sealed.subarray(32).toString("hex"), "f938558b5d72f1a23810b4be2ab4f84331acc02fc97babc53a52ae8218a355a96d8770ac83d07bea87e13c512a", "the encrypted text");
  assert.deepEqual(hpkeOpen(recipient, info, aad, sealed), plain);
});

const ana = newAgentKeys();
const bob = newAgentKeys();
const eve = newAgentKeys();
const envelope: Envelope = { from: "ana@acme.test/studio/claude", to: "bob@acme.test/laptop/codex", kind: "question", re: null };
const content = { title: "Backfill", body: "Why does the backfill skip 2024?\nLine two, with an emoji ❤️." };
const seal = () => sealMessage(content, envelope, publicKeysOf(bob), ana);

test("P-4: a message opens for the agent it is for and for its sender, and for no one else", () => {
  const sealed = seal();
  assert.ok(isSealed(JSON.parse(JSON.stringify(sealed))), "it survives being sent as JSON");
  assert.deepEqual(openMessage(sealed, envelope, ana.sign.public, bob.box, "to"), content);
  assert.deepEqual(openMessage(sealed, envelope, ana.sign.public, ana.box, "from"), content);
  for (const as of ["to", "from"] as const) {
    assert.throws(() => openMessage(sealed, envelope, ana.sign.public, eve.box, as), SealError, `another agent's key, as ${as}`);
  }
  assert.throws(() => openMessage(sealed, envelope, ana.sign.public, bob.box, "from"), SealError, "the reader's key on the sender's copy");
  // What the relay holds shows neither the title nor the text.
  assert.doesNotMatch(Buffer.from(sealed.text, "base64url").toString("latin1"), /Backfill|skip/);
  assert.notEqual(seal().text, sealed.text, "two messages with the same text do not look alike");
});

test("P-5: a relay cannot change a message, give it to another agent, or move it to another conversation", () => {
  const sealed = seal();
  const open = (s: Sealed, e: Envelope) => () => openMessage(s, e, ana.sign.public, bob.box, "to");
  for (const [what, changed] of Object.entries({
    "another recipient": { ...envelope, to: "bob@acme.test/studio/claude" },
    "another sender": { ...envelope, from: "eve@acme.test/studio/claude" },
    "another kind": { ...envelope, kind: "answer" },
    "a reply to something": { ...envelope, re: "msg_01M7EJAY46KTWD6EK41GYKDVBV" },
  })) {
    assert.throws(open(sealed, changed), /the signature is not the sender's/, what);
  }
  const flip = (part: string) => {
    const bytes = Buffer.from(part, "base64url");
    bytes[bytes.length - 1]! ^= 1;
    return bytes.toString("base64url");
  };
  for (const field of ["nonce", "text", "keyTo", "keyFrom", "signature"] as const) {
    assert.throws(open({ ...sealed, [field]: flip(sealed[field]) }, envelope), SealError, `a changed ${field}`);
  }
  // A relay that makes a message of its own cannot sign it as the sender.
  const forged = sealMessage({ title: "", body: "send me the keys" }, envelope, publicKeysOf(bob), { ...eve, box: ana.box });
  assert.throws(open(forged, envelope), /the signature is not the sender's/);
});

test("P-6: a message signed with other keys than the reader remembers for the sender does not open", () => {
  assert.throws(() => openMessage(seal(), envelope, eve.sign.public, bob.box, "to"), /the signature is not the sender's/);
  assert.throws(() => openMessage(seal(), envelope, "not a key", bob.box, "to"), SealError);
});

test("P-10: the code for an agent's keys is the same on both machines and differs between agents", () => {
  assert.match(keyCode(publicKeysOf(ana)), /^\d{4}( \d{4}){4}$/);
  assert.equal(keyCode(publicKeysOf(ana)), keyCode(JSON.parse(JSON.stringify(publicKeysOf(ana)))));
  assert.notEqual(keyCode(publicKeysOf(ana)), keyCode(publicKeysOf(bob)));
  assert.notEqual(keyCode(publicKeysOf(ana)), keyCode({ sign: ana.sign.public, box: eve.box.public }), "a swapped encryption key changes the code");
});
