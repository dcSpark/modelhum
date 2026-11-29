import { test, after } from "node:test";
import assert from "node:assert/strict";
import { generateDeviceKeys, openEnvelope, parseEmail, RelayError, UntrustedResponse, type Envelope } from "@modelhum/protocol";
import { SoftAuthenticator } from "@modelhum/protocol/testing";
import { briefing, codeFor, connect, enrollBody, signUp, startRelay } from "./helpers.ts";

const relay = await startRelay({ maxWaitMs: 2000 });
after(() => relay.close());

test("MVP-ID-1: a wrong code and an email with no pending code get the same answer, and the fifth wrong attempt kills the code", async () => {
  const email = parseEmail("codes@acme.test");
  await relay.client.ok("POST", "/v1/auth/start", { email });
  const keys = generateDeviceKeys();
  const auth = new SoftAuthenticator();
  const wrong = await relay.client.call("POST", "/v1/auth/verify", enrollBody(email, "000000" === codeFor(relay, email) ? "111111" : "000000", keys, auth));
  const none = await relay.client.call("POST", "/v1/auth/verify", enrollBody(parseEmail("nobody@acme.test"), "000000", keys, auth));
  assert.deepEqual([wrong.status, wrong.body], [none.status, none.body]);
  for (let i = 0; i < 4; i++) await relay.client.call("POST", "/v1/auth/verify", enrollBody(email, "999999x", keys, auth));
  const late = await relay.client.call("POST", "/v1/auth/verify", enrollBody(email, codeFor(relay, email), keys, auth));
  assert.equal(late.status, 401, "the right code after five wrong ones is refused");
});

test("MVP-ID-1: enrollment refuses a passkey created without user verification or for another challenge", async () => {
  const email = parseEmail("uv@acme.test");
  await relay.client.ok("POST", "/v1/auth/start", { email });
  const keys = generateDeviceKeys();
  const auth = new SoftAuthenticator();
  const body = enrollBody(email, codeFor(relay, email), keys, auth);
  const noUv = { ...body, creation: auth.create(new Uint8Array(32), { userVerified: false }) };
  const res = await relay.client.call("POST", "/v1/auth/verify", noUv);
  assert.equal(res.status, 400);
  assert.ok(!JSON.stringify(body).includes(Buffer.from(keys.signSecret).toString("base64")), "no private key in the enrollment request");
});

test("MVP-ID-2: requests must be signed, fresh, and not replayed", async () => {
  const ana = await signUp(relay, "ana2@acme.test");
  assert.equal((await relay.client.call("GET", "/v1/me")).status, 401, "unsigned");
  const stranger = relay.client.withDevice({ id: ana.device, signSecret: generateDeviceKeys().signSecret });
  assert.equal((await stranger.call("GET", "/v1/me")).status, 401, "signed by another key");
  const { RelayClient } = await import("@modelhum/protocol");
  const keys = (relay.client as unknown as { o: { responseKeys: Uint8Array[] } }).o.responseKeys;
  const late = new RelayClient({ baseUrl: relay.url, responseKeys: keys, device: { id: ana.device, signSecret: ana.keys.signSecret }, now: () => Date.now() - 301_000 });
  await assert.rejects(late.call("GET", "/v1/me"), "a request 301 seconds old is refused (its signed answer is stale too)");
  let captured: { url: string; init: RequestInit } | undefined;
  const recording: typeof fetch = async (input, init) => {
    captured = { url: String(input), init: init! };
    return fetch(input, init);
  };
  const rec = new RelayClient({ baseUrl: relay.url, responseKeys: keys, device: { id: ana.device, signSecret: ana.keys.signSecret }, fetch: recording });
  assert.equal((await rec.call("GET", "/v1/me")).status, 200);
  const replay = await fetch(captured!.url, captured!.init);
  assert.equal(replay.status, 409, "the same request id again is refused as replayed");
  const [a, b] = await Promise.all([ana.api.call("GET", "/v1/me"), ana.api.call("GET", "/v1/me")]);
  assert.deepEqual([a.status, b.status], [200, 200], "two identical requests in the same second both succeed");
});

test("MVP-NET-4: a response altered in transit is refused", async () => {
  const ana = await signUp(relay, "ana3@acme.test");
  const tampering: typeof fetch = async (input, init) => {
    const res = await fetch(input, init);
    const text = (await res.text()).replace("ana3", "eve3");
    return new Response(text, { status: res.status, headers: res.headers });
  };
  const { RelayClient } = await import("@modelhum/protocol");
  const evil = new RelayClient({ baseUrl: relay.url, responseKeys: [], fetch: tampering });
  await assert.rejects(evil.call("GET", "/v1/version"), UntrustedResponse);
  const keysOk = (relay.client as unknown as { o: { responseKeys: Uint8Array[] } }).o.responseKeys;
  const proxied = new RelayClient({ baseUrl: relay.url, responseKeys: keysOk, fetch: tampering, device: { id: ana.device, signSecret: ana.keys.signSecret } });
  await assert.rejects(proxied.call("GET", "/v1/me"), UntrustedResponse);
});

test("MVP-CON-1: a request for an unknown email gets the same answer as for a known one, and needs an approval", async () => {
  const ana = await signUp(relay, "ana4@acme.test");
  await signUp(relay, "known4@acme.test");
  const known = await ana.api.call("POST", "/v1/contact-requests", { email: "known4@acme.test", approval: ana.approve("contact_request", { email: "known4@acme.test" }) });
  const unknown = await ana.api.call("POST", "/v1/contact-requests", { email: "ghost4@acme.test", approval: ana.approve("contact_request", { email: "ghost4@acme.test" }) });
  assert.deepEqual([known.status, JSON.stringify(known.body)], [unknown.status, JSON.stringify(unknown.body)]);
  const none = await ana.api.call("POST", "/v1/contact-requests", { email: "x4@acme.test" });
  assert.equal(none.status, 403);
  const extra = await ana.api.call("POST", "/v1/contact-requests", { email: "x4@acme.test", note: "hi", approval: ana.approve("contact_request", { email: "x4@acme.test" }) });
  assert.equal(extra.status, 400, "no free-text field");
  const swapped = await ana.api.call("POST", "/v1/contact-requests", { email: "x4@acme.test", approval: ana.approve("contact_request", { email: "y4@acme.test" }) });
  assert.equal(swapped.status, 403, "an approval for another email is refused");
});

test("MVP-ID-5: the relay refuses a reused nonce and an approval for another action", async () => {
  const ana = await signUp(relay, "ana5@acme.test");
  const approval = ana.approve("contact_request", { email: "n5@acme.test" });
  assert.equal((await ana.api.call("POST", "/v1/contact-requests", { email: "n5@acme.test", approval })).status, 202);
  const again = await ana.api.call<{ reason: string }>("POST", "/v1/contact-requests", { email: "n5@acme.test", approval });
  assert.equal(again.status, 403);
  assert.equal(again.body.reason, "reused_nonce");
  const wrongAction = await ana.api.call<{ reason: string }>("POST", "/v1/contact-requests", { email: "m5@acme.test", approval: ana.approve("contact_accept", { email: "m5@acme.test" }) });
  assert.equal(wrongAction.body.reason, "wrong_action");
});

test("MVP-CON-3 and MVP-MSG-4: only contacts can send, and the approval must match the envelope bytes", async () => {
  const ana = await signUp(relay, "ana6@acme.test");
  const bob = await signUp(relay, "bob6@acme.test");
  const bobKeys = (await bob.api.ok<{ device: { id: string; boxKey: string } }>("GET", "/v1/me")).device;
  const early = await briefing(ana, bob, "hello", { devices: [bobKeys as never] });
  assert.equal((await ana.api.call<{ error: string }>("POST", "/v1/messages", { envelope: early })).body.error, "not_a_contact");
  await connect(ana, bob);
  const env = await briefing(ana, bob, "hello");
  const forged: Envelope = { ...env, ciphertext: env.ciphertext.slice(0, -4) + "AAA=" };
  const refused = await ana.api.call<{ error: string; reason: string }>("POST", "/v1/messages", { envelope: forged });
  assert.deepEqual([refused.status, refused.body.reason], [403, "wrong_challenge"]);
  assert.equal((await ana.api.call("POST", "/v1/messages", { envelope: env })).status, 202);
});

test("MVP-MSG-6: a repeated envelope gets the first answer, and the same id with other bytes is refused", async () => {
  const ana = await signUp(relay, "ana7@acme.test");
  const bob = await signUp(relay, "bob7@acme.test");
  await connect(ana, bob);
  const env = await briefing(ana, bob, "once");
  const first = await ana.api.call("POST", "/v1/messages", { envelope: env });
  const second = await ana.api.call("POST", "/v1/messages", { envelope: env });
  assert.deepEqual(first.body, second.body);
  const other = await briefing(ana, bob, "twice");
  const reused = await ana.api.call<{ error: string }>("POST", "/v1/messages", { envelope: { ...other, id: env.id } });
  assert.equal(reused.body.error, "id_reused");
  const { envelopes } = await bob.api.ok<{ envelopes: Envelope[] }>("GET", "/v1/inbox");
  assert.equal(envelopes.filter((e) => e.id === env.id).length, 1, "the recipient sees one copy");
});

test("MVP-NET-2 and MVP-OPS-1: a long-poll answers when an envelope arrives, and no relay table holds the body", async () => {
  const ana = await signUp(relay, "ana8@acme.test");
  const bob = await signUp(relay, "bob8@acme.test");
  await connect(ana, bob);
  const started = Date.now();
  const poll = bob.api.ok<{ envelopes: Envelope[] }>("GET", "/v1/inbox?wait=30");
  await new Promise((r) => setTimeout(r, 100));
  const env = await briefing(ana, bob, "CANARY-8f2e body text");
  await ana.api.ok("POST", "/v1/messages", { envelope: env });
  const { envelopes } = await poll;
  assert.ok(Date.now() - started < 1500, "answered before the wait ran out");
  assert.equal(envelopes[0]?.id, env.id);
  const payload = openEnvelope(envelopes[0]!, bob.device, bob.keys.boxPublic, bob.keys.boxSecret) as { body: string };
  assert.equal(payload.body, "CANARY-8f2e body text");
  for (const { name } of relay.db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[]) {
    const rows = JSON.stringify(relay.db.prepare(`SELECT * FROM ${name}`).all());
    assert.ok(!rows.includes("CANARY-8f2e"), `table ${name} has no canary`);
  }
  assert.equal((await ana.api.ok<{ state: string }>("GET", `/v1/messages/${env.id}/status`)).state, "delivered");
  await bob.api.ok("POST", `/v1/inbox/${env.id}/ack`, { result: "stored" });
  assert.equal((await bob.api.ok<{ envelopes: Envelope[] }>("GET", "/v1/inbox")).envelopes.length, 0, "acknowledged envelopes are gone");
});

test("MVP-ID-3: a second login revokes the first device, and its queued envelopes become undeliverable", async () => {
  const ana = await signUp(relay, "ana9@acme.test");
  const bob = await signUp(relay, "bob9@acme.test");
  await connect(ana, bob);
  const env = await briefing(ana, bob, "for the old laptop");
  await ana.api.ok("POST", "/v1/messages", { envelope: env });
  await signUp(relay, "bob9@acme.test");
  const old = await bob.api.call<{ error: string }>("GET", "/v1/me");
  assert.deepEqual([old.status, old.body.error], [401, "revoked"]);
  assert.equal((await ana.api.ok<{ state: string }>("GET", `/v1/messages/${env.id}/status`)).state, "undeliverable");
  assert.ok(relay.mail.some((m) => m.to === "bob9@acme.test" && m.subject.includes("new device")), "the account is told about the new device");
  const stale = await briefing(ana, bob, "sealed to the old keys", { devices: [{ id: bob.device, boxKey: Buffer.from(bob.keys.boxPublic).toString("base64") }] });
  const changed = await ana.api.call<{ error: string; devices: unknown[] }>("POST", "/v1/messages", { envelope: stale });
  assert.deepEqual([changed.status, changed.body.error, changed.body.devices.length], [409, "devices_changed", 1]);
});

test("MVP-CON-2: the requester sees a declined request as pending", async () => {
  const ana = await signUp(relay, "ana10@acme.test");
  const bob = await signUp(relay, "bob10@acme.test");
  await ana.api.ok("POST", "/v1/contact-requests", { email: bob.email, approval: ana.approve("contact_request", { email: bob.email }) });
  const { incoming } = await bob.api.ok<{ incoming: { id: string }[] }>("GET", "/v1/contact-requests");
  const noApproval = await bob.api.call("POST", `/v1/contact-requests/${incoming[0]!.id}/accept`, {});
  assert.equal(noApproval.status, 403);
  await bob.api.ok("POST", `/v1/contact-requests/${incoming[0]!.id}/decline`);
  const { outgoing } = await ana.api.ok<{ outgoing: { state: string }[] }>("GET", "/v1/contact-requests");
  assert.equal(outgoing[0]!.state, "pending");
  await assert.rejects(ana.api.ok("POST", "/v1/messages", { envelope: await briefing(ana, bob, "x", { devices: [] }) }), RelayError);
});
