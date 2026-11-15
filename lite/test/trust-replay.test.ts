// Histories of the model spec/keys.qnt, run against the trust core (client/src/trust.ts).
//
// The model proves its rules about its own decideSend, decideOpen and trusted. That says
// something about the client only while the client decides the same. So this test has Quint
// make random histories of the model, with a relay that lies in every way the model knows, and
// at each step gives the real functions the same inputs, with real keys, real signatures and
// real encrypted messages. They have to decide what the model decided, and remember the same
// keys afterwards.
//
// It needs quint, which CI has. Without it the test is skipped. To run it here:
//   QUINT="npx --yes @informalsystems/quint@0.33.1" node --test lite/test/trust-replay.test.ts

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { newAgentKeys, newId, publicKeysOf, sealMessage, signStatement, type AgentKeys, type Envelope } from "../client/src/seal.ts";
import { decideCompared, decideOpen, decideSend, decideTrust, type KeyAnswer, type Pins, type Reader, type Received } from "../client/src/trust.ts";

const QUINT = (process.env.QUINT ?? "quint").split(" ");
const HISTORIES = Number(process.env.HANDOFF_MODEL_HISTORIES ?? 400);
const SEED = process.env.HANDOFF_MODEL_SEED ?? `0x${Math.floor(Math.random() * 2 ** 48).toString(16)}`;
const quint = (args: string[]) => spawnSync(QUINT[0]!, [...QUINT.slice(1), ...args], { encoding: "utf8" });
// With QUINT set, as in CI, the test runs or fails. It is skipped only where nobody asked for it.
const skip = process.env.QUINT || quint(["--version"]).status === 0 ? false : "needs quint: set QUINT to the command that runs it";

// ---- the model's world, made real ------------------------------------------------------------

// The model's keys are numbers. 99 are the relay's own.
const RELAYS_OWN = 99;
const keys = new Map<number, AgentKeys>([10, 11, 20, RELAYS_OWN].map((n) => [n, newAgentKeys()]));
const numberOf = (sign: string) => [...keys].find(([, k]) => k.sign.public === sign)![0];
const me: Reader = { address: "holder@acme.test/desk/claude", keys: newAgentKeys() };

const addressOf = (label: string) => `ana@acme.test/studio/${label}`;
const labelOf = (address: string | null) => (address === null ? "" : address.split("/")[2]!);
const atOf = (n: number) => `2026-01-01T00:00:0${n}Z`;
const timeOf = (at: string) => Number(at.slice(18, 19));
const MESSAGE = ["", newId("msg", 1), newId("msg", 2)];
const THREAD = ["", newId("thr", 1), newId("thr", 2)];

interface Statement {
  key: number;
  address: string;
  at: number;
}
interface ModelPin {
  key: number;
  address: string;
  compared: boolean;
  statedAt: number;
}
interface State {
  said: Statement[];
  pins: ModelPin[];
  told: string;
  last: { what: string };
  "mbt::actionTaken": string;
  "mbt::nondetPicks": Picks;
}
/** What the model picked at random for a step. Only what the step's action picks is set. */
interface Picks {
  asked: string;
  where: string;
  s: Statement;
  left: Statement;
  newAgent: boolean;
  plainAllowed: boolean;
  m: { id: number; thread: number; key: number };
  saysId: number;
  saysThread: number;
}

/**
 * What the relay puts in front of the holder for a statement of the model. The agent's own
 * signature is on it only when the agent said so, in `said`. The relay signs anything with its
 * own keys, and for a statement that nobody signed it signs in the agent's place, which does
 * not hold. The model's "no statement" is null.
 */
function answerFor(s: Statement, said: Statement[]): KeyAnswer | null {
  if (s.key === 0) return null;
  const real = s.key === RELAYS_OWN || said.some((x) => x.key === s.key && x.address === s.address && x.at === s.at);
  const address = addressOf(s.address);
  return { address, keys: publicKeysOf(keys.get(s.key)!), statement: signStatement(keys.get(real ? s.key : RELAYS_OWN)!, address, atOf(s.at)) };
}

// The model's answer for an address that is not about that address at all.
const elsewhere = (): KeyAnswer => {
  const address = "eve@evil.test/x/y";
  return { address, keys: publicKeysOf(keys.get(RELAYS_OWN)!), statement: signStatement(keys.get(RELAYS_OWN)!, address, atOf(0)) };
};

const modelled = (pins: Pins): ModelPin[] =>
  pins
    .map((pin) => ({ key: numberOf(pin.keys.sign), address: labelOf(pin.address), compared: pin.compared, statedAt: timeOf(pin.statedAt) }))
    .sort((a, b) => a.key - b.key);
const sorted = (pins: ModelPin[]) => [...pins].sort((a, b) => a.key - b.key);

/** What the model told the person after a send, for each way the core refuses one. */
const TOLD = { "wrong address": "wrong address", "bad statement": "bad statement", changed: "changed", "first use": "new agent" } as const;

// ---- reading Quint's histories ---------------------------------------------------------------

// ITF writes a number as {"#bigint"}, a set as {"#set"}, a map as {"#map"}, and what was not
// picked in a step as the variant None.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function plain(value: any): any {
  if (value === null || typeof value !== "object") return value;
  if ("#bigint" in value) return Number(value["#bigint"]);
  if ("#set" in value) return value["#set"].map(plain);
  if ("#map" in value) return Object.fromEntries(value["#map"].map(([k, v]: [unknown, unknown]) => [String(plain(k)), plain(v)]));
  if ("#tup" in value) return value["#tup"].map(plain);
  if (value.tag === "Some") return plain(value.value);
  if (value.tag === "None") return undefined;
  if (Array.isArray(value)) return value.map(plain);
  return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, plain(v)]));
}

function histories(): State[][] {
  const dir = mkdtempSync(join(tmpdir(), "handoff-model-"));
  try {
    const run = quint(["run", join(import.meta.dirname, "../spec/keys.qnt"), "--mbt", "--max-steps=6", `--max-samples=${HISTORIES}`, `--n-traces=${HISTORIES}`, `--seed=${SEED}`, `--out-itf=${join(dir, "h.itf.json")}`]);
    assert.equal(run.status, 0, run.stdout + run.stderr);
    return readdirSync(dir).map((file) => plain(JSON.parse(readFileSync(join(dir, file), "utf8")).states) as State[]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// ---- one step of the model, on the real core --------------------------------------------------

/** The holder's pins after the step, as the real core decides it. Throws when it decides otherwise than the model. */
function step(pins: Pins, before: State, after: State): Pins {
  const picks = after["mbt::nondetPicks"];
  const said = before.said;

  switch (after["mbt::actionTaken"]) {
    case "send": {
      const asked = addressOf(picks.asked);
      const answer = answerFor(picks.s, said) ?? elsewhere();
      let decided = decideSend(pins, asked, answer, { newAgent: picks.newAgent });
      if (decided.do === "look up") decided = decideSend(pins, asked, answer, { newAgent: picks.newAgent, incumbent: answerFor(picks.left, said) });
      assert.notEqual(decided.do, "look up");
      if (decided.do === "send") {
        assert.equal(after.told, "", "the core sends, and the model refused");
        assert.equal(after.last.what, "sent");
        assert.deepEqual(publicKeysOf(keys.get(picks.s.key)!), decided.keys);
        return decided.pins;
      }
      assert.equal(decided.do === "refuse" && TOLD[decided.why as keyof typeof TOLD], after.told, "the core and the model refuse for different reasons");
      return pins;
    }

    case "receive": {
      const m = picks.m;
      const relaySays = { id: MESSAGE[picks.saysId]!, thread: THREAD[picks.saysThread]!, kind: "message", re: null, from: addressOf("a"), to: me.address };
      let received: Received;
      if (m.key === 0) {
        received = { form: "plain", content: { title: "", body: "text with no signature" }, relaySays };
      } else {
        const envelope: Envelope = { id: MESSAGE[m.id]!, thread: THREAD[m.thread]!, from: addressOf("a"), to: me.address, toBox: me.keys.box.public, kind: "message", re: null, at: atOf(0) };
        received = { form: "sealed", sealed: sealMessage({ title: "", body: "text" }, envelope, keys.get(m.key)!), envelope, relaySays, fromAnswer: answerFor(picks.s, said) };
      }
      let decided = decideOpen(pins, me, received, { plainAllowed: picks.plainAllowed });
      if (decided.do === "look up") decided = decideOpen(pins, me, received, { plainAllowed: picks.plainAllowed, incumbent: null });
      const what = { show: "shown", "show plain": "plain", hold: "held", "look up": "look up" }[decided.do];
      assert.equal(what, after.last.what, `the core's ${decided.do}${decided.do === "hold" ? ` (${decided.why})` : ""} is not what the model did`);
      return decided.do === "show" || decided.do === "show plain" ? decided.pins : pins;
    }

    case "trust": {
      // The model takes this step only when the person's word is accepted.
      const answer = answerFor(picks.s, said);
      assert.ok(answer, "the model trusted no statement");
      const decided = decideTrust(pins, addressOf(picks.asked), answer);
      assert.equal(decided.do, "trust");
      return decided.do === "trust" ? decided.pins : pins;
    }

    case "compareCodes": {
      const compared = decideCompared(pins, addressOf(picks.where), after.told !== "codes differ");
      assert.ok(compared, "the model compared the code of keys that the core does not remember there");
      return compared;
    }

    default:
      // The contact's side: renamed, set up again, removed, writes. The holder hears nothing.
      return pins;
  }
}

test("the trust core decides every step of the model's histories as the model does (spec/keys.qnt)", { skip }, () => {
  const all = histories();
  assert.ok(all.length > 0, "quint wrote no history");
  const taken = new Map<string, number>();
  for (const [h, states] of all.entries()) {
    let pins: Pins = [];
    for (let i = 1; i < states.length; i++) {
      const [before, after] = [states[i - 1]!, states[i]!];
      const action = after["mbt::actionTaken"];
      taken.set(action, (taken.get(action) ?? 0) + 1);
      const where = `history ${h}, step ${i} (${action}), seed ${SEED}`;
      try {
        pins = step(pins, before, after);
      } catch (e) {
        throw new Error(`${where}: ${(e as Error).message}\npicks: ${JSON.stringify(after["mbt::nondetPicks"])}\nmodel pins before: ${JSON.stringify(before.pins)}`);
      }
      assert.deepEqual(modelled(pins), sorted(after.pins), `${where}: the core remembers other keys than the model`);
    }
  }
  // A run that never sent, opened, or trusted would prove nothing.
  for (const action of ["send", "receive", "trust", "compareCodes", "renamed"]) assert.ok((taken.get(action) ?? 0) > 0, `no history had the step ${action}`);
});
