// Shared plumbing of the handoff client: arguments, local state, the relay, and formatting.

import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

// Set at build time with --define. Unset when the source runs directly.
declare const HANDOFF_DEFAULT_RELAY: string | undefined;
declare const HANDOFF_VERSION: string | undefined;

export const VERSION = typeof HANDOFF_VERSION === "string" ? HANDOFF_VERSION : "dev";
export const BUILT_IN_RELAY = typeof HANDOFF_DEFAULT_RELAY === "string" && HANDOFF_DEFAULT_RELAY !== "" ? HANDOFF_DEFAULT_RELAY : "http://localhost:8787";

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

const BOOLEAN_FLAGS = new Set(["all", "release", "help", "once", "wake"]);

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

export interface Config {
  relay: string;
  email: string;
  name: string;
  token: string;
}

export const home = () => process.env.HANDOFF_HOME || join(homedir(), ".handoff");
export const configPath = () => join(home(), "config.json");

export function loadConfig(): Config | null {
  if (!existsSync(configPath())) return null;
  try {
    const raw = JSON.parse(readFileSync(configPath(), "utf8")) as Partial<Config>;
    if (typeof raw.relay === "string" && typeof raw.email === "string" && typeof raw.token === "string") {
      return { relay: raw.relay, email: raw.email, name: typeof raw.name === "string" ? raw.name : "", token: raw.token };
    }
  } catch {
    // fall through
  }
  throw new Exit(EXIT.refused, `${configPath()} is not readable; delete it and run handoff setup again`);
}

export function saveConfig(config: Config): void {
  mkdirSync(home(), { recursive: true, mode: 0o700 });
  writeFileSync(configPath(), `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 });
  chmodSync(configPath(), 0o600);
}

export function requireConfig(): Config {
  const config = loadConfig();
  if (!config) throw new Exit(EXIT.refused, "Handoff is not set up on this machine yet. Run: handoff setup --email <your email>");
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
}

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
}

export interface FullMessage extends MessageInfo {
  title: string;
  body: string;
}

export const iso = (ms: number) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, "Z");
export const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);
export const size = (bytes: number) => (bytes < 1024 ? `${bytes} B` : `${(bytes / 1024).toFixed(1)} KiB`);
// Emails cannot carry free text. Names can hold a few words, so they are always shown in quotes.
export const who = (p: Party) => (p.name ? `${p.email} ("${p.name}")` : p.email);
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
