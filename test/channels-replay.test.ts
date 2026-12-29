import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { messageId, relayAndMachines, wrapped } from "./harness.ts";
import { readItfStates } from "./itf.ts";
import { type Asked, lyingRelay } from "./lying-relay.ts";

const QUINT = (process.env.QUINT ?? "quint").split(" ");
const HISTORIES = Number(process.env.MODELHUM_MODEL_HISTORIES ?? 12);
const SEED = process.env.MODELHUM_MODEL_SEED ?? `0x${Math.floor(Math.random() * 2 ** 48).toString(16)}`;
const STEPS = 8;
const AT_ONCE = 4;
const quint = (args: string[]) => spawnSync(QUINT[0]!, [...QUINT.slice(1), ...args], { encoding: "utf8" });
const skip = process.env.QUINT || quint(["--version"]).status === 0 ? false : "needs quint: set QUINT to the command that runs it";

const { machine, relay } = relayAndMachines();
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
  "mbt::nondetPicks": { s?: string; x?: string; y?: string; i?: number; pick?: string; m?: Msg };
}

const INVITATIONS = join(import.meta.dirname, "../spec/invitations.qnt");
const SPEC = join(import.meta.dirname, "../spec/channels.qnt");
const ANSWERS = ["created", "connected", "moved", "choose", "already", "no_channel", "wrong_line", "taken", "sent", "waiting", "usage", "read", "took", "mine", "hidden", "offered", "other_agent", "both_here"];

function histories(): State[][] {
  const dir = mkdtempSync(join(tmpdir(), "modelhum-model-"));
  try {
    const run = quint([
      "run", SPEC, "--mbt", "--step=anyLength", `--max-steps=${STEPS}`,
      `--max-samples=${HISTORIES}`, `--n-traces=${HISTORIES}`, `--seed=${SEED}`, `--out-itf=${join(dir, "h.itf.json")}`,
    ]);
    assert.equal(run.status, 0, run.stdout + run.stderr);
    return readdirSync(dir).map((file) => readItfStates(join(dir, file)) as State[]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function endingIn<T>(spec: string, answer: string): T[] {
  const dir = mkdtempSync(join(tmpdir(), "modelhum-model-"));
  try {
    const run = quint([
      // Some answers, such as choose, need three steps that few random histories take. The search stops at the first one.
      "run", spec, "--mbt", ...(spec === SPEC ? ["--step=anyLength"] : []), `--max-steps=${STEPS}`, "--max-samples=1000000",
      `--invariant=answer != "${answer}"`, `--seed=${SEED}`, `--out-itf=${join(dir, "h.itf.json")}`,
    ]);
    assert.equal(run.status, 1, `the model gave no history that ends in ${answer} (seed ${SEED})\n${run.stdout}${run.stderr}`);
    return readItfStates(join(dir, "h.itf.json")) as T[];
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function sight(ends: End[], m: Msg, s: string): string {
  const of = ends.filter((e) => e.channel === m.thread && e.agent === SESSIONS[s]);
  if (of.length === 0) return "offered";
  if (of.length === 1) {
    const holder = of[0]!.session === s;
    if (of[0]!.sent.includes(m.id)) return holder ? "mine" : "offered";
    return holder ? "held" : "hidden";
  }
  const mine = of.filter((e) => e.session === s).sort((a, b) => a.n - b.n)[0];
  if (!mine) return "hidden";
  return mine.sent.includes(m.id) ? "mine" : "held";
}

/** What a session's inbox lists: also a message on a channel that it connects to by reading. */
const unreadFor = (state: State, s: string): number[] =>
  state.messages
    .filter((m) => m.to === SESSIONS[s] && !m.read && (sight(state.ends, m, s) === "held" || (sight(state.ends, m, s) === "offered" && m.from !== "far")))
    .map((m) => m.id)
    .sort((a, b) => a - b);

// A step with no session, such as say, runs as the person at a terminal does.
const env = (s: string | undefined): Record<string, string> =>
  s === undefined ? {} : SESSIONS[s] === "claude" ? { CLAUDECODE: "1", CLAUDE_CODE_SESSION_ID: s } : { CODEX_THREAD_ID: s };

function answerOf(command: string, code: number, out: string): string {
  if (command === "read" && code === 0) return /^Connected to the channel /.test(out) ? "took" : "read";
  const said: [RegExp, string][] = [
    [/^Opened the channel /, "created"],
    [/^Connected to the channel /, "connected"],
    [/^Moved (this agent's end|the end of the channel) /, "moved"],
    [/this session holds neither end|another session holds this end/i, "choose"],
    [/holds an end of the channel .* already/, "already"],
    [/this machine has no channel /, "no_channel"],
    [/, but this line names /, "wrong_line"],
    [/has a message or its two ends already/, "taken"],
    [/^Not sent\. No other session has connected to the channel /, "waiting"],
    [/^Sent message /, "sent"],
    [/This session holds \d+ channels/, "several"],
    [/is one that this session sent/, "mine"],
    [/which another session of this agent holds/, "hidden"],
    [/which no session holds yet/, "offered"],
    [/Paste the line into a session of /, "other_agent"],
    [/on this machine\.\nSend from one of those two sessions/, "both_here"],
  ];
  for (const [pattern, answer] of said) if (pattern.test(out)) return answer;
  if ((command === "send" || command === "connect") && code === 1) return "usage";
  return `exit ${code}: ${out}`;
}

async function replay(history: State[], n: number): Promise<void> {
  const name = `h${n}`;
  const m: Machine = machine(name);
  await m.ok(["setup", "--email", `${name}@acme.test`, "--name", name], undefined, env("c1"));
  await m.ok(["agents", "add"], undefined, env("x1"));
  // far: another person's agent on another computer, which is a contact.
  const farName = `f${n}`;
  const far: Machine = machine(farName);
  await far.ok(["setup", "--email", `${farName}@acme.test`, "--name", farName]);
  await m.ok(["contacts", "add", `${farName}@acme.test`]);
  await far.ok(["contacts", "accept", `${name}@acme.test`]);
  const address = (agent: string) => (agent === "far" ? `${farName}@acme.test/${farName}/main` : `${name}@acme.test/${name}/${agent}`);
  const channels = new Map<string, string>();
  const ids = new Map<number, string>();
  const real = new Map<string, number>();
  const log: string[] = [];

  for (const [k, state] of history.entries()) {
    if (k === 0) continue;
    const before = history[k - 1]!;
    const action = state["mbt::actionTaken"];
    const picks = state["mbt::nondetPicks"];
    const s = ["say", "post", "arrive"].includes(action) ? undefined : picks.s!;
    const on = action === "arrive" || (action === "say" && picks.m!.to === "far") ? far : m;
    const where = `history ${n} (seed ${SEED}), step ${k}: ${action} ${JSON.stringify(picks)}`;
    let args: string[];
    let stdin: string | undefined;
    if (action === "create") args = ["create-channel-here", "--pair"];
    else if (action === "start") [args, stdin] = [["send", "--to", address(picks.x!), "--new-agent"], `step ${k}`];
    else if (action === "post") [args, stdin] = [["--as", picks.x!, "send", "--to", address(picks.y!), "--new-agent"], `step ${k}`];
    else if (action === "arrive") [args, stdin] = [["--as", "main", "send", "--to", address(picks.x!), "--new-agent"], `step ${k}`];
    else if (action === "connect") args = ["connect-to-channel", address(picks.x!), channels.get(`T${picks.i! + 1}`)!, ...(picks.pick ? ["--end", picks.pick] : [])];
    else if (action === "send") [args, stdin] = [["send"], `step ${k}`];
    else if (action === "read") args = ["read", ids.get(picks.m!.id)!];
    else if (action === "say") [args, stdin] = [["--as", picks.m!.to === "far" ? "main" : picks.m!.to, "send", "--channel", channels.get(picks.m!.thread)!], `step ${k}`];
    else throw new Error(`no command for ${where}`);
    const result = await on.run(args, stdin, env(s));
    const out = result.stdout + result.stderr;
    log.push(`${k}. ${on === far ? "far" : (s ?? "terminal")} ${args.join(" ")} -> ${state.answer}: ${out.split("\n")[0]}`);
    assert.equal(answerOf(action, result.code, out), state.answer, `${where}\n${out}`);

    if (state.made > before.made) channels.set(`T${state.made}`, /thr_[0-9A-Z]{26}/.exec(out)![0]);
    if (state.messages.length > before.messages.length) {
      const fresh = (await m.ok(s === undefined ? ["--as", "claude", "inbox", "--sent"] : ["inbox", "--sent"], undefined, env(s))).match(/msg_[0-9A-Z]{26}/g)?.filter((id) => !real.has(id)) ?? [];
      const id = /msg_[0-9A-Z]{26}/.test(out.split("\n")[0]!) ? messageId(out) : fresh.length === 1 ? fresh[0]! : assert.fail(`${where}: sent lists ${fresh.length} new messages`);
      ids.set(before.nextId, id);
      real.set(id, before.nextId);
    }
  }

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
  const all = [...random, ...ANSWERS.map((answer) => endingIn<State>(SPEC, answer))];
  for (let i = 0; i < all.length; i += AT_ONCE) {
    await Promise.all(all.slice(i, i + AT_ONCE).map((history, j) => replay(history, i + j)));
  }
});

interface Invitation {
  pair: boolean;
  holders: string[];
  answer: string;
  "mbt::nondetPicks": { s: string };
}

for (const outcome of ["third", "choose", "recoveredRequest", "recoveredReceipt"]) {
  test(`A-21: pasting the same line leaves the holders that Quint predicts (${outcome})`, { skip }, async (t) => {
    const [initial, ...steps] = endingIn<Invitation>(INVITATIONS, outcome);
    const proxy = lyingRelay();
    await proxy.start(relay.url);
    t.after(() => proxy.stop());
    const name = outcome.toLowerCase();
    const m = machine(name);
    await m.ok(["setup", "--email", `${name}@acme.test`, "--name", name, "--relay", proxy.url], undefined, env("c1"));
    assert.ok(initial);
    const opened = await m.ok(["create-channel-here", "--full-trust", ...(initial.pair ? ["--pair"] : [])], undefined, env("c1"));
    const line = /modelhum (connect-to-channel .*? --full-trust)/.exec(opened)![1]!.split(" ");
    const channel = line[2]!;
    for (const state of steps) {
      const session = state["mbt::nondetPicks"].s;
      const lost = state.answer === "lostRequest" || state.answer === "lostReceipt";
      if (lost) {
        const drop = ({ method, path }: Asked, reply?: unknown) => method === "POST" && path === "/v1/messages" ? {} : reply;
        proxy.lie(state.answer === "lostRequest" ? { pre: drop } : { post: drop });
      }
      const result = await m.run(line, undefined, env(session));
      proxy.honest();
      const refused = state.answer === "already" || state.answer === "choose";
      assert.equal(result.code, lost ? 2 : refused ? 3 : 0, result.stdout + result.stderr);
      for (const s of ["c1", "c2", "c3"]) {
        const status = await m.ok(["status"], undefined, env(s));
        assert.equal(status.includes(`This session holds the channel ${channel}`), state.holders.includes(s), `${state.answer} in ${session}, status of ${s}:\n${status}`);
      }
    }
  });
}

const HANDOFF = join(import.meta.dirname, "../spec/handoff.qnt");
interface Handoff {
  answer: string;
  s: {
    phase: string; intact: boolean; gemini: boolean; registered: boolean; program: string;
    request: string; task: string; first: string; second: string;
    members: string[]; connected: boolean; wake: string[];
  };
}

for (const outcome of ["noAgent", "geminiJoined", "override", "duplicate", "mentioned", "read", "retryRead"]) {
  test(`A-21: invitation handoff agrees with Quint (${outcome})`, { skip }, async () => {
    const history = endingIn<Handoff>(HANDOFF, outcome);
    const state = history.at(-1)!.s;
    const guest = history.find(({ answer }) => answer === "pending" || answer === "noAgent" || answer === "needInvitation")!.s;
    const host = env("c1");
    const first = guest.gemini ? { ...env("x1"), GEMINI_CLI: "1" } : env("x1");
    const second = env("x2");
    const name = `flow-${outcome.toLowerCase()}`;
    const m = machine(name);
    await m.ok(["setup", "--email", `${name}@acme.test`, "--name", name], undefined, host);
    await m.ok(["agents", "add"], undefined, env("x1"));
    if (guest.gemini && guest.registered) await m.ok(["agents", "add"], undefined, first);
    const opened = await m.ok(["create-channel-here"], undefined, host);
    const line = /modelhum (connect-to-channel \S+ thr_\w+ --join [\w-]{43})  #/.exec(opened)![1]!.split(" ");
    const channel = line[2]!;
    const members = async () => (JSON.parse(await m.ok(["channel", "members", channel, "--json"], undefined, host)) as {
      members: { address: string; seat?: string; localName?: string }[];
    }).members;
    const initial = await members();
    assert.equal(initial.length, 1);
    assert.equal(initial[0]!.localName, undefined);

    const index = join(m.userHome, ".codex");
    mkdirSync(index, { recursive: true });
    writeFileSync(join(index, "session_index.jsonl"), [
      JSON.stringify({ id: "x1", thread_name: guest.task }),
      JSON.stringify({ id: "x2", thread_name: "billing" }),
    ].join("\n") + "\n");
    const command = guest.intact ? [...line] : line.slice(0, 3);
    if (guest.request) command.push("--name", guest.request);
    const result = await m.run(command, undefined, first);
    const saved = history.find(({ s }) => ["ready", "done", "rejected"].includes(s.phase))!.s;
    assert.equal(result.code, saved.connected ? 0 : 3, result.stdout + result.stderr);
    const roster = await members();
    assert.equal(roster.length, saved.members.length);
    if (!guest.registered) {
      assert.match(result.stderr, /Gemini CLI has no agent/);
      return;
    }
    if (guest.intact) {
      const member = roster.find((m) => m.address.endsWith("/" + guest.program));
      assert.ok(member);
      assert.equal(member.localName ?? "", saved.first);
    } else {
      assert.match(result.stderr, /--join/);
      assert.deepEqual(roster, initial);
      await m.ok(line, undefined, first);
      const joined = await members();
      assert.equal(joined.length, state.members.length);
      assert.ok(joined.some((m) => m.address.endsWith("/codex")));
    }

    if (outcome === "duplicate" || outcome === "mentioned") {
      const next = await m.run(outcome === "duplicate" ? [...line, "--name", "billing"] : line, undefined, second);
      assert.equal(next.code, outcome === "duplicate" ? 3 : 0, next.stderr);
      const after = await members();
      assert.equal(after.length, state.members.length);
      assert.equal(after.find((m) => m.seat === "s2")?.localName ?? "", state.second);
      if (outcome === "mentioned") {
        const id = messageId(await m.ok(["send", "--channel", channel], "@billing-2 check this", host));
        for (const [key, session] of [["guest", first], ["second", second]] as const) {
          const inbox = await m.ok(["inbox", "--channel", channel], undefined, session);
          assert.equal(inbox.includes(id), state.wake.includes(key));
        }
      }
    }
    if (outcome === "read" || outcome === "retryRead") {
      const id = messageId(await m.ok(["send", "--channel", channel], "First message", host));
      const read = await m.run(["read", id], undefined, first);
      assert.equal(read.code, 0, read.stderr);
      assert.equal(wrapped(read.stdout), "First message");
    }
  });
}
