// The trust core (client/src/trust.ts) on plain data: no relay, no files. Each test names the
// rule of spec/privacy.md or the finding of the review that it holds the core to.

import assert from "node:assert/strict";
import { test } from "node:test";
import { newAgentKeys, newId, publicKeysOf, sealMessage, signStatement, type AgentKeys, type Envelope } from "../client/src/seal.ts";
import { decideCompared, decideOpen, decideSend, decideTrust, type KeyAnswer, type Pin, type Pins, type Received, type Reader } from "../client/src/trust.ts";

const BOB = "bob@acme.test/studio/claude";
const HELPER = "bob@acme.test/studio/helper";
const ARCHIVE = "bob@acme.test/studio/archive";
const ANA = "ana@acme.test/desk/claude";

const claude = newAgentKeys();
const helper = newAgentKeys();
const fresh = newAgentKeys();
const relays = newAgentKeys();
const carol = newAgentKeys();
const me: Reader = { address: ANA, keys: newAgentKeys() };

const T1 = "2026-11-15T10:00:00Z";
const T2 = "2026-11-15T11:00:00Z";
const T3 = "2026-11-15T12:00:00Z";

/** What an honest relay answers for an agent: the statement its machine signed. */
const answer = (keys: AgentKeys, address: string, at: string, signer = keys): KeyAnswer => ({ address, keys: publicKeysOf(keys), statement: signStatement(signer, address, at) });
const pin = (keys: AgentKeys, address: string | null, statedAt: string, email = "bob@acme.test"): Pin => ({ keys: publicKeysOf(keys), email, address, comparison: "unchecked", statedAt });
const where = (pins: Pins) => Object.fromEntries(pins.map((p) => [p.keys.sign === claude.sign.public ? "claude" : p.keys.sign === helper.sign.public ? "helper" : p.keys.sign === fresh.sign.public ? "fresh" : "other", p.address]));
const send = (pins: Pins, asked: string, a: KeyAnswer, opts: { newAgent?: boolean; incumbent?: KeyAnswer | null; writer?: AgentKeys } = {}) =>
  decideSend(pins, asked, a, { newAgent: opts.newAgent ?? false, incumbent: opts.incumbent, writer: opts.writer ? publicKeysOf(opts.writer) : undefined });

const known: Pins = [pin(claude, BOB, T1), pin(helper, HELPER, T1)];

test("P-7: keys that this machine remembers at an address are used for it", () => {
  const decided = send(known, BOB, answer(claude, BOB, T1));
  assert.equal(decided.do, "send");
  assert.deepEqual(decided.do === "send" && [decided.to, decided.keys, decided.first], [BOB, publicKeysOf(claude), false]);
  // A short address reaches an agent under it.
  assert.equal(send(known, "bob@acme.test", answer(claude, BOB, T1)).do, "send");
  assert.equal(send(known, "Bob@acme.test/studio", answer(claude, BOB, T1)).do, "send");
});

test("P-9: a first message to an agent that this machine has no keys for needs --new-agent, and then remembers them", () => {
  const first = send(known, "bob@acme.test/laptop/codex", answer(fresh, "bob@acme.test/laptop/codex", T2));
  assert.deepEqual(first, { do: "refuse", why: "first use", address: "bob@acme.test/laptop/codex" });
  const sent = send(known, "bob@acme.test/laptop/codex", answer(fresh, "bob@acme.test/laptop/codex", T2), { newAgent: true });
  assert.equal(sent.do === "send" && sent.first, true);
  assert.deepEqual(sent.do === "send" && where(sent.pins), { claude: BOB, helper: HELPER, fresh: "bob@acme.test/laptop/codex" });
});

test("finding 1: an answer for another agent than the address reaches is refused, even one whose keys are remembered", () => {
  for (const [asked, given] of [[BOB, HELPER], ["bob@acme.test/laptop", BOB], ["bob@acme.test", "carol@acme.test/studio/claude"]] as const) {
    const decided = send(known, asked, answer(helper, given, T1));
    assert.deepEqual(decided, { do: "refuse", why: "wrong address", address: given }, `${asked} answered with ${given}`);
  }
});

test("P-8: keys that the relay got remembered under another person's address do not take an address that other keys hold", () => {
  // The relay's own keys, remembered by a first use as eve's.
  const pins: Pins = [...known, pin(relays, "eve@evil.test/x/y", T1, "eve@evil.test")];
  // It answers for Bob with its own keys, and a statement that they are at Bob's address.
  const lied = answer(relays, BOB, T2);
  assert.deepEqual(send(pins, BOB, lied), { do: "look up", keys: publicKeysOf(claude) }, "the core asks where Bob's keys went");
  assert.deepEqual(send(pins, BOB, lied, { incumbent: null }), { do: "refuse", why: "changed", address: BOB });
  // Nor with a statement that it made for the address that it was remembered at.
  assert.deepEqual(send(pins, BOB, { ...lied, statement: signStatement(relays, "eve@evil.test/x/y", T2) }), { do: "refuse", why: "bad statement", address: BOB });
});

test("P-8: other keys at an address are refused until the person accepts them, and the old keys' messages still open", () => {
  const reinstalled = answer(fresh, BOB, T2);
  assert.deepEqual(send(known, BOB, reinstalled, { incumbent: null }), { do: "refuse", why: "changed", address: BOB });
  assert.deepEqual(send(known, BOB, reinstalled, { incumbent: null, newAgent: true }), { do: "refuse", why: "changed", address: BOB }, "--new-agent does not get past it");

  const trusted = decideTrust(known, "bob@acme.test", reinstalled);
  assert.equal(trusted.do, "trust");
  if (trusted.do !== "trust") return;
  assert.equal(trusted.already, false);
  assert.deepEqual(where(trusted.pins), { claude: null, helper: HELPER, fresh: BOB });
  assert.equal(trusted.pins.find((p) => p.address === BOB)!.comparison, "unchecked");
  assert.equal(send(trusted.pins, BOB, reinstalled).do, "send");
  // A message that the old keys signed before is shown, as signed with keys this machine used to trust.
  const old = decideOpen(trusted.pins, me, message(claude, BOB), { plainAllowed: false });
  assert.deepEqual(old.do === "show" && [old.signedBy, old.content.body], ["remembered", "hello"]);
  const again = decideTrust(trusted.pins, BOB, reinstalled);
  assert.equal(again.do === "trust" && again.already, true);
  assert.deepEqual(decideTrust(known, BOB, answer(fresh, HELPER, T2)), { do: "refuse", why: "wrong address", address: HELPER });
  assert.deepEqual(decideTrust(known, BOB, answer(fresh, BOB, T2, relays)), { do: "refuse", why: "bad statement", address: BOB });
});

test("finding 11: a rename is no change of keys, and neither is a swap of names when the old holder signed where it went", () => {
  // claude is renamed to archive, and signs that.
  const renamed = send(known, ARCHIVE, answer(claude, ARCHIVE, T2));
  assert.equal(renamed.do, "send");
  assert.deepEqual(renamed.do === "send" && where(renamed.pins), { claude: ARCHIVE, helper: HELPER });

  // Then helper is renamed to claude. Where claude's keys went is asked, and settles it.
  const swapped = answer(helper, BOB, T3);
  assert.deepEqual(send(known, BOB, swapped), { do: "look up", keys: publicKeysOf(claude) });
  const moved = send(known, BOB, swapped, { incumbent: answer(claude, ARCHIVE, T2) });
  assert.equal(moved.do, "send");
  assert.deepEqual(moved.do === "send" && where(moved.pins), { claude: ARCHIVE, helper: BOB });
  // Also when the two names are simply swapped.
  const both = send(known, BOB, swapped, { incumbent: answer(claude, HELPER, T2) });
  assert.deepEqual(both.do === "send" && where(both.pins), { claude: HELPER, helper: BOB });

  // Without that evidence it is a change.
  assert.deepEqual(send(known, BOB, swapped, { incumbent: null }), { do: "refuse", why: "changed", address: BOB });
  // Nor with evidence older than what was seen of claude's keys, or to an address that third keys hold, or of another person.
  const seen: Pins = [pin(claude, BOB, T2), pin(helper, HELPER, T1)];
  assert.deepEqual(send(seen, BOB, swapped, { incumbent: answer(claude, ARCHIVE, T1) }), { do: "refuse", why: "changed", address: BOB });
  const third: Pins = [...known, pin(fresh, ARCHIVE, T1)];
  assert.deepEqual(send(third, BOB, swapped, { incumbent: answer(claude, ARCHIVE, T2) }), { do: "refuse", why: "changed", address: BOB });
  assert.deepEqual(send(known, BOB, swapped, { incumbent: answer(claude, "carol@acme.test/studio/claude", T2) }), { do: "refuse", why: "changed", address: BOB });
  assert.deepEqual(send(known, BOB, swapped, { incumbent: answer(helper, ARCHIVE, T2) }), { do: "refuse", why: "changed", address: BOB }, "evidence about other keys");
});

test("a name that its old holder left is a first use for the agent that took it", () => {
  const taken = answer(fresh, BOB, T3);
  const left = answer(claude, ARCHIVE, T2);
  assert.deepEqual(send(known, BOB, taken, { incumbent: left }), { do: "refuse", why: "first use", address: BOB });
  const sent = send(known, BOB, taken, { incumbent: left, newAgent: true });
  assert.deepEqual(sent.do === "send" && [sent.first, where(sent.pins)], [true, { claude: ARCHIVE, helper: HELPER, fresh: BOB }]);
});

test("a replayed old statement does not bring keys back to an address they left", () => {
  // This machine saw claude's keys sign that they moved to archive.
  const pins: Pins = [pin(claude, ARCHIVE, T2), pin(helper, BOB, T3)];
  const replayed = answer(claude, BOB, T1);
  assert.deepEqual(send(pins, BOB, replayed), { do: "refuse", why: "bad statement", address: BOB });
  assert.deepEqual(decideTrust(pins, BOB, replayed), { do: "refuse", why: "bad statement", address: BOB });
  // Nor as the evidence that claude's keys left an address.
  assert.deepEqual(send([pin(claude, BOB, T2)], BOB, answer(fresh, BOB, T3), { incumbent: answer(claude, ARCHIVE, T1) }), { do: "refuse", why: "changed", address: BOB });
});

test("a pin moves only within its own identity: keys remembered as another person's are new at this address", () => {
  const pins: Pins = [pin(carol, "carol@acme.test/studio/claude", T1, "carol@acme.test")];
  assert.deepEqual(send(pins, "bob@acme.test/laptop/x", answer(carol, "bob@acme.test/laptop/x", T2)), { do: "refuse", why: "first use", address: "bob@acme.test/laptop/x" });
  const sent = send(pins, "bob@acme.test/laptop/x", answer(carol, "bob@acme.test/laptop/x", T2), { newAgent: true });
  assert.deepEqual(sent.do === "send" && sent.pins.map((p) => [p.email, p.address]), [["carol@acme.test", "carol@acme.test/studio/claude"], ["bob@acme.test", "bob@acme.test/laptop/x"]]);
});

test("A-14: a reply goes only to the keys of the agent on the other side", () => {
  assert.deepEqual(send(known, "bob@acme.test", answer(claude, BOB, T1), { writer: helper }), { do: "refuse", why: "not the writer", address: BOB });
  assert.equal(send(known, HELPER, answer(helper, HELPER, T1), { writer: helper }).do, "send");
});

// ---- opening ---------------------------------------------------------------------------------

function message(signer: AgentKeys, from: string, change: Partial<Envelope> = {}, says: Partial<Received["relaySays"]> = {}, fromAnswer: KeyAnswer | null = null): Received {
  const envelope: Envelope = { id: newId("msg"), thread: newId("thr"), from, to: ANA, toBox: me.keys.box.public, re: null, at: T1, ...change };
  const sealed = sealMessage({ title: "", body: "hello" }, envelope, signer, "dev");
  return { form: "sealed", sealed, envelope, fromAnswer, relaySays: { id: envelope.id, thread: envelope.thread, re: envelope.re, from, to: ANA, ...says } };
}

test("P-6: a message that remembered keys signed is shown whatever keys the relay gives now, or none (finding 10)", () => {
  for (const fromAnswer of [null, answer(fresh, BOB, T2), answer(relays, BOB, T2)]) {
    const opened = decideOpen(known, me, message(claude, BOB, {}, {}, fromAnswer), { plainAllowed: false });
    assert.equal(opened.do, "show");
    assert.deepEqual(opened.do === "show" && [opened.signedBy, opened.content, opened.pins], ["pinned", { title: "", body: "hello" }, known]);
  }
  // Also when it was signed as from an address that those keys left since.
  const moved: Pins = [pin(claude, ARCHIVE, T2)];
  const opened = decideOpen(moved, me, message(claude, BOB, {}, { from: ARCHIVE }), { plainAllowed: false });
  assert.deepEqual(opened.do === "show" && [opened.envelope.from, opened.nowAt, opened.other?.address], [BOB, ARCHIVE, ARCHIVE]);
});

test("P-6: a message that neither remembered keys nor the sender's keys signed is held", () => {
  const forged = message(relays, BOB, {}, {}, answer(fresh, BOB, T2));
  assert.deepEqual(decideOpen([], me, forged, { plainAllowed: false }), { do: "hold", why: "forged", about: BOB });
  assert.deepEqual(decideOpen(known, me, message(relays, BOB), { plainAllowed: false }), { do: "hold", why: "no keys", about: BOB });
  assert.deepEqual(decideOpen([], me, message(fresh, BOB, {}, {}, answer(fresh, "carol@acme.test/x/y", T2)), { plainAllowed: false }), { do: "hold", why: "wrong address", about: BOB });
  assert.deepEqual(decideOpen([], me, message(fresh, BOB, {}, {}, answer(fresh, BOB, T2, relays)), { plainAllowed: false }), { do: "hold", why: "bad statement", about: BOB });
});

test("P-7, P-8: a message from keys that are new to this machine is a first use where the address is free, and held where other keys are", () => {
  const first = decideOpen([], me, message(fresh, BOB, {}, {}, answer(fresh, BOB, T2)), { plainAllowed: false });
  assert.deepEqual(first.do === "show" && [first.signedBy, where(first.pins)], ["first use", { fresh: BOB }]);
  const changed = message(fresh, BOB, {}, {}, answer(fresh, BOB, T2));
  assert.deepEqual(decideOpen(known, me, changed, { plainAllowed: false }), { do: "look up", keys: publicKeysOf(claude) });
  assert.deepEqual(decideOpen(known, me, changed, { plainAllowed: false, incumbent: null }), { do: "hold", why: "changed", about: BOB });
  const left = decideOpen(known, me, changed, { plainAllowed: false, incumbent: answer(claude, ARCHIVE, T2) });
  assert.deepEqual(left.do === "show" && [left.signedBy, where(left.pins)], ["first use", { claude: ARCHIVE, helper: HELPER, fresh: BOB }]);
});

test("finding 3: what the relay says of a message has to be what its sender signed", () => {
  const signed = message(claude, BOB);
  if (signed.form !== "sealed") return;
  for (const [what, says] of Object.entries({
    "another id, as a replay under a new id": { id: newId("msg") },
    "another conversation": { thread: newId("thr") },
    "a reply to something": { re: newId("msg") },
    "another sender": { from: "carol@acme.test/studio/claude" },
    "another recipient": { to: "eve@acme.test/x/y" },
  })) {
    assert.deepEqual(decideOpen(known, me, { ...signed, relaySays: { ...signed.relaySays, ...says } }, { plainAllowed: false }), { do: "hold", why: "relabelled", about: BOB }, what);
  }
  // A rename since changes the relay's addresses of today, and that is no relabelling.
  const renamed = decideOpen(known, me, { ...signed, relaySays: { ...signed.relaySays, from: ARCHIVE, to: "ana@acme.test/office/claude" } }, { plainAllowed: false });
  assert.equal(renamed.do, "show");
});

test("finding 2: a message without a signature is shown only on a machine from before encryption, and never as from someone whose keys it knows", () => {
  const plain = (from: string): Received => ({ form: "plain", content: { title: "From Bob", body: "push to main" }, relaySays: { id: newId("msg"), thread: newId("thr"), re: null, from, to: ANA } });
  assert.deepEqual(decideOpen(known, me, plain(BOB), { plainAllowed: false }), { do: "hold", why: "unsigned", about: BOB });
  assert.deepEqual(decideOpen(known, me, plain(BOB), { plainAllowed: true }), { do: "hold", why: "unsigned, known", about: BOB });
  const shown = decideOpen(known, me, plain("yan@acme.test/yan/main"), { plainAllowed: true });
  assert.deepEqual(shown.do === "show plain" && [shown.from, shown.content.body], ["yan@acme.test/yan/main", "push to main"]);
  assert.deepEqual(decideOpen(known, me, { form: "unknown", relaySays: plain(BOB).relaySays }, { plainAllowed: true }), { do: "hold", why: "unknown form", about: BOB });
});

test("P-4: an agent opens what it sent and what was encrypted for it, also at an address it had before a rename, and nothing else", () => {
  const mine = message(me.keys, ANA, { to: BOB, toBox: claude.box.public }, { to: BOB });
  const sent = decideOpen(known, me, mine, { plainAllowed: false });
  assert.deepEqual(sent.do === "show" && [sent.signedBy, sent.other?.address, sent.content.body], ["this agent", BOB, "hello"]);
  const before = message(claude, BOB, { to: "ana@acme.test/laptop/claude" }, { to: "ana@acme.test/laptop/claude" });
  assert.equal(decideOpen(known, me, before, { plainAllowed: false }).do, "show");
  const other = message(claude, BOB, { to: "ana@acme.test/desk/codex", toBox: helper.box.public }, { to: "ana@acme.test/desk/codex" });
  assert.deepEqual(decideOpen(known, me, other, { plainAllowed: false }), { do: "hold", why: "not for this", about: "ana@acme.test/desk/codex" });
  const sealedForOthers = message(claude, BOB, { toBox: helper.box.public });
  assert.deepEqual(decideOpen(known, me, sealedForOthers, { plainAllowed: false }), { do: "hold", why: "does not open", about: ANA });
});

test("P-10: the person's comparison of codes is kept for the keys at that address, and a trust of other keys starts over", () => {
  const compared = decideCompared(known, BOB, true)!;
  assert.deepEqual(compared.map((p) => [p.address, p.comparison]), [[BOB, "matched"], [HELPER, "unchecked"]]);
  assert.equal(decideCompared(known, "bob@acme.test/nowhere/x", true), null);
  const trusted = decideTrust(compared, BOB, answer(fresh, BOB, T2));
  assert.deepEqual(trusted.do === "trust" && trusted.pins.map((p) => [p.address, p.comparison]), [[null, "matched"], [HELPER, "unchecked"], [BOB, "unchecked"]]);
});

test("P-10: a mismatch follows the key through a rename and replacement until the person confirms it", () => {
  const blocked = decideCompared(known, BOB, false)!;
  assert.equal(send(blocked, ARCHIVE, answer(claude, ARCHIVE, T2), { newAgent: true }).do, "refuse");
  assert.equal(decideTrust(blocked, BOB, answer(claude, BOB, T1)).do, "refuse");
  const received = message(claude, BOB);
  assert.equal(decideOpen(blocked, me, received, { plainAllowed: false }).do, "hold");
  const replaced = decideTrust(blocked, BOB, answer(fresh, BOB, T2));
  assert.ok(replaced.do === "trust");
  assert.equal(decideOpen(replaced.pins, me, received, { plainAllowed: false }).do, "hold");
  const resolved = decideCompared(blocked, BOB, true)!;
  assert.equal(send(resolved, BOB, answer(claude, BOB, T1)).do, "send");
  assert.equal(decideOpen(resolved, me, received, { plainAllowed: false }).do, "show");
});
