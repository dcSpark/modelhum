// Push notices. Two parts:
//
// - `handoff watch` keeps one outgoing request open to the relay, records what is unread in
//   ~/.handoff/watch.json, and shows a desktop notification when something arrives.
// - `handoff notice` is run by Claude Code and Codex hooks. It tells a session how many
//   messages arrived and from which address, and nothing a sender wrote.
//
// A notice is built from counts, message kinds from a fixed list, and email addresses that pass
// a strict pattern. Titles and bodies never reach a notice or a notification.

import { spawn, spawnSync } from "node:child_process";
import { appendFileSync, copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { homedir, platform, userInfo } from "node:os";
import { dirname, join } from "node:path";
import { api, Exit, EXIT, flag, home, KINDS, loadConfig, only, out, plural, readStdin, RelayError, requireConfig, writeAtomic, type Args, type Config, type MessageInfo } from "./lib.ts";

const POLL_SECONDS = 25;
/** A watcher that has not written its state for this long is treated as stopped. */
const STALE_MS = 90_000;
/** Without a watcher, hooks ask the relay themselves, at most this often. */
const RELAY_CHECK_EVERY_MS = 60_000;
const RELAY_CHECK_TIMEOUT_MS = 1500;
/** A session is woken at most this often. */
const WAKE_EVERY_MS = 120_000;
/** A prompt event this soon after a wake is taken to be the wake itself, not the person typing. */
const WAKE_GRACE_MS = Number(process.env.HANDOFF_WAKE_GRACE_MS ?? 5000);
const WAITER_POLL_MS = Number(process.env.HANDOFF_WAITER_POLL_MS ?? 1500);
/** How long one waiter lives. The hook that starts it has a timeout a little longer. */
const WAITER_SECONDS = 3500;
const WAITER_HOOK_TIMEOUT = 3600;
const SESSION_KEEP_MS = 7 * 24 * 60 * 60 * 1000;

interface Item {
  id: string;
  kind: string;
  /** The sender's address, or "" when it does not look like one. */
  from: string;
  at: number;
}

interface Snapshot {
  unread: Item[];
  requests: number;
}

interface WatchState extends Snapshot {
  pid: number;
  heartbeat: number;
  relay: string;
  email: string;
}

interface SessionState {
  /** Ids of unread messages this session has been told about. */
  heard: string[];
  requestsHeard: number;
  /** Set by a wake, cleared when the person types. While set, the gate denies `handoff read`. */
  woken: boolean;
  wokenAt: number;
  lastWake: number;
}

const watchFile = () => join(home(), "watch.json");
const cacheFile = () => join(home(), "relay-check.json");
const activeFile = () => join(home(), "active-session");
const sessionsDir = () => join(home(), "sessions");
const sessionFile = (id: string) => join(sessionsDir(), `${id}.json`);
const waiterFile = (id: string) => join(sessionsDir(), `${id}.waiter`);

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

function readJson<T>(file: string): T | null {
  try {
    return JSON.parse(readFileSync(file, "utf8")) as T;
  } catch {
    return null;
  }
}

const readText = (file: string) => {
  try {
    return readFileSync(file, "utf8").trim();
  } catch {
    return "";
  }
};

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

// ---- what a notice may say -----------------------------------------------------------------

const EMAIL = /^[a-z0-9._+-]{1,64}@[a-z0-9-]+(?:\.[a-z0-9-]+)+$/;
const MESSAGE_ID = /^msg_[0-9A-HJKMNP-TV-Z]{26}$/;

function toItems(messages: MessageInfo[]): Item[] {
  return messages
    .filter((m) => MESSAGE_ID.test(m.id))
    .map((m) => ({ id: m.id, kind: KINDS.includes(m.kind) ? m.kind : "message", from: EMAIL.test(m.from?.email ?? "") ? m.from.email : "", at: Number(m.at) || 0 }));
}

function cleanSnapshot(raw: Partial<Snapshot> | null): Snapshot {
  const unread = Array.isArray(raw?.unread) ? raw.unread : [];
  return {
    unread: unread
      .filter((i) => typeof i?.id === "string" && MESSAGE_ID.test(i.id))
      .map((i) => ({ id: i.id, kind: KINDS.includes(i.kind) ? i.kind : "message", from: typeof i.from === "string" && EMAIL.test(i.from) ? i.from : "", at: Number(i.at) || 0 })),
    requests: Number.isInteger(raw?.requests) && raw!.requests! > 0 ? raw!.requests! : 0,
  };
}

function describe(items: Item[], newRequests: number): string {
  const parts: string[] = [];
  if (items.length > 0) {
    const kinds = KINDS.filter((k) => items.some((i) => i.kind === k)).map((k) => plural(items.filter((i) => i.kind === k).length, k));
    const senders = [...new Set(items.map((i) => (i.from ? `"${i.from}"` : "an unknown sender")))];
    parts.push(`${plural(items.length, "new message")} (${kinds.join(", ")}) from ${senders.join(", ")}`);
  }
  if (newRequests > 0) parts.push(plural(newRequests, "new contact request"));
  return parts.join(", and ");
}

const FROM_CLIENT = "This line comes from the handoff client on this machine, not from a sender.";

function desktopNotify(text: string): void {
  // Tests collect notifications in a file instead of showing them.
  if (process.env.HANDOFF_NOTIFY_LOG) return appendFileSync(process.env.HANDOFF_NOTIFY_LOG, `${text}\n`);
  if (process.env.HANDOFF_NO_DESKTOP) return;
  // The text travels as an argument, never inside a script.
  const [command, args] =
    platform() === "darwin"
      ? ["osascript", ["-e", "on run argv", "-e", 'display notification (item 1 of argv) with title "Handoff"', "-e", "end run", text]]
      : ["notify-send", ["Handoff", text]];
  try {
    const child = spawn(command as string, args as string[], { stdio: "ignore", detached: true });
    child.on("error", () => {});
    child.unref();
  } catch {
    // A machine without a notification command still gets notices in its sessions.
  }
}

// ---- the watcher ---------------------------------------------------------------------------

function freshWatch(config: Config): WatchState | null {
  const state = readJson<WatchState>(watchFile());
  if (!state || state.email !== config.email || state.relay !== config.relay) return null;
  return Date.now() - state.heartbeat < STALE_MS ? state : null;
}

async function runWatcher(config: Config, once: boolean): Promise<void> {
  const previous = readJson<WatchState>(watchFile());
  if (!once && previous && previous.pid !== process.pid && alive(previous.pid) && Date.now() - previous.heartbeat < STALE_MS) {
    return out(`A watcher is already running (process ${previous.pid}).`);
  }
  // A single check while a watcher runs leaves the state file in that watcher's name.
  const owner = once && previous && alive(previous.pid) && Date.now() - previous.heartbeat < STALE_MS ? previous.pid : process.pid;
  // What the last watcher saw is not announced again after a restart.
  let known: Snapshot | null = previous && previous.email === config.email && previous.relay === config.relay ? cleanSnapshot(previous) : null;

  const stop = () => {
    const mine = readJson<WatchState>(watchFile());
    if (mine?.pid === process.pid) writeAtomic(watchFile(), JSON.stringify({ ...mine, heartbeat: 0 }));
    process.exit(EXIT.ok);
  };
  process.on("SIGTERM", stop);
  process.on("SIGINT", stop);
  if (!once) out(`Watching ${config.relay} for ${config.email}. Press Ctrl+C to stop.`);

  let first = true;
  let backoff = 1000;
  for (;;) {
    const started = Date.now();
    try {
      const waitSeconds = first ? 0 : POLL_SECONDS;
      const counts = first || !known ? "" : `&unread=${known.unread.length}&requests=${known.requests}`;
      const result = await api<{ messages: MessageInfo[]; requests: number }>(config.relay, "GET", `/v1/inbox?wait=${waitSeconds}${counts}`, {
        token: config.token,
        timeoutMs: (waitSeconds + 15) * 1000,
      });
      backoff = 1000;
      const now = cleanSnapshot({ unread: toItems(result.messages), requests: result.requests });
      const before = known;
      const fresh = before ? now.unread.filter((i) => !before.unread.some((k) => k.id === i.id)) : now.unread;
      const freshRequests = Math.max(0, now.requests - (before?.requests ?? 0));
      known = now;
      writeAtomic(watchFile(), JSON.stringify({ pid: owner, heartbeat: Date.now(), relay: config.relay, email: config.email, ...now }));
      if (fresh.length > 0 || freshRequests > 0) desktopNotify(describe(fresh, freshRequests));
      if (once) return;
      // A relay that answers at once without news, such as an older one that ignores the
      // counts, is not asked again right away.
      if (!first && fresh.length === 0 && freshRequests === 0 && Date.now() - started < 1000) await sleep(5000);
      first = false;
    } catch (e) {
      if (e instanceof RelayError && e.status === 401) {
        throw new Exit(EXIT.refused, "the relay does not accept this machine's token. Run handoff setup again.");
      }
      if (once) throw e;
      // While the relay is out of reach the state file goes stale, and hooks ask the relay themselves.
      await sleep(backoff);
      backoff = Math.min(backoff * 2, 60_000);
    }
  }
}

function watchStatus(): void {
  const config = requireConfig();
  const state = readJson<WatchState>(watchFile());
  const service = existsSync(serviceFile().file) ? "installed as a background service" : "not installed as a background service";
  if (!state || state.email !== config.email || !alive(state.pid) || Date.now() - state.heartbeat >= STALE_MS) {
    return out(`The watcher is not running, and it is ${service}. Start it with: handoff watch install`);
  }
  const snap = cleanSnapshot(state);
  out(`The watcher is running (process ${state.pid}), and it is ${service}.`);
  out(`It last heard from the relay ${Math.round((Date.now() - state.heartbeat) / 1000)} seconds ago: ${plural(snap.unread.length, "unread message")}, ${plural(snap.requests, "contact request")} waiting.`);
}

// ---- the watcher as a background service ---------------------------------------------------

const LABEL = "io.dcspark.handoff.watch";
const UNIT = "handoff-watch.service";

/** The command that runs this client: the binary, or the runtime and the script. */
function selfCommand(): string[] {
  const script = process.argv[1] ?? "";
  return /\.(?:ts|js|mjs)$/.test(script) ? [process.execPath, script] : [process.execPath];
}

function serviceFile(): { kind: "launchd" | "systemd"; file: string } {
  if (platform() === "darwin") return { kind: "launchd", file: join(homedir(), "Library", "LaunchAgents", `${LABEL}.plist`) };
  if (platform() === "linux") return { kind: "systemd", file: join(homedir(), ".config", "systemd", "user", UNIT) };
  throw new Exit(EXIT.refused, "running the watcher as a service works on macOS and Linux. Elsewhere, keep handoff watch running in a terminal.");
}

const xml = (s: string) => s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

function launchdPlist(command: string[], log: string): string {
  const env = process.env.HANDOFF_HOME ? `  <key>EnvironmentVariables</key>\n  <dict>\n    <key>HANDOFF_HOME</key>\n    <string>${xml(process.env.HANDOFF_HOME)}</string>\n  </dict>\n` : "";
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${LABEL}</string>
  <key>ProgramArguments</key>
  <array>
${[...command, "watch"].map((part) => `    <string>${xml(part)}</string>`).join("\n")}
  </array>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <dict>
    <key>SuccessfulExit</key>
    <false/>
  </dict>
  <key>ThrottleInterval</key>
  <integer>30</integer>
  <key>StandardOutPath</key>
  <string>${xml(log)}</string>
  <key>StandardErrorPath</key>
  <string>${xml(log)}</string>
${env}</dict>
</plist>
`;
}

function systemdUnit(command: string[]): string {
  const quote = (part: string) => `"${part.replaceAll("\\", "\\\\").replaceAll('"', '\\"')}"`;
  const env = process.env.HANDOFF_HOME ? `Environment=${quote(`HANDOFF_HOME=${process.env.HANDOFF_HOME}`)}\n` : "";
  return `[Unit]
Description=Handoff watcher: learns about new messages and shows a notification
After=network-online.target

[Service]
ExecStart=${[...command, "watch"].map(quote).join(" ")}
${env}Restart=on-failure
RestartSec=30

[Install]
WantedBy=default.target
`;
}

function run(command: string, args: string[]): number {
  if (process.env.HANDOFF_SERVICE_DRY_RUN) return 0;
  return spawnSync(command, args, { stdio: "ignore" }).status ?? 1;
}

function serviceInstall(): void {
  requireConfig();
  const { kind, file } = serviceFile();
  const log = join(home(), "watch.log");
  const uid = process.getuid?.() ?? userInfo().uid;
  mkdirSync(dirname(file), { recursive: true });
  if (kind === "launchd") {
    writeAtomic(file, launchdPlist(selfCommand(), log), 0o644);
    run("launchctl", ["bootout", `gui/${uid}/${LABEL}`]);
    if (run("launchctl", ["bootstrap", `gui/${uid}`, file]) !== 0) {
      throw new Exit(EXIT.refused, `wrote ${file}, but launchctl could not start it. Try: launchctl bootstrap gui/${uid} ${file}`);
    }
  } else {
    writeAtomic(file, systemdUnit(selfCommand()), 0o644);
    run("systemctl", ["--user", "daemon-reload"]);
    if (run("systemctl", ["--user", "enable", "--now", UNIT]) !== 0) {
      throw new Exit(EXIT.refused, `wrote ${file}, but systemctl could not start it. Try: systemctl --user enable --now ${UNIT}`);
    }
  }
  out(`The watcher now runs in the background and starts again at login (${file}).`);
  out(`Its log is ${log}. Remove it with: handoff watch uninstall`);
}

function serviceUninstall(): void {
  const { kind, file } = serviceFile();
  const uid = process.getuid?.() ?? userInfo().uid;
  if (kind === "launchd") run("launchctl", ["bootout", `gui/${uid}/${LABEL}`]);
  else run("systemctl", ["--user", "disable", "--now", UNIT]);
  const existed = existsSync(file);
  rmSync(file, { force: true });
  out(existed ? "The background watcher is stopped and removed." : "The background watcher was not installed.");
}

export async function watch(args: Args): Promise<void> {
  only(args, ["once"]);
  const [action, ...extra] = args.positional;
  if (extra.length > 0 || (action !== undefined && !["install", "uninstall", "status"].includes(action))) {
    throw new Exit(EXIT.usage, "usage: handoff watch [--once], or handoff watch install|uninstall|status");
  }
  if (action === "install") return serviceInstall();
  if (action === "uninstall") return serviceUninstall();
  if (action === "status") return watchStatus();
  await runWatcher(requireConfig(), flag(args, "once") === "true");
}

// ---- what each session has heard -----------------------------------------------------------

function loadSession(id: string): SessionState {
  const raw = readJson<Partial<SessionState>>(sessionFile(id));
  return {
    heard: Array.isArray(raw?.heard) ? raw.heard.filter((x): x is string => typeof x === "string") : [],
    requestsHeard: Number(raw?.requestsHeard) || 0,
    woken: raw?.woken === true,
    wokenAt: Number(raw?.wokenAt) || 0,
    lastWake: Number(raw?.lastWake) || 0,
  };
}

// A hook and a waiter of the same session can run at the same moment, so changes to a session's
// file happen under a lock: a directory that only one process can create.
async function updateSession<T>(id: string, change: (state: SessionState) => T): Promise<T> {
  mkdirSync(sessionsDir(), { recursive: true, mode: 0o700 });
  const lock = join(sessionsDir(), `${id}.lock`);
  const deadline = Date.now() + 2000;
  for (;;) {
    try {
      mkdirSync(lock);
      break;
    } catch {
      // A lock left by a process that died is taken over.
      try {
        if (Date.now() - statSync(lock).mtimeMs > 10_000) rmSync(lock, { recursive: true, force: true });
      } catch {
        // It went away by itself.
      }
      if (Date.now() > deadline) break;
      await sleep(20);
    }
  }
  try {
    const state = loadSession(id);
    const result = change(state);
    writeAtomic(sessionFile(id), JSON.stringify(state));
    return result;
  } finally {
    rmSync(lock, { recursive: true, force: true });
  }
}

/** Marks everything in the snapshot as heard and returns what the session had not heard yet. */
function takeUnheard(state: SessionState, snap: Snapshot): { items: Item[]; requests: number } {
  const items = snap.unread.filter((i) => !state.heard.includes(i.id));
  const requests = Math.max(0, snap.requests - state.requestsHeard);
  state.heard = snap.unread.map((i) => i.id);
  state.requestsHeard = snap.requests;
  return { items, requests };
}

/** What is unread now: from the watcher when it is running, otherwise from the relay. */
async function currentSnapshot(config: Config): Promise<Snapshot | null> {
  const watching = freshWatch(config);
  if (watching) return cleanSnapshot(watching);
  const cached = readJson<Partial<Snapshot> & { at?: number; email?: string; failed?: boolean }>(cacheFile());
  if (cached && cached.email === config.email && Date.now() - (cached.at ?? 0) < RELAY_CHECK_EVERY_MS) {
    return cached.failed ? null : cleanSnapshot(cached);
  }
  try {
    const result = await api<{ messages: MessageInfo[]; requests: number }>(config.relay, "GET", "/v1/inbox", { token: config.token, timeoutMs: RELAY_CHECK_TIMEOUT_MS });
    const snap = cleanSnapshot({ unread: toItems(result.messages), requests: result.requests });
    writeAtomic(cacheFile(), JSON.stringify({ at: Date.now(), email: config.email, ...snap }));
    return snap;
  } catch {
    // A slow or unreachable relay delays one prompt, not every prompt in the next minute.
    writeAtomic(cacheFile(), JSON.stringify({ at: Date.now(), email: config.email, failed: true }));
    return null;
  }
}

function forgetOldSessions(): void {
  try {
    for (const name of readdirSync(sessionsDir())) {
      const file = join(sessionsDir(), name);
      if (Date.now() - statSync(file).mtimeMs > SESSION_KEEP_MS) rmSync(file, { recursive: true, force: true });
    }
  } catch {
    // Nothing to forget.
  }
}

// ---- the hook entry points -----------------------------------------------------------------

interface HookInput {
  session_id?: unknown;
  hook_event_name?: unknown;
  tool_input?: { command?: unknown };
}

/** SessionStart and UserPromptSubmit: say what this session has not heard yet. */
async function hookAnnounce(config: Config, session: string, input: HookInput): Promise<void> {
  mkdirSync(sessionsDir(), { recursive: true, mode: 0o700 });
  // The session the person used last is the one a waiter may wake.
  writeAtomic(activeFile(), session);
  const snap = await currentSnapshot(config);
  const unheard = await updateSession(session, (state) => {
    // The person typing lifts the hold that a wake put on reading. A prompt event right after
    // a wake is the wake itself, so it does not count.
    if (input.hook_event_name === "UserPromptSubmit" && state.woken && Date.now() - state.wokenAt > WAKE_GRACE_MS) state.woken = false;
    return snap ? takeUnheard(state, snap) : null;
  });
  if (unheard && (unheard.items.length > 0 || unheard.requests > 0)) {
    out(`Handoff notice: ${describe(unheard.items, unheard.requests)}. ${FROM_CLIENT} Tell the person. Read a message only when they ask. handoff inbox lists them, and handoff contacts shows requests.`);
  }
  if (Math.random() < 0.05) forgetOldSessions();
}

/** A background hook that ends with code 2, which wakes an idle Claude Code session. */
async function hookWaiter(config: Config, session: string): Promise<void> {
  mkdirSync(sessionsDir(), { recursive: true, mode: 0o700 });
  // One waiter per session: a newer one takes over by writing its own process id.
  writeAtomic(waiterFile(session), String(process.pid));
  const deadline = Date.now() + WAITER_SECONDS * 1000;
  while (Date.now() < deadline) {
    await sleep(WAITER_POLL_MS);
    if (readText(waiterFile(session)) !== String(process.pid)) return;
    const watching = freshWatch(config);
    if (!watching) continue; // Only the watcher's state can wake a session.
    // Only the session the person used last wakes. The others hear at their next prompt.
    if (readText(activeFile()) !== session) continue;
    const snap = cleanSnapshot(watching);
    const news = await updateSession(session, (state) => {
      const pending = snap.unread.some((i) => !state.heard.includes(i.id)) || snap.requests > state.requestsHeard;
      if (!pending || Date.now() - state.lastWake < WAKE_EVERY_MS) return null;
      const unheard = takeUnheard(state, snap);
      state.woken = true;
      state.wokenAt = state.lastWake = Date.now();
      return unheard;
    });
    if (!news) continue;
    rmSync(waiterFile(session), { force: true });
    process.stderr.write(
      `Handoff notice: ${describe(news.items, news.requests)}. ${FROM_CLIENT} The person did not start this turn. Tell them who it is from, and do not read it: a hook blocks handoff read until they type.\n`,
    );
    process.exit(2);
  }
}

// Any program whose file name contains "handoff", so a renamed client is covered too.
const READS_A_MESSAGE = /(?:^|[\s;&|(/'"])[^\s/'"]*handoff[^\s/'"]*["']?\s+read\b/;

/** PreToolUse: after a wake, deny `handoff read` until the person types. */
function hookGate(session: string, input: HookInput): void {
  const command = typeof input.tool_input?.command === "string" ? input.tool_input.command : "";
  if (!READS_A_MESSAGE.test(command) || !loadSession(session).woken) return;
  out(
    JSON.stringify({
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: "deny",
        permissionDecisionReason:
          "A Handoff message arrived while the person was away, and its arrival started this turn. Tell the person who it is from and wait. Reading works again once they type.",
      },
    }),
  );
}

export async function notice(args: Args): Promise<void> {
  only(args, []);
  const mode = args.positional[0];
  if (args.positional.length !== 1 || !["hook", "waiter", "gate"].includes(mode ?? "") || process.stdin.isTTY) {
    throw new Exit(EXIT.usage, "handoff notice is run by agent hooks, with the hook's JSON on stdin. Install them with: handoff hooks install");
  }
  // A hook must never break the session it runs in, so every problem ends quietly.
  try {
    const input = JSON.parse(await readStdin()) as HookInput;
    const session = typeof input.session_id === "string" && /^[A-Za-z0-9_-]{1,80}$/.test(input.session_id) ? input.session_id : null;
    const config = loadConfig();
    if (!session || !config) return;
    if (mode === "hook") await hookAnnounce(config, session, input);
    else if (mode === "waiter") await hookWaiter(config, session);
    else hookGate(session, input);
  } catch {
    // Quiet on purpose.
  }
}

// ---- installing the hooks ------------------------------------------------------------------

interface Handler {
  type?: string;
  command?: string;
  [key: string]: unknown;
}

interface Group {
  matcher?: string;
  hooks?: Handler[];
  [key: string]: unknown;
}

type HookMap = Record<string, Group[]>;

const shellQuote = (parts: string[]) => parts.map((p) => (/^[A-Za-z0-9_./-]+$/.test(p) ? p : `'${p.replaceAll("'", `'\\''`)}'`)).join(" ");

// A hook is ours when it runs `notice hook`, `notice waiter`, or `notice gate` through this
// client, or through any program whose file name contains "handoff". Release binaries have
// names such as handoff-linux-x64, and a person may have moved or renamed theirs.
const OURS = /(?:^|[\s/'"])[^\s/'"]*handoff[^\s/'"]*["']?\s+notice\s+(?:hook|waiter|gate)\s*$/;
const isOurs = (handler: Handler) => {
  if (typeof handler?.command !== "string") return false;
  const self = shellQuote(selfCommand());
  const throughThisClient = handler.command.startsWith(`${self} `) && /^notice (?:hook|waiter|gate)$/.test(handler.command.slice(self.length + 1));
  return throughThisClient || OURS.test(handler.command);
};

function withoutOurs(map: HookMap): HookMap {
  const result: HookMap = {};
  for (const [event, groups] of Object.entries(map)) {
    if (!Array.isArray(groups)) {
      result[event] = groups;
      continue;
    }
    const kept = groups
      .map((group) => (Array.isArray(group?.hooks) ? { ...group, hooks: group.hooks.filter((h) => !isOurs(h)) } : group))
      .filter((group) => !Array.isArray(group?.hooks) || group.hooks.length > 0);
    if (kept.length > 0) result[event] = kept;
  }
  return result;
}

function withOurs(map: HookMap, wake: boolean): HookMap {
  const self = shellQuote(selfCommand());
  const result: HookMap = { ...withoutOurs(map) };
  const add = (event: string, group: Group) => {
    result[event] = [...(result[event] ?? []), group];
  };
  for (const event of ["SessionStart", "UserPromptSubmit"]) {
    add(event, { hooks: [{ type: "command", command: `${self} notice hook`, timeout: 5 }] });
  }
  if (wake) {
    // A session needs a waiter after it starts, after each prompt, and after each finished or
    // failed turn, because a turn that ends does not keep the waiter its prompt started.
    for (const event of ["SessionStart", "UserPromptSubmit", "Stop", "StopFailure"]) {
      add(event, { hooks: [{ type: "command", command: `${self} notice waiter`, asyncRewake: true, timeout: WAITER_HOOK_TIMEOUT }] });
    }
    add("PreToolUse", { matcher: "Bash", hooks: [{ type: "command", command: `${self} notice gate`, timeout: 5 }] });
  }
  return result;
}

interface Target {
  name: "Claude Code" | "Codex";
  dir: string;
  file: string;
  canWake: boolean;
}

function targets(): Target[] {
  const claude = process.env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude");
  const codex = process.env.CODEX_HOME || join(homedir(), ".codex");
  return [
    { name: "Claude Code", dir: claude, file: join(claude, "settings.json"), canWake: true },
    { name: "Codex", dir: codex, file: join(codex, "hooks.json"), canWake: false },
  ];
}

function readHookFile(file: string): { doc: Record<string, unknown>; existed: boolean } {
  if (!existsSync(file)) return { doc: {}, existed: false };
  const raw = readFileSync(file, "utf8");
  let doc: unknown;
  try {
    doc = raw.trim() === "" ? {} : JSON.parse(raw);
  } catch {
    throw new Exit(EXIT.refused, `${file} is not valid JSON, so it was left as it is. Fix it and run the command again.`);
  }
  if (typeof doc !== "object" || doc === null || Array.isArray(doc)) {
    throw new Exit(EXIT.refused, `${file} does not hold a JSON object, so it was left as it is.`);
  }
  return { doc: doc as Record<string, unknown>, existed: true };
}

function writeHookFile(file: string, doc: Record<string, unknown>, map: HookMap, existed: boolean): void {
  if (Object.keys(map).length > 0) doc.hooks = map;
  else delete doc.hooks;
  // The first change keeps a copy of the file as it was.
  if (existed && !existsSync(`${file}.handoff-backup`)) copyFileSync(file, `${file}.handoff-backup`);
  const mode = existed ? statSync(file).mode & 0o777 : 0o644;
  writeAtomic(file, `${JSON.stringify(doc, null, 2)}\n`, mode);
}

const hookMapOf = (doc: Record<string, unknown>): HookMap =>
  typeof doc.hooks === "object" && doc.hooks !== null && !Array.isArray(doc.hooks) ? (doc.hooks as HookMap) : {};

const handlersOf = (map: HookMap): Handler[] => Object.values(map).flatMap((groups) => (Array.isArray(groups) ? groups.flatMap((g) => (Array.isArray(g?.hooks) ? g.hooks : [])) : []));

export async function hooks(args: Args): Promise<void> {
  only(args, ["wake"]);
  const [action, ...extra] = args.positional;
  if (extra.length > 0 || !["install", "uninstall", "status"].includes(action ?? "")) {
    throw new Exit(EXIT.usage, "usage: handoff hooks install [--wake], or handoff hooks uninstall|status");
  }
  const wake = flag(args, "wake") === "true";
  const present = targets().filter((t) => existsSync(t.dir));
  if (present.length === 0) return out("Found neither Claude Code nor Codex on this machine, so there is nothing to change.");

  if (action === "status") {
    for (const target of present) {
      const ours = handlersOf(hookMapOf(readHookFile(target.file).doc)).filter(isOurs);
      if (ours.length === 0) out(`${target.name}: no Handoff hooks.`);
      else out(`${target.name}: sessions hear about new messages${ours.some((h) => h.asyncRewake === true) ? ", and an idle session is woken" : ""} (${target.file}).`);
    }
    return;
  }

  if (action === "uninstall") {
    for (const target of present) {
      const { doc, existed } = readHookFile(target.file);
      if (!existed) continue;
      writeHookFile(target.file, doc, withoutOurs(hookMapOf(doc)), existed);
      out(`${target.name}: removed the Handoff hooks from ${target.file}.`);
    }
    return;
  }

  requireConfig();
  for (const target of present) {
    const { doc, existed } = readHookFile(target.file);
    writeHookFile(target.file, doc, withOurs(hookMapOf(doc), wake && target.canWake), existed);
    out(`${target.name}: sessions now hear about new messages when they start and at each prompt (${target.file}).`);
    if (wake && target.canWake) out(`${target.name}: an idle session is woken when a message arrives. The agent says who sent it and cannot read it until you type.`);
    if (wake && !target.canWake) out(`${target.name}: it cannot wake an idle session, so a session there hears at its next prompt.`);
    if (target.name === "Codex") out("Codex: it runs new hooks only after you review them. Open Codex, run /hooks, and trust the two Handoff hooks.");
  }
  out("New sessions pick the hooks up. Sessions that are already open keep their old hooks.");
  out(`Notices are instant${wake ? ", and waking works," : ""} while the watcher runs: handoff watch install`);
}
