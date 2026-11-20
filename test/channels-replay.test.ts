// Histories of the model spec/channels.qnt, run against the client (client/src/handoff.ts and
// client/src/channels.ts) and a relay.
//
// The model proves its rules about its own steps. That says something about the client only
// while the client does the same. So this test has Quint make random histories of the model, and
// runs each step as the command that the model's session runs, with the client from source on a
// machine of its own. The client has to give the model's answer, refusals included, and each
// session has to list the unread messages that the model says it sees.
//
// It needs quint, which CI has. Without it the test is skipped. To run it here:
//   QUINT="npx --yes @informalsystems/quint@0.33.1" node --test test/channels-replay.test.ts

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { messageId, relayAndMachines } from "./harness.ts";

const QUINT = (process.env.QUINT ?? "quint").split(" ");
const HISTORIES = Number(process.env.HANDOFF_MODEL_HISTORIES ?? 12);
const SEED = process.env.HANDOFF_MODEL_SEED ?? `0x${Math.floor(Math.random() * 2 ** 48).toString(16)}`;
const STEPS = 8;
// Histories that run at once, each on a machine of its own.
const AT_ONCE = 4;
const quint = (args: string[]) => spawnSync(QUINT[0]!, [...QUINT.slice(1), ...args], { encoding: "utf8" });
const skip = process.env.QUINT || quint(["--version"]).status === 0 ? false : "needs quint: set QUINT to the command that runs it";

const { machine } = relayAndMachines();
type Machine = ReturnType<typeof machine>;

const SESSIONS: Record<string, "claude" | "codex"> = { c1: "claude", c2: "claude", c3: "claude", x1: "codex", x2: "codex" };

interface End { n: number; channel: string; agent: string; session: string; peer: string; sent: number[] }
interface Msg { id: number; thread: string; from: string; to: string; by: string; byEnd: number; read: boolean }
interface State {
  ends: End[];
  messages: Msg[];
  made: number;
  nextId: number;
  answer: string;
  "mbt::actionTaken": string;
  "mbt::nondetPicks": { s?: string; x?: string; i?: number; pick?: string; m?: Msg };
}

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

const SPEC = join(import.meta.dirname, "../spec/channels.qnt");
// Each answer of the model. A random history gives a rare one, such as choose, only now and then.
const ANSWERS = ["opened", "connected", "moved", "choose", "full", "already", "no_channel", "wrong_line", "sent", "not_connected", "usage", "read", "mine", "hidden"];

function histories(): State[][] {
  const dir = mkdtempSync(join(tmpdir(), "handoff-model-"));
  try {
    const run = quint([
      "run", SPEC, "--mbt", "--step=anyLength", `--max-steps=${STEPS}`,
      `--max-samples=${HISTORIES}`, `--n-traces=${HISTORIES}`, `--seed=${SEED}`, `--out-itf=${join(dir, "h.itf.json")}`,
    ]);
    assert.equal(run.status, 0, run.stdout + run.stderr);
    return readdirSync(dir).map((file) => plain(JSON.parse(readFileSync(join(dir, file), "utf8")).states) as State[]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** A history of the model that ends in the answer: Quint's counterexample to "no step gives it". */
function endingIn(answer: string): State[] {
  const dir = mkdtempSync(join(tmpdir(), "handoff-model-"));
  try {
    const run = quint([
      "run", SPEC, "--mbt", "--step=anyLength", `--max-steps=${STEPS}`, "--max-samples=100000",
      `--invariant=answer != "${answer}"`, `--seed=${SEED}`, `--out-itf=${join(dir, "h.itf.json")}`,
    ]);
    assert.equal(run.status, 1, `the model gave no history that ends in ${answer} (seed ${SEED})\n${run.stdout}${run.stderr}`);
    return plain(JSON.parse(readFileSync(join(dir, "h.itf.json"), "utf8")).states) as State[];
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// ---- what the model says a session sees: sight and unreadFor in spec/channels.qnt ------------

function sight(ends: End[], m: Msg, s: string): string {
  const of = ends.filter((e) => e.channel === m.thread && e.agent === SESSIONS[s]);
  if (of.length === 0) return "open";
  if (of.length === 1) return of[0]!.session === s ? "held" : "hidden";
  const mine = of.filter((e) => e.session === s).sort((a, b) => a.n - b.n)[0];
  if (!mine) return "hidden";
  return mine.sent.includes(m.id) ? "mine" : "held";
}

const unreadFor = (state: State, s: string): number[] =>
  state.messages.filter((m) => m.to === SESSIONS[s] && !m.read && ["held", "open"].includes(sight(state.ends, m, s))).map((m) => m.id).sort((a, b) => a - b);

// ---- one step of the model, with the real client ----------------------------------------------

// A step with no session, a reply, runs as the person at a terminal does.
const env = (s: string | undefined): Record<string, string> =>
  s === undefined ? {} : SESSIONS[s] === "claude" ? { CLAUDECODE: "1", CLAUDE_CODE_SESSION_ID: s } : { CODEX_THREAD_ID: s };

/** What the client's output says, in the model's words. */
function answerOf(command: string, code: number, out: string): string {
  const said: [RegExp, string][] = [
    [/^Opened the channel /, "opened"],
    [/^Connected to the channel /, "connected"],
    [/^Moved (this agent's end|the end of the channel) /, "moved"],
    [/this session holds neither end/, "choose"],
    [/has its two ends already/, "full"],
    [/holds an end of the channel .* already/, "already"],
    [/this machine has no channel /, "no_channel"],
    [/is between two sessions of /, "wrong_line"],
    [/^Sent message /, "sent"],
    [/No other session has connected/, "not_connected"],
    [/This session holds \d+ channels/, "several"],
    [/is one that this session sent/, "mine"],
    [/which another session of this agent holds/, "hidden"],
  ];
  for (const [pattern, answer] of said) if (pattern.test(out)) return answer;
  if ((command === "send" || command === "connect") && code === 1) return "usage";
  if (command === "read" && code === 0) return "read";
  return `exit ${code}: ${out}`;
}

async function replay(history: State[], n: number): Promise<void> {
  const name = `h${n}`;
  const m: Machine = machine(name);
  await m.ok(["setup", "--email", `${name}@acme.test`, "--name", name], undefined, env("c1"));
  await m.ok(["agents", "add"], undefined, env("x1"));
  const address = (agent: string) => `${name}@acme.test/${name}/${agent}`;
  const channels = new Map<string, string>();
  const ids = new Map<number, string>();
  const real = new Map<string, number>();
  // What each step did, for the message of a failure.
  const log: string[] = [];

  for (const [k, state] of history.entries()) {
    if (k === 0) continue;
    const before = history[k - 1]!;
    const action = state["mbt::actionTaken"];
    const picks = state["mbt::nondetPicks"];
    const s = action === "reply" ? undefined : picks.s!;
    const where = `history ${n} (seed ${SEED}), step ${k}: ${action} ${JSON.stringify(picks)}`;
    let args: string[];
    let stdin: string | undefined;
    if (action === "create") args = ["create-channel-here"];
    else if (action === "connect") args = ["connect-to-channel", address(picks.x!), channels.get(`T${picks.i! + 1}`)!, ...(picks.pick ? ["--end", picks.pick] : [])];
    else if (action === "send") [args, stdin] = [["send"], `step ${k}`];
    else if (action === "read") args = ["read", ids.get(picks.m!.id)!];
    else if (action === "reply") [args, stdin] = [["--as", picks.m!.to, "send", "--re", ids.get(picks.m!.id)!], `step ${k}`];
    else throw new Error(`no command for ${where}`);
    const result = await m.run(args, stdin, env(s));
    const out = result.stdout + result.stderr;
    log.push(`${k}. ${s ?? "terminal"} ${args.join(" ")} -> ${state.answer}: ${out.split("\n")[0]}`);
    assert.equal(answerOf(action, result.code, out), state.answer, `${where}\n${out}`);

    // The real ids of what the step made.
    if (state.answer === "opened") channels.set(`T${state.made}`, /thr_[0-9A-Z]{26}/.exec(out)![0]);
    if (state.nextId > before.nextId && state.answer !== "opened") {
      // A connect prints no id: it is the one in the session's sent list that no step made before.
      const fresh = (await m.ok(s === undefined ? ["--as", "claude", "inbox", "--sent"] : ["inbox", "--sent"], undefined, env(s))).match(/msg_[0-9A-Z]{26}/g)?.filter((id) => !real.has(id)) ?? [];
      const id = state.answer === "sent" ? messageId(out) : fresh.length === 1 ? fresh[0]! : assert.fail(`${where}: sent lists ${fresh.length} new messages`);
      ids.set(before.nextId, id);
      real.set(id, before.nextId);
    }
  }

  // Each session lists what the model says it sees.
  const last = history.at(-1)!;
  for (const s of Object.keys(SESSIONS)) {
    const listed = (await m.ok(["inbox"], undefined, env(s))).match(/^ {2}msg_[0-9A-Z]{26}/gm) ?? [];
    const seen = listed.map((id) => real.get(id.trim()) ?? -1).sort((a, b) => a - b);
    assert.deepEqual(seen, unreadFor(last, s), `history ${n} (seed ${SEED}): what ${s} lists, after:\n${log.join("\n")}`);
  }
}

test("A-21: each step of random histories of the channel model comes out the same in the client", { skip, timeout: 30 * 60 * 1000 }, async () => {
  const random = histories();
  assert.equal(random.length, HISTORIES);
  // A run that never met an answer would prove nothing about it, so one history ends in each.
  const all = [...random, ...ANSWERS.map(endingIn)];
  for (let i = 0; i < all.length; i += AT_ONCE) {
    await Promise.all(all.slice(i, i + AT_ONCE).map((history, j) => replay(history, i + j)));
  }
});
