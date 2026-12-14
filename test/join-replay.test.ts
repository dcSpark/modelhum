// Histories of the model spec/joining.qnt, run against the client's decisions about a computer
// that joins the person's account (client/src/join.ts).
//
// The model proves rules P-17 to P-22, P-24 and P-25 about its own verify, approvable, statementFor,
// checkApproval and pinsOf. That says something about the client only while the client decides
// the same. So this test has Quint make random histories of the model, with a relay that lies in
// every way the model knows, and at each step gives the client's functions the same inputs, with
// real ML-DSA and ML-KEM keys, real secrets, real HMAC proofs and real signatures. What the model
// decides for those inputs, Quint works out from the model's own definitions. The client has to
// decide the same: whether a proof checks, whether a request is shown and can be approved, what
// the statement says and which agents it lists, whether an approval is taken and, when not, for
// which reason, and what both computers pin. Each time the new computer waits, every approval
// that the model's relay could hand it then is checked, not only the one the history picked. And
// the relay has to get the secret in no bytes but those in which the model says it reads it (P-19).
//
// It needs quint, which CI has. Without it the test is skipped. To run it here:
//   QUINT="npx --yes @informalsystems/quint@0.33.1" node --test test/join-replay.test.ts
// The histories come from a fixed seed, so each run replays the same ones. For others, or more:
//   MODELHUM_MODEL_SEED=0x2a MODELHUM_MODEL_HISTORIES=40000 node --test test/join-replay.test.ts

import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { inviterKeys, sealJoin, openJoin, approvable, approvedAgent, checkApproval, fingerprint, inviteId, listedAgents, parseToken, pinsOf, proofOf, requestOf, shows, signApproval, statementFor, tokenOf, verify, type ApprovalCheck, type ApprovalStatement, type JoinRequest, type KnownAgent, type WaitingJoin } from "../client/src/join.ts";
import { newAgentKeys, signWith, type AgentKeys, type PublicKeys } from "../client/src/seal.ts";
import type { Pins } from "../client/src/trust.ts";

const QUINT = (process.env.QUINT ?? "quint").split(" ");
const HISTORIES = Number(process.env.MODELHUM_MODEL_HISTORIES ?? 20000);
const SEED = process.env.MODELHUM_MODEL_SEED ?? "0x6a6f696e";
// The model has no history longer than this.
const STEPS = 10;
const SPEC = join(import.meta.dirname, "../spec/joining.qnt");
const quint = (args: string[]) => spawnSync(QUINT[0]!, [...QUINT.slice(1), ...args], { encoding: "utf8", maxBuffer: 1 << 26 });
/** The same, in the background, so that several run at once. */
const quintAside = (args: string[]) =>
  new Promise<{ status: number | null; output: string }>((resolve, reject) => {
    const child = spawn(QUINT[0]!, [...QUINT.slice(1), ...args]);
    let output = "";
    child.stdout.setEncoding("utf8").on("data", (chunk) => (output += chunk));
    child.stderr.setEncoding("utf8").on("data", (chunk) => (output += chunk));
    child.on("error", reject);
    child.on("close", (status) => resolve({ status, output }));
  });
// With QUINT set, as in CI, the test runs or fails. It is skipped only where nobody asked for it.
const skip = process.env.QUINT || quint(["--version"]).status === 0 ? false : "needs quint: set QUINT to the command that runs it";

// ---- the model's values ----------------------------------------------------------------------

interface Keys { sign: number; box: number }
interface Entry { address: string; keys: Keys }
interface Request { invite: number; keys: Keys }
interface Proof { key: number; covers: Request }
interface Statement { join: number; invite: number; keys: Keys; agents: Entry[] }
interface Approval { statement: Statement; signedBy: number; signer: Keys; signerAddress: string }
interface State {
  held: number;
  prepared: Statement;
  inviterPins: Entry[];
  sealedFor: Keys[];
  answered: number[];
  signed: Statement[];
  status: string;
  join: number;
  newKeys: Keys;
  pins: Entry[];
  relayRead: number[];
  "mbt::actionTaken": string;
  /** What the step picked. Only what its action picks is set. */
  "mbt::nondetPicks": { id?: number; k?: Keys; p?: Proof; approve?: boolean; st?: Statement; by?: number; signer?: Keys; at?: string; answer?: string };
}

/** What the new computer, with the request `join` and the keys `mine`, makes of the approval `a`. */
interface Checked { join: number; mine: Keys; a: Approval; ok: boolean; signerFits: boolean; signedFits: boolean; statementFits: boolean; pins: Entry[] }
/** What the model decides, for the inputs of every step of the histories, as Quint worked it out. */
interface Decisions {
  line: { secret: number; fp: number };
  maker: Keys;
  makerFp: number;
  offers: { keys: Keys; accepted: boolean }[];
  relays: Keys;
  joins: number[];
  secrets: { secret: number; invite: number }[];
  own: Entry[];
  known: Entry[];
  listed: Entry[];
  inviteRead: number[];
  asks: { k: Keys; request: Request; proof: Proof; read: number[] }[];
  answers: { held: number; answered: number[]; join: number; k: Keys; p: Proof; request: Request; verify: string; shows: boolean; approvable: boolean; statement: Statement }[];
  waits: { join: number; mine: Keys; signed: Statement[]; written: Statement[]; handed: Checked[] }[];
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

/** A model value as text, each set's elements in one order, to look it up and compare it by. Every array here is a set. */
function keyOf(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(keyOf).sort().join(",")}]`;
  if (value !== null && typeof value === "object") return `{${Object.keys(value).sort().map((k) => `${JSON.stringify(k)}:${keyOf((value as Record<string, unknown>)[k])}`).join(",")}}`;
  return JSON.stringify(value);
}

/** A model value in Quint's syntax. */
function qnt(value: unknown): string {
  if (Array.isArray(value)) return `Set(${value.map(qnt).join(", ")})`;
  if (value !== null && typeof value === "object") return `{ ${Object.entries(value).map(([k, v]) => `${k}: ${qnt(v)}`).join(", ")} }`;
  return JSON.stringify(value);
}

// ---- reading Quint's histories ---------------------------------------------------------------

const readHistory = (file: string) => plain(JSON.parse(readFileSync(file, "utf8")).states) as State[];

// Quint keeps each history that it writes until it is done, and 20,000 do not fit in its memory,
// so it writes them in batches, each with a seed of its own: SEED, then the numbers after it.
const BATCH = 5000;
const seedOf = (batch: number) => `0x${(BigInt(SEED) + BigInt(batch)).toString(16)}`;

/**
 * Quint's random histories, as files in `dir`, each with its name for a failure. A history is
 * read when it is visited, since many thousands do not fit in memory at once either.
 */
function histories(dir: string): { file: string; name: string }[] {
  const files: { file: string; name: string }[] = [];
  for (let batch = 0; batch * BATCH < HISTORIES; batch++) {
    const n = Math.min(BATCH, HISTORIES - batch * BATCH);
    const out = join(dir, String(batch));
    mkdirSync(out);
    const step = batch % 2 === 0 ? "step" : "secureStep";
    const run = quint(["run", SPEC, "--mbt", `--step=${step}`, `--max-steps=${STEPS}`, `--max-samples=${n}`, `--n-traces=${n}`, `--seed=${seedOf(batch)}`, `--out-itf=${join(out, "h.itf.json")}`]);
    assert.equal(run.status, 0, run.stdout + run.stderr);
    for (const file of readdirSync(out).filter((f) => f.endsWith(".itf.json"))) files.push({ file: join(out, file), name: `history ${file.replace(/^h|\.itf\.json$/g, "")} of seed ${seedOf(batch)}` });
  }
  return files;
}

/** A history of the model that ends where `invariant` breaks: Quint's counterexample to it. */
async function endingIn(invariant: string): Promise<State[]> {
  const dir = mkdtempSync(join(tmpdir(), "modelhum-model-"));
  try {
    const run = await quintAside(["run", SPEC, "--mbt", "--step=sampleJoin", `--max-steps=${STEPS}`, "--max-samples=100000", `--invariant=${invariant}`, `--seed=${SEED}`, `--out-itf=${join(dir, "h.itf.json")}`]);
    assert.equal(run.status, 1, `the model gave no history in which ${invariant} breaks (seed ${SEED})\n${run.output}`);
    return readHistory(join(dir, "h.itf.json"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// Sample successful traces separately so the replay always exercises both sets of pins.
const ENDINGS = [
  // The relay never has the line.
  'status != "joined" or relayHasTheLine',
  // The relay has the line, and the person approved the new computer's request all the same.
  'status != "joined" or not(relayHasTheLine)',
  // On its second request, after a no, a request that ran out, or an approval that it refused.
  'status != "joined" or asked < 2',
];

// ---- what the model decides, worked out by Quint ---------------------------------------------

/** What the new computer waits with: its request's id, its keys, and what the inviting agent signed so far. */
interface Waiting { join: number; mine: Keys; signed: Statement[] }

/**
 * A module that imports the model and evaluates its decisions for each input in `inputs`. The
 * inputs of a step are as the step's action gives them to the decision, and each result carries
 * its inputs, to be found by them. Each input is a definition of its own, as Quint's type checker
 * takes far longer over one large set than over many small definitions.
 */
const evaluation = (inputs: { asks: Keys[]; answers: { held: number; answered: number[]; k: Keys; p: Proof }[]; waits: (Waiting & { written: Statement[] })[] }) => `module replay {
  import joining.* from "./joining"

  type Asked = { k: Keys, request: Request, proof: Proof, read: Set[int] }
  type Answered = { held: int, answered: Set[int], join: int, k: Keys, p: Proof, request: Request, verify: str, shows: bool, approvable: bool, statement: Statement }
  type Checked = { join: int, mine: Keys, a: Approval, ok: bool, signerFits: bool, signedFits: bool, statementFits: bool, pins: Set[Entry] }
  type Waiting = { join: int, mine: Keys, signed: Set[Statement], written: Set[Statement], handed: Set[Checked] }

  // newComputerAsks: the request and its proof, and what the relay reads of it.
  pure def asking(k: Keys): Asked = {
    val r = requestOf(LINE, k)
    { k: k, request: r, proof: proofOf(LINE.secret, r), read: readOfRequest(r) }
  }

  // personAnswers: the request that the relay shows under the id j, and what the machine decides.
  pure def answering(held: int, answered: Set[int], j: int, k: Keys, p: Proof): Answered = {
    val r = { invite: inviteId(SECRET), keys: k }
    {
      held: held, answered: answered, join: j, k: k, p: p, request: r,
      verify: verify(held, r, p), shows: shows(answered, j), approvable: approvable(held, answered, j, r, p),
      statement: statementFor(j, r, listedAgents(OWN_AGENTS, KNOWN_AGENTS)),
    }
  }

  // relayHandsAnApproval: whether the new computer takes it, and what it pins. The three checks
  // are checkApproval's, in its order, so that a refusal has a reason.
  pure def approving(j: int, mine: Keys, a: Approval): Checked = {
    join: j, mine: mine, a: a, ok: checkApproval(LINE, j, mine, a),
    signerFits: fingerprint(a.signer) == LINE.fp,
    signedFits: a.signedBy == a.signer.sign,
    statementFits: a.statement.join == j and a.statement.invite == inviteId(LINE.secret) and a.statement.keys == mine,
    pins: pinsOf(a),
  }

  // Each approval that relayHandsAnApproval can hand the new computer while it waits: a statement
  // that the inviting agent signed, with that signature or the relay's own, or one that the relay
  // wrote, with its own; with any keys of SIGNERS as the signer's, at any address.
  pure def waiting(j: int, mine: Keys, signed: Set[Statement], written: Set[Statement]): Waiting = {
    join: j, mine: mine, signed: signed, written: written,
    handed: signed.union(written).map(st =>
      (if (signed.contains(st)) Set(INVITER.sign, RELAYS_OWN) else Set(RELAYS_OWN)).map(by =>
        SIGNERS.map(signer => ADDRESSES.map(at => approving(j, mine, { statement: st, signedBy: by, signer: signer, signerAddress: at })))
      ).flatten().flatten()
    ).flatten(),
  }

${inputs.asks.map((k, i) => `  pure val ask${i} = asking(${qnt(k)})`).join("\n")}
${inputs.answers.map((x, i) => `  pure val answer${i} = JOINS.map(j => answering(${qnt(x.held)}, ${qnt(x.answered)}, j, ${qnt(x.k)}, ${qnt(x.p)}))`).join("\n")}
${inputs.waits.map((x, i) => `  pure val wait${i} = waiting(${qnt(x.join)}, ${qnt(x.mine)}, ${qnt(x.signed)}, ${qnt(x.written)})`).join("\n")}

  var out: {
    line: Line, maker: Keys, makerFp: int, relays: Keys, joins: Set[int], secrets: Set[{ secret: int, invite: int }],
    offers: Set[{ keys: Keys, accepted: bool }],
    own: Set[Entry], known: Set[Entry], listed: Set[Entry], inviteRead: Set[int],
    asks: Set[Asked], answers: Set[Answered], waits: Set[Waiting],
  }

  action decide = out' = {
    line: LINE, maker: INVITER, makerFp: fingerprint(INVITER), relays: RELAYS, joins: JOINS,
    secrets: Set(SECRET, EARLIER_SECRET).map(s => { secret: s, invite: inviteId(s) }),
    offers: SIGNERS.map(k => { keys: k, accepted: inviterKeys(LINE, k) != NO_KEYS }),
    own: OWN_AGENTS, known: KNOWN_AGENTS, listed: listedAgents(OWN_AGENTS, KNOWN_AGENTS), inviteRead: readOfInvite(LINE.secret),
    asks: Set(${inputs.asks.map((_, i) => `ask${i}`).join(", ")}),
    answers: Set(${inputs.answers.map((_, i) => `answer${i}`).join(", ")}).flatten(),
    waits: Set(${inputs.waits.map((_, i) => `wait${i}`).join(", ")}),
  }
  action still = out' = out
}
`;

/** Visits each history, with its name for a failure. */
type Visit = (visit: (states: State[], name: string) => void) => void;

const waitingOf = (s: State): Waiting => ({ join: s.join, mine: s.newKeys, signed: s.signed });

/** Every input that a step of the histories gives a decision, and what the model decides for it. */
function decide(each: Visit) {
  const asks = new Map<string, Keys>();
  const answers = new Map<string, { held: number; answered: number[]; k: Keys; p: Proof }>();
  const waits = new Map<string, Waiting>();
  // The statements that the relay wrote for a request and keys, which the histories show: the
  // model's forgedStatements, which depend on the state, so that Quint cannot be asked for them.
  const written = new Map<string, Map<string, Statement>>();
  each((states) => {
    for (const [i, after] of states.entries()) {
      if (after.status === "waiting") waits.set(keyOf(waitingOf(after)), waitingOf(after));
      if (i === 0) continue;
      const before = states[i - 1]!;
      const picks = after["mbt::nondetPicks"];
      const action = after["mbt::actionTaken"];
      if (action === "newComputerAsks") asks.set(keyOf(after.newKeys), after.newKeys);
      if (action === "personAnswers") {
        const x = { held: before.held, answered: before.answered, k: picks.k!, p: picks.p! };
        answers.set(keyOf(x), x);
      }
      if (action === "relayHandsAnApproval" && !before.signed.some((st) => keyOf(st) === keyOf(picks.st))) {
        const context = keyOf({ join: before.join, mine: before.newKeys });
        if (!written.has(context)) written.set(context, new Map());
        written.get(context)!.set(keyOf(picks.st), picks.st!);
      }
    }
  });
  const writtenFor = (x: Waiting) => [...(written.get(keyOf({ join: x.join, mine: x.mine }))?.values() ?? [])].filter((st) => !x.signed.some((s) => keyOf(s) === keyOf(st)));
  const dir = mkdtempSync(join(tmpdir(), "modelhum-model-"));
  try {
    copyFileSync(SPEC, join(dir, "joining.qnt"));
    writeFileSync(join(dir, "replay.qnt"), evaluation({ asks: [...asks.values()], answers: [...answers.values()], waits: [...waits.values()].map((x) => ({ ...x, written: writtenFor(x) })) }));
    const run = quint(["run", join(dir, "replay.qnt"), "--init=decide", "--step=still", "--max-steps=0", "--max-samples=1", "--seed=0x1", `--out-itf=${join(dir, "out.itf.json")}`]);
    assert.equal(run.status, 0, run.stdout + run.stderr);
    const d = plain(JSON.parse(readFileSync(join(dir, "out.itf.json"), "utf8")).states[0].out) as Decisions;
    const byInput = <T>(list: T[], input: (x: T) => unknown) => {
      const found = new Map(list.map((x) => [keyOf(input(x)), x]));
      return (x: unknown, what: string) => found.get(keyOf(x)) ?? assert.fail(`the model decided nothing for ${what} ${keyOf(x)}`);
    };
    return {
      ...d,
      asked: byInput(d.asks, (x) => x.k),
      answered: byInput(d.answers, (x) => ({ held: x.held, answered: x.answered, join: x.join, k: x.k, p: x.p })),
      waiting: byInput(d.waits, (x) => ({ join: x.join, mine: x.mine, signed: x.signed })),
      checked: byInput(d.waits.flatMap((x) => x.handed), (x) => ({ join: x.join, mine: x.mine, a: x.a })),
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
type Model = ReturnType<typeof decide>;

// ---- the model's world, made real ------------------------------------------------------------

const EMAIL = "ana@acme.test";
/** The names that every request asks with. The model leaves them out: the proof covers them as it covers the keys. */
const ASK = { machine: "machine-new", device: "grok-vm", agent: "grok", program: "grok" };
/** The model's addresses: a and b on the inviting machine, c on a third, n on the new computer. */
const ADDRESS: Record<string, string> = { a: `${EMAIL}/studio/claude`, b: `${EMAIL}/studio/codex`, c: `${EMAIL}/laptop/claude`, n: `${EMAIL}/${ASK.device}/${ASK.agent}` };
const labelOf = (address: string | null) => Object.keys(ADDRESS).find((label) => ADDRESS[label] === address) ?? assert.fail(`no address of the model is ${address}`);
const AT = "2026-11-20T10:00:00Z";
/** The new agent's token, which the relay gives with an approval and no signature covers. */
const TOKEN = `hk_${"A".repeat(43)}`;

function once<T>(made: Map<number, T>, n: number, make: () => T): T {
  if (!made.has(n)) made.set(n, make());
  return made.get(n)!;
}
// Each number that is a key in the model is a pair of real keys, made once. The model's keys
// { sign: s, box: b } are the sign key of s with the box key of b, so that the relay can
// name one agent's signing key with its own box key, as in the model.
const pairs = new Map<number, AgentKeys>();
const pairOf = (n: number) => once(pairs, n, newAgentKeys);
const realKeys = (k: Keys): PublicKeys => ({ sign: pairOf(k.sign).sign.public, box: pairOf(k.box).box.public });
function modelKeys(k: PublicKeys): Keys {
  const number = (part: "sign" | "box", key: string) => [...pairs].find(([, pair]) => pair[part].public === key)?.[0] ?? assert.fail(`keys that the model has no number for: ${key}`);
  return { sign: number("sign", k.sign), box: number("box", k.box) };
}
// Each secret is 16 random bytes, made once. The model's 0, a value made without the secret, is
// a key that the relay makes and that no line has.
const secrets = new Map<number, string>();
const secretOf = (n: number) => once(secrets, n, () => randomBytes(32).toString("base64url"));
const joinId = (n: number) => `join_${String(n).padStart(26, "0")}`;
const joinNumber = (id: string) => Number(id.slice("join_".length));

/** Whether `text` holds the secret, in any form that the client writes bytes in. */
function holdsSecret(text: string, secret: string): boolean {
  const bytes = Buffer.from(secret, "base64url");
  const forms = [secret, bytes.toString("base64").replace(/=+$/, ""), bytes.toString("hex"), bytes.toString("hex").toUpperCase()];
  return forms.some((form) => text.includes(form)) || Buffer.from(text, "utf8").includes(bytes) || Buffer.from(text, "latin1").includes(bytes);
}

/** The real values of the model's, and back. */
function worldOf(d: Model) {
  const secretOfInvite = (n: number) => d.secrets.find((s) => s.invite === n)?.secret ?? assert.fail(`no secret of the model has the invite ${n}`);
  const invite = (n: number) => inviteId(secretOf(secretOfInvite(n)));
  const inviteNumber = (hex: string) => d.secrets.find((s) => invite(s.invite) === hex)?.invite ?? assert.fail(`no invite of the model is ${hex}`);
  // A request of the model, as the client makes it for the invite and the keys in it.
  const request = (r: Request): JoinRequest => requestOf({ secret: "", fingerprint: "", invite: invite(r.invite) }, ASK, realKeys(r.keys));
  const entry = (e: Entry): KnownAgent => ({ address: ADDRESS[e.address] ?? assert.fail(`no address for ${e.address}`), ...realKeys(e.keys) });
  const entryOf = (a: { address: string | null; sign: string; box: string }): Entry => ({ address: labelOf(a.address), keys: modelKeys(a) });
  assert.equal(d.makerFp, d.line.fp, "the line's fingerprint is not its maker's");
  return {
    line: parseToken(tokenOf(secretOf(d.line.secret), fingerprint(realKeys(d.maker))))!,
    request,
    proof: (p: Proof) => proofOf(secretOf(p.key), request(p.covers)),
    entry,
    entryOf,
    pinned: (pins: Pins) => pins.map((p) => entryOf({ address: p.address, ...p.keys })),
    /** What the relay reads, for a number that the model says it reads: a secret, or an invite. */
    readable: (n: number) => (d.secrets.some((s) => s.secret === n) ? secretOf(n) : invite(n)),
    /** A statement of the model, as the client writes it for the request. */
    statement: (st: Statement) => statementFor({ ...request({ invite: st.invite, keys: st.keys }), id: joinId(st.join), proof: "" }, EMAIL, st.agents.map(entry), AT),
    statementOf: (text: string): Statement => {
      const s = JSON.parse(text) as ApprovalStatement;
      assert.deepEqual([s.email, s.device, s.agent], [EMAIL, ASK.device, ASK.agent]);
      return { join: joinNumber(s.join), invite: inviteNumber(s.invite), keys: modelKeys(s.keys), agents: s.agents.map(entryOf) };
    },
  };
}
type World = ReturnType<typeof worldOf>;

// ---- one history, on the client ---------------------------------------------------------------

// Each way a step can come out. A run in which one never came up would prove nothing about it.
const OUTCOMES = {
  proven: "a proof made with the line",
  forged: "a forged proof",
  unheld: "a request for an invite whose secret this machine does not hold",
  answeredBefore: "a request answered here before",
  approves: "the person approves",
  declines: "the person declines",
  fingerprint: "an approval whose signer the line does not name",
  signature: "an approval that its signer did not sign",
  replayedEarlier: "an approval of the earlier line, replayed",
  replayedThis: "an approval of another request with this line, replayed",
  joins: "an approved join",
  relayDeclines: "the relay says declined",
  relayExpires: "the relay says expired",
  runsOut: "the line runs out",
  relayHasTheLine: "the relay gets the line",
} as const;
type Outcome = keyof typeof OUTCOMES;
const VERIFIED: Record<string, Outcome> = { true: "proven", false: "forged", null: "unheld" };
/** What each kind of approval, of a step or of all that the relay could hand, came out as. */
type Tally = (taken: boolean, outcome: Outcome) => void;

/** The reason that the model refuses an approval for, in the client's words, or "ok". */
const kindOf = (m: Checked) => {
  assert.equal(m.ok, m.signerFits && m.signedFits && m.statementFits, "the model's checkApproval is no longer the three checks that this test names a refusal by");
  return m.ok ? "ok" : !m.signerFits ? "fingerprint" : !m.signedFits ? "signature" : "statement";
};

/**
 * Replays one history on the client. `checkedWaits` holds the waits whose every approval was
 * checked in an earlier history: the client's inputs for them are the same, as each model value
 * is the same real one, statements and proofs are made the same each time, and a signature that
 * is made again holds as the first one did.
 */
function replay(states: State[], d: Model, w: World, checkedWaits: Set<string>, tally: Tally): void {
  const first = states[0]!;
  // What the inviting agent signed, as the relay carries it: the exact text, and its signature.
  const carried = new Map<string, { text: string; signature: string }>();
  const sign = (st: Statement, text: string) => {
    const signature = signApproval(pairOf(d.maker.sign), text);
    carried.set(keyOf(st), { text, signature });
    return signature;
  };
  for (const st of first.signed) sign(st, w.statement(st));

  /** What the new computer, waiting with the request `join` and the keys `mine`, makes of the approval `a` that the relay hands it. */
  const hand = (join: number, mine: Keys, a: Approval): { checked: ApprovalCheck; text: string } => {
    const kept = carried.get(keyOf(a.statement));
    const text = kept?.text ?? w.statement(a.statement);
    let signature: string;
    if (a.signedBy === d.relays.sign) signature = signWith(pairOf(a.signedBy), Buffer.from(text, "utf8"));
    else if (a.signedBy === d.maker.sign && kept) signature = kept.signature;
    else assert.fail(`the relay hands a signature by ${a.signedBy} that it can neither make nor carry`);
    const answer = {
      state: "approved", email: EMAIL, name: "Ana", device: ASK.device, agent: ASK.agent, address: `${EMAIL}/${ASK.device}/${ASK.agent}`, token: TOKEN,
      approval: { statement: text, signature, signer: { address: ADDRESS[a.signerAddress], ...realKeys(a.signer) } },
    };
    return { checked: checkApproval({ fingerprint: w.line.fingerprint, join: joinId(join), request: requestOf(w.line, ASK, realKeys(mine)) }, answer), text };
  };
  /** The outcome of an approval that the client refused. */
  const refusal = (why: string, text: string): Outcome =>
    why === "statement" ? ((JSON.parse(text) as ApprovalStatement).invite === w.line.invite ? "replayedThis" : "replayedEarlier") : why === "fingerprint" ? "fingerprint" : "signature";

  /** While the new computer waits, the relay may hand it any approval it can make or carry, and the client has to take or refuse each as the model does. */
  const whileWaiting = (s: State) => {
    if (s.status !== "waiting" || checkedWaits.has(keyOf(waitingOf(s)))) return;
    checkedWaits.add(keyOf(waitingOf(s)));
    for (const m of d.waiting(waitingOf(s), "the wait").handed) {
      const { checked, text } = hand(s.join, s.newKeys, m.a);
      assert.equal(checked.ok ? "ok" : checked.why, kindOf(m), `the approval ${keyOf(m.a)}, which the relay could hand: the client takes or refuses it otherwise than the model`);
      if (checked.ok) assert.equal(keyOf(w.pinned(pinsOf([], checked.email, checked.agents))), keyOf(m.pins), `the approval ${keyOf(m.a)}: the client would pin other keys than pinsOf`);
      tally(false, checked.ok ? "joins" : refusal(checked.why, text));
    }
  };

  // Every message that the relay got, which it reads. The first is the invite that makeInvite posts.
  const heard: string[] = [JSON.stringify({ id: inviteId(w.line.secret) })];
  for (const n of d.inviteRead) assert.ok(heard[0]!.includes(w.readable(n)), "the relay does not get the invite's id");
  assert.equal(keyOf(first.relayRead), keyOf(d.inviteRead), "the history's relay starts with other than readOfInvite");
  for (const s of d.secrets) assert.equal(holdsSecret(heard[0]!, secretOf(s.secret)), first.relayRead.includes(s.secret), `the invite holds the secret ${s.secret} otherwise than the model says`);
  let pins: Pins = [];
  let inviterPins: Pins = [];
  let pending: { request: WaitingJoin; statement: Statement; text: string } | undefined;

  for (let i = 1; i < states.length; i++) {
    const [before, after] = [states[i - 1]!, states[i]!];
    const action = after["mbt::actionTaken"];
    const picks = after["mbt::nondetPicks"];
    const where = `step ${i} (${action}) ${JSON.stringify(picks)}`;
    const seen = (outcome: Outcome) => tally(true, outcome);
    const got: string[] = [];
    try {
      switch (action) {
        case "newComputerAsks": {
          // The client's request and proof, for the keys the model's computer asks with.
          const m = d.asked(after.newKeys, "the request of");
          const request = requestOf(w.line, ASK, realKeys(after.newKeys));
          const proof = proofOf(w.line.secret, request);
          assert.deepEqual(request, w.request(m.request), "the client asks with another request than the model");
          assert.equal(proof, w.proof(m.proof), "the client proves another request, or with another secret, than the model");
          assert.equal(keyOf(after.relayRead), keyOf([...new Set([...before.relayRead, ...m.read])]), "the history's relay read other than readOfRequest");
          // What setup --invite posts to the relay.
          const body = sealJoin(w.line, realKeys(d.maker), request);
          assert.deepEqual(openJoin(pairOf(d.maker.box), body, body.sealed), { ...request, proof });
          assert.equal(keyOf(after.sealedFor), keyOf([d.maker]));
          const wire = JSON.stringify(body);
          for (const field of [request.keys.sign, request.keys.box, proof]) assert.ok(!wire.includes(field));
          got.push(wire);
          break;
        }

        case "personAnswers": {
          // The relay shows a request with the keys k and the proof p. The same request may come
          // under any id that the relay gives it, so each id's decisions are compared.
          const held = before.held === 0 ? undefined : secretOf(before.held);
          const answered = new Set(before.answered.map(joinId));
          const proof = w.proof(picks.p!);
          const listed = listedAgents(d.own.map(w.entry), d.known.map(w.entry));
          assert.equal(keyOf(listed.map(w.entryOf)), keyOf(d.listed), "the client lists other agents than the model");
          for (const j of d.joins) {
            const m = d.answered({ held: before.held, answered: before.answered, join: j, k: picks.k!, p: picks.p! }, "the request");
            const shown: WaitingJoin = { ...w.request(m.request), id: joinId(j), proof };
            const client = { verify: String(verify(held, shown, shown.proof)), shows: shows(answered, shown.id), approvable: approvable(held, answered, shown) };
            assert.deepEqual(client, { verify: m.verify, shows: m.shows, approvable: m.approvable }, `the request under the id ${j}: the client decides otherwise than the model`);
            const text = statementFor(shown, EMAIL, listed, AT);
            assert.equal(keyOf(w.statementOf(text)), keyOf(m.statement), `the request under the id ${j}: the client's statement is not the model's`);
            if (!m.shows) seen("answeredBefore");
            if (j !== picks.id) continue;
            seen(VERIFIED[m.verify]!);
            if (picks.approve) {
              assert.ok(m.approvable, "the history approves what the model does not let the person approve");
              assert.equal(keyOf(after.prepared), keyOf(m.statement), "the history prepares another statement than statementFor");
              pending = { request: shown, statement: m.statement, text };
              seen("approves");
            } else {
              assert.ok(m.shows, "the history declines what the model does not show");
              got.push(JSON.stringify({ id: shown.id }));
              seen("declines");
            }
          }
          break;
        }

        case "saveInviterPin": {
          assert.ok(pending);
          inviterPins = pinsOf(inviterPins, EMAIL, [approvedAgent(EMAIL, pending.request)]);
          break;
        }

        case "publishApproval": {
          assert.ok(pending);
          const { request, statement, text } = pending;
          assert.equal(keyOf(after.signed.filter((st) => !before.signed.some((b) => keyOf(b) === keyOf(st)))), keyOf([statement]));
          got.push(JSON.stringify({ id: request.id, statement: text, signature: sign(statement, text) }));
          break;
        }

        case "relayHandsAnApproval": {
          // The approval that the history picked, which the new computer then acts on.
          const a: Approval = { statement: picks.st!, signedBy: picks.by!, signer: picks.signer!, signerAddress: picks.at! };
          const m = d.checked({ join: before.join, mine: before.newKeys, a }, "the approval");
          const { checked, text } = hand(before.join, before.newKeys, a);
          assert.equal(checked.ok ? "ok" : checked.why, kindOf(m), "the client takes or refuses the approval otherwise than the model");
          assert.equal(after.status, m.ok ? "joined" : "refused", "the history's computer did other than checkApproval");
          if (checked.ok) {
            pins = pinsOf(pins, checked.email, checked.agents);
            assert.equal(keyOf(w.pinned(pins)), keyOf(m.pins), "the client pins other keys than pinsOf");
          }
          seen(checked.ok ? "joins" : refusal(checked.why, text));
          break;
        }

        case "relaySaysNo":
          seen(picks.answer === "declined" ? "relayDeclines" : "relayExpires");
          break;

        case "lineRunsOut":
          seen("runsOut");
          break;

        case "relayGetsTheLine":
          // The person pasted the line where the relay reads it.
          got.push(tokenOf(w.line.secret, w.line.fingerprint));
          seen("relayHasTheLine");
          break;

        default:
          assert.fail(`a step that this test does not know: ${action}`);
      }

      assert.equal(keyOf(w.pinned(inviterPins)), keyOf(after.inviterPins), "the inviter pins other keys than the model");
      for (const pin of [...inviterPins, ...pins]) assert.equal(pin.comparison, "matched");
      assert.equal(keyOf(w.pinned(pins)), keyOf(after.pins), "the client pins other keys than the model");
      whileWaiting(after);

      // P-19: the relay got, in this step, what the model says it read, and it holds a secret in
      // what it got so far exactly when the model says it read it.
      for (const n of after.relayRead.filter((n) => !before.relayRead.includes(n))) {
        assert.ok(got.some((bytes) => bytes.includes(w.readable(n))), `the model's relay reads ${n}, which the relay did not get`);
      }
      heard.push(...got);
      for (const s of d.secrets) {
        assert.equal(heard.some((bytes) => holdsSecret(bytes, secretOf(s.secret))), after.relayRead.includes(s.secret), `the relay holds the secret ${s.secret} otherwise than the model says`);
      }
    } catch (e) {
      throw new Error(`${where}: ${(e as Error).message}\nmodel before: ${JSON.stringify({ held: before.held, answered: before.answered, signed: before.signed, status: before.status, join: before.join, newKeys: before.newKeys, pins: before.pins, relayRead: before.relayRead })}`, { cause: e });
    }
  }
}

test("P-17 to P-22, P-24 and P-25: the client decides each step of the joining model's histories as the model does (spec/joining.qnt)", { skip, timeout: 10 * 60 * 1000 }, async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "modelhum-model-"));
  try {
    const files = histories(dir);
    assert.equal(files.length, HISTORIES, "quint wrote fewer histories than asked for");
    // After the first runs of quint, which may unpack its evaluator, so that these do not race to.
    const endings = await Promise.all(ENDINGS.map(endingIn));
    const each: Visit = (visit) => {
      for (const { file, name } of files) visit(readHistory(file), name);
      endings.forEach((states, i) => visit(states, `the history of seed ${SEED} in which ${ENDINGS[i]} breaks`));
    };
    const d = decide(each);
    const w = worldOf(d);
    for (const offer of d.offers) {
      const keys = realKeys(offer.keys);
      assert.deepEqual(inviterKeys(w.line, keys), offer.accepted ? keys : null);
    }
    const checkedWaits = new Set<string>();
    const [taken, could] = [new Map<Outcome, number>(), new Map<Outcome, number>()];
    let [runs, steps] = [0, 0];
    each((states, name) => {
      runs++;
      steps += states.length - 1;
      try {
        replay(states, d, w, checkedWaits, (step, outcome) => {
          const count = step ? taken : could;
          count.set(outcome, (count.get(outcome) ?? 0) + 1);
        });
      } catch (e) {
        throw new Error(`${name}, ${(e as Error).message}\nhistory: ${states.slice(1).map((s) => s["mbt::actionTaken"]).join(", ")}`, { cause: e });
      }
    });
    t.diagnostic(`${runs} histories, ${steps} steps, seed ${SEED}`);
    const outcomes = Object.entries(OUTCOMES) as [Outcome, string][];
    for (const [outcome, said] of outcomes) t.diagnostic(`${taken.get(outcome) ?? 0} × ${said}`);
    t.diagnostic(`and in ${checkedWaits.size} ways that the new computer waits, every approval that the relay could hand it:`);
    for (const [outcome, said] of outcomes) if (could.has(outcome)) t.diagnostic(`  ${could.get(outcome)} × ${said}`);
    for (const [outcome, said] of outcomes) assert.ok((taken.get(outcome) ?? 0) > 0, `no history had ${said} (seed ${SEED}, ${HISTORIES} histories): replay more`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
