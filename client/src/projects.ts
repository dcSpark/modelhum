import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { basename, isAbsolute, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { desktopName } from "../../plugins/claude-code/desktop.ts";
import { claudeProjects } from "../../plugins/claude-code/profile.ts";
import { askedTrust, endFor, fullTrust, loadEnds, sessionHere } from "./channels.ts";
import { ask, DEVICE_COMMAND, NEEDS_APPROVAL, notApprovedThere, otherDevices, usable, type Peer, type Target } from "./device-signals.ts";
import { COMMAND } from "./flavor.ts";
import { THREAD_ID } from "./keys.ts";
import { agentForProgram, AGENT_NAME, Exit, EXIT, flag, harness, home, loadStored, markedBy, only, out, ready, whoAmI, withLock, writeAtomic, type AgentView, type Args, type Config } from "./lib.ts";
import { registeredClaude, UUID } from "./local-sessions.ts";
import { listChannelsAndRooms } from "./room-client.ts";
import { keyHash, newId } from "./seal.ts";
import { cleanName, sessionName } from "./sessions.ts";
import { runningSessions, showsInDesktop } from "./start-session.ts";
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
  name?: string | null;
  status?: string;
  launched?: string;
}

async function matches(config: Config, name: string) {
  const live = await registeredClaude(config);
  if (!live) return;
  const registered = projects().get(name);
  if (registered !== undefined && folderOf(registered) !== registered) return;
  const candidates: Match[] = [];
  const fits = (path: string) => registered ? path === registered : basename(path) === name;
  const owner = keyHash(config.keys.sign.public);
  const launched = runningSessions().map((s) => ({ ...s, folder: folderOf(s.folder) ?? s.folder }))
    .filter((s) => s.program === "claude" && s.from !== null && s.autoJoin?.owner === owner && fits(s.folder));
  for (const child of launched) {
    const id = child.autoJoin!.session;
    const known = live.find((item) => item.id === id);
    const title = known?.name || sessionName(id) || (child.desktop ? desktopName(child.channel) : null);
    candidates.push({ id, folder: child.folder, persistent: true, wake: true, registration: child.channel, launched: child.channel, name: title, status: known?.status });
  }
  for (const item of live) {
    const path = folderOf(item.folder);
    if (path && fits(path) && !launched.some((s) => s.autoJoin?.session === item.id)) candidates.push({ ...item, folder: path, name: item.name || sessionName(item.id) });
  }
  const open = new Set(registered === undefined ? candidates.map((c) => c.folder) : [registered]);
  const folders = open.size ? open : new Set(claudeProjects().map(folderOf).filter((path) => path !== undefined && basename(path) === name));
  return { folder: folders.size === 1 ? [...folders][0] : undefined, ambiguous: folders.size > 1, matches: candidates };
}

interface Selection {
  name: string;
  folder: string;
  normalTrust?: true;
  desktop?: true;
  session?: string;
  registration?: string;
}

interface Pending extends Selection {
  explicitSession: boolean;
  fresh: boolean;
  owner: string;
  peer: Peer;
  expires: number;
}

// The encrypted signal carries the lookup. Only the random channel ID goes in the start request.
const pending = new Map<string, Pending>();

// A signal takes 16 KiB. The keys and the signature leave about 6,900 bytes for 20 sessions.
const NAME_BYTES = 180;
const shortName = (name: unknown) => cleanName(name, (shown) => Buffer.byteLength(JSON.stringify(shown)) <= NAME_BYTES);
const shortStatus = (status: unknown) => typeof status === "string" && /^[a-z][a-z _-]{0,19}$/i.test(status) ? status : undefined;
const MOST_SESSIONS = 20;

export async function projectSignal(config: Config, peer: Peer, body: string) {
  if (body === CLAUDE_AGENT) {
    const stored = loadStored();
    return (stored && agentForProgram(stored, "claude")) ?? "-";
  }
  if (!body.startsWith("{")) return;
  const query = JSON.parse(body);
  if (query?.op !== "claude-project" || typeof query.name !== "string" || !projectName.test(query.name) ||
      typeof query.connect !== "boolean" || typeof query.full !== "boolean" || (query.new !== undefined && query.new !== true) || (query.normalTrust !== undefined && query.normalTrust !== true) ||
      (query.session !== undefined && (typeof query.session !== "string" || !UUID.test(query.session)))) return;
  const found = await matches(config, query.name);
  if (!found) return JSON.stringify({ error: "unavailable" });
  const { matches: all, folder, ambiguous } = found;
  if (all.length > MOST_SESSIONS) return JSON.stringify({ error: "limit" });
  const result = {
    sessions: all.map(({ id, persistent, wake, name, status }) => ({ id, persistent, wake, name: shortName(name) ?? undefined, status: shortStatus(status) })),
    canStart: !!folder,
  };
  if (!query.connect) return JSON.stringify(!all.length && ambiguous ? { error: "ambiguous" } : result);
  const eligible = query.new ? [] : query.session ? all.filter((s) => s.id === query.session) : all;
  const selected = eligible[0];
  if (eligible.length > 1) return JSON.stringify({ ...result, error: "choose" });
  if (!selected && query.session) return JSON.stringify({ error: "missing" });
  if (!selected && !folder) return JSON.stringify({ error: ambiguous ? "ambiguous" : "missing" });
  // A client before 0.65 sends no choice, and refuses a new session itself when it did not ask for full trust.
  if (!selected && !query.full && !query.normalTrust) return JSON.stringify({ error: "trust" });
  if (selected?.launched) {
    const held = endFor(loadEnds(), selected.launched, config, selected.id);
    if (!held?.peerKeys || held.session !== selected.id || held.peer !== peer.address || !sameKeys(held.peerKeys, peer.keys) || fullTrust(held, config) !== !query.normalTrust) {
      return JSON.stringify({ error: "occupied" });
    }
    return JSON.stringify({ ...result, channel: selected.launched, session: selected.id, existing: true });
  }
  const now = Date.now();
  for (const [id, route] of pending) if (route.expires <= now) pending.delete(id);
  if (pending.size >= 32) return JSON.stringify({ error: "busy" });
  const channel = newId("thr");
  const desktop = !selected && await showsInDesktop(folder!) ? true : undefined;
  pending.set(channel, {
    owner: keyHash(config.keys.sign.public), peer, expires: now + 30_000, name: query.name, fresh: query.new === true, desktop,
    explicitSession: query.session !== undefined, normalTrust: query.normalTrust, folder: selected?.folder ?? folder!, session: selected?.id, registration: selected?.registration,
  });
  return JSON.stringify({ ...result, channel, session: selected?.id, desktop });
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
  } else if ((!route.fresh && found.matches.length) || found.folder !== route.folder) return;
  return route;
}

const howToRegister = `On that computer, the person runs:\n  ${COMMAND} projects add <name> <full path>`;
const errors = {
  unavailable: "The project folder or Claude agent is unavailable.",
  limit: `This project has more than ${MOST_SESSIONS} sessions.\nClose unused sessions and try again.`,
  missing: `No matching session or project was found.\nCheck the session ID and the project name.\n\nTo give a folder a project name, use the other computer.\n${howToRegister}`,
  ambiguous: `More than one folder on the other computer has this name.\n\nTo select one of them, give it a project name.\n${howToRegister}`,
  trust: "Modelhum on that computer cannot start a new session with normal trust.\nUpdate Modelhum there, or run this command without --normal-trust.",
  occupied: "A session is running on another channel.\nUse its original channel.",
  busy: "Too many requests are pending.\nTry again in 30 seconds.",
};

interface Summary { id: string; persistent: boolean; wake: boolean; name: string | null; status?: string }
interface Lookup { sessions: Summary[]; canStart: boolean; channel?: string; session?: string; existing?: boolean; desktop?: boolean }

const noReply = (device: string) => new Exit(EXIT.network, `No reply from ${device}.\nCheck its watcher, remote session settings and client version.`);
const MOST_APPROVAL_SECONDS = 120;
const ASK_AGAIN_MS = 3000;
const WORTH_WAITING_MS = 10_000;

/** Asks one device. While the person has not approved this computer there, it asks again until `until`, so that one click lets the command go on. */
function asker(config: Config, device: string, replyMs: number, until: number) {
  let told = false;
  return async (peer: Peer, payload: string): Promise<string> => {
    for (;;) {
      const target: Target = { peer };
      await ask(config, [target], DEVICE_COMMAND, payload, Date.now() + replyMs);
      const body = target.reply?.body;
      if (body !== undefined && body !== NEEDS_APPROVAL) return body;
      if (body === undefined && !told) throw noReply(device);
      const left = until - Date.now();
      if (told && left < ASK_AGAIN_MS) throw new Exit(EXIT.refused, `${notApprovedThere(config, device)}\n\nThen run this command again.`);
      if (!told && left < WORTH_WAITING_MS) throw new Exit(EXIT.refused, `${notApprovedThere(config, device)}\n\nThen run this command again.\nWith --wait ${MOST_APPROVAL_SECONDS}, this command waits for the approval.`);
      if (!told) process.stderr.write(`${notApprovedThere(config, device)}\n\nThis command waits ${Math.ceil(left / 1000)} seconds for the approval, and then goes on.\n`);
      told = true;
      await sleep(ASK_AGAIN_MS);
    }
  };
}

async function projectPeer(config: Config, device: string, agents: AgentView[], replyMs: number, answerOf: ReturnType<typeof asker>) {
  const there = agents.filter((a) => !a.old && a.device === device);
  const peerIn = async (some: AgentView[]) => usable(device, (await otherDevices(config, some, Date.now() + replyMs)).get(device));
  const peer = await peerIn(there);
  if (there.length === 1) return peer;
  const name = await answerOf(peer, CLAUDE_AGENT);
  const claude = there.filter((a) => a.agent === name);
  if (!claude.length) throw new Exit(EXIT.refused, errors.unavailable);
  return peerIn(claude);
}

function summaryOf(value: unknown): Summary | undefined {
  const s = value as Partial<Summary> | null;
  if (typeof s?.id !== "string" || !UUID.test(s.id) || typeof s.wake !== "boolean" || typeof s.persistent !== "boolean") return;
  return { id: s.id, persistent: s.persistent, wake: s.wake, name: shortName(s.name), status: shortStatus(s.status) };
}

const lineFor = (s: Summary) =>
  `- ${s.name === null ? "A session without a name" : JSON.stringify(s.name)}${s.status ? ` (${s.status})` : ""}  ${s.wake ? "Wake available." : "No idle wake hook."}\n  ID: ${s.id}`;

export async function lookupProject(config: Config, device: string, args: Args, connect: boolean) {
  const name = flag(args, "project");
  const session = flag(args, "session");
  const fresh = flag(args, "new") === "true";
  const normalTrust = askedTrust(args) === "normal" || undefined;
  const wait = Number(flag(args, "wait") ?? (connect ? MOST_APPROVAL_SECONDS : 5));
  if (!AGENT_NAME.test(device) || device === config.device || !name || !projectName.test(name) ||
      (session !== undefined && !UUID.test(session)) || !Number.isInteger(wait) || (!connect && (wait < 1 || wait > MOST_APPROVAL_SECONDS)) ||
      [...args.flags.values()].some((values) => values.length !== 1)) {
    throw new Exit(EXIT.usage, "Give one remote device and one project name.\nUse a session ID from the project list.\nFor a list, --wait takes 1 to 120 seconds.");
  }
  if (fresh && session !== undefined) throw new Exit(EXIT.usage, "Use --new or --session, not both.");
  const me = await whoAmI(config);
  const replyMs = connect ? 8000 : Math.min(wait, 10) * 1000;
  const answerOf = asker(config, device, replyMs, Date.now() + Math.min(wait, MOST_APPROVAL_SECONDS) * 1000);
  const peer = await projectPeer(config, device, me.agents, replyMs, answerOf);
  const reply = await answerOf(peer, JSON.stringify({ op: "claude-project", name, connect, full: !normalTrust, normalTrust, session, new: fresh || undefined }));
  const invalid = () => new Exit(EXIT.refused, "The remote device did not confirm the project.");
  const outdated = () => new Exit(EXIT.refused, `Modelhum on ${device} cannot start a new session while others are open.\n\nTo update it, run on ${device}:\n  ${COMMAND} update`);
  let value;
  try { value = JSON.parse(reply); } catch { throw invalid(); }
  if (typeof value?.error === "string" && Object.hasOwn(errors, value.error)) throw new Exit(EXIT.refused, errors[value.error as keyof typeof errors]);
  if (!Array.isArray(value?.sessions) || value.sessions.length > MOST_SESSIONS || typeof value.canStart !== "boolean") throw invalid();
  const sessions = value.sessions.map(summaryOf).filter((s: Summary | undefined) => s !== undefined);
  if (sessions.length !== value.sessions.length) throw invalid();
  const { canStart, channel, existing } = value;
  const info: Lookup = { sessions, canStart, channel, session: value.session, existing, desktop: value.desktop === true };
  // A client before 0.65 ignores the request for a new session, and selects one that is open.
  if (fresh && (value.error === "choose" || info.session !== undefined)) throw outdated();
  if (value.error === "choose") throw new Exit(EXIT.refused, `Several Claude Code sessions match this project.\nChoose a session with --session, or start another one with --new.\n${info.sessions.map(lineFor).join("\n")}`);
  if (value.error !== undefined) throw invalid();
  if (connect) {
    if (typeof info.channel !== "string" || !THREAD_ID.test(info.channel) || (session && session !== info.session) ||
        (info.session === undefined ? (!info.canStart || (!fresh && info.sessions.length) || info.existing) :
          !info.sessions.some((s) => s.id === info.session))) throw invalid();
    if (info.existing) {
      const held = endFor(loadEnds(), info.channel, config, sessionHere());
      if (!held || fullTrust(held, config) !== !normalTrust || held.session !== sessionHere() || held.peer !== peer.address || !held.peerKeys || !sameKeys(held.peerKeys, peer.keys)) throw invalid();
      const { channels } = await listChannelsAndRooms(config);
      if (!channels.some((c) => c.thread === info.channel && c.closesAt === null)) throw invalid();
    } else if (loadEnds().some((e) => e.channel === info.channel)) throw invalid();
  }
  return { ...info, peer };
}

export async function listRemoteSessions(args: Args) {
  only(args, ["device", "project", "json", "wait"]);
  const device = flag(args, "device");
  if (!device || args.positional.length) throw new Exit(EXIT.usage, `usage: ${COMMAND} sessions --device <device> --project <name> [--wait <1-120>] [--json]`);
  const { sessions, canStart } = await lookupProject(await ready(), device, args, false);
  if (flag(args, "json") === "true") return out(JSON.stringify({ device, project: flag(args, "project"), sessions, canStart }));
  if (!sessions.length) return out(canStart ? "This project has no open session.\nA new session can start there." : "No session or project matches this name.");
  out("These Claude Code sessions match the project.");
  for (const s of sessions) out(lineFor(s));
}
