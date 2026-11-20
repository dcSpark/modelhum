// Histories of the model spec/addresses.qnt, run against the relay (relay/src/core.ts).
//
// The model proves its rules about its own checks. That says something about the relay only
// while the relay answers the same. So this test has Quint make random histories of the model,
// and gives each step to the real relay as the request that the person, a machine, or the page
// in the browser would make. The relay has to give the model's answer, refusals included, and
// keep the same agents, defaults, invite codes, requests, and requests to join afterwards.
//
// It needs quint, which CI has. Without it the test is skipped. To run it here:
//   QUINT="npx --yes @informalsystems/quint@0.33.1" node --test test/addresses-replay.test.ts

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { statementFor, inviteId, proofOf, signApproval, type JoinRequest, type WaitingJoin } from "../client/src/join.ts";
import { newAgentKeys, publicKeysOf, registration, type AgentKeys } from "../client/src/seal.ts";
import { createRelay } from "../relay/src/core.ts";
import { sqliteSql } from "../relay/src/node.ts";
import { clerk, signedIn } from "./fake-clerk.ts";
import { PROTOCOL_HEADER } from "./harness.ts";

const QUINT = (process.env.QUINT ?? "quint").split(" ");
const HISTORIES = Number(process.env.HANDOFF_MODEL_HISTORIES ?? 400);
const SEED = process.env.HANDOFF_MODEL_SEED ?? `0x${Math.floor(Math.random() * 2 ** 48).toString(16)}`;
// Longer than the histories that the model checker goes through, so that more of the ways to meet come up.
const STEPS = 12;
const quint = (args: string[]) => spawnSync(QUINT[0]!, [...QUINT.slice(1), ...args], { encoding: "utf8" });
// With QUINT set, as in CI, the test runs or fails. It is skipped only where nobody asked for it.
const skip = process.env.QUINT || quint(["--version"]).status === 0 ? false : "needs quint: set QUINT to the command that runs it";

// The model's limit of agents, which the relay is started with.
const LIMIT = 3;
const EMAIL = "ana@acme.test";
const ACCOUNT = "acc_ana";
const hash = (text: string) => createHash("sha256").update(text).digest("hex");

interface Agent {
  id: number;
  device: string;
  name: string;
  old: boolean;
  machine: string;
}
interface Request {
  machine: string;
  device: string;
  chosen: boolean;
  names: string[];
  state: "waiting" | "approved" | "declined" | "collected";
  placed: string;
  shown: string;
  made: number[];
}
/** An invite code that waits. device is "" for a code that names none. maker is the agent that made it. */
interface Invite {
  n: number;
  device: string;
  lasting: boolean;
  maker: number;
}
/** A machine's request to join with a code, by the code's n. */
interface Join {
  machine: string;
  device: string;
  name: string;
  state: "waiting" | "declined";
}
interface State {
  identity: { agents: Agent[]; nextId: number; accountDefault: number; deviceDefault: Record<string, number> };
  requests: Record<string, Request>;
  nextRequest: number;
  invites: Invite[];
  joins: Record<string, Join>;
  seen: Record<string, string>;
  answer: string;
  "mbt::actionTaken": string;
  "mbt::nondetPicks": Picks;
}
/** What the model picked at random for a step. Only what the step's action picks is set. */
interface Picks {
  by: string;
  byAgent: boolean;
  agent: Agent;
  id: number;
  device: string;
  name: string;
  newName: string;
  from: string;
  target: string;
  machine: string;
  chosen: boolean;
  k: number;
  /** For an invite code: the agent that makes it, whether one for no device lasts until used, the code a step uses, the device a machine chose for a code that names none, and the code whose request to join is answered. */
  maker: number;
  picked: boolean;
  code: Invite;
  named: string;
  which: number;
  /** The agents that a request asks for, and the ones of them that the person ticks. */
  names: string[];
  pick: string[];
}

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

// Quint keeps every history it writes in memory, and thousands at once run a CI runner out of it,
// so it writes them in batches, each with a seed of its own: SEED, then the numbers after it.
const BATCH = 1000;

function histories(): State[][] {
  const all: State[][] = [];
  for (let batch = 0; batch * BATCH < HISTORIES; batch++) {
    const n = Math.min(BATCH, HISTORIES - batch * BATCH);
    const seed = `0x${(BigInt(SEED) + BigInt(batch)).toString(16)}`;
    const dir = mkdtempSync(join(tmpdir(), "handoff-model-"));
    try {
      const run = quint([
        "run", join(import.meta.dirname, "../spec/addresses.qnt"), "--mbt", "--step=anyLength", `--max-steps=${STEPS}`,
        `--max-samples=${n}`, `--n-traces=${n}`, `--seed=${seed}`, `--out-itf=${join(dir, "h.itf.json")}`,
      ]);
      assert.equal(run.status, 0, run.stdout + run.stderr);
      for (const file of readdirSync(dir)) all.push(plain(JSON.parse(readFileSync(join(dir, file), "utf8")).states) as State[]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
  return all;
}

// The refusals that the relay has to give as the model does. A random history gives a rare one,
// such as too_many_invites, only now and then, so one history ends in each.
const REFUSALS = ["device_taken", "agent_taken", "too_many_agents", "too_many_invites", "last_agent", "answered", "waiting", "declined", "address_changed", "join_waiting"];

/** A history of the model that ends in the answer: Quint's counterexample to "no step gives it". */
function endingIn(answer: string): State[] {
  const dir = mkdtempSync(join(tmpdir(), "handoff-model-"));
  try {
    const run = quint([
      "run", join(import.meta.dirname, "../spec/addresses.qnt"), "--mbt", "--step=anyLength", `--max-steps=${STEPS}`,
      "--max-samples=100000", `--invariant=answer != "${answer}"`, `--seed=${SEED}`, `--out-itf=${join(dir, "h.itf.json")}`,
    ]);
    assert.equal(run.status, 1, `the model gave no history that ends in ${answer} (seed ${SEED})\n${run.stdout}${run.stderr}`);
    return plain(JSON.parse(readFileSync(join(dir, "h.itf.json"), "utf8")).states) as State[];
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// ---- the model's identity, on a real relay ---------------------------------------------------

/**
 * A relay whose database holds the identity of the model's first state: an account from before
 * devices with the agents from before devices that the model starts with, which the relay then
 * puts on devices of their own names (rule A-9). The person has signed in before.
 */
function relayFor(first: State) {
  let clock = Date.UTC(2026, 10, 11, 12);
  const sql = sqliteSql(":memory:");
  sql.run("CREATE TABLE accounts (id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE, name TEXT NOT NULL, token_hash TEXT NOT NULL UNIQUE, created_at INTEGER NOT NULL, verified_at INTEGER, clerk_sub TEXT)");
  sql.run("CREATE TABLE agents (id TEXT PRIMARY KEY, account TEXT NOT NULL, name TEXT NOT NULL, token_hash TEXT NOT NULL UNIQUE, created_at INTEGER NOT NULL, UNIQUE (account, name))");
  sql.run("CREATE TABLE agent_invites (code_hash TEXT PRIMARY KEY, account TEXT NOT NULL, name TEXT NOT NULL, expires_at INTEGER NOT NULL)");
  sql.run("CREATE TABLE contact_requests (id TEXT PRIMARY KEY, from_account TEXT NOT NULL, to_email TEXT NOT NULL, state TEXT NOT NULL, created_at INTEGER NOT NULL, closed_at INTEGER)");
  sql.run("CREATE TABLE contacts (owner TEXT NOT NULL, peer TEXT NOT NULL, since INTEGER NOT NULL, PRIMARY KEY (owner, peer))");
  sql.run(`CREATE TABLE messages (id TEXT PRIMARY KEY, thread TEXT NOT NULL, from_account TEXT NOT NULL, to_account TEXT NOT NULL,
     kind TEXT NOT NULL, title TEXT NOT NULL, body TEXT NOT NULL, re TEXT, bytes INTEGER NOT NULL,
     created_at INTEGER NOT NULL, delivered_at INTEGER, read_at INTEGER, from_agent TEXT, to_agent TEXT)`);
  sql.run("INSERT INTO accounts VALUES (?, ?, 'Ana', 'agents:acc_ana', 1000, 1000, NULL)", ACCOUNT, EMAIL);

  // The relay's id and the token of each of the model's agents.
  const relayId = new Map<number, string>();
  const tokens = new Map<number, string>();
  for (const agent of [...first.identity.agents].sort((a, b) => a.id - b.id)) {
    const token = `hk_${randomBytes(32).toString("base64url")}`;
    sql.run("INSERT INTO agents VALUES (?, ?, ?, ?, ?)", `agt_old${agent.id}`, ACCOUNT, agent.name, hash(token), 1000 * agent.id);
    relayId.set(agent.id, `agt_old${agent.id}`);
    tokens.set(agent.id, token);
  }
  const relay = createRelay({ sql, clerk, now: () => clock, agentsPerAccount: LIMIT });

  const call = async (path: string, token: string | null, body: object) => {
    const headers = { "content-type": "application/json", ...PROTOCOL_HEADER, ...(token ? { authorization: `Bearer ${token}` } : {}) };
    const response = await relay.handle(new Request(`https://relay.test${path}`, { method: "POST", headers, body: JSON.stringify(body) }));
    return { status: response.status, body: (await response.json()) as Answer["body"] };
  };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const get = async (path: string, token: string): Promise<any> => (await relay.handle(new Request(`https://relay.test${path}`, { headers: { ...PROTOCOL_HEADER, authorization: `Bearer ${token}` } }))).json();
  const person = () => signedIn(() => clock, EMAIL);
  // The keys that each of the model's agents gave the relay, by its id, which the agent that makes
  // an invite signs its approval with.
  const keys = new Map<number, AgentKeys>();
  return { sql, call, get, person, relayId, tokens, keys, later: (ms: number) => void (clock += ms), now: () => clock };
}

type World = ReturnType<typeof relayFor>;

/** An agent's keys at the relay, which it gives the relay first where the relay has other keys for it or none, as its machine does when it updates. */
async function keyed(world: World, id: number): Promise<AgentKeys> {
  const token = world.tokens.get(id)!;
  const held = world.sql.all<{ sign_key: string | null }>("SELECT sign_key FROM agents WHERE id = ?", world.relayId.get(id)!)[0]?.sign_key ?? null;
  const known = world.keys.get(id);
  if (known && held === known.sign.public) return known;
  const made = newAgentKeys();
  const { address } = (await world.get("/v1/me", token)) as { address: string };
  const answer = await world.call("/v1/agents/keys", token, registration(made, address));
  assert.equal(answer.status, 200, JSON.stringify(answer.body));
  world.keys.set(id, made);
  return made;
}

/** An invite code that the replay made: the secret that its client keeps, and its id on the relay. */
interface Code {
  secret: string;
  id: string;
}

/** A request to join that the replay made, by its code's n. */
interface Asked {
  id: string;
  machine: string;
  keys: AgentKeys;
}

/** What the relay holds of the identity, in the model's terms. */
function heldBy(world: World, links: Map<number, { poll: string }>, codes: Map<number, Code>) {
  const byRelayId = new Map([...world.relayId].map(([model, relay]) => [relay, model]));
  const rows = world.sql.all<{ id: string; device: string; name: string; old: number; machine: string | null; identity_default: number; device_default: number }>(
    "SELECT id, device, name, old, machine, identity_default, device_default FROM agents WHERE account = ?",
    ACCOUNT,
  );
  const idOf = (row: { id: string }) => byRelayId.get(row.id) ?? -1;
  const requests: Record<string, { state: string; names: string[]; placed: string | null }> = {};
  for (const [k, { poll }] of links) {
    const row = world.sql.all<{ answer: string | null; agents: string; placed: string | null }>("SELECT answer, agents, placed FROM link_requests WHERE poll_hash = ? AND expires_at >= ?", hash(poll), world.now())[0];
    const names = row ? (JSON.parse(row.agents) as { agent: string }[]).map((a) => a.agent) : [];
    if (row) requests[k] = { state: row.answer ?? "waiting", names, placed: row.answer === "approved" ? row.placed : null };
  }
  const nOf = (id: string) => [...codes].find(([, code]) => code.id === id)?.[0] ?? -1;
  const joins: Record<string, Join> = {};
  for (const row of world.sql.all<{ invite: string; machine: string; device: string; agent: string; state: Join["state"] }>(
    "SELECT invite, machine, device, agent, state FROM join_requests WHERE account = ? AND state != 'approved' AND expires_at >= ?",
    ACCOUNT,
    world.now(),
  )) {
    joins[nOf(row.invite)] = { machine: row.machine, device: row.device, name: row.agent, state: row.state };
  }
  return {
    agents: rows.map((r) => ({ id: idOf(r), device: r.device, name: r.name, old: r.old === 1, machine: r.machine ?? "" })).sort((a, b) => a.id - b.id),
    accountDefault: rows.filter((r) => r.identity_default === 1).map(idOf)[0] ?? 0,
    deviceDefault: Object.fromEntries(rows.filter((r) => r.device_default === 1).map((r) => [r.device, idOf(r)])),
    requests,
    invites: world.sql
      .all<{ code_hash: string; device: string | null; expires_at: number | null; maker: string }>(
        "SELECT code_hash, device, expires_at, maker FROM agent_invites WHERE account = ? AND (expires_at IS NULL OR expires_at >= ?)",
        ACCOUNT,
        world.now(),
      )
      .map((r) => ({ n: nOf(r.code_hash), device: r.device ?? "", lasting: r.expires_at === null, maker: byRelayId.get(r.maker) ?? -1 }))
      .sort((a, b) => a.n - b.n),
    joins,
  };
}

function modelled(state: State) {
  const requests: Record<string, { state: string; names: string[]; placed: string | null }> = {};
  for (const [k, r] of Object.entries(state.requests)) requests[k] = { state: r.state, names: r.names, placed: r.state === "approved" ? r.placed : null };
  return {
    agents: [...state.identity.agents].sort((a, b) => a.id - b.id),
    accountDefault: state.identity.accountDefault,
    deviceDefault: state.identity.deviceDefault,
    requests,
    invites: [...state.invites].sort((a, b) => a.n - b.n),
    joins: state.joins,
  };
}

// ---- one step of the model, on the real relay -------------------------------------------------

type Answer = { status: number; body: Record<string, string> & { agents?: { device: string; agent: string; token: string }[] } };

const said = (answer: Answer): string =>
  answer.status < 300 ? (answer.body.state === "waiting" ? "waiting" : "ok") : (answer.body.error ?? `status ${answer.status}`);

/** Makes the step's request to the relay, and returns what it answered. */
async function step(world: World, codes: Map<number, Code>, links: Map<number, { code: string; poll: string; shown?: string }>, joins: Map<number, Asked>, before: State, after: State): Promise<string> {
  const p = after["mbt::nondetPicks"];
  const { call, person, tokens } = world;
  const anAgent = () => tokens.get(Math.min(...before.identity.agents.map((a) => a.id)))!;
  const named = (agent: Agent) => ({ device: agent.device, agent: agent.name });
  const fresh = before.identity.nextId;
  const link = () => links.get(p.k)!;

  switch (after["mbt::actionTaken"]) {
    case "addAgent": {
      const answer = await call("/v1/agents", p.by === "" ? person() : anAgent(), { device: p.device, agent: p.name, ...(p.by === "" ? {} : { machine: p.by }) });
      if (answer.status === 201) tokens.set(fresh, answer.body.token!);
      return said(answer);
    }
    case "removeAgent":
      return said(await call("/v1/agents/remove", p.byAgent ? anAgent() : person(), named(p.agent)));
    case "removeDevice":
      return said(await call("/v1/devices/remove", p.byAgent ? anAgent() : person(), { device: p.device }));
    case "setDefault":
      return said(await call("/v1/agents/default", person(), named(before.identity.agents.find((a) => a.id === p.id)!)));
    case "setDeviceDefault":
      return said(await call("/v1/devices/default", person(), named(p.agent)));
    case "renameAgent":
      return said(await call("/v1/agents/rename", person(), { ...named(p.agent), to: p.newName }));
    case "renameDevice":
      return said(await call("/v1/devices/rename", person(), { device: p.from, to: p.target }));
    case "move":
      return said(await call("/v1/agents/move", tokens.get(p.agent.id)!, { device: p.device, machine: p.machine }));
    // The agent that makes a code has keys, which sign the approval of the machine that joins with it.
    case "invite": {
      await keyed(world, p.maker);
      const secret = randomBytes(16).toString("base64url");
      const answer = await call("/v1/agents/invites", tokens.get(p.maker)!, { id: inviteId(secret), ...(p.device === "" ? {} : { device: p.device }), ...(p.picked && p.device === "" ? { minutes: null } : {}) });
      // The model gives the new code the first n that no other code that waits has. A code for a
      // device takes the place of the one before for it, which can leave the same n.
      const made = p.device === "" ? after.invites.find((x) => !before.invites.some((y) => y.n === x.n)) : after.invites.find((x) => x.device === p.device);
      if (answer.status === 201) codes.set(made!.n, { secret, id: inviteId(secret) });
      return said(answer);
    }
    // As the client of a machine that holds the code's line asks: with keys it made, and a proof
    // made with the line's secret.
    case "askToJoin": {
      const code = codes.get(p.code.n)!;
      const keys = newAgentKeys();
      const request: JoinRequest = { invite: code.id, machine: p.machine, device: p.code.device === "" ? p.named : p.code.device, agent: p.name, program: null, keys: publicKeysOf(keys) };
      const answer = await call("/v1/joins", null, { ...request, proof: proofOf(code.secret, request) });
      if (answer.status === 201) joins.set(p.code.n, { id: answer.body.id!, machine: p.machine, keys });
      return said(answer);
    }
    // As the maker's client approves: a statement for the request that the relay lists, signed
    // with the maker's keys. One that does not wait is answered before anything is looked at. The
    // machine then collects its agent once.
    case "approveJoin": {
      const asked = joins.get(p.which)!;
      const maker = before.invites.find((x) => x.n === p.which)!.maker;
      const token = tokens.get(maker)!;
      const keys = await keyed(world, maker);
      const listed = ((await world.get("/v1/joins", token)) as { joins: WaitingJoin[] }).joins.find((j) => j.id === asked.id);
      const { address } = (await world.get("/v1/me", token)) as { address: string };
      const statement = listed ? statementFor(listed, EMAIL, [{ address, sign: keys.sign.public, box: keys.box.public }], "2026-11-11T12:00:00Z") : "{}";
      const answer = await call("/v1/joins/approve", token, { id: asked.id, statement, signature: signApproval(keys, statement) });
      if (answer.status === 200) {
        const collected = await call("/v1/joins/poll", null, { id: asked.id, machine: asked.machine });
        assert.equal(collected.body.state, "approved", JSON.stringify(collected.body));
        tokens.set(fresh, collected.body.token!);
        world.keys.set(fresh, asked.keys);
      }
      return said(answer);
    }
    case "declineJoin":
      return said(await call("/v1/joins/decline", anAgent(), { id: joins.get(p.which)!.id }));
    case "cancel":
      return said(await call("/v1/agents/invites/cancel", person(), { id: codes.get(p.code.n)!.id }));
    case "ask": {
      const answer = await call("/v1/links", null, { agents: p.names.map((agent) => ({ agent })), device: p.device, chosen: p.chosen, machine: p.machine });
      if (answer.status === 201) links.set(before.nextRequest, { code: answer.body.code!, poll: answer.body.poll! });
      return said(answer);
    }
    case "look": {
      const answer = await call("/v1/links/look", person(), { code: link().code });
      if (answer.status === 200) {
        assert.equal(answer.body.device, after.seen[p.k], "the page shows another device than the model");
        link().shown = answer.body.address;
      }
      return said(answer);
    }
    // As the page does: the approval names the device that the page showed, and the agents that the person ticked.
    case "approve":
      return said(await call("/v1/links/answer", person(), { code: link().code, approve: true, address: link().shown, agents: p.pick }));
    case "decline":
      return said(await call("/v1/links/answer", person(), { code: link().code, approve: false }));
    case "collect": {
      const answer = await call("/v1/links/poll", null, { poll: link().poll });
      for (const got of answer.status === 201 ? answer.body.agents! : []) {
        tokens.set(after.identity.agents.find((a) => a.device === got.device && a.name === got.agent)!.id, got.token);
      }
      return said(answer);
    }
    // Longer than a request to join waits for a code that lasts until it is used.
    case "timePasses":
      world.later(25 * 60 * 60_000);
      return "ok";
    default:
      throw new Error(`the model took a step that this test does not know: ${after["mbt::actionTaken"]}`);
  }
}

test("the relay answers every request of the model's histories as the model does, and keeps what it keeps (spec/addresses.qnt)", { skip }, async () => {
  const all = [...histories(), ...REFUSALS.map(endingIn)];
  assert.ok(all.length > 0, "quint wrote no history");
  const taken = new Map<string, number>();
  const answers = new Map<string, number>();
  // How many agents each approval was for, and whether the person left some out.
  const approved = { one: 0, several: 0, some: 0 };
  for (const [h, states] of all.entries()) {
    const world = relayFor(states[0]!);
    const codes = new Map<number, Code>();
    const links = new Map<number, { code: string; poll: string; shown?: string }>();
    const joins = new Map<number, Asked>();
    for (let i = 1; i < states.length; i++) {
      const [before, after] = [states[i - 1]!, states[i]!];
      const action = after["mbt::actionTaken"];
      taken.set(action, (taken.get(action) ?? 0) + 1);
      answers.set(after.answer, (answers.get(after.answer) ?? 0) + 1);
      if (action === "approve" && after.answer === "ok") {
        const { pick, k } = after["mbt::nondetPicks"];
        approved[pick.length === 1 ? "one" : "several"]++;
        if (pick.length < before.requests[k]!.names.length) approved.some++;
      }
      const where = `history ${h}, step ${i} (${action}), seed ${SEED}`;
      const context = () => `\npicks: ${JSON.stringify(after["mbt::nondetPicks"])}\nmodel before: ${JSON.stringify({ identity: before.identity, requests: before.requests, invites: before.invites, joins: before.joins })}`;
      let answer: string;
      try {
        answer = await step(world, codes, links, joins, before, after);
      } catch (e) {
        throw new Error(`${where}: ${(e as Error).message}${context()}`);
      }
      assert.equal(answer, after.answer, `${where}: the relay answered otherwise than the model${context()}`);
      // An agent that the relay made gets the model's id.
      for (const agent of after.identity.agents) {
        if (world.relayId.has(agent.id)) continue;
        const row = world.sql.all<{ id: string }>("SELECT id FROM agents WHERE account = ? AND device = ? AND name = ?", ACCOUNT, agent.device, agent.name)[0];
        assert.ok(row, `${where}: the relay has no agent ${agent.device}/${agent.name}${context()}`);
        world.relayId.set(agent.id, row.id);
      }
      assert.deepEqual(heldBy(world, links, codes), modelled(after), `${where}: the relay keeps otherwise than the model${context()}`);
    }
  }
  // A run that never met a refusal of each kind would prove little about the checks.
  for (const action of ["addAgent", "removeAgent", "removeDevice", "renameAgent", "renameDevice", "move", "invite", "askToJoin", "approveJoin", "declineJoin", "cancel", "ask", "look", "approve", "decline", "collect", "timePasses"]) {
    assert.ok((taken.get(action) ?? 0) > 0, `no history had the step ${action}`);
  }
  for (const answer of REFUSALS) {
    assert.ok((answers.get(answer) ?? 0) > 0, `no history had the answer ${answer}`);
  }
  for (const [kind, n] of Object.entries(approved)) assert.ok(n > 0, `no history had an approval of ${kind}`);
});
