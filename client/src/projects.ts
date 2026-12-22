import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { basename, isAbsolute, join } from "node:path";
import { endFor, loadEnds, sessionHere } from "./channels.ts";
import { ask, DEVICE_COMMAND, otherDevices, type Peer, type Target } from "./device-signals.ts";
import { COMMAND } from "./flavor.ts";
import { THREAD_ID } from "./keys.ts";
import { agentForProgram, AGENT_NAME, Exit, EXIT, flag, harness, home, loadStored, markedBy, only, out, ready, whoAmI, withLock, writeAtomic, type AgentView, type Args, type Config } from "./lib.ts";
import { registeredClaude, UUID } from "./local-sessions.ts";
import { listChannelsAndRooms } from "./room-client.ts";
import { keyHash, newId } from "./seal.ts";
import { runningSessions } from "./start-session.ts";
import { sameKeys } from "./trust.ts";

const CLAUDE_AGENT = "claude-project-agent";
const projectName = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,95}$/;
const file = () => join(home(), "projects.json");

function folderOf(path?: string) {
  if (!path || !isAbsolute(path)) return;
  try {
    const folder = realpathSync(path);
    if (statSync(folder).isDirectory()) return folder;
  } catch {}
}

function projects(): Map<string, string> {
  if (!existsSync(file())) return new Map();
  const entries = Object.entries(JSON.parse(readFileSync(file(), "utf8")));
  return new Map(entries.filter((entry): entry is [string, string] => projectName.test(entry[0]) && typeof entry[1] === "string"));
}

export async function projectCommand(args: Args) {
  only(args, []);
  if (harness() || markedBy()) throw new Exit(EXIT.refused, "Manage project folders in a terminal on this computer.");
  const [action, name, path] = args.positional;
  if (!action) {
    const list = projects();
    if (!list.size) return out("This computer has no registered projects.");
    for (const [project, folder] of list) out(`- ${project}  ${JSON.stringify(folder)}`);
    return;
  }
  if (!name || !projectName.test(name) || !((action === "add" && args.positional.length === 3) || (action === "remove" && args.positional.length === 2))) {
    throw new Exit(EXIT.usage, `usage: ${COMMAND} projects [add <name> <full path> | remove <name>]`);
  }
  await withLock(join(home(), "projects.lock"), () => {
    const list = projects();
    if (action === "add") {
      const folder = folderOf(path);
      if (!folder) throw new Exit(EXIT.usage, "Give the full path of an existing folder.");
      if (list.has(name) && list.get(name) !== folder) throw new Exit(EXIT.refused, "This project name has another folder.\nRemove the name before you assign it again.");
      list.set(name, folder);
    } else list.delete(name);
    writeAtomic(file(), JSON.stringify(Object.fromEntries(list)));
  }, true);
  out(action === "add" ? `Registered project ${name} on this computer.` : `Removed project ${name} from this computer.`);
}

interface Match {
  id: string;
  persistent: boolean;
  wake: boolean;
  registration: string;
  folder: string;
  launched?: string;
}

async function matches(config: Config, name: string) {
  const live = await registeredClaude(config);
  if (!live) return;
  const folder = projects().get(name);
  if (folder !== undefined && folderOf(folder) !== folder) return;
  const candidates: Match[] = [];
  const fits = (path: string) => folder ? path === folder : basename(path) === name;
  const owner = keyHash(config.keys.sign.public);
  const launched = runningSessions().filter((s) => s.program === "claude" && !s.desktop && s.autoJoin?.owner === owner && fits(s.folder));
  for (const child of launched) {
    candidates.push({ id: child.autoJoin!.session, folder: child.folder, persistent: true, wake: true, registration: child.channel, launched: child.channel });
  }
  for (const item of live) {
    const path = folderOf(item.folder);
    if (path && fits(path) && !launched.some((s) => s.autoJoin?.session === item.id)) candidates.push({ ...item, folder: path });
  }
  return { folder, matches: candidates };
}

interface Selection {
  name: string;
  folder: string;
  full: boolean;
  session?: string;
  registration?: string;
}

interface Pending extends Selection {
  explicitSession: boolean;
  owner: string;
  peer: Peer;
  expires: number;
}

// The encrypted signal carries the lookup. Only the random channel ID goes in the start request.
const pending = new Map<string, Pending>();

export async function projectSignal(config: Config, peer: Peer, body: string) {
  if (body === CLAUDE_AGENT) {
    const stored = loadStored();
    return (stored && agentForProgram(stored, "claude")) ?? "-";
  }
  if (!body.startsWith("{")) return;
  const query = JSON.parse(body);
  if (query?.op !== "claude-project" || typeof query.name !== "string" || !projectName.test(query.name) ||
      typeof query.connect !== "boolean" || typeof query.full !== "boolean" ||
      (query.session !== undefined && (typeof query.session !== "string" || !UUID.test(query.session)))) return;
  const found = await matches(config, query.name);
  if (!found) return JSON.stringify({ error: "unavailable" });
  const { matches: all, folder } = found;
  if (all.length > 20) return JSON.stringify({ error: "limit" });
  const result = { sessions: all.map(({ id, persistent, wake }) => ({ id, persistent, wake })), canStart: !!folder && !all.length };
  if (!query.connect) return JSON.stringify(result);
  const eligible = query.session ? all.filter((s) => s.id === query.session) : all;
  const selected = eligible[0];
  if (eligible.length > 1) return JSON.stringify({ ...result, error: "choose" });
  if (!selected && (query.session || !folder)) return JSON.stringify({ error: "missing" });
  if (!selected && !query.full) return JSON.stringify({ error: "trust" });
  if (selected?.launched) {
    const held = endFor(loadEnds(), selected.launched, config, selected.id);
    if (!held?.peerKeys || held.session !== selected.id || held.peer !== peer.address || !sameKeys(held.peerKeys, peer.keys) || !query.full || held.trust !== "full") {
      return JSON.stringify({ error: "occupied" });
    }
    return JSON.stringify({ ...result, channel: selected.launched, session: selected.id, existing: true });
  }
  const now = Date.now();
  for (const [id, route] of pending) if (route.expires <= now) pending.delete(id);
  if (pending.size >= 32) return JSON.stringify({ error: "busy" });
  const channel = newId("thr");
  pending.set(channel, {
    owner: keyHash(config.keys.sign.public), peer, expires: now + 30_000, name: query.name,
    explicitSession: query.session !== undefined, full: query.full, folder: selected?.folder ?? folder!, session: selected?.id, registration: selected?.registration,
  });
  return JSON.stringify({ ...result, channel, session: selected?.id });
}

export async function takeSelection(config: Config, peer: Peer, channel: string): Promise<Selection | undefined> {
  const route = pending.get(channel);
  if (!route || route.owner !== keyHash(config.keys.sign.public) || route.peer.address !== peer.address || !sameKeys(peer.keys, route.peer.keys)) return;
  pending.delete(channel);
  if (route.expires <= Date.now()) return;
  const found = await matches(config, route.name);
  if (!found) return;
  if (route.session) {
    if (!route.explicitSession && found.matches.length !== 1) return;
    const live = found.matches.filter((s) => s.id === route.session);
    if (live.length !== 1 || live[0]?.registration !== route.registration || live[0]?.folder !== route.folder) return;
  } else if (!route.full || found.matches.length || found.folder !== route.folder) return;
  return route;
}

const errors = {
  unavailable: "The project folder or Claude agent is unavailable.",
  limit: "This project has more than 20 sessions.\nClose unused sessions and try again.",
  missing: "No matching session or registered project was found.\nCheck the session ID or register the folder on the other computer.",
  trust: "Only a new session can run in this folder.\nA new unattended session needs explicit approval for --full-trust.",
  occupied: "A session is running on another channel.\nUse its original channel.",
  busy: "Too many requests are pending.\nTry again in 30 seconds.",
};

interface Summary { id: string; persistent: boolean; wake: boolean }
interface Lookup { sessions: Summary[]; canStart: boolean; channel?: string; session?: string; existing?: boolean }

async function projectPeer(config: Config, device: string, agents: AgentView[], deadline: number) {
  const there = agents.filter((a) => !a.old && a.device === device);
  const peer = (await otherDevices(config, there, deadline)).get(device);
  if (!peer) throw new Exit(EXIT.refused, "No verified device matches this name on your account.");
  if (there.length === 1) return peer;

  const target: Target = { peer };
  await ask(config, [target], DEVICE_COMMAND, CLAUDE_AGENT, deadline);
  if (!target.reply) throw noReply(device);
  const name = target.reply.body;
  if (!AGENT_NAME.test(name)) throw new Exit(EXIT.refused, errors.unavailable);
  const claude = (await otherDevices(config, there.filter((a) => a.agent === name), deadline)).get(device);
  if (!claude) throw new Exit(EXIT.refused, "Verify the Claude Code agent on the other computer before you select a project.");
  return claude;
}

const noReply = (device: string) => new Exit(EXIT.network, `No reply from ${device}.\nCheck its watcher, remote session settings and client version.`);

export async function lookupProject(config: Config, device: string, args: Args, connect: boolean) {
  const name = flag(args, "project");
  const session = flag(args, "session");
  const full = flag(args, "full-trust") === "true";
  const seconds = connect ? 8 : Number(flag(args, "wait") ?? "5");
  if (!AGENT_NAME.test(device) || device === config.device || !name || !projectName.test(name) ||
      (session !== undefined && !UUID.test(session)) || !Number.isInteger(seconds) || seconds < 1 || seconds > 10 ||
      [...args.flags.values()].some((values) => values.length !== 1)) {
    throw new Exit(EXIT.usage, "Give one remote device and one project name.\nUse a session ID from the project list.");
  }
  const me = await whoAmI(config);
  const deadline = Date.now() + seconds * 1000;
  const peer = await projectPeer(config, device, me.agents, deadline);
  const target: Target = { peer };
  await ask(config, [target], DEVICE_COMMAND, JSON.stringify({ op: "claude-project", name, connect, full, session }), deadline);
  if (!target.reply) throw noReply(device);
  const invalid = () => new Exit(EXIT.refused, "The remote device did not confirm the project.");
  let value;
  try { value = JSON.parse(target.reply.body); } catch { throw invalid(); }
  if (typeof value?.error === "string" && Object.hasOwn(errors, value.error)) throw new Exit(EXIT.refused, errors[value.error as keyof typeof errors]);
  if (!Array.isArray(value?.sessions) || typeof value.canStart !== "boolean" ||
      !value.sessions.every((s: Summary) => typeof s?.id === "string" && UUID.test(s.id) && typeof s.wake === "boolean" && typeof s.persistent === "boolean")) throw invalid();
  const info: Lookup = value;
  if (value.error === "choose") throw new Exit(EXIT.refused, "Several Claude Code sessions match this project.\nChoose a session with --session.\n" + info.sessions.map((s) => "- " + s.id).join("\n"));
  if (value.error !== undefined) throw invalid();
  if (connect) {
    if (typeof info.channel !== "string" || !THREAD_ID.test(info.channel) || (session && session !== info.session) ||
        (info.session === undefined ? (!full || !info.canStart || info.sessions.length || info.existing) :
          !info.sessions.some((s) => s.id === info.session))) throw invalid();
    if (info.existing) {
      const held = endFor(loadEnds(), info.channel, config, sessionHere());
      if (!full || held?.trust !== "full" || held.session !== sessionHere() || held.peer !== peer.address || !held.peerKeys || !sameKeys(held.peerKeys, peer.keys)) throw invalid();
      const { channels } = await listChannelsAndRooms(config);
      if (!channels.some((c) => c.thread === info.channel && c.closesAt === null)) throw invalid();
    } else if (loadEnds().some((e) => e.channel === info.channel)) throw invalid();
  }
  return { ...info, peer, full };
}

export async function listRemoteSessions(args: Args) {
  only(args, ["device", "project", "json", "wait"]);
  const device = flag(args, "device");
  if (!device || args.positional.length) throw new Exit(EXIT.usage, `usage: ${COMMAND} sessions --device <device> --project <name> [--json]`);
  const { sessions, canStart } = await lookupProject(await ready(), device, args, false);
  if (flag(args, "json") === "true") return out(JSON.stringify({ device, project: flag(args, "project"), sessions, canStart }));
  if (!sessions.length) return out(canStart ? "The registered folder has no open session." : "No session or registered folder matches this project.");
  out("These Claude Code sessions match the project.");
  for (const s of sessions) out(`- ${s.id}  ${s.wake ? "Wake available." : "No idle wake hook."}`);
}
