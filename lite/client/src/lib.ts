// Shared plumbing of the handoff client: arguments, local state, the relay, and formatting.

import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

// Set at build time with --define. Unset when the source runs directly.
declare const HANDOFF_DEFAULT_RELAY: string | undefined;
declare const HANDOFF_VERSION: string | undefined;
declare const HANDOFF_RELEASE_PUBLIC_KEY: string | undefined;

export const VERSION = typeof HANDOFF_VERSION === "string" ? HANDOFF_VERSION : "dev";
export const BUILT_IN_RELAY = typeof HANDOFF_DEFAULT_RELAY === "string" && HANDOFF_DEFAULT_RELAY !== "" ? HANDOFF_DEFAULT_RELAY : "http://localhost:8787";
/** The key that signs releases, when the client was built with one. See update.ts. */
export const BUILT_IN_RELEASE_KEY = typeof HANDOFF_RELEASE_PUBLIC_KEY === "string" && HANDOFF_RELEASE_PUBLIC_KEY !== "" ? HANDOFF_RELEASE_PUBLIC_KEY : null;

export const EXIT = { ok: 0, usage: 1, network: 2, refused: 3 } as const;
export const KINDS = ["message", "briefing", "question", "answer"];
export const BODY_BYTES = 64 * 1024;

export class Exit extends Error {
  readonly code: number;
  constructor(code: number, message: string) {
    super(message);
    this.code = code;
  }
}

export function out(line = ""): void {
  process.stdout.write(`${line}\n`);
}

// ---- arguments -----------------------------------------------------------------------------

export interface Args {
  positional: string[];
  flags: Map<string, string[]>;
}

const BOOLEAN_FLAGS = new Set(["all", "release", "help", "once", "wake", "json", "check"]);
/** Options every command takes. main() applies them and removes them before the command sees its own. */
export const GLOBAL_FLAGS = { as: "HANDOFF_AGENT", harness: "HANDOFF_HARNESS" } as const;

export function parseArgs(argv: string[]): Args {
  const positional: string[] = [];
  const flags = new Map<string, string[]>();
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (!arg.startsWith("--")) {
      positional.push(arg);
      continue;
    }
    const eq = arg.indexOf("=");
    const name = eq === -1 ? arg.slice(2) : arg.slice(2, eq);
    let value: string;
    if (eq !== -1) value = arg.slice(eq + 1);
    else if (BOOLEAN_FLAGS.has(name)) value = "true";
    else {
      const next = argv[++i];
      if (next === undefined) throw new Exit(EXIT.usage, `--${name} needs a value`);
      value = next;
    }
    flags.set(name, [...(flags.get(name) ?? []), value]);
  }
  return { positional, flags };
}

export function only(args: Args, allowed: string[]): void {
  for (const name of args.flags.keys()) {
    if (!allowed.includes(name)) throw new Exit(EXIT.usage, `unknown option --${name}`);
  }
}

export const flag = (args: Args, name: string) => args.flags.get(name)?.at(-1);

// ---- local state ---------------------------------------------------------------------------

// A person is known by an email. Each of their agents (one in Claude Code, one in Codex, and so
// on) has a name and its own token, and its address is the email, a slash, and the name.

/** One of the person's agents that is set up on this machine. */
export interface LocalAgent {
  token: string;
  /** The program this agent runs in, such as claude or codex. Commands run from that program act as it. */
  for?: string;
}

/** What config.json holds: the person, and their agents on this machine. The first is the default. */
export interface Stored {
  relay: string;
  email: string;
  name: string;
  agents: Record<string, LocalAgent>;
}

/** The identity one command acts as: the person and one of their agents. */
export interface Config {
  relay: string;
  email: string;
  name: string;
  agent: string;
  token: string;
}

/** What the relay calls an account's first agent when nobody names it. */
export const FIRST_AGENT = "main";
export const AGENT_NAME = /^[a-z0-9](?:[a-z0-9-]{0,22}[a-z0-9])?$/;

export const home = () => process.env.HANDOFF_HOME || join(homedir(), ".handoff");

/** The Handoff app's program on this Mac: where the installer puts the app, or where a person moved it. */
export function appProgram(): string | null {
  const inside = (app: string) => join(app, "Contents", "MacOS", "Handoff");
  // HANDOFF_APP names the app, and then nowhere else is looked at.
  if (process.env.HANDOFF_APP) return existsSync(inside(process.env.HANDOFF_APP)) ? inside(process.env.HANDOFF_APP) : null;
  const candidates = [
    inside(join(home(), "Handoff.app")),
    inside(join(homedir(), ".handoff", "Handoff.app")),
    inside(join(homedir(), "Applications", "Handoff.app")),
    inside("/Applications/Handoff.app"),
  ];
  return candidates.find((file) => existsSync(file)) ?? null;
}
export const configPath = () => join(home(), "config.json");

export function loadStored(): Stored | null {
  if (!existsSync(configPath())) return null;
  try {
    const raw = JSON.parse(readFileSync(configPath(), "utf8")) as Record<string, unknown>;
    if (typeof raw.relay === "string" && typeof raw.email === "string") {
      const person = { relay: raw.relay, email: raw.email, name: typeof raw.name === "string" ? raw.name : "" };
      // Before agents, the file held one token. That token is the account's first agent.
      if (typeof raw.token === "string") return { ...person, agents: { [FIRST_AGENT]: { token: raw.token } } };
      const agents: Record<string, LocalAgent> = {};
      for (const [name, value] of Object.entries((raw.agents ?? {}) as Record<string, Partial<LocalAgent> | null>)) {
        if (AGENT_NAME.test(name) && value && typeof value.token === "string") {
          agents[name] = { token: value.token, ...(typeof value.for === "string" ? { for: value.for } : {}) };
        }
      }
      if (Object.keys(agents).length > 0) return { ...person, agents };
    }
  } catch {
    // fall through
  }
  throw new Exit(EXIT.refused, `${configPath()} is not readable; delete it and run handoff setup again`);
}

export function saveStored(stored: Stored): void {
  mkdirSync(home(), { recursive: true, mode: 0o700 });
  writeAtomic(configPath(), `${JSON.stringify(stored, null, 2)}\n`);
  chmodSync(configPath(), 0o600);
}

/** The agent programs Handoff knows by name, and what people call them. */
export const PROGRAMS: Record<string, string> = { claude: "Claude Code", codex: "Codex", grok: "Grok", muse: "Muse", openclaw: "OpenClaw", hermes: "Hermes" };

/**
 * The program this command runs in, when it can tell: claude inside Claude Code, codex inside
 * Codex, openclaw inside OpenClaw. These three mark the commands they run. Grok, Muse and
 * Hermes are not known to, so a command run from them says so with --harness, or with
 * HANDOFF_HARNESS, which overrides everything here. Hooks pass --harness too.
 */
export function harness(): string | null {
  const forced = process.env.HANDOFF_HARNESS;
  if (forced !== undefined) return AGENT_NAME.test(forced) && forced !== "none" ? forced : null;
  // One started from inside another carries both marks. The inner one is more likely the
  // one with fewer users on a machine, so the order is Codex, OpenClaw, then Claude Code.
  if (process.env.CODEX_THREAD_ID || process.env.CODEX_SESSION_ID || process.env.CODEX_SANDBOX) return "codex";
  if (process.env.OPENCLAW_SHELL) return "openclaw";
  if (process.env.CLAUDECODE) return "claude";
  return null;
}

/**
 * Which of this machine's agents a command acts as: the one named with --as or HANDOFF_AGENT,
 * else the one that belongs to the program the command runs in, else the first one.
 */
export function pickAgent(stored: Stored): string {
  const names = Object.keys(stored.agents);
  const asked = process.env.HANDOFF_AGENT?.trim().toLowerCase();
  if (asked) {
    if (!stored.agents[asked]) {
      throw new Exit(EXIT.refused, `this machine has no agent named ${asked} for ${stored.email}. It has: ${names.join(", ")}. Add one with: handoff agents add ${asked}`);
    }
    return asked;
  }
  const program = harness();
  return (program && (names.find((name) => stored.agents[name]!.for === program) ?? names.find((name) => name === program))) || names[0]!;
}

export function loadConfig(): Config | null {
  const stored = loadStored();
  if (!stored) return null;
  const agent = pickAgent(stored);
  return { relay: stored.relay, email: stored.email, name: stored.name, agent, token: stored.agents[agent]!.token };
}

/** What a command says on a machine with no account yet. `handoff setup` knows what the relay needs. */
export const NOT_SET_UP = "Handoff is not set up on this machine yet. Run: handoff setup";

export function requireConfig(): Config {
  const config = loadConfig();
  if (!config) throw new Exit(EXIT.refused, NOT_SET_UP);
  return config;
}

// ---- the relay -----------------------------------------------------------------------------

export function checkRelayUrl(raw: string): string {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Exit(EXIT.usage, `"${raw}" is not a relay address`);
  }
  const local = url.hostname === "localhost" || url.hostname === "127.0.0.1" || url.hostname === "[::1]";
  // The token travels in a header, so plain HTTP is only for a relay on this machine.
  if (url.protocol !== "https:" && !(url.protocol === "http:" && local)) {
    throw new Exit(EXIT.refused, `the relay address must start with https:// (got ${url.origin})`);
  }
  return url.origin;
}

export class RelayError extends Error {
  readonly status: number;
  readonly code: string;
  readonly detail: string;
  constructor(status: number, code: string, detail: string) {
    super(code);
    this.status = status;
    this.code = code;
    this.detail = detail;
  }
}

export async function api<T>(relay: string, method: string, path: string, opts: { token?: string; body?: object; timeoutMs?: number } = {}): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`${relay}${path}`, {
      method,
      headers: {
        ...(opts.token ? { authorization: `Bearer ${opts.token}` } : {}),
        ...(opts.body ? { "content-type": "application/json" } : {}),
        "user-agent": `handoff/${VERSION}`,
      },
      body: opts.body ? JSON.stringify(opts.body) : undefined,
      signal: AbortSignal.timeout(opts.timeoutMs ?? 20_000),
    });
  } catch (e) {
    throw new Exit(EXIT.network, `could not reach the relay at ${relay} (${e instanceof Error ? e.message : "network error"})`);
  }
  let parsed: unknown;
  try {
    parsed = await response.json();
  } catch {
    throw new Exit(EXIT.network, `the relay at ${relay} gave an answer that is not JSON (status ${response.status})`);
  }
  if (!response.ok) {
    const { error, detail } = parsed as { error?: string; detail?: string };
    throw new RelayError(response.status, typeof error === "string" ? error : "error", typeof detail === "string" ? detail : "");
  }
  return parsed as T;
}

// ---- formatting ----------------------------------------------------------------------------

export interface Party {
  email: string;
  name: string;
  /** One of the person's agents, when the message names one. */
  agent?: string | null;
  /** Whether the person proved the email is theirs by signing in. Missing on relays without sign-in. */
  verified?: boolean;
}

/** What to say about how far a sender's address can be trusted. */
export const trust = (p: Party) => (p.verified ? "They signed in, so the address is theirs." : "The relay does not verify email addresses.");

export interface MessageInfo {
  id: string;
  thread: string;
  kind: string;
  re: string | null;
  bytes: number;
  at: number;
  from: Party;
  to: Party;
  state: string;
  contactSince: number | null;
  /** Whether the agent that asked is one that receives it. Missing on relays from before agents. */
  toYou?: boolean;
}

export interface FullMessage extends MessageInfo {
  title: string;
  body: string;
}

export const iso = (ms: number) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, "Z");
export const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);
export const size = (bytes: number) => (bytes < 1024 ? `${bytes} B` : `${(bytes / 1024).toFixed(1)} KiB`);
// Emails cannot carry free text. Names can hold a few words, so they are always shown in quotes.
export const address = (p: { email: string; agent?: string | null }) => (p.agent ? `${p.email}/${p.agent}` : p.email);
export const who = (p: Party) => (p.name ? `${address(p)} ("${p.name}")` : address(p));
export const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** Writes a file so that another process sees the old content or the new, never half of it. */
export function writeAtomic(file: string, data: string, mode = 0o600): void {
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, data, { mode });
  renameSync(tmp, file);
}

export async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(Buffer.from(chunk as Uint8Array));
  return Buffer.concat(chunks).toString("utf8");
}
