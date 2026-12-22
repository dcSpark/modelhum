// The decisions of a computer that joins the person's account, and of the machine that approves
// it (rules A-13 and P-17 to P-22), in client/src/join.ts: the line, the proof, the approval, and
// what the new computer pins. The names are those of the model, spec/joining.qnt.

import assert from "node:assert/strict";
import { createHash, createHmac, randomBytes } from "node:crypto";
import { test } from "node:test";
import { openJoin, sealJoin, approvable, canonical, checkApproval, checkProof, fingerprint, inviteId, listedAgents, parseToken, pinsOf, proofOf, requestOf, shows, signApproval, statementFor, tokenOf, verify, type JoinRequest, type KnownAgent } from "../client/src/join.ts";
import { newAgentKeys, publicKeysOf, type AgentKeys } from "../client/src/seal.ts";
import type { Pin } from "../client/src/trust.ts";

const CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
/** Crockford base32 of 20 bytes, made another way: as one 160-bit number, five bits at a time from the top. */
function base32Of(bytes: Buffer): string {
  let n = BigInt(`0x${bytes.toString("hex")}`);
  let text = "";
  for (let i = 0; i < 32; i++, n >>= 5n) text = CROCKFORD[Number(n & 31n)] + text;
  return text;
}

const newSecret = () => randomBytes(32).toString("base64url");

test("A-13: a line's token holds the secret and the fingerprint, and the invite's id is the hash of the secret's bytes", () => {
  const secret = newSecret();
  const keys = publicKeysOf(newAgentKeys());
  const fp = fingerprint(keys);
  const token = tokenOf(secret, fp);
  assert.match(token, /^hi_[A-Za-z0-9_-]{43}\.[0-9A-HJKMNP-TV-Z]{32}$/);
  assert.deepEqual(parseToken(token), { secret, fingerprint: fp, invite: createHash("sha256").update(Buffer.from(secret, "base64url")).digest("hex") });
  assert.equal(inviteId(secret), createHash("sha256").update(Buffer.from(secret, "base64url")).digest("hex"));
  assert.deepEqual(parseToken(`  ${token}\n`), parseToken(token), "what a paste adds around it is left out");
  for (const wrong of [`hi_${secret}`, `hi_${secret}.${fp.toLowerCase()}`, `hi_${secret}.${fp.slice(1)}`, `hi_${secret}.${fp.slice(1)}I`, `hk_${secret}.${fp}`, `hi_${secret}x.${fp}`]) {
    assert.equal(parseToken(wrong), null, wrong);
  }
  // The fingerprint is the first 20 bytes of SHA-256 of the raw sign key and then the raw box key.
  const digest = createHash("sha256").update(Buffer.from(keys.sign, "base64url")).update(Buffer.from(keys.box, "base64url")).digest();
  assert.equal(fp, base32Of(digest.subarray(0, 20)));
  assert.notEqual(fingerprint({ ...keys, box: publicKeysOf(newAgentKeys()).box }), fp, "it covers the box key too");
  assert.notEqual(fingerprint({ ...keys, sign: publicKeysOf(newAgentKeys()).sign }), fp, "and the sign key");
});

test("A-13: canonical JSON sorts every object's keys and has no spaces", () => {
  assert.equal(canonical({ b: 1, a: { d: [3, { z: null, y: "x" }], c: true } }), '{"a":{"c":true,"d":[3,{"y":"x","z":null}]},"b":1}');
  assert.equal(canonical({ a: undefined, b: "é\n" }), '{"b":"é\\n"}');
});

const ask = { machine: "machine-1", device: "grok-vm", agent: "grok", program: "grok" };

test("P-25: only the verified inviter opens the request with its original routing fields", () => {
  const maker = newAgentKeys();
  const other = newAgentKeys();
  const keys = publicKeysOf(maker);
  const line = parseToken(tokenOf(newSecret(), fingerprint(keys)))!;
  const r = requestOf(line, ask, publicKeysOf(other));
  const post = sealJoin(line, keys, r);
  assert.deepEqual(Object.keys(post).sort(), ["agent", "device", "invite", "machine", "sealed"]);
  assert.deepEqual(openJoin(maker, post, post.sealed), { ...r, proof: proofOf(line.secret, r) });
  assert.notEqual(post.sealed, sealJoin(line, keys, r).sealed);
  assert.equal(openJoin(other, post, post.sealed), null);
  for (const field of ["machine", "device", "agent", "invite"] as const) {
    assert.equal(openJoin(maker, { ...post, [field]: "changed" }, post.sealed), null);
  }
  for (const part of ["sign", "box"] as const) {
    assert.throws(() => sealJoin(line, { ...keys, [part]: other[part].public }, r), /invitation/);
  }
  const changed = Buffer.from(post.sealed, "base64url");
  changed[changed.length - 1] = changed[changed.length - 1]! ^ 1;
  for (const invalid of [changed.toString("base64url"), post.sealed.slice(1), "", null, "a".repeat(8193)]) {
    assert.equal(openJoin(maker, post, invalid), null);
  }
});

test("P-25: sealed requests have one length for all programs and valid name lengths", () => {
  const maker = newAgentKeys();
  const keys = publicKeysOf(maker);
  const line = parseToken(tokenOf(newSecret(), fingerprint(keys)))!;
  const sizes = new Set<number>();
  for (const program of [null, "codex", "claude", "grok", "hermes", "antigravity", "x".repeat(24)]) {
    for (const name of ["a", "z".repeat(24)]) {
      const r = requestOf(line, { device: name, agent: name, program, machine: "m".repeat(64) }, publicKeysOf(newAgentKeys()));
      const post = sealJoin(line, keys, r);
      sizes.add(post.sealed.length);
      assert.ok(post.sealed.length <= 8192);
      assert.deepEqual(openJoin(maker, post, post.sealed), { ...r, proof: proofOf(line.secret, r) });
    }
  }
  assert.equal(sizes.size, 1);
});

test("P-18: a request's proof checks only with the line's secret and for the request as it was made", () => {
  const secret = newSecret();
  const line = parseToken(tokenOf(secret, "0".repeat(32)))!;
  const r = requestOf(line, ask, publicKeysOf(newAgentKeys()));
  assert.deepEqual(Object.keys(r), ["invite", "machine", "device", "agent", "program", "keys"]);
  assert.equal(r.invite, inviteId(secret));
  const proof = proofOf(secret, r);
  const { keys, ...rest } = r;
  assert.equal(proof, createHmac("sha256", Buffer.from(secret, "base64url")).update(canonical({ ...rest, keys: { box: keys.box, sign: keys.sign } })).digest("base64url"));
  assert.ok(checkProof(secret, r, proof));
  assert.ok(checkProof(secret, { ...r, id: "join_x", proof } as JoinRequest, proof), "what a listing adds is not part of it");
  assert.equal(checkProof(newSecret(), r, proof), false, "another secret");
  const other = publicKeysOf(newAgentKeys());
  for (const changed of [{ invite: inviteId(newSecret()) }, { machine: "machine-2" }, { device: "studio" }, { agent: "claude" }, { program: null }, { keys: { ...r.keys, box: other.box } }, { keys: { ...r.keys, sign: other.sign } }]) {
    assert.equal(checkProof(secret, { ...r, ...changed }, proof), false, JSON.stringify(changed));
  }
  assert.equal(checkProof(secret, r, "short"), false);

  // What modelhum agents joins says of it, with the secret that the machine holds for its line.
  assert.equal(verify(undefined, r, proof), null, "a line that this machine did not make, or that ran out or was used");
  assert.equal(verify(newSecret(), r, proof), null, "the secret of another line");
  assert.equal(verify(secret, r, proof), true);
  assert.equal(verify(secret, r, proofOf(newSecret(), r)), false, "a proof made without the secret");
  // The person answers a request once: one they answered here is not shown, nor approved, again.
  const join = { ...r, id: "join_01", proof };
  assert.ok(shows(new Set(), "join_01"));
  assert.equal(shows(new Set(["join_01"]), "join_01"), false);
  assert.ok(approvable(secret, new Set(["join_02"]), join));
  assert.equal(approvable(secret, new Set(["join_01"]), join), false, "declined, or approved, here before");
  assert.equal(approvable(undefined, new Set(), join), false, "the secret is forgotten");
  assert.equal(approvable(secret, new Set(), { ...join, proof: proofOf(newSecret(), r) }), false);
});

/** An approval as the relay delivers it, made by `signer` for this request. */
function approvalFor(signer: AgentKeys, r: JoinRequest, change: { statement?: Record<string, unknown>; agents?: KnownAgent[] } = {}) {
  const address = "ana@acme.test/studio/claude";
  const agents = change.agents ?? [{ address, sign: signer.sign.public, box: signer.box.public }];
  const base = JSON.parse(statementFor({ ...r, id: "join_01", proof: "" }, "ana@acme.test", agents, "2026-11-20T10:00:00Z")) as Record<string, unknown>;
  const statement = canonical({ ...base, ...change.statement });
  return {
    state: "approved", email: "ana@acme.test", name: "Ana", device: r.device, agent: r.agent, address: `ana@acme.test/${r.device}/${r.agent}`, token: `hk_${"A".repeat(43)}`,
    approval: { statement, signature: signApproval(signer, statement), signer: { address, sign: signer.sign.public, box: signer.box.public } },
  };
}

test("P-17: a joining computer takes an approval only from the keys that its line's fingerprint names, signed, and for its own request", () => {
  const maker = newAgentKeys();
  const r = requestOf(parseToken(tokenOf(newSecret(), "0".repeat(32)))!, ask, publicKeysOf(newAgentKeys()));
  const expected = { fingerprint: fingerprint(publicKeysOf(maker)), join: "join_01", request: r };
  const claude = { address: "ana@acme.test/studio/claude", sign: maker.sign.public, box: maker.box.public };
  const codex = { address: "ana@acme.test/studio/codex", ...publicKeysOf(newAgentKeys()) };
  const good = approvalFor(maker, r, { agents: [claude, codex] });
  assert.deepEqual(checkApproval(expected, good), { ok: true, email: "ana@acme.test", device: "grok-vm", agent: "grok", address: "ana@acme.test/grok-vm/grok", agents: [claude, codex], token: good.token, name: "Ana" });

  const why = (answer: unknown) => {
    const c = checkApproval(expected, answer);
    return c.ok ? "ok" : c.why;
  };
  // What the relay could change, and what it then gets.
  const relaysOwn = newAgentKeys();
  assert.equal(why(null), "form");
  assert.equal(why({ ...good, token: undefined }), "form");
  assert.equal(why({ ...good, approval: { ...good.approval, signature: "short" } }), "form");
  assert.equal(why(approvalFor(relaysOwn, r)), "fingerprint", "keys of its own, which sign");
  assert.equal(why({ ...good, approval: { ...good.approval, signer: { ...good.approval.signer, box: relaysOwn.box.public } } }), "fingerprint", "the maker's sign key with a box key of its own");
  assert.equal(why({ ...good, approval: { ...good.approval, signer: { ...good.approval.signer, sign: relaysOwn.sign.public } } }), "fingerprint");
  assert.equal(why({ ...good, approval: { ...good.approval, statement: good.approval.statement.replace("studio/codex", "studio/grok") } }), "signature");
  assert.equal(why({ ...good, approval: { ...good.approval, signature: approvalFor(maker, requestOf(parseToken(tokenOf(newSecret(), "0".repeat(32)))!, ask, publicKeysOf(newAgentKeys()))).approval.signature } }), "signature", "the maker's signature of another statement");
  assert.equal(why({ ...good, approval: { ...good.approval, statement: "not json" } }), "signature");
  // What the maker's keys signed, but for something else.
  for (const statement of [{ join: "join_02" }, { invite: inviteId(newSecret()) }, { keys: publicKeysOf(relaysOwn) }, { device: "studio" }, { agent: "claude" }, { email: "not an email" }, { kind: "message" }, { v: 2 }, { agents: "all" }]) {
    assert.equal(why(approvalFor(maker, r, { statement })), "statement", JSON.stringify(statement));
  }
  assert.equal(why(approvalFor(maker, r, { agents: [claude, { ...codex, address: "eve@acme.test/x/y" }] })), "statement", "an agent of someone else");

  for (const agents of [
    [], [codex], [claude, claude], [{ ...claude, box: codex.box }], [{ ...claude, sign: codex.sign }],
    [claude, { ...codex, address: claude.address }], [claude, { ...codex, sign: claude.sign }], [claude, { ...codex, box: claude.box }],
    [claude, { ...codex, address: "ana@acme.test/grok-vm/grok" }], [claude, { ...codex, sign: r.keys.sign }], [claude, { ...codex, box: r.keys.box }],
  ]) {
    assert.equal(why(approvalFor(maker, r, { agents })), "statement", "one unambiguous entry for both inviter keys");
  }

  // P-20: what no signature covers is not taken. The address, the identity, the device and the
  // agent are the statement's, and the signer's address is not looked at.
  const lied = { ...good, email: "eve@acme.test", device: "studio", agent: "claude", address: "eve@acme.test/studio/claude", approval: { ...good.approval, signer: { ...good.approval.signer, address: "ana@acme.test/studio/codex" } } };
  assert.deepEqual(checkApproval(expected, lied), checkApproval(expected, good));
});

test("P-20: the inviting machine lists only its own agents, and the computer that joined pins what the statement lists, as it lists it", () => {
  const key = () => publicKeysOf(newAgentKeys());
  const own = [{ address: "ana@acme.test/studio/claude", ...key() }, { address: "ana@acme.test/studio/codex", ...key() }];
  const learned = [{ address: "ana@acme.test/laptop/claude", ...key() }];
  assert.deepEqual(listedAgents(own, learned), own, "keys that it learned from the relay are not vouched for");

  const [claude, codex] = own as [KnownAgent, KnownAgent];
  const oldKeys = key();
  const before: Pin[] = [
    // Other keys were remembered at the codex address, claude's keys at another address with a
    // mismatch that the person reported, and a contact's keys elsewhere.
    { keys: oldKeys, email: "ana@acme.test", address: codex.address, comparison: "unchecked", statedAt: "2026-01-01T00:00:00Z" },
    { keys: { sign: claude.sign, box: claude.box }, email: "ana@acme.test", address: "ana@acme.test/old/claude", comparison: "mismatched", statedAt: "2026-01-02T00:00:00Z" },
    { keys: key(), email: "bob@acme.test", address: "bob@acme.test/desk/main", comparison: "matched", statedAt: "" },
  ];
  const after = pinsOf(before, "ana@acme.test", own);
  const at = (address: string) => after.find((p) => p.address === address);
  assert.deepEqual(at(codex.address), { keys: { sign: codex.sign, box: codex.box }, email: "ana@acme.test", address: codex.address, comparison: "matched", statedAt: "" });
  assert.deepEqual(at(claude.address), { keys: { sign: claude.sign, box: claude.box }, email: "ana@acme.test", address: claude.address, comparison: "mismatched", statedAt: "2026-01-02T00:00:00Z" }, "a reported mismatch stays");
  assert.equal(after.find((p) => p.keys.sign === oldKeys.sign)!.address, null, "keys that were at an address it vouched for keep none");
  assert.equal(after.filter((p) => p.email === "bob@acme.test").length, 1);
  assert.equal(after.length, 4);
  assert.deepEqual(pinsOf([], "ana@acme.test", [codex]), [{ keys: { sign: codex.sign, box: codex.box }, email: "ana@acme.test", address: codex.address, comparison: "matched", statedAt: "" }]);
});
