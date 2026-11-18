import { test } from "node:test";
import assert from "node:assert/strict";
import {
  approvalChallenge,
  canonicalJson,
  checkApproval,
  generateDeviceKeys,
  newApprovedAction,
  newId,
  openEnvelope,
  parseEmail,
  parsePayload,
  safetyNumber,
  sealEnvelope,
  sendFields,
  signBoxKey,
  signEnvelope,
  toB64,
  verifyBoxKey,
  verifyEnvelopeSig,
  TEN_MINUTES,
  type Approval,
  type ApprovedAction,
  type Payload,
} from "../src/index.ts";
import { SoftAuthenticator, type AuthenticatorOptions } from "../src/testing.ts";

test("canonical JSON matches RFC 8785 examples", () => {
  assert.equal(canonicalJson({ b: 1, a: [true, null, "x"], c: { z: 0, y: -1.5 } }), '{"a":[true,null,"x"],"b":1,"c":{"y":-1.5,"z":0}}');
  assert.equal(canonicalJson({ "€": 1, "\r": 2, "1": 3 }), '{"\\r":2,"1":3,"€":1}');
  assert.equal(canonicalJson(1e21), "1e+21");
  assert.throws(() => canonicalJson("\ud800"));
});

test("emails follow MVP-CON-1 and normalize to lower case", () => {
  assert.equal(parseEmail("Ana.B+x@Acme.Test"), "ana.b+x@acme.test");
  for (const bad of ['"a"@acme.test', "ána@acme.test", "a@b", "a@@b.test", "a b@acme.test", `${"a".repeat(65)}@acme.test`]) {
    assert.throws(() => parseEmail(bad), bad);
  }
});

test("a box key signature binds the box key to the signing key", () => {
  const k = generateDeviceKeys();
  const other = generateDeviceKeys();
  const sig = signBoxKey(k.boxPublic, k.signSecret);
  assert.ok(verifyBoxKey(sig, k.boxPublic, k.signPublic));
  assert.ok(!verifyBoxKey(sig, other.boxPublic, k.signPublic));
  assert.ok(!verifyBoxKey(sig, k.boxPublic, other.signPublic));
});

const account = newId("acc");
const device = newId("dev");

function approve(auth: SoftAuthenticator, action: ApprovedAction, o: AuthenticatorOptions = {}): Approval {
  return { kind: "person", action: action.action, device: action.device, nonce: action.nonce, issuedAt: action.issuedAt, passkey: auth.id, ...auth.get(approvalChallenge(action), o) };
}

test("an approval verifies only for the exact action, fields, and passkey it was made for", () => {
  const auth = new SoftAuthenticator();
  const fields = { email: "bob@acme.test" };
  const action = newApprovedAction("contact_request", account, device, fields);
  const approval = approve(auth, action);
  const expect = { action: "contact_request" as const, account, fields, passkeys: [{ id: auth.id, publicKey: auth.publicKey }], now: new Date(), maxAgeMs: TEN_MINUTES };
  assert.equal(checkApproval(approval, expect), null);
  assert.equal(checkApproval(approval, { ...expect, fields: { email: "eve@acme.test" } }), "wrong_challenge");
  assert.equal(checkApproval(approval, { ...expect, action: "contact_accept" }), "wrong_action");
  assert.equal(checkApproval({ ...approval, action: "contact_accept" }, { ...expect, action: "contact_accept" }), "wrong_challenge");
  assert.equal(checkApproval(approval, { ...expect, account: newId("acc") }), "wrong_challenge");
  const stranger = new SoftAuthenticator();
  assert.equal(checkApproval(approval, { ...expect, passkeys: [{ id: auth.id, publicKey: stranger.publicKey }] }), "bad_signature");
  assert.equal(checkApproval(approval, { ...expect, passkeys: [] }), "wrong_passkey");
});

test("MVP-ID-5: each malformed ceremony is refused with its own reason", () => {
  const auth = new SoftAuthenticator();
  const fields = { account };
  const cases: [AuthenticatorOptions, string][] = [
    [{ rpId: "evil.test" }, "wrong_rp"],
    [{ userPresent: false }, "not_present"],
    [{ userVerified: false }, "not_verified"],
    [{ type: "webauthn.create" }, "wrong_type"],
    [{ crossOrigin: true }, "cross_origin"],
    [{ origin: "http://localhost.evil.test:1" }, "wrong_origin"],
    [{ origin: "https://localhost:443" }, "wrong_origin"],
  ];
  for (const [opts, reason] of cases) {
    const action = newApprovedAction("account_delete", account, device, fields);
    const got = checkApproval(approve(auth, action, opts), { action: "account_delete", account, fields, passkeys: [{ id: auth.id, publicKey: auth.publicKey }], now: new Date(), maxAgeMs: TEN_MINUTES });
    assert.equal(got, reason, JSON.stringify(opts));
  }
  const old = newApprovedAction("account_delete", account, device, fields, new Date(Date.now() - 11 * 60 * 1000));
  assert.equal(checkApproval(approve(auth, old), { action: "account_delete", account, fields, passkeys: [{ id: auth.id, publicKey: auth.publicKey }], now: new Date(), maxAgeMs: TEN_MINUTES }), "stale");
});

test("an envelope opens only for its recipient device, and a moved header breaks decryption", () => {
  const sender = generateDeviceKeys();
  const bob = generateDeviceKeys();
  const bobDevice = newId("dev");
  const payload: Payload = { pv: 1, kind: "briefing", title: "t", body: "CANARY body", fromEmail: parseEmail("ana@acme.test"), toEmail: parseEmail("bob@acme.test"), sentAt: new Date().toISOString() };
  const head = { v: 1 as const, id: newId("msg"), thread: newId("thr"), from: { account, device }, to: newId("acc"), createdAt: new Date().toISOString() };
  const sealed = sealEnvelope(head, payload, [{ id: bobDevice, boxKey: bob.boxPublic }]);
  assert.ok(!JSON.stringify(sealed).includes("CANARY"));
  const auth = new SoftAuthenticator();
  const action = newApprovedAction("send", account, device, sendFields(sealed));
  const env = signEnvelope(sealed, approve(auth, action), sender.signSecret);
  assert.ok(verifyEnvelopeSig(env, sender.signPublic));
  assert.ok(!verifyEnvelopeSig({ ...env, thread: newId("thr") }, sender.signPublic));
  assert.deepEqual(parsePayload(openEnvelope(env, bobDevice, bob.boxPublic, bob.boxSecret)), { ok: true, payload: { ...payload, overrides: undefined, source: undefined } });
  const resigned = signEnvelope({ ...sealed, thread: newId("thr") }, env.approval, sender.signSecret);
  assert.ok(verifyEnvelopeSig(resigned, sender.signPublic));
  assert.throws(() => openEnvelope(resigned, bobDevice, bob.boxPublic, bob.boxSecret));
  assert.throws(() => openEnvelope(env, newId("dev"), bob.boxPublic, bob.boxSecret));
});

test("MVP-MSG-1: unknown fields are dropped, unknown versions and kinds are unsupported", () => {
  const base = { pv: 1, fromEmail: "a@acme.test", toEmail: "b@acme.test", sentAt: "2026-10-25T00:00:00.000Z" };
  const ans = parsePayload({ ...base, kind: "answer", body: "x", answers: newId("msg"), extra: 1 });
  assert.ok(ans.ok && !("extra" in ans.payload));
  assert.deepEqual(parsePayload({ ...base, pv: 2, kind: "briefing" }), { ok: false, unsupported: true, reason: "unknown_pv" });
  assert.deepEqual(parsePayload({ ...base, kind: "poem", body: "x" }), { ok: false, unsupported: true, reason: "unknown_kind" });
  assert.equal(parsePayload({ ...base, kind: "briefing", body: "x" }).ok, false);
});

test("both sides compute the same safety number", () => {
  const a = { signKeys: [toB64(generateDeviceKeys().signPublic)], passkeys: [new SoftAuthenticator().publicKey.spki] };
  const b = { signKeys: [toB64(generateDeviceKeys().signPublic)], passkeys: [new SoftAuthenticator().publicKey.spki] };
  assert.equal(safetyNumber(a, b), safetyNumber(b, a));
  assert.match(safetyNumber(a, b), /^([0-9a-f]{4} ){7}[0-9a-f]{4}$/);
});
