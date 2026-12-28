import { createHash, randomUUID } from "node:crypto";
import { lstatSync, mkdirSync, readdirSync, realpathSync, rmSync } from "node:fs";
import { createConnection, createServer, type Socket } from "node:net";
import { join } from "node:path";
import { claudeRegistration } from "../../plugins/claude-code/inbox.ts";
import { askedTrust, launchSession, loadEnds, sessionHere, trustChoice, updateEnds } from "./channels.ts";
import { COMMAND, FLAVOR } from "./flavor.ts";
import { contactTrusts } from "./contact-trust.ts";
import { currentPins, THREAD_ID } from "./keys.ts";
import { actingAgent, agentForProgram, alive, Exit, EXIT, flag, fullAddress, harness, home, identity, isSettled, loadStored, only, out, PROGRAMS, ready, withProcessLock, withRelayDeadline, type Args, type Config } from "./lib.ts";
import { fetchVerifiedRoom, inviteToRoom, joinRoomWithSeed, openRoomHere } from "./room-client.ts";
import { roomTrust } from "./rooms.ts";
import { invitePublicOf, newId } from "./seal.ts";
import { codexHere, codexNames, codexThreads, type CodexSetup } from "./codex-threads.ts";
import { codexNoticesOn, tellByWatcher } from "./notices.ts";
import { cleanName, sessionName } from "./sessions.ts";

export const UUID = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
const JOIN_MS = 30_000;

function directory() {
  const uid = process.getuid?.();
  if (uid === undefined) return;
  mkdirSync(home(), { recursive: true, mode: 0o700 });
  const root = realpathSync(home());
  const local = join(root, "local-sessions");
  // macOS limits the whole Unix socket path to 104 bytes.
  const path = Buffer.byteLength(local) < 88 ? local :
    join("/tmp", COMMAND + "-" + createHash("sha256").update(uid + ":" + root).digest("hex").slice(0, 32));
  mkdirSync(path, { recursive: true, mode: 0o700 });
  const stat = lstatSync(path);
  if (stat.isDirectory() && stat.uid === uid && !(stat.mode & 0o077)) return path;
}

/** The programs whose open sessions this computer can list and connect. */
export type Listed = "claude" | "codex";
const otherOf = (program: Listed): Listed => program === "claude" ? "codex" : "claude";

/** The agent that a program acts as here. The binding changes with the account, the machine or the agent's keys. */
function agentOf(program: Listed, stored = loadStored()) {
  if (!stored || !isSettled(stored)) return;
  const agent = agentForProgram(stored, program);
  if (!agent) return;
  const config = identity(stored, agent);
  const binding = createHash("sha256").update(JSON.stringify([
    COMMAND, stored.accountId, stored.email, stored.machine, stored.relay, config.keys.sign.public,
  ])).digest("hex");
  return { config, binding };
}

/** The two agents of a connection to a session of `target`, which a session of the other program opens. */
function identities(target: Listed, stored = loadStored()) {
  const to = agentOf(target, stored);
  const from = agentOf(otherOf(target), stored);
  if (!to || !from || from.config.keys.sign.public === to.config.keys.sign.public) return;
  return { to: to.config, from: from.config, binding: to.binding };
}

export async function registeredClaude(config: Config) {
  const target = agentOf("claude");
  if (!target || target.config.keys.sign.public !== config.keys.sign.public) return;
  return registrations("claude", target.binding);
}

/** The open Codex sessions of this computer, with the names that Codex has for them now, and the agent that they act as. */
export async function registeredCodex() {
  const target = agentOf("codex");
  if (!target) return;
  const sessions = await registrations("codex", target.binding);
  const byProfile = Map.groupBy(sessions.filter((s) => s.codex), (s) => JSON.stringify(s.codex));
  const names = new Map((await Promise.all([...byProfile.values()].map(async (some) =>
    [...await codexNames(some[0]!.codex!, some.map(({ id }) => id))]))).flat());
  return { config: target.config, sessions: sessions.map((s) => ({ ...s, name: names.get(s.id) ?? s.name })) };
}

/** Codex sessions that no hook of Modelhum registered: all of them, or the one with this ID. `incomplete` says that Codex can have more. */
export async function unregisteredCodex(registered: string[], id?: string) {
  const codex = codexNoticesOn() ? await codexHere() : undefined;
  if (!codex) return { sessions: [], incomplete: false };
  const { threads, incomplete } = await codexThreads(codex, id);
  const sessions = threads.filter((thread) => UUID.test(thread.id) && !registered.includes(thread.id))
    .map((thread) => ({ ...thread, registration: "codex", persistent: false, wake: false, maybeClosed: true as const }));
  return { sessions, incomplete };
}

/** The sessions that a person means by a name: those with exactly that name, or else those whose name contains it. An open session comes before one that can be closed. */
export async function titled<T extends { name?: string | null }>(open: T[], title: string, others: () => Promise<T[]>): Promise<T[]> {
  const plain = (name: unknown) => cleanName(name)?.toLowerCase() ?? "";
  const wanted = plain(title).replace(/…$/, "");
  if (!wanted) return [];
  const exact = (all: T[]) => all.filter((s) => plain(s.name) === wanted);
  const partly = (all: T[]) => all.filter((s) => plain(s.name).includes(wanted));
  if (exact(open).length) return exact(open);
  const more = await others();
  return [exact(more), partly(open), partly(more)].find((some) => some.length) ?? [];
}

interface Registration {
  id: string;
  pid: number;
  registration: string;
  binding: string;
  name?: string;
  status?: string;
  folder?: string;
  persistent: boolean;
  wake: boolean;
  /** Set for a Codex session: the Codex that has its name. */
  codex?: CodexSetup;
}

interface Offer {
  channel: string;
  seed: string;
  source: string;
  registration: string;
}

function receive(socket: Socket, timeout: number, handle: (data: string) => void) {
  let buffer = "";
  socket.setTimeout(timeout, () => socket.destroy());
  socket.on("error", () => socket.destroy());
  socket.setEncoding("utf8");
  socket.on("data", (chunk) => {
    buffer += chunk;
    if (buffer.length > 8192) return socket.destroy();
    if (!buffer.includes("\n")) return;
    socket.pause();
    handle(buffer);
  });
}

async function accept(program: Listed, offer: Offer, target: Registration, current: () => boolean) {
  const pair = identities(program);
  if (!pair || pair.binding !== target.binding || offer.registration !== target.registration ||
      !THREAD_ID.test(offer.channel) || !UUID.test(offer.source) || typeof offer.seed !== "string") return false;
  const { from, to } = pair;
  const invitePub = invitePublicOf(offer.seed);
  const opener = () => loadEnds().find((end) => end.channel === offer.channel && end.role === "opened" &&
    end.owner === from.keys.sign.public && end.session === offer.source && end.localInvite?.target === target.id &&
    end.localInvite.registration === target.registration && end.localInvite.invitePub === invitePub && end.localInvite.expiresAt > Date.now());
  const end = opener();
  if (!end || !current()) return false;
  const result = await joinRoomWithSeed(to, fullAddress(from), offer.channel, offer.seed, {
    session: target.id, folder: target.folder, trust: trustChoice(end),
    localOpener: { sign: from.keys.sign.public, current: () => {
      const live = opener();
      return !!live && trustChoice(live) === trustChoice(end) && current() && identities(program)?.from.keys.sign.public === from.keys.sign.public;
    } },
  });
  return result.kind === "joined" && current();
}

/** Answers for one open session on a private socket of this process, until this process ends or the registration is disposed. */
function serve(program: Listed, describe: () => Registration | undefined) {
  const dir = directory();
  if (!dir) return;
  const path = join(dir, String(process.pid));
  rmSync(path, { force: true });
  const server = createServer((socket) => {
    receive(socket, JOIN_MS, (data) => {
      void withRelayDeadline(JOIN_MS, async () => {
        const target = describe();
        if (!target) return false;
        const request = JSON.parse(data);
        if (request === "describe") return target;
        return accept(program, request, target, () => !socket.destroyed && server.listening && describe()?.binding === target.binding);
      }).then((reply) => socket.end(JSON.stringify(reply) + "\n"), () => socket.destroy());
    });
  });
  server.on("error", () => server.close());
  server.listen(path);
  server.unref();
  const stop = () => server.close();
  process.once("exit", stop);
  return () => {
    process.off("exit", stop);
    stop();
  };
}

/** The agent of a program while its account and the keys of both programs stay as they are now. */
function steadyAgent(program: Listed) {
  const stored = loadStored();
  let accountId = stored?.accountId;
  let binding = agentOf(program, stored)?.binding;
  let otherKey = identities(program, stored)?.from.keys.sign.public;
  return () => {
    const now = loadStored();
    if (!now || (accountId && now.accountId !== accountId)) return;
    const own = agentOf(program, now);
    if (!own || actingAgent(now) !== own.config.agent) return;
    const key = identities(program, now)?.from.keys.sign.public;
    otherKey ??= key;
    if (otherKey !== key) return;
    binding ??= own.binding;
    if (own.binding !== binding) return;
    accountId ??= now.accountId;
    return own;
  };
}

/** `waiter` says that a hook registers and still waits. An MCP server gives `wakes`, which says whether it can wake the session itself. */
export function registerClaude(id: string, waiter?: () => boolean, wakes: () => boolean = () => waiter !== undefined) {
  if (harness() !== "claude" || launchSession() || !UUID.test(id) || process.env.CLAUDE_CODE_SESSION_ID !== id) return;
  const pid = Number(process.env.CLAUDE_PID ?? process.ppid);
  const registration = randomUUID();
  try {
    if (waiter && (!claudeRegistration(id, pid) || !agentOf("claude"))) return;
    const agent = steadyAgent("claude");
    const stop = serve("claude", () => {
      const record = claudeRegistration(id, pid);
      if (!record || (waiter && !waiter())) return;
      const own = agent();
      if (!own) return;
      return {
        id, pid, registration, binding: own.binding, persistent: !waiter, wake: wakes(),
        name: typeof record.name === "string" ? record.name.slice(0, 256) : undefined,
        status: typeof record.status === "string" ? record.status : undefined,
        folder: typeof record.cwd === "string" ? record.cwd : undefined,
      };
    });
    if (!stop) return;
    return { current: () => !!claudeRegistration(id, pid), [Symbol.dispose]: stop };
  } catch {
    return;
  }
}

/**
 * Registers a Codex session from its Stop hook. Codex keeps that hook while the session is open and
 * ends it with the session: https://learn.chatgpt.com/docs/hooks#how-background-hooks-run
 */
export function registerCodex(id: string, codex: CodexSetup, folder: string | undefined, open: () => boolean, busy: () => boolean) {
  if (harness() !== "codex" || launchSession() || !UUID.test(id)) return;
  const registration = randomUUID();
  try {
    const agent = steadyAgent("codex");
    const stop = serve("codex", () => {
      const own = open() ? agent() : undefined;
      return own && { id, pid: process.pid, registration, binding: own.binding, persistent: true, wake: true, name: sessionName(id) ?? undefined, status: busy() ? "busy" : "idle", folder, codex };
    });
    return stop && { [Symbol.dispose]: stop };
  } catch {
    return;
  }
}

function request(path: string, data: "describe" | Offer): Promise<string | undefined> {
  return new Promise((resolve) => {
    const socket = createConnection(path, () => socket.write(JSON.stringify(data) + "\n"));
    socket.once("close", () => resolve(undefined));
    receive(socket, data === "describe" ? 1000 : JOIN_MS, (line) => {
      resolve(line.trim());
      socket.destroy();
    });
  });
}

async function registrations(program: Listed, binding: string) {
  const dir = directory();
  if (!dir) return [];
  const entries = await Promise.all(readdirSync(dir).filter((p) => /^[1-9]\d{0,9}$/.test(p)).map(async (p) => {
    const path = join(dir, p);
    try {
      if (!lstatSync(path).isSocket()) return;
      if (!alive(Number(p))) {
        rmSync(path, { force: true });
        return;
      }
      const item: Registration = JSON.parse(await request(path, "describe") ?? "null");
      if (item?.binding === binding && (program === "codex") === (item.codex !== undefined) && UUID.test(item.id) && UUID.test(item.registration)) return { ...item, path };
    } catch {
      return;
    }
  }));
  const peers = new Map<string, Registration & { path: string }>();
  for (const entry of entries) {
    if (!entry) continue;
    const key = entry.id + ":" + entry.pid;
    const prior = peers.get(key);
    const peer = prior?.persistent ? prior : entry;
    peer.wake ||= !!prior?.wake || entry.wake;
    peers.set(key, peer);
  }
  return [...peers.values()];
}

export async function listLocalSessions(args: Args) {
  only(args, ["json", "session"]);
  const wanted = flag(args, "session");
  if (args.positional.length) throw new Exit(EXIT.usage, `usage: ${COMMAND} sessions [--session <name or ID>] [--json]`);
  const claude = agentOf("claude");
  const [ofClaude, ofCodex] = await Promise.all([claude ? registrations("claude", claude.binding) : [], registeredCodex()]);
  type Shown = Pick<Registration, "id" | "folder" | "status" | "persistent" | "wake"> & { name?: string | null; maybeClosed?: true };
  const shown = (harness: Listed, sessions: Shown[]) =>
    sessions.map(({ id, name, folder, status, persistent, wake, maybeClosed }) => ({ id, harness, program: PROGRAMS[harness]!, name, folder, status, persistent, wake, maybeClosed }));
  const open = [...shown("claude", ofClaude), ...shown("codex", ofCodex?.sessions ?? [])];
  const search = { incomplete: false };
  const others = async (id?: string) => {
    if (!ofCodex) return [];
    const found = await unregisteredCodex(open.map((s) => s.id), id);
    search.incomplete = found.incomplete;
    return shown("codex", found.sessions);
  };
  let list = open;
  if (wanted !== undefined && UUID.test(wanted)) {
    list = open.filter((s) => s.id === wanted);
    if (!list.length) list = await others(wanted);
  } else if (wanted !== undefined) list = await titled(open, wanted, others);
  if (search.incomplete) process.stderr.write(`${SEARCH_INCOMPLETE}\n\n`);
  if (flag(args, "json") === "true") return out(JSON.stringify(list));
  if (!list.length && wanted !== undefined) return out(`No Claude Code or Codex session on this computer has this name or ID.${search.incomplete ? "" : "\nCheck the name in Claude Code or Codex."}`);
  if (!list.length) return out(`No open Claude Code or Codex session is available.\nCheck that the program has the ${FLAVOR.app} plugin on this computer.\n${HOW_TO_FIND_CODEX}`);
  const unsure = list.some((item) => item.maybeClosed);
  out(unsure ? "These AI sessions on this computer match." : "These AI sessions are open on this computer.");
  for (const item of list) out(`- ${item.id}  ${JSON.stringify(item.name || item.folder || item.program)}  ${item.program}  ${item.maybeClosed ? "Can be closed." : item.wake ? "Wake available." : "No idle wake hook."}`);
  if (unsure) out(MAYBE_CLOSED);
}

export const WHEN_CODEX_SHOWS = "An open Codex session shows here after its next turn ends.";
export const HOW_TO_FIND_CODEX = `${WHEN_CODEX_SHOWS}\nTo find one before that, add --session with its name.`;
export const SEARCH_INCOMPLETE = "Codex did not give its full list of sessions, so a match can be missing.\nTry again, or use the ID of the session.";
export const MAYBE_CLOSED = "Modelhum cannot see if this Codex session is open.\nIf it is closed, it gets the messages when the person opens it in Codex.";

function unavailable(program: Listed) {
  return new Exit(EXIT.refused, `Could not confirm a connection to that ${PROGRAMS[program]} session.\nCheck the session ID and try again:\n  ${COMMAND} sessions`);
}

async function confirmed(program: Listed, channel: string, source: string, target: Registration, from: Config, to: Config, full: boolean) {
  const pair = identities(program);
  if (!pair || pair.binding !== target.binding || pair.from.keys.sign.public !== from.keys.sign.public) return false;
  const { current } = await fetchVerifiedRoom(from, channel);
  const member = (config: Config) => current.members.some((m) => m.sign === config.keys.sign.public && m.address === fullAddress(config));
  if (current.closesAt != null || current.policy.mode !== "direct" || current.members.length !== 2 || !member(from) || !member(to)) return false;
  const ends = loadEnds().filter((end) => end.channel === channel && end.room && roomTrust(trustChoice(end), current, from.email, currentPins(), contactTrusts()).full === full);
  return ends.some((end) => end.owner === from.keys.sign.public && end.session === source && end.role === "opened") &&
    ends.some((end) => end.owner === to.keys.sign.public && end.session === target.id && end.role === "joined");
}

/** The id that the program itself gives the session that runs this command. */
const nativeSession = (program: Listed) => program === "claude" ? process.env.CLAUDE_CODE_SESSION_ID : process.env.CODEX_THREAD_ID;

export async function connectSession(args: Args) {
  only(args, ["full-trust", "normal-trust"]);
  const [id] = args.positional;
  if (args.positional.length !== 1 || !id || !UUID.test(id)) {
    throw new Exit(EXIT.usage, `usage: ${COMMAND} connect-session <session-id> [--full-trust | --normal-trust]`);
  }
  const source = sessionHere();
  const here = harness();
  if ((here !== "codex" && here !== "claude") || launchSession() || !source || source !== nativeSession(here) || !UUID.test(source)) {
    throw new Exit(EXIT.refused, "Run this command in the Claude Code or Codex session that needs the connection.");
  }
  const program = otherOf(here);
  const own = await ready();
  const pair = identities(program);
  if (!pair || pair.from.keys.sign.public !== own.keys.sign.public) {
    throw new Exit(EXIT.refused, "Set up separate Claude Code and Codex agents on the same account on this computer.");
  }
  const trust = askedTrust(args) ?? "account";
  const full = trust !== "normal";
  const { from, to } = pair;
  const name = PROGRAMS[program];
  await withProcessLock(`join-local-${source}-${id}.lock`, async () => {
    const matches = (await registrations(program, pair.binding)).filter((entry) => entry.id === id);
    const [thread] = matches.length || program !== "codex" ? [] : (await unregisteredCodex([], id)).sessions;
    const target: Registration & { path?: string } | undefined = matches[0] ??
      (thread && { id, pid: process.pid, registration: randomUUID(), binding: pair.binding, persistent: false, wake: false, folder: thread.folder });
    if (matches.length > 1 || !target) throw unavailable(program);
    const report = (channel: string) => {
      out(`Connected to ${name} session ${id} on channel ${channel}.\nTrust is ${full ? "full" : "normal"}.`);
      if (thread) out(MAYBE_CLOSED);
      else if (!target.wake) out(`The idle wake hook is not active.\n${name} can check the channel on its next turn.`);
    };
    const ends = loadEnds();
    for (const end of ends) {
      if (end.owner !== from.keys.sign.public || end.session !== source || end.localTarget !== id || (trustChoice(end) !== "normal") !== full) continue;
      if (!ends.some((other) => other.channel === end.channel && other.session === id && other.owner === to.keys.sign.public)) continue;
      if (await confirmed(program, end.channel, source, target, from, to, full)) return report(end.channel);
    }
    const channel = newId("thr");
    await openRoomHere(from, channel, { mode: "direct", trust });
    try {
      const { seed, invitePub, expiresAt } = await inviteToRoom(from, channel, { maxUses: 1, expiresMs: JOIN_MS, trust });
      const { registration } = target;
      await updateEnds((all) => {
        const end = all.find((e) => e.channel === channel && e.session === source && e.owner === from.keys.sign.public);
        if (!end || trustChoice(end) !== trust) throw unavailable(program);
        end.localTarget = id;
        end.localInvite = { target: id, registration, invitePub, expiresAt };
      });
      const offer = { channel, seed, registration, source };
      if (thread) await tellByWatcher(id);
      const joined = target.path ? await request(target.path, offer) === "true" : await accept(program, offer, target, () => true);
      if (!joined || !await confirmed(program, channel, source, target, from, to, full)) throw unavailable(program);
      report(channel);
    } finally {
      await updateEnds((all) => {
        const end = all.find((e) => e.channel === channel && e.session === source && e.owner === from.keys.sign.public);
        if (!end) return;
        delete end.localInvite;
        if (!end.sent.length && !all.some((e) => e.channel === channel && e.role === "joined")) all.splice(all.indexOf(end), 1);
      });
    }
  });
}
