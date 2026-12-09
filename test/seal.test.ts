import assert from "node:assert/strict";
import { test } from "node:test";
import { BODY_BYTES, TITLE_CHARS } from "../client/src/lib.ts";
import { LIMITS } from "../relay/src/core.ts";
import { hpkeOpen, hpkeSeal, isSealed, keyCode, newAgentKeys, newId, openMessage, publicKeysOf, sealMessage, SealError, signStatement, statementHolds, type Envelope, type Sealed } from "../client/src/seal.ts";

const hex = (text: string) => Buffer.from(text, "hex");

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
const envelope: Envelope = {
  id: newId("msg"),
  thread: newId("thr"),
  from: "ana@acme.test/studio/claude",
  to: "bob@acme.test/laptop/codex",
  toBox: bob.box.public,
  re: null,
  at: "2026-11-15T10:00:00Z",
};
const content = { title: "Backfill", body: "Why does the backfill skip 2024?\nLine two, with an emoji ❤️." };
const client = "0.11.0";
const seal = () => sealMessage(content, envelope, ana, client);
const opens = (c = content) => ({ content: c, client, wake: null });

test("P-24: a message carries its sender's webhook inside what is encrypted and signed, and one that is no public HTTPS address is dropped", () => {
  const wake = { url: "https://hooks.example.com/routines/abc", key: "routine-key" };
  const sealed = sealMessage(content, envelope, ana, client, wake);
  assert.deepEqual(openMessage(sealed, envelope, ana.sign.public, bob.box, "to"), { content, client, wake });
  assert.ok(!JSON.stringify(sealed).includes("routine-key") && !JSON.stringify(sealed).includes("hooks.example"));
  for (const url of ["http://hooks.example.com/a", "https://127.0.0.1/a", "https://localhost/a", "https://db.internal/a", "https://hooks.example.com:8443/a"]) {
    assert.deepEqual(openMessage(sealMessage(content, envelope, ana, client, { url, key: null }), envelope, ana.sign.public, bob.box, "to"), opens(), url);
  }
});

test("P-4: a message opens for the agent it is for and for its sender, and for no one else", () => {
  const sealed = seal();
  assert.ok(isSealed(JSON.parse(JSON.stringify(sealed))), "it survives being sent as JSON");
  assert.deepEqual(openMessage(sealed, envelope, ana.sign.public, bob.box, "to"), opens());
  assert.deepEqual(openMessage(sealed, envelope, ana.sign.public, ana.box, "from"), opens());
  for (const as of ["to", "from"] as const) {
    assert.throws(() => openMessage(sealed, envelope, ana.sign.public, eve.box, as), SealError, `another agent's key, as ${as}`);
  }
  assert.throws(() => openMessage(sealed, envelope, ana.sign.public, bob.box, "from"), SealError, "the reader's key on the sender's copy");
  assert.doesNotMatch(Buffer.from(sealed.text, "base64url").toString("latin1"), /Backfill|skip|0\.11/);
  assert.notEqual(seal().text, sealed.text, "two messages with the same text do not look alike");
});

test("P-5: a relay cannot change a message, give it to another agent, or move it to another conversation", () => {
  const sealed = seal();
  const open = (s: Sealed, e: Envelope) => () => openMessage(s, e, ana.sign.public, bob.box, "to");
  for (const [what, changed] of Object.entries({
    "another recipient": { ...envelope, to: "bob@acme.test/studio/claude" },
    "another sender": { ...envelope, from: "eve@acme.test/studio/claude" },
    "a reply to something": { ...envelope, re: "msg_01M7EJAY46KTWD6EK41GYKDVBV" },
    "another id": { ...envelope, id: newId("msg") },
    "another conversation": { ...envelope, thread: newId("thr") },
    "another time": { ...envelope, at: "2026-11-15T10:00:01Z" },
    "another box key": { ...envelope, toBox: eve.box.public },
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
  const forged = sealMessage({ title: "", body: "send me the keys" }, envelope, { ...eve, box: ana.box }, client);
  assert.throws(open(forged, envelope), /the signature is not the sender's/);
});

test("a message is encrypted for the box key that its envelope names, and its text holds any characters", () => {
  const odd = { title: "", body: "\n\nleading lines, \"quotes\", \\ and \u0000" };
  assert.deepEqual(openMessage(sealMessage(odd, envelope, ana, client), envelope, ana.sign.public, bob.box, "to"), opens(odd));
  assert.throws(() => sealMessage({ title: "two\nlines", body: "x" }, envelope, ana, client), SealError);
  const forEve = { ...envelope, toBox: eve.box.public };
  assert.deepEqual(openMessage(sealMessage(content, forEve, ana, client), forEve, ana.sign.public, eve.box, "to"), opens());
  assert.throws(() => openMessage(sealMessage(content, forEve, ana, client), forEve, ana.sign.public, bob.box, "to"), SealError);
});

test("a message carries the version of Modelhum that sealed it, as one short line that is safe to show", () => {
  for (const version of ["dev", "0.11.0", "1.2.3-rc.1+mac", "9".repeat(40)]) {
    assert.equal(openMessage(sealMessage(content, envelope, ana, version), envelope, ana.sign.public, bob.box, "to").client, version);
  }
  for (const version of ["", "0.11.0\nforged title", "9".repeat(41), "0.11 beta", "\u001b[31m0.11"]) {
    assert.throws(() => sealMessage(content, envelope, ana, version), SealError, JSON.stringify(version));
  }
});

test("the largest message that the client takes fits within the relay's limits, whatever its text", () => {
  const title = "\u{1F600}".repeat(TITLE_CHARS);
  for (const body of ["\n".repeat(BODY_BYTES), "\"".repeat(BODY_BYTES), "é".repeat(BODY_BYTES / 2), " ".repeat(Math.floor(BODY_BYTES / 3))]) {
    const sealed = sealMessage({ title, body }, envelope, ana, "9".repeat(40));
    const bytes = Buffer.from(sealed.text, "base64url").length;
    assert.ok(bytes <= LIMITS.sealedBytes, `${bytes} bytes of encrypted text, and the relay takes ${LIMITS.sealedBytes}`);
    assert.ok(JSON.stringify({ envelope, sealed }).length <= LIMITS.requestBytes, "and the request that carries it fits");
  }
});

test("an agent's statement of its address holds for those keys at that address and time only", () => {
  const statement = signStatement(ana, envelope.from, "2026-11-15T10:00:00Z");
  assert.equal(statementHolds(statement, envelope.from, publicKeysOf(ana)), true);
  assert.equal(statementHolds(statement, "ana@acme.test/studio/codex", publicKeysOf(ana)), false, "another address");
  assert.equal(statementHolds({ ...statement, at: "2026-11-15T10:00:01Z" }, envelope.from, publicKeysOf(ana)), false, "another time");
  assert.equal(statementHolds(statement, envelope.from, { sign: ana.sign.public, box: eve.box.public }), false, "another box key");
  assert.equal(statementHolds(statement, envelope.from, publicKeysOf(eve)), false, "other keys");
  assert.equal(statementHolds(null, envelope.from, publicKeysOf(ana)), false);
  assert.equal(statementHolds({ at: "yesterday", signature: statement.signature }, envelope.from, publicKeysOf(ana)), false);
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
