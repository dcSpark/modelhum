import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { keyHash, newAgentKeys, newId, publicKeysOf, sealMessage, signStatement, type AgentKeys, type Envelope } from "../client/src/seal.ts";
import { decideCompared, decideOpen, decideSend, decideTrust, type KeyAnswer, type Pins, type Reader, type Received } from "../client/src/trust.ts";
import { readItfStates } from "./itf.ts";

const QUINT = (process.env.QUINT ?? "quint").split(" ");
const HISTORIES = Number(process.env.MODELHUM_MODEL_HISTORIES ?? 400);
const SEED = process.env.MODELHUM_MODEL_SEED ?? `0x${Math.floor(Math.random() * 2 ** 48).toString(16)}`;
const quint = (args: string[]) => spawnSync(QUINT[0]!, [...QUINT.slice(1), ...args], { encoding: "utf8" });
const skip = process.env.QUINT || quint(["--version"]).status === 0 ? false : "needs quint: set QUINT to the command that runs it";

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
  comparison: string;
  statedAt: number;
}
interface State {
  said: Statement[];
  pins: ModelPin[];
  told: string;
  trustsContact: boolean;
  last: { what: string };
  "mbt::actionTaken": string;
  "mbt::nondetPicks": Picks;
}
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

function answerFor(s: Statement, said: Statement[]): KeyAnswer | null {
  if (s.key === 0) return null;
  const real = s.key === RELAYS_OWN || said.some((x) => x.key === s.key && x.address === s.address && x.at === s.at);
  const address = addressOf(s.address);
  return { address, keys: publicKeysOf(keys.get(s.key)!), statement: signStatement(keys.get(real ? s.key : RELAYS_OWN)!, address, atOf(s.at)) };
}

const elsewhere = (): KeyAnswer => {
  const address = "eve@evil.test/x/y";
  return { address, keys: publicKeysOf(keys.get(RELAYS_OWN)!), statement: signStatement(keys.get(RELAYS_OWN)!, address, atOf(0)) };
};

const modelled = (pins: Pins): ModelPin[] =>
  pins
    .map((pin) => ({ key: numberOf(pin.keys.sign), address: labelOf(pin.address), comparison: pin.comparison, statedAt: timeOf(pin.statedAt) }))
    .sort((a, b) => a.key - b.key);
const sorted = (pins: ModelPin[]) => [...pins].sort((a, b) => a.key - b.key);

const TOLD = { "wrong address": "wrong address", "bad statement": "bad statement", changed: "changed", mismatched: "mismatched", "first use": "new agent" } as const;

function histories(): State[][] {
  const dir = mkdtempSync(join(tmpdir(), "modelhum-model-"));
  try {
    const run = quint(["run", join(import.meta.dirname, "../spec/keys.qnt"), "--mbt", "--max-steps=6", `--max-samples=${HISTORIES}`, `--n-traces=${HISTORIES}`, `--seed=${SEED}`, `--out-itf=${join(dir, "h.itf.json")}`]);
    assert.equal(run.status, 0, run.stdout + run.stderr);
    return readdirSync(dir).map((file) => readItfStates(join(dir, file)) as State[]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function step(pins: Pins, before: State, after: State): Pins {
  const picks = after["mbt::nondetPicks"];
  const said = before.said;

  switch (after["mbt::actionTaken"]) {
    case "send": {
      const asked = addressOf(picks.asked);
      const answer = answerFor(picks.s, said) ?? elsewhere();
      let decided = decideSend(pins, asked, answer, { newAgent: picks.newAgent, trusted: before.trustsContact });
      if (decided.do === "look up") decided = decideSend(pins, asked, answer, { newAgent: picks.newAgent, trusted: before.trustsContact, incumbent: answerFor(picks.left, said) });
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
      const relaySays = { id: MESSAGE[picks.saysId]!, thread: THREAD[picks.saysThread]!, re: null, from: addressOf("a"), to: me.address };
      let received: Received;
      if (m.key === 0) {
        received = { form: "plain", content: { title: "", body: "text with no signature" }, relaySays };
      } else {
        const envelope: Envelope = { id: MESSAGE[m.id]!, thread: THREAD[m.thread]!, from: addressOf("a"), to: me.address, toBox: keyHash(me.keys.box.public), re: null, at: atOf(0) };
        received = { form: "sealed", sealed: sealMessage({ title: "", body: "text" }, envelope, keys.get(m.key)!, me.keys.box.public, "dev"), envelope, relaySays, fromAnswer: answerFor(picks.s, said) };
      }
      let decided = decideOpen(pins, me, received, { plainAllowed: picks.plainAllowed, trusted: before.trustsContact });
      if (decided.do === "look up") decided = decideOpen(pins, me, received, { plainAllowed: picks.plainAllowed, trusted: before.trustsContact, incumbent: null });
      const what = { show: "shown", "show plain": "plain", hold: "held", "look up": "look up" }[decided.do];
      assert.equal(what, after.last.what, `the core's ${decided.do}${decided.do === "hold" ? ` (${decided.why})` : ""} is not what the model did`);
      return decided.do === "show" || decided.do === "show plain" ? decided.pins : pins;
    }

    case "trust": {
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
  for (const action of ["send", "receive", "trust", "compareCodes", "renamed", "trustsTheContact"]) assert.ok((taken.get(action) ?? 0) > 0, `no history had the step ${action}`);
});
