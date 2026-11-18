// Push notices. Two parts:
//
// - `handoff watch` keeps one outgoing request open to the relay for each of this machine's
//   agents, records what is unread in ~/.handoff/watch.json, and shows a desktop notification
//   when something arrives.
// - `handoff notice` is run by Claude Code and Codex hooks. It tells a session how many
//   messages arrived for its agent and from which address, and nothing a sender wrote.
//
// A notice is built from counts, message kinds from a fixed list, and addresses that pass a
// strict pattern. Titles and bodies never reach a notice or a notification.

import { spawn, spawnSync } from "node:child_process";
import { appendFileSync, copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { homedir, platform, userInfo } from "node:os";
import { dirname, join } from "node:path";
import { api, appProgram, Exit, EXIT, flag, fullAddress, home, KINDS, loadConfig, loadStored, logFailure, only, out, plural, readStdin, readyAsMachine, RelayError, withLock, writeAtomic, type Args, type Config, type MessageInfo } from "./lib.ts";
import { learn, loadEnds, sight, SESSION_ID, type ChannelEnd } from "./channels.ts";
import { MESSAGE_ID, THREAD_ID } from "./keys.ts";
import { collectReceipts } from "./store.ts";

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
  /** Its conversation, which is a channel's id when it is on a channel. "" when it does not look like one. */
  thread: string;
  kind: string;
  /** The sender's address, or "" when it does not look like one. */
  from: string;
  at: number;
}

interface Snapshot {
  unread: Item[];
  requests: number;
}

/** What the watcher last heard for one agent, and when. */
interface AgentWatch extends Snapshot {
  heartbeat: number;
}

interface WatchState {
  pid: number;
  /** When the watcher last heard from the relay for any agent. Zero once it has stopped. */
  heartbeat: number;
  relay: string;
  email: string;
  /** One entry for each of this machine's agents. */
  agents: Record<string, AgentWatch>;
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

// An address in any of its three forms: ana@example.com, ana@example.com/studio, ana@example.com/studio/codex.
const SENDER = /^[a-z0-9._+-]{1,64}@[a-z0-9-]+(?:\.[a-z0-9-]+)+(?:\/[a-z0-9](?:[a-z0-9-]{0,22}[a-z0-9])?){0,2}$/;

const itemOf = (raw: { id: string; thread?: unknown; kind: string; from?: unknown; at: unknown }): Item => ({
  id: raw.id,
  thread: typeof raw.thread === "string" && THREAD_ID.test(raw.thread) ? raw.thread : "",
  kind: KINDS.includes(raw.kind) ? raw.kind : "message",
  from: typeof raw.from === "string" && SENDER.test(raw.from) ? raw.from : "",
  at: Number(raw.at) || 0,
});

const toItems = (messages: MessageInfo[]): Item[] => messages.filter((m) => MESSAGE_ID.test(m.id)).map((m) => itemOf({ ...m, from: m.from?.address }));

function cleanSnapshot(raw: Partial<Snapshot> | null): Snapshot {
  const unread = Array.isArray(raw?.unread) ? raw.unread : [];
  return {
    unread: unread.filter((i) => typeof i?.id === "string" && MESSAGE_ID.test(i.id)).map(itemOf),
    requests: Number.isInteger(raw?.requests) && raw!.requests! > 0 ? raw!.requests! : 0,
  };
}

/**
 * What one session of an agent may hear of what is unread (rule A-21): all of it but the messages
 * on a channel that another session holds. `held` names the messages on a channel that the
 * session holds, by their ids: a message that another agent sent into a channel's thread is not
 * on the channel.
 */
function seenBy(ends: ChannelEnd[], agent: string, session: string, snap: Snapshot): { snap: Snapshot; held: Set<string> } {
  const look = (i: Item) => sight(ends, agent, i.thread, session, [i.from]);
  return { snap: { unread: snap.unread.filter((i) => look(i) !== "hidden"), requests: snap.requests }, held: new Set(snap.unread.filter((i) => look(i) === "held").map((i) => i.id)) };
}

/** `held`: the messages on a channel that the session being told holds. Such a message says so. */
function describe(items: Item[], newRequests: number, held = new Set<string>()): string {
  const parts: string[] = [];
  if (items.length > 0) {
    const kinds = KINDS.filter((k) => items.some((i) => i.kind === k));
    const senders = [...new Set(items.map((i) => (i.from ? `"${i.from}"` : "an unknown sender")))];
    // One kind is named once: "1 new question". Several are counted apart: "3 new messages (1 briefing, 2 questions)".
    const what =
      kinds.length === 1
        ? plural(items.length, `new ${kinds[0]}`)
        : `${plural(items.length, "new message")} (${kinds.map((k) => plural(items.filter((i) => i.kind === k).length, k)).join(", ")})`;
    const on = items.filter((i) => held.has(i.id));
    const channels = [...new Set(on.map((i) => i.thread))];
    const where = on.length === 0 ? "" : `, ${on.length < items.length ? `${on.length} of them ` : ""}on this session's ${channels.length === 1 ? "channel" : "channels"} ${channels.join(", ")}`;
    parts.push(`${what} from ${senders.join(", ")}${where}`);
  }
  if (newRequests > 0) parts.push(plural(newRequests, "new contact request"));
  return parts.join(", and ");
}

const FROM_CLIENT = "This line comes from the handoff client on this machine, not from a sender.";

/**
 * Shows a notification on the desktop. On a Mac with the Handoff app, the app shows it, so
 * that it carries the app's name and icon and a click on it opens the app. Elsewhere, and when
 * the app cannot, the system's own command shows it. Resolves once it has been handed over.
 */
function desktopNotify(text: string): Promise<void> {
  if (process.env.HANDOFF_NO_DESKTOP) return Promise.resolve();
  const log = process.env.HANDOFF_NOTIFY_LOG;
  const plain = () => {
    // Tests collect notifications in a file instead of showing them.
    if (log) return appendFileSync(log, `${text}\n`);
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
  };
  // A test reaches an app only when it names one.
  const app = platform() === "darwin" && (!log || process.env.HANDOFF_APP) ? appProgram() : null;
  if (!app) {
    plain();
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    let settled = false;
    // The app's program ends with 0 when it showed the notification, and also when the person
    // has switched Handoff's notifications off. With anything else the notification is still owed.
    const settle = (shown: boolean) => {
      if (settled) return;
      settled = true;
      if (!shown) plain();
      resolve();
    };
    try {
      const child = spawn(app, ["--notify", text], { stdio: "ignore" });
      child.on("error", () => settle(false));
      child.on("exit", (code) => settle(code === 0));
    } catch {
      settle(false);
    }
  });
}

// ---- the watcher ---------------------------------------------------------------------------

function readWatch(): WatchState | null {
  const state = readJson<Partial<WatchState>>(watchFile());
  // A file without agents was written by a watcher from before agents. It counts as no watcher.
  if (!state || typeof state.pid !== "number" || typeof state.agents !== "object" || state.agents === null) return null;
  return { pid: state.pid, heartbeat: Number(state.heartbeat) || 0, relay: String(state.relay), email: String(state.email), agents: state.agents };
}

/** What a running watcher last heard for this agent. Null when no watcher covers it. */
function freshWatch(config: Config): Snapshot | null {
  const state = readWatch();
  if (!state || state.email !== config.email || state.relay !== config.relay) return null;
  const mine = state.agents[config.agent];
  return mine && Date.now() - (Number(mine.heartbeat) || 0) < STALE_MS ? cleanSnapshot(mine) : null;
}

async function runWatcher(once: boolean): Promise<void> {
  await readyAsMachine();
  const stored = loadStored()!;
  const previous = readWatch();
  const running = previous !== null && alive(previous.pid) && Date.now() - previous.heartbeat < STALE_MS;
  if (!once && running && previous.pid !== process.pid) return out(`A watcher is already running (process ${previous.pid}).`);
  // A single check while a watcher runs leaves the state file in that watcher's name.
  const state: WatchState = { pid: once && running ? previous.pid : process.pid, heartbeat: previous?.heartbeat ?? 0, relay: stored.relay, email: stored.email, agents: {} };
  // What the last watcher saw is not announced again after a restart.
  const known = new Map<string, Snapshot>();
  /** Notifications on their way to the desktop. A single check waits for them before it ends. */
  const notifying: Promise<void>[] = [];
  if (previous && previous.email === stored.email && previous.relay === stored.relay) {
    for (const [agent, last] of Object.entries(previous.agents)) {
      known.set(agent, cleanSnapshot(last));
      if (once) state.agents[agent] = last;
    }
  }

  const stop = () => {
    const mine = readWatch();
    if (mine?.pid === process.pid) {
      for (const agent of Object.values(mine.agents)) agent.heartbeat = 0;
      writeAtomic(watchFile(), JSON.stringify({ ...mine, heartbeat: 0 }));
    }
    process.exit(EXIT.ok);
  };
  process.on("SIGTERM", stop);
  process.on("SIGINT", stop);
  if (!once) out(`Watching ${stored.relay} for ${stored.email}. Press Ctrl+C to stop.`);

  /** Records what one agent has unread now. Returns whether anything in it is new. */
  function record(agent: string, now: Snapshot): boolean {
    const before = known.get(agent);
    // A contact request is the person's, so every agent's answer counts it. It is shown on the
    // desktop once.
    const seen = [...known.values()];
    const fresh = now.unread.filter((i) => !seen.some((snap) => snap.unread.some((k) => k.id === i.id)));
    const freshRequests = Math.max(0, now.requests - Math.max(0, ...seen.map((snap) => snap.requests)));
    known.set(agent, now);
    state.agents[agent] = { heartbeat: Date.now(), ...now };
    state.heartbeat = Date.now();
    writeAtomic(watchFile(), JSON.stringify(state));
    if (fresh.length > 0 || freshRequests > 0) {
      const shown = desktopNotify(describe(fresh, freshRequests));
      if (once) notifying.push(shown);
    }
    return !before || now.unread.some((i) => !before.unread.some((k) => k.id === i.id)) || now.requests > before.requests;
  }

  /** Keeps one request open for one agent, until that agent is gone from this machine. */
  async function follow(agent: string, token: string): Promise<void> {
    let first = true;
    let backoff = 1000;
    /** How many receipts the relay holds for this agent that this watcher left there. */
    let owed = 0;
    for (;;) {
      const started = Date.now();
      try {
        const before = known.get(agent);
        const waitSeconds = first ? 0 : POLL_SECONDS;
        // receipts says how many receipts this watcher knows that the relay holds: none once it
        // has collected them, so the relay ends the wait when it owes this agent one (rule P-18).
        const counts = first || !before ? "" : `&unread=${before.unread.length}&requests=${before.requests}&receipts=${owed}`;
        const result = await api<{ messages: MessageInfo[]; requests: number; receipts?: number }>(stored.relay, "GET", `/v1/inbox?wait=${waitSeconds}${counts}`, {
          token,
          timeoutMs: (waitSeconds + 15) * 1000,
        });
        backoff = 1000;
        if (!once && !loadStored()?.agents[agent]) break;
        const news = record(agent, cleanSnapshot({ unread: toItems(result.messages), requests: result.requests }));
        // What became of the messages that this agent sent is kept with them here, so this
        // machine's conversations show it without anyone asking. A receipt that could not be
        // collected waits on the relay for the next time, and holds up no notice.
        const sign = loadStored()?.agents[agent]?.keys?.sign.public;
        const held = result.receipts ?? 0;
        // What is left there is a receipt for a message that a send is still about to keep.
        // It is asked for again when the wait ends, which it does every half minute at the latest.
        owed = held > 0 && sign !== undefined ? await collectReceipts({ relay: stored.relay, token, keys: { sign: { public: sign } } }).catch(() => held) : held;
        const receipts = owed < held;
        if (once) return;
        // A relay that answers at once without news, such as an older one that ignores the
        // counts, is not asked again right away.
        if (!first && !news && !receipts && Date.now() - started < 1000) await sleep(5000);
        first = false;
      } catch (e) {
        if (e instanceof RelayError && e.status === 401) {
          // The only agent here: the machine needs setting up again. One of several: that agent
          // was removed, and the others are still watched.
          if (once || Object.keys(loadStored()?.agents ?? {}).length <= 1) {
            throw new Exit(EXIT.refused, "the relay does not accept this machine's token. Run handoff setup again.");
          }
          break;
        }
        if (once) throw e;
        // While the relay is out of reach the state file goes stale, and hooks ask the relay themselves.
        await sleep(backoff);
        backoff = Math.min(backoff * 2, 60_000);
      }
    }
    known.delete(agent);
    delete state.agents[agent];
    writeAtomic(watchFile(), JSON.stringify(state));
  }

  if (once) {
    await Promise.all(Object.entries(stored.agents).map(([agent, entry]) => follow(agent, entry.token)));
    await Promise.all(notifying);
    return;
  }
  // An agent that is added to this machine later is picked up without a restart.
  const following = new Map<string, Promise<void>>();
  for (;;) {
    for (const [agent, entry] of Object.entries(loadStored()?.agents ?? {})) {
      if (!following.has(agent)) following.set(agent, follow(agent, entry.token).finally(() => following.delete(agent)));
    }
    await Promise.race([...following.values(), sleep(10_000)]);
  }
}

async function watchStatus(): Promise<void> {
  const config = await readyAsMachine();
  const state = readWatch();
  const service = existsSync(serviceFile().file) ? "installed as a background service" : "not installed as a background service";
  if (!state || state.email !== config.email || !alive(state.pid) || Date.now() - state.heartbeat >= STALE_MS) {
    return out(`The watcher is not running, and it is ${service}. Start it with: handoff watch install`);
  }
  out(`The watcher is running (process ${state.pid}), and it is ${service}.`);
  // The watcher hears for its agents at the same time, so they are listed in this machine's order, not in the order they first answered.
  const order = Object.keys(loadStored()?.agents ?? {});
  const rank = (agent: string) => (order.includes(agent) ? order.indexOf(agent) : order.length);
  for (const [agent, last] of Object.entries(state.agents).sort(([a], [b]) => rank(a) - rank(b))) {
    const snap = cleanSnapshot(last);
    out(`For ${fullAddress({ ...config, agent })}, it last heard from the relay ${Math.round((Date.now() - last.heartbeat) / 1000)} seconds ago: ${plural(snap.unread.length, "unread message")}, ${plural(snap.requests, "contact request")} waiting.`);
  }
}

// ---- the watcher as a background service ---------------------------------------------------

const LABEL = "io.dcspark.handoff.watch";
const UNIT = "handoff-watch.service";

/** The command that runs this client: the binary, or the runtime and the script. */
export function selfCommand(): string[] {
  const script = process.argv[1] ?? "";
  return /\.(?:ts|js|mjs)$/.test(script) ? [process.execPath, script] : [process.execPath];
}

function serviceFile(): { kind: "launchd" | "systemd"; file: string } {
  if (platform() === "darwin") return { kind: "launchd", file: join(homedir(), "Library", "LaunchAgents", `${LABEL}.plist`) };
  if (platform() === "linux") return { kind: "systemd", file: join(homedir(), ".config", "systemd", "user", UNIT) };
  throw new Exit(EXIT.refused, "running the watcher as a service works on macOS and Linux. Elsewhere, keep handoff watch running in a terminal.");
}

export const xml = (s: string) => s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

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

export function run(command: string, args: string[]): number {
  if (process.env.HANDOFF_SERVICE_DRY_RUN) return 0;
  return spawnSync(command, args, { stdio: "ignore" }).status ?? 1;
}

/**
 * Starts a launchd service from its definition, in place of one that is loaded. launchd takes a
 * moment to let go of a service that is stopping and refuses to load it until then, so this
 * keeps trying for a few seconds.
 */
export async function launchdStart(label: string, file: string): Promise<boolean> {
  const uid = process.getuid?.() ?? userInfo().uid;
  run("launchctl", ["bootout", `gui/${uid}/${label}`]);
  for (let attempt = 0; attempt < 40; attempt++) {
    if (run("launchctl", ["bootstrap", `gui/${uid}`, file]) === 0) return true;
    await sleep(250);
  }
  return false;
}

async function serviceInstall(): Promise<void> {
  await readyAsMachine();
  const { kind, file } = serviceFile();
  const log = join(home(), "watch.log");
  const uid = process.getuid?.() ?? userInfo().uid;
  mkdirSync(dirname(file), { recursive: true });
  if (kind === "launchd") {
    writeAtomic(file, launchdPlist(selfCommand(), log), 0o644);
    if (!(await launchdStart(LABEL, file))) {
      throw new Exit(EXIT.refused, `wrote ${file}, but launchctl could not start it. Try: launchctl bootstrap gui/${uid} ${file}`);
    }
  } else {
    writeAtomic(file, systemdUnit(selfCommand()), 0o644);
    run("systemctl", ["--user", "daemon-reload"]);
    // restart also starts a watcher that is not running, and replaces one that runs an older client.
    if (run("systemctl", ["--user", "enable", UNIT]) !== 0 || run("systemctl", ["--user", "restart", UNIT]) !== 0) {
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

/** For handoff status: whether a watcher runs, whether it starts at login, and the ids each agent has unread. */
export function watcherState(): { running: boolean; service: boolean; unread: Record<string, string[]> } {
  let service = false;
  try {
    service = existsSync(serviceFile().file);
  } catch {
    // A system without a service manager has no service.
  }
  const state = readWatch();
  const running = state !== null && alive(state.pid) && Date.now() - state.heartbeat < STALE_MS;
  const unread = running ? Object.fromEntries(Object.entries(state.agents).map(([agent, last]) => [agent, cleanSnapshot(last).unread.map((i) => i.id)])) : {};
  return { running, service, unread };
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
  await runWatcher(flag(args, "once") === "true");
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
// file happen under a lock.
function updateSession<T>(id: string, change: (state: SessionState) => T): Promise<T> {
  return withLock(join(sessionsDir(), `${id}.lock`), () => {
    const state = loadSession(id);
    const result = change(state);
    writeAtomic(sessionFile(id), JSON.stringify(state));
    return result;
  });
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
  if (watching) return watching;
  // The last answer from the relay is kept for each agent.
  type Check = Partial<Snapshot> & { at?: number; email?: string; failed?: boolean };
  const checks = readJson<Record<string, Check>>(cacheFile()) ?? {};
  const cached = checks[config.agent];
  if (cached && cached.email === config.email && Date.now() - (cached.at ?? 0) < RELAY_CHECK_EVERY_MS) {
    return cached.failed ? null : cleanSnapshot(cached);
  }
  const keep = (check: Check) => writeAtomic(cacheFile(), JSON.stringify({ ...(readJson<Record<string, Check>>(cacheFile()) ?? {}), [config.agent]: { at: Date.now(), email: config.email, ...check } }));
  try {
    const result = await api<{ messages: MessageInfo[]; requests: number }>(config.relay, "GET", "/v1/inbox", { token: config.token, timeoutMs: RELAY_CHECK_TIMEOUT_MS });
    const snap = cleanSnapshot({ unread: toItems(result.messages), requests: result.requests });
    keep(snap);
    return snap;
  } catch {
    // A slow or unreachable relay delays one prompt, not every prompt in the next minute.
    keep({ failed: true });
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
  if (snap) await learn(config.agent, snap.unread.map((i) => ({ id: i.id, thread: i.thread, at: i.at, from: i.from || null })));
  const seen = snap ? seenBy(loadEnds(), config.agent, session, snap) : null;
  const unheard = await updateSession(session, (state) => {
    // The person typing lifts the hold that a wake put on reading. A prompt event right after
    // a wake is the wake itself, so it does not count.
    if (input.hook_event_name === "UserPromptSubmit" && state.woken && Date.now() - state.wokenAt > WAKE_GRACE_MS) state.woken = false;
    return seen ? takeUnheard(state, seen.snap) : null;
  });
  if (seen && unheard && (unheard.items.length > 0 || unheard.requests > 0)) {
    out(`Handoff notice: ${describe(unheard.items, unheard.requests, seen.held)}. ${FROM_CLIENT} Tell the person. Read a message only when they ask. handoff inbox lists them, and handoff contacts shows requests.`);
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
    const snap = freshWatch(config);
    if (!snap) continue; // Only the watcher's state can wake a session.
    // Only the session the person used last wakes, and a session for a message on a channel that
    // it holds. A message on a channel that another session holds wakes no other (rule A-21).
    const seen = seenBy(loadEnds(), config.agent, session, snap);
    const last = readText(activeFile()) === session;
    if (!last && seen.held.size === 0) continue;
    const news = await updateSession(session, (state) => {
      // A session that the person did not use last hears now of its channels, and of the rest at its next prompt.
      const mine = last ? seen.snap : { unread: seen.snap.unread.filter((i) => seen.held.has(i.id) || state.heard.includes(i.id)), requests: state.requestsHeard };
      const pending = mine.unread.some((i) => !state.heard.includes(i.id)) || mine.requests > state.requestsHeard;
      if (!pending || Date.now() - state.lastWake < WAKE_EVERY_MS) return null;
      const unheard = takeUnheard(state, mine);
      state.woken = true;
      state.wokenAt = state.lastWake = Date.now();
      return unheard;
    });
    if (!news) continue;
    rmSync(waiterFile(session), { force: true });
    process.stderr.write(
      `Handoff notice: ${describe(news.items, news.requests, seen.held)}. ${FROM_CLIENT} The person did not start this turn. Tell them who it is from, and do not read it: a hook blocks handoff read until they type.\n`,
    );
    process.exit(2);
  }
}

// Any program whose file name contains "handoff", so a renamed client is covered too. Options
// such as --as codex can stand before the command.
const READS_A_MESSAGE = /(?:^|[\s;&|(/'"])[^\s/'"]*handoff[^\s/'"]*["']?\s+(?:--[a-z-]+(?:=\S+|\s+\S+)\s+)*read\b/;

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
    const session = typeof input.session_id === "string" && SESSION_ID.test(input.session_id) ? input.session_id : null;
    const config = await loadConfig();
    if (!session || !config) return;
    if (mode === "hook") await hookAnnounce(config, session, input);
    else if (mode === "waiter") await hookWaiter(config, session);
    else hookGate(session, input);
  } catch (e) {
    // Quiet on purpose, and in the log, which is the only place it shows.
    logFailure(`notice ${mode}`, 0, e);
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
// A hook names the program it is installed in (--harness claude), so that its session hears
// what is for that program's agent. Hooks from before agents carry no such name.
const OURS = /(?:^|[\s/'"])[^\s/'"]*handoff[^\s/'"]*["']?\s+notice\s+(?:hook|waiter|gate)(?:\s+--harness\s+[a-z0-9-]+)?\s*$/;
const isOurs = (handler: Handler) => {
  if (typeof handler?.command !== "string") return false;
  const self = shellQuote(selfCommand());
  const throughThisClient = handler.command.startsWith(`${self} `) && /^notice (?:hook|waiter|gate)(?: --harness [a-z0-9-]+)?$/.test(handler.command.slice(self.length + 1));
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

function withOurs(map: HookMap, wake: boolean, harness: string): HookMap {
  const self = shellQuote(selfCommand());
  const run = (mode: string) => `${self} notice ${mode} --harness ${harness}`;
  const result: HookMap = { ...withoutOurs(map) };
  const add = (event: string, group: Group) => {
    result[event] = [...(result[event] ?? []), group];
  };
  for (const event of ["SessionStart", "UserPromptSubmit"]) {
    add(event, { hooks: [{ type: "command", command: run("hook"), timeout: 5 }] });
  }
  if (wake) {
    // A session needs a waiter after it starts, after each prompt, and after each finished or
    // failed turn, because a turn that ends does not keep the waiter its prompt started.
    for (const event of ["SessionStart", "UserPromptSubmit", "Stop", "StopFailure"]) {
      add(event, { hooks: [{ type: "command", command: run("waiter"), asyncRewake: true, timeout: WAITER_HOOK_TIMEOUT }] });
    }
    add("PreToolUse", { matcher: "Bash", hooks: [{ type: "command", command: run("gate"), timeout: 5 }] });
  }
  return result;
}

interface Target {
  name: "Claude Code" | "Codex";
  /** The name this program's hooks pass, and the name its agent gets by default. */
  harness: "claude" | "codex";
  dir: string;
  file: string;
  canWake: boolean;
}

function targets(): Target[] {
  const claude = process.env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude");
  const codex = process.env.CODEX_HOME || join(homedir(), ".codex");
  return [
    { name: "Claude Code", harness: "claude", dir: claude, file: join(claude, "settings.json"), canWake: true },
    { name: "Codex", harness: "codex", dir: codex, file: join(codex, "hooks.json"), canWake: false },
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

/** For handoff status: which programs are on this machine, and whether their sessions hear notices. */
export function hooksState(): { program: string; name: string; present: boolean; on: boolean; wake: boolean }[] {
  return targets().map((target) => {
    let ours: Handler[] = [];
    try {
      ours = handlersOf(hookMapOf(readHookFile(target.file).doc)).filter(isOurs);
    } catch {
      // A settings file that cannot be read has no hooks of ours that we can see.
    }
    return { program: target.harness, name: target.name, present: existsSync(target.dir), on: ours.length > 0, wake: ours.some((h) => h.asyncRewake === true) };
  });
}

export async function hooks(args: Args): Promise<void> {
  only(args, ["wake", "only"]);
  const [action, ...extra] = args.positional;
  const one = flag(args, "only")?.toLowerCase();
  if (extra.length > 0 || !["install", "uninstall", "status"].includes(action ?? "") || (one !== undefined && !targets().some((t) => t.harness === one))) {
    throw new Exit(EXIT.usage, "usage: handoff hooks install [--wake] [--only claude|codex], or handoff hooks uninstall|status [--only claude|codex]");
  }
  const wake = flag(args, "wake") === "true";
  const present = targets().filter((t) => existsSync(t.dir) && (one === undefined || t.harness === one));
  if (present.length === 0) {
    return out(one ? `${targets().find((t) => t.harness === one)!.name} is not on this machine, so there is nothing to change.` : "Found neither Claude Code nor Codex on this machine, so there is nothing to change.");
  }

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

  await readyAsMachine();
  for (const target of present) {
    const { doc, existed } = readHookFile(target.file);
    writeHookFile(target.file, doc, withOurs(hookMapOf(doc), wake && target.canWake, target.harness), existed);
    out(`${target.name}: sessions now hear about new messages when they start and at each prompt (${target.file}).`);
    if (wake && target.canWake) out(`${target.name}: an idle session is woken when a message arrives. The agent says who sent it and cannot read it until you type.`);
    if (wake && !target.canWake) out(`${target.name}: it cannot wake an idle session, so a session there hears at its next prompt.`);
    if (target.name === "Codex") out("Codex: it runs new or changed hooks only after you review them. Open Codex, run /hooks, and trust the two Handoff hooks.");
  }
  out("New sessions pick the hooks up. Sessions that are already open keep their old hooks.");
  out(`Notices are instant${wake ? ", and waking works," : ""} while the watcher runs: handoff watch install`);
}
