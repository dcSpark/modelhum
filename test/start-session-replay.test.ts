import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { keyHash } from "../client/src/seal.ts";
import { decideStart } from "../client/src/start-session.ts";
import { decideApproved, decideVouched, isApproved, type Pin } from "../client/src/trust.ts";
import { readItfStates } from "./itf.ts";

const QUINT = (process.env.QUINT ?? "quint").split(" ");
const HISTORIES = Number(process.env.MODELHUM_MODEL_HISTORIES ?? 5000);
const SEED = process.env.MODELHUM_MODEL_SEED ?? `0x${Math.floor(Math.random() * 2 ** 48).toString(16)}`;
const quint = (args: string[]) => spawnSync(QUINT[0]!, [...QUINT.slice(1), ...args], { encoding: "utf8" });
const skip = process.env.QUINT || quint(["--version"]).status === 0 ? false : "needs quint: set QUINT to the command that runs it";

interface ModelFacts {
  on: boolean;
  modesAllowed: boolean;
  samePerson: boolean;
  otherDevice: boolean;
  compared: boolean;
  /** In minutes: the model's FRESH is 5, as the client's 5 minutes. */
  age: number;
  wantsMode: boolean;
  answered: boolean;
  running: number;
  startsLastHour: number;
}
interface State {
  pin: Record<string, "none" | Pin["comparison"]>;
  last: { what: string; asker: string; id: number; facts: ModelFacts; outcome: string; byThePerson: boolean; by: string; sameKeys: boolean };
}

function histories(): State[][] {
  const dir = mkdtempSync(join(tmpdir(), "modelhum-model-"));
  try {
    const run = quint(["run", join(import.meta.dirname, "../spec/start-session.qnt"), "--mbt", "--max-steps=12", `--max-samples=${HISTORIES}`, `--n-traces=${HISTORIES}`, `--seed=${SEED}`, `--out-itf=${join(dir, "h.itf.json")}`]);
    assert.equal(run.status, 0, run.stdout + run.stderr);
    return readdirSync(dir).map((file) => readItfStates(join(dir, file)) as State[]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** Random histories rarely reach some answers. This one ends in `answer`. */
function endingIn(answer: string): State[] {
  const dir = mkdtempSync(join(tmpdir(), "modelhum-model-"));
  try {
    const run = quint(["run", join(import.meta.dirname, "../spec/start-session.qnt"), "--mbt", "--max-steps=12", "--max-samples=100000", `--invariant=last.outcome != "${answer}"`, `--seed=${SEED}`, `--out-itf=${join(dir, "h.itf.json")}`]);
    assert.equal(run.status, 1, `the model gave no history that ends in ${answer} (seed ${SEED})\n${run.stdout}${run.stderr}`);
    return readItfStates(join(dir, "h.itf.json")) as State[];
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** The click on a device whose keys this machine remembers as `now`, or does not have. */
function click(now: "none" | Pin["comparison"]): "none" | Pin["comparison"] | "refused" {
  const agent = { address: "you@acme.test/laptop/claude", keys: { sign: "sign", box: "box" } };
  const pins: Pin[] = now === "none" ? [] : [{ ...agent, email: "you@acme.test", statedAt: "", comparison: now }];
  return decideApproved(pins, [agent], true)?.[0]!.comparison ?? "refused";
}

/** What a device, remembered here as `by`, says that it approved, on keys remembered here as `now`. */
function shared(by: "none" | Pin["comparison"], now: "none" | Pin["comparison"], sameKeys: boolean): "none" | Pin["comparison"] {
  const email = "you@acme.test";
  const pin = (device: string, comparison: typeof by): Pin[] => (comparison === "none" ? [] : [{ keys: { sign: `${device} sign`, box: `${device} box` }, email, address: `${email}/${device}/claude`, statedAt: "", comparison }]);
  const pins = [...pin("voucher", by), ...pin("laptop", now)];
  const said = sameKeys ? "laptop" : "other";
  const after = isApproved(pins, email, { sign: "voucher sign", box: "voucher box" })
    ? decideVouched(pins, email, [{ address: `${email}/laptop/claude`, sign: keyHash(`${said} sign`), box: keyHash(`${said} box`) }]) : pins;
  return after.find((p) => p.address === `${email}/laptop/claude`)?.comparison ?? "none";
}

test("A-23: the watcher decides each request of the model's histories as the model does (spec/start-session.qnt)", { skip }, () => {
  const all = histories();
  assert.ok(all.length > 0, "quint wrote no history");
  // About 3 of 5000 random histories have this answer, so some seeds give none.
  all.push(endingIn("answered"));
  const seen = new Map<string, number>();
  for (const [h, states] of all.entries()) {
    for (const [i, state] of states.entries()) {
      const { what, facts, outcome, asker, byThePerson, by, sameKeys } = state.last;
      if (what === "approvesDevice" && byThePerson && ["line", "signIn"].includes(asker)) {
        const before = states[i - 1]!.pin[asker]!;
        assert.equal(click(before), outcome === "approved" ? state.pin[asker] : "refused", `history ${h}, step ${i}, seed ${SEED}: the click on ${asker}, which was ${before}`);
        seen.set(`click ${before}`, (seen.get(`click ${before}`) ?? 0) + 1);
      }
      if (what === "shares") {
        const before = states[i - 1]!.pin;
        assert.equal(shared(before[by]!, before[asker]!, sameKeys), state.pin[asker], `history ${h}, step ${i}, seed ${SEED}: ${by}, which was ${before[by]}, shares its approval of ${asker}, which was ${before[asker]}`);
        seen.set(`shared ${outcome}`, (seen.get(`shared ${outcome}`) ?? 0) + 1);
      }
      if (what !== "asks") continue;
      const { age, ...rest } = facts;
      const decided = decideStart({ ...rest, ageMs: age * 60_000 });
      const did = decided.do === "refuse" ? decided.why : decided.do;
      assert.equal(did, outcome, `history ${h}, step ${i}, seed ${SEED}: for a request of ${asker}, the client's answer is not the model's\nfacts: ${JSON.stringify(facts)}`);
      seen.set(outcome, (seen.get(outcome) ?? 0) + 1);
    }
  }
  if (HISTORIES >= 5000) {
    for (const outcome of ["start", "ignore", "not compared", "old", "mode", "answered", "too many running", "too many starts", "click none", "click unchecked", "click matched", "click mismatched", "shared approved", "shared refused"]) assert.ok((seen.get(outcome) ?? 0) > 0, `no history had the answer ${outcome} (seed ${SEED})`);
  }
});
