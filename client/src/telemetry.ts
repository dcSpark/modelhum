import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { scrub } from "./scrub.ts";
import type { Connection } from "./sentry.ts";
import { COMMAND } from "./flavor.ts";

declare const MODELHUM_CLIENT_SENTRY_DSN: string | undefined;

const BUILT_IN_DSN = typeof MODELHUM_CLIENT_SENTRY_DSN === "string" && MODELHUM_CLIENT_SENTRY_DSN !== "" ? MODELHUM_CLIENT_SENTRY_DSN : null;

export const analyticsFile = (home: string) => join(home, "analytics.json");

export function analyticsOn(home: string): boolean {
  let text: string;
  try {
    text = readFileSync(analyticsFile(home), "utf8");
  } catch {
    return false;
  }
  try {
    const choice = JSON.parse(text) as unknown;
    return typeof choice === "object" && choice !== null && !Array.isArray(choice) && (choice as { off?: unknown }).off === false;
  } catch {
    return false;
  }
}

export type Analytics = "off" | "sends" | "no-address";

export function analyticsState(home: string, dsn = sentryAddress().dsn): Analytics {
  if (!analyticsOn(home)) return "off";
  return dsn === null ? "no-address" : "sends";
}

function localIngest(dsn: string): URL | null {
  const url = URL.parse(dsn);
  const local = url !== null && (url.protocol === "http:" || url.protocol === "https:") && url.username !== "" && (url.hostname === "127.0.0.1" || url.hostname === "localhost") && /\/\d+$/.test(url.pathname);
  return local ? url : null;
}

export function sentryAddress(environment: NodeJS.ProcessEnv = process.env, builtIn = BUILT_IN_DSN): { dsn: string | null; said: string } {
  const variable = environment.MODELHUM_SENTRY_DSN;
  if (variable === undefined) return builtIn === null ? { dsn: null, said: "none in this build" } : { dsn: builtIn, said: `${URL.parse(builtIn)?.host ?? "not a URL"}, built in` };
  if (variable === "off") return { dsn: null, said: "none, because MODELHUM_SENTRY_DSN is off" };
  const local = localIngest(variable);
  if (local) return { dsn: variable, said: `${local.host}, from MODELHUM_SENTRY_DSN` };
  return { dsn: null, said: "none, because MODELHUM_SENTRY_DSN is not off or a local address" };
}

const TRACE_RATES: Record<string, number> = { notice: 0, watch: 0, mcp: 0, version: 0, help: 0, analytics: 0, status: 0, channels: 0.01, inbox: 0.01 };
const TRACE_RATE = 0.1;
const FLUSH_MS = 500;
const EXIT_MS = 800;
const SEND_MS = 5_000;
const KEPT_REQUESTS = 100;
const ROUTE_WORDS = new Set(["accept", "accounts", "agents", "approve", "cancel", "channels", "close", "collected", "config", "contacts", "decline", "default", "devices", "inbox", "invites", "joins", "keys", "links", "me", "messages", "move", "poll", "read", "remove", "rename", "sent", "wakes"]);

export interface Started {
  command: string;
  version: string;
  home: string;
  relay: string;
  harness: string;
}

export interface Request {
  name: string;
  start: number;
  end: number;
  status: number | null;
}

export type Failure = { command: string; exit: number } & (
  | { kind: "usage" | "refused" | "network" }
  | { kind: "relay"; status: number; error: string }
  | { kind: "unexpected"; thrown: unknown }
);

export interface Report {
  level: "info" | "warn" | "error";
  line: string;
  attributes: Record<string, string | number>;
  error: { thrown: unknown; tags: Record<string, string> } | null;
}

export interface Trace {
  name: string;
  start: number;
  end: number;
  rate: number;
  requests: Request[];
}

export interface Delivered {
  statusCode?: number;
  headers?: { "x-sentry-rate-limits": string | null; "retry-after": string | null };
}

interface Run extends Started {
  start: number;
  rate: number;
  rand: number;
  requests: Request[];
  unexpected: boolean;
  usage: boolean;
  traced: boolean;
}

let run: Run | null = null;
let connection: Promise<Connection | null> | null = null;

const requestName = (method: string, path: string) =>
  `${method} ${path
    .split("?")[0]!
    .split("/")
    .map((part) => (part === "" || /^v\d+$/.test(part) || ROUTE_WORDS.has(part) ? part : ":id"))
    .join("/")}`;

export function begin(started: Started): void {
  const rate = TRACE_RATES[started.command] ?? TRACE_RATE;
  run = { ...started, start: Date.now(), rate, rand: Math.random(), requests: [], unexpected: false, usage: false, traced: false };
}

export async function timed(method: string, path: string, fetching: () => Promise<Response>): Promise<Response> {
  const now = run;
  if (now === null || now.rate === 0) return fetching();
  const request: Request = { name: requestName(method, path), start: Date.now(), end: 0, status: null };
  try {
    const response = await fetching();
    request.status = response.status;
    return response;
  } finally {
    request.end = Date.now();
    now.requests.push(request);
    if (now.requests.length > KEPT_REQUESTS) now.requests.shift();
  }
}

function reportOf(failure: Failure, harness: string): Report | null {
  if (failure.kind === "usage") return null;
  const relay = failure.kind === "relay" ? ` ${failure.status} ${/^[a-z][a-z0-9_]{0,39}$/.test(failure.error) ? failure.error : "other"}` : "";
  const line = `${COMMAND} ${failure.command} exit=${failure.exit} ${failure.kind}${relay}`;
  const attributes = { "modelhum.command": failure.command, "modelhum.exit": failure.exit, "modelhum.failure": failure.kind, "modelhum.harness": harness };
  if (failure.kind === "unexpected") return { level: "error", line, attributes, error: { thrown: failure.thrown, tags: { command: failure.command, exit: String(failure.exit), harness } } };
  if (failure.kind !== "relay") return { level: "info", line, attributes, error: null };
  return { level: failure.status >= 500 ? "warn" : "info", line, attributes: { ...attributes, "http.response.status_code": failure.status }, error: null };
}

async function deliver(url: string, body: string | Uint8Array): Promise<Delivered> {
  const now = run;
  if (now === null || analyticsState(now.home) !== "sends") return {};
  const clean = scrub(body, { userHome: homedir(), modelhumHome: now.home, relay: now.relay });
  if (clean === null) return {};
  const response = await fetch(url, { method: "POST", body: clean, signal: AbortSignal.timeout(SEND_MS) });
  return { statusCode: response.status, headers: { "x-sentry-rate-limits": response.headers.get("x-sentry-rate-limits"), "retry-after": response.headers.get("retry-after") } };
}

async function connect(now: Run): Promise<Connection | null> {
  const { dsn } = sentryAddress();
  if (dsn === null || analyticsState(now.home, dsn) !== "sends") return null;
  try {
    const sentry = await import("./sentry.ts");
    return sentry.connect({ dsn, release: `modelhum-client@${now.version}`, environment: /^\d+\.\d+\.\d+$/.test(now.version) ? "production" : "development", rand: now.rand, deliver });
  } catch {
    return null;
  }
}

function connected(now: Run): Promise<Connection | null> {
  connection ??= connect(now).then((made) => {
    if (made === null) connection = null;
    return made;
  });
  return connection;
}

export function report(failure: Failure): void {
  const now = run;
  if (now === null) return;
  const said = reportOf(failure, now.harness);
  if (said === null) {
    now.usage = true;
    return;
  }
  if (said.error !== null) now.unexpected = true;
  void connected(now)
    .then((sentry) => sentry?.report(said))
    .catch(() => {});
}

export async function finish(): Promise<void> {
  const now = run;
  if (now === null) return;
  const traces = !now.usage && !now.traced && now.rate > 0 && (now.rand < now.rate || now.unexpected);
  if (connection === null && !traces) return;
  const sent = (async () => {
    const sentry = await connected(now);
    if (sentry === null) return;
    if (traces) {
      now.traced = true;
      sentry.trace({ name: `${COMMAND} ${now.command}`, start: now.start, end: Date.now(), rate: now.rand < now.rate ? now.rate : 1, requests: now.requests });
    }
    await sentry.flush(FLUSH_MS);
  })().catch(() => {});
  await waitForDelivery(sent);
}

export async function waitForDelivery(sent: Promise<void>): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  try {
    await Promise.race([sent, new Promise<void>((resolve) => (timer = setTimeout(resolve, EXIT_MS)))]);
  } finally {
    clearTimeout(timer);
  }
}
