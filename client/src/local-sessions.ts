import { createHash, randomUUID } from "node:crypto";
import { lstatSync, mkdirSync, readdirSync, realpathSync, rmSync } from "node:fs";
import { createConnection, createServer, type Socket } from "node:net";
import { join } from "node:path";
import { claudeRegistration } from "../../plugins/claude-code/inbox.ts";
import { askedTrust, launchSession, loadEnds, sessionHere, trustChoice, updateEnds } from "./channels.ts";
import { COMMAND } from "./flavor.ts";
import { contactTrusts } from "./contact-trust.ts";
import { currentPins, THREAD_ID } from "./keys.ts";
import { actingAgent, agentForProgram, alive, Exit, EXIT, flag, fullAddress, harness, home, identity, isSettled, loadStored, only, out, PROGRAMS, ready, withProcessLock, withRelayDeadline, type Args, type Config } from "./lib.ts";
import { fetchVerifiedRoom, inviteToRoom, joinRoomWithSeed, openRoomHere } from "./room-client.ts";
import { roomTrust } from "./rooms.ts";
import { invitePublicOf, newId } from "./seal.ts";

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

function claudeIdentity(stored = loadStored()) {
  if (!stored || !isSettled(stored)) return;
  const to = agentForProgram(stored, "claude");
  if (!to) return;
  const claude = identity(stored, to);
  const binding = createHash("sha256").update(JSON.stringify([
    COMMAND, stored.accountId, stored.email, stored.machine, stored.relay, claude.keys.sign.public,
  ])).digest("hex");
  return { claude, binding };
}

function identities(stored = loadStored()) {
  if (!stored || !isSettled(stored)) return;
  const target = claudeIdentity(stored);
  const from = agentForProgram(stored, "codex");
  if (!target || !from) return;
  const codex = identity(stored, from);
  if (codex.keys.sign.public === target.claude.keys.sign.public) return;
  return { ...target, codex };
}

export async function registeredClaude(config: Config) {
  const target = claudeIdentity();
  if (!target || target.claude.keys.sign.public !== config.keys.sign.public) return;
  return registrations(target.binding);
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

async function accept(offer: Offer, target: Registration, current: () => boolean) {
  const pair = identities();
  if (!pair || pair.binding !== target.binding || offer.registration !== target.registration ||
      !THREAD_ID.test(offer.channel) || !UUID.test(offer.source) || typeof offer.seed !== "string") return false;
  const { codex, claude } = pair;
  const invitePub = invitePublicOf(offer.seed);
  const opener = () => loadEnds().find((end) => end.channel === offer.channel && end.role === "opened" &&
    end.owner === codex.keys.sign.public && end.session === offer.source && end.localInvite?.target === target.id &&
    end.localInvite.registration === target.registration && end.localInvite.invitePub === invitePub && end.localInvite.expiresAt > Date.now());
  const end = opener();
  if (!end || !current()) return false;
  const result = await joinRoomWithSeed(claude, fullAddress(codex), offer.channel, offer.seed, {
    session: target.id, folder: target.folder, trust: trustChoice(end),
    localOpener: { sign: codex.keys.sign.public, current: () => {
      const live = opener();
      return !!live && trustChoice(live) === trustChoice(end) && current() && identities()?.codex.keys.sign.public === codex.keys.sign.public;
    } },
  });
  return result.kind === "joined" && current();
}

/** `waiter` says that a hook registers and still waits. An MCP server gives `wakes`, which says whether it can wake the session itself. */
export function registerClaude(id: string, waiter?: () => boolean, wakes: () => boolean = () => waiter !== undefined) {
  if (harness() !== "claude" || launchSession() || !UUID.test(id) || process.env.CLAUDE_CODE_SESSION_ID !== id) return;
  const pid = Number(process.env.CLAUDE_PID ?? process.ppid);
  const registration = randomUUID();
  let accountId: string | undefined;
  let binding: string | undefined;
  let codexKey: string | undefined;
  function describe(): Registration | undefined {
    const record = claudeRegistration(id, pid);
    if (!record || (waiter && !waiter())) return;
    const stored = loadStored();
    if (!stored || (accountId && stored.accountId !== accountId)) return;
    const pair = claudeIdentity(stored);
    if (!pair || actingAgent(stored) !== pair.claude.agent) return;
    const key = identities(stored)?.codex.keys.sign.public;
    codexKey ??= key;
    if (codexKey !== key) return;
    binding ??= pair.binding;
    if (pair.binding !== binding) return;
    return {
      id, pid, registration, binding: pair.binding, persistent: !waiter, wake: wakes(),
      name: typeof record.name === "string" ? record.name.slice(0, 256) : undefined,
      status: typeof record.status === "string" ? record.status : undefined,
      folder: typeof record.cwd === "string" ? record.cwd : undefined,
    };
  }
  try {
    if (waiter && !claudeRegistration(id, pid)) return;
    const stored = loadStored();
    accountId = stored?.accountId;
    binding = claudeIdentity(stored)?.binding;
    codexKey = identities(stored)?.codex.keys.sign.public;
    if (waiter && !binding) return;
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
          return accept(request, target, () => !socket.destroyed && server.listening && describe()?.binding === target.binding);
        }).then((reply) => socket.end(JSON.stringify(reply) + "\n"), () => socket.destroy());
      });
    });
    server.on("error", () => server.close());
    server.listen(path);
    server.unref();
    const stop = () => server.close();
    process.once("exit", stop);
    return {
      current: () => !!claudeRegistration(id, pid),
      [Symbol.dispose]() {
        process.off("exit", stop);
        stop();
      },
    };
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

async function registrations(binding: string) {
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
      if (item?.binding === binding && UUID.test(item.id) && UUID.test(item.registration)) return { ...item, path };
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
  only(args, ["json"]);
  if (args.positional.length) throw new Exit(EXIT.usage, `usage: ${COMMAND} sessions [--json]`);
  const pair = claudeIdentity();
  const sessions = pair ? await registrations(pair.binding) : [];
  const list = sessions.map(({ id, name, folder, status, persistent, wake }) => ({
    id, harness: "claude", program: PROGRAMS.claude, name, folder, status, persistent, wake,
  }));
  if (flag(args, "json") === "true") return out(JSON.stringify(list));
  if (!list.length) return out("No Claude Code session is available.\nCheck that Claude Code runs the plugin on this computer.");
  out("These Claude Code sessions are available on this computer.");
  for (const item of list) out(`- ${item.id}  ${JSON.stringify(item.name || item.folder || "Claude Code")}  ${item.wake ? "Wake available." : "No idle wake hook."}`);
}

function unavailable() {
  return new Exit(EXIT.refused, `Could not confirm a connection to that Claude Code session.\nCheck the session ID and try again:\n  ${COMMAND} sessions`);
}

async function confirmed(channel: string, source: string, target: Registration, codex: Config, claude: Config, full: boolean) {
  const pair = identities();
  if (!pair || pair.binding !== target.binding || pair.codex.keys.sign.public !== codex.keys.sign.public) return false;
  const { current } = await fetchVerifiedRoom(codex, channel);
  const member = (config: Config) => current.members.some((m) => m.sign === config.keys.sign.public && m.address === fullAddress(config));
  if (current.closesAt != null || current.policy.mode !== "direct" || current.members.length !== 2 || !member(codex) || !member(claude)) return false;
  const ends = loadEnds().filter((end) => end.channel === channel && end.room && roomTrust(trustChoice(end), current, codex.email, currentPins(), contactTrusts()).full === full);
  return ends.some((end) => end.owner === codex.keys.sign.public && end.session === source && end.role === "opened") &&
    ends.some((end) => end.owner === claude.keys.sign.public && end.session === target.id && end.role === "joined");
}

export async function connectSession(args: Args) {
  only(args, ["full-trust", "normal-trust"]);
  const [id] = args.positional;
  if (args.positional.length !== 1 || !id || !UUID.test(id)) {
    throw new Exit(EXIT.usage, `usage: ${COMMAND} connect-session <claude-session-id> [--full-trust | --normal-trust]`);
  }
  const source = sessionHere();
  if (harness() !== "codex" || launchSession() || !source || source !== process.env.CODEX_THREAD_ID || !UUID.test(source)) {
    throw new Exit(EXIT.refused, "Run this command in the Codex session that needs the connection.");
  }
  const codex = await ready();
  const pair = identities();
  if (!pair || pair.codex.keys.sign.public !== codex.keys.sign.public) {
    throw new Exit(EXIT.refused, "Set up separate Claude Code and Codex agents on the same account on this computer.");
  }
  const trust = askedTrust(args) ?? "account";
  const full = trust !== "normal";
  const { claude } = pair;
  await withProcessLock(`join-local-${source}-${id}.lock`, async () => {
    const matches = (await registrations(pair.binding)).filter((entry) => entry.id === id);
    const target = matches[0];
    if (matches.length !== 1 || !target) throw unavailable();
    const report = (channel: string) => {
      out(`Connected to Claude Code session ${id} on channel ${channel}.\nTrust is ${full ? "full" : "normal"}.`);
      if (!target.wake) out("The idle wake hook is not active.\nClaude Code can check the channel on its next turn.");
    };
    const ends = loadEnds();
    for (const end of ends) {
      if (end.owner !== codex.keys.sign.public || end.session !== source || end.localTarget !== id || (trustChoice(end) !== "normal") !== full) continue;
      if (!ends.some((other) => other.channel === end.channel && other.session === id && other.owner === claude.keys.sign.public)) continue;
      if (await confirmed(end.channel, source, target, codex, claude, full)) return report(end.channel);
    }
    const channel = newId("thr");
    await openRoomHere(codex, channel, { mode: "direct", trust });
    try {
      const { seed, invitePub, expiresAt } = await inviteToRoom(codex, channel, { maxUses: 1, expiresMs: JOIN_MS, trust });
      const { registration } = target;
      await updateEnds((all) => {
        const end = all.find((e) => e.channel === channel && e.session === source && e.owner === codex.keys.sign.public);
        if (!end || trustChoice(end) !== trust) throw unavailable();
        end.localTarget = id;
        end.localInvite = { target: id, registration, invitePub, expiresAt };
      });
      const reply = await request(target.path, { channel, seed, registration, source });
      if (reply !== "true" || !await confirmed(channel, source, target, codex, claude, full)) throw unavailable();
      report(channel);
    } finally {
      await updateEnds((all) => {
        const end = all.find((e) => e.channel === channel && e.session === source && e.owner === codex.keys.sign.public);
        if (!end) return;
        delete end.localInvite;
        if (!end.sent.length && !all.some((e) => e.channel === channel && e.role === "joined")) all.splice(all.indexOf(end), 1);
      });
    }
  });
}
