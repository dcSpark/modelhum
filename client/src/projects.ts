import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, isAbsolute, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { claudeProjects } from "../../plugins/claude-code/profile.ts";
import { askedTrust, endFor, fullTrust, loadEnds, sessionHere } from "./channels.ts";
import { ask, DEVICE_COMMAND, NEEDS_APPROVAL, notApprovedThere, otherDevices, refuseNewKeys, usable, type Peer, type Target } from "./device-signals.ts";
import { COMMAND } from "./flavor.ts";
import { THREAD_ID } from "./keys.ts";
import { agentForProgram, AGENT_NAME, Exit, EXIT, flag, harness, home, loadStored, markedBy, only, out, PROGRAMS, ready, whoAmI, withLock, writeAtomic, type AgentView, type Args, type Config } from "./lib.ts";
import { HOW_TO_FIND_CODEX, MAYBE_CLOSED, SEARCH_INCOMPLETE, registeredClaude, registeredCodex, titled, unregisteredCodex, UUID, WHEN_CODEX_SHOWS, type Listed } from "./local-sessions.ts";
import { codexNoticesOn } from "./notices.ts";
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

const MOST_FOLDERS = 40;

/** The folders that a person can start a session in: registered projects first, then those that Claude Code knows. */
export function knownFolders(): { name: string; path: string }[] {
  const named = [...projects()].flatMap(([name, path]) => (folderOf(path) ? [{ name, path }] : []));
  const others = claudeProjects().map(folderOf).filter((path) => path !== undefined && path !== homedir() && !/[\\/](?:scratch-workspaces|worktrees)[\\/]/.test(path))
    .map((path) => ({ name: basename(path!), path: path! })).sort((a, b) => a.name.localeCompare(b.name));
  return [...new Map([...others, ...named].map((folder) => [folder.path, folder])).values()].sort((a, b) => Number(named.includes(b)) - Number(named.includes(a))).slice(0, MOST_FOLDERS);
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
  program: Listed;
  persistent: boolean;
  wake: boolean;
  registration: string;
  folder: string;
  name?: string | null;
  status?: string;
  launched?: string;
  /** Modelhum knows this Codex session from Codex's own list only, so it can be closed. */
  maybeClosed?: true;
}

/** The open sessions in one project, or in every folder when `name` is undefined. Only a project can take a new session. */
async function matches(config: Config, name: string | undefined) {
  const live = await registeredClaude(config);
  if (!live) return;
  const registered = name === undefined ? undefined : projects().get(name);
  if (registered !== undefined && folderOf(registered) !== registered) return;
  const candidates: Match[] = [];
  const fits = (path: string) => name === undefined || (registered ? path === registered : basename(path) === name);
  const owner = keyHash(config.keys.sign.public);
  const launched = runningSessions().map((s) => ({ ...s, folder: folderOf(s.folder) ?? s.folder }))
    .filter((s) => s.program === "claude" && s.from !== null && s.autoJoin?.owner === owner && fits(s.folder));
  for (const child of launched) {
    const id = child.autoJoin!.session;
    const known = live.find((item) => item.id === id);
    const title = known?.name || sessionName(id) || (child.name ?? null);
    candidates.push({ id, program: "claude", folder: child.folder, persistent: true, wake: true, registration: child.channel, launched: child.channel, name: title, status: known?.status });
  }
  for (const item of live) {
    const path = folderOf(item.folder);
    if (path && fits(path) && !launched.some((s) => s.autoJoin?.session === item.id)) candidates.push({ ...item, program: "claude", folder: path, name: item.name || sessionName(item.id) });
  }
  if (name === undefined) return { folder: undefined, ambiguous: false, matches: candidates };
  const open = new Set(registered === undefined ? candidates.map((c) => c.folder) : [registered]);
  const folders = open.size ? open : new Set(claudeProjects().map(folderOf).filter((path) => path !== undefined && basename(path) === name));
  return { folder: folders.size === 1 ? [...folders][0] : undefined, ambiguous: folders.size > 1, matches: candidates };
}

/** The open Codex sessions, in one project or in any folder, and the agent that they act as. */
async function codexMatches(name: string | undefined) {
  const live = await registeredCodex();
  return live && { config: live.config, matches: codexIn(name, live.sessions) };
}

function codexIn(name: string | undefined, sessions: (Omit<Match, "program" | "folder"> & { folder?: string })[]) {
  const registered = name === undefined ? undefined : projects().get(name);
  const fits = (path: string) => name === undefined || (registered ? path === registered : basename(path) === name);
  return sessions.flatMap((item): Match[] => {
    const folder = folderOf(item.folder);
    return folder && fits(folder) ? [{ ...item, program: "codex", folder }] : [];
  });
}

interface Selection {
  name?: string;
  folder: string;
  normalTrust?: true;
  desktop?: true;
  session?: string;
  registration?: string;
  maybeClosed?: true;
  program: Listed;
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
const TITLE_CHARS = 200;

export async function projectSignal(config: Config, peer: Peer, body: string) {
  if (body === CLAUDE_AGENT) {
    const stored = loadStored();
    return (stored && agentForProgram(stored, "claude")) ?? "-";
  }
  if (!body.startsWith("{")) return;
  const query = JSON.parse(body);
  // "claude-project" can start a new session. "claude-session" finds open ones, by name or ID, in one project or in any folder.
  const canBeNew = query?.op === "claude-project";
  if (!canBeNew && query?.op !== "claude-session") return;
  if ((query.name === undefined ? canBeNew : typeof query.name !== "string" || !projectName.test(query.name)) ||
      (query.title !== undefined && (canBeNew || typeof query.title !== "string" || query.title.length > TITLE_CHARS)) || (!canBeNew && query.new !== undefined) ||
      typeof query.connect !== "boolean" || typeof query.full !== "boolean" || (query.new !== undefined && query.new !== true) || (query.normalTrust !== undefined && query.normalTrust !== true) ||
      (query.session !== undefined && (typeof query.session !== "string" || !UUID.test(query.session)))) return;
  // A requester from before Codex sessions could be found does not ask for them. A new session is always one of Claude Code.
  const ofCodex = query.codex === true && (!canBeNew || query.session !== undefined) ? await codexMatches(query.name) : undefined;
  const ofClaude = await matches(config, query.name);
  const findsCodex = query.codex === true || undefined;
  const searchesCodex = (ofCodex && codexNoticesOn()) || undefined;
  if (!ofClaude && !ofCodex) return JSON.stringify({ error: "unavailable", findsCodex });
  const ambiguous = ofClaude?.ambiguous ?? false;
  const folder = canBeNew ? ofClaude?.folder : undefined;
  const open = [...ofClaude?.matches ?? [], ...ofCodex?.matches ?? []];
  const search: { incomplete?: true } = {};
  const others = async (id?: string) => {
    if (!ofCodex) return [];
    const { sessions, incomplete } = await unregisteredCodex(open.map((s) => s.id), id);
    if (incomplete) search.incomplete = true;
    return codexIn(query.name, sessions);
  };
  let all = open;
  if (query.title !== undefined) all = await titled(open, query.title, others);
  else if (query.session !== undefined && ofCodex && !open.some((s) => s.id === query.session)) all = [...open, ...await others(query.session)];
  let more: number | undefined;
  if (!canBeNew) {
    if (query.session !== undefined) all = all.filter((s) => s.id === query.session);
    all.sort((a, b) => Number(b.wake) - Number(a.wake) || (a.name ?? "").localeCompare(b.name ?? ""));
    more = Math.max(0, all.length - MOST_SESSIONS) || undefined;
  } else if (all.length > MOST_SESSIONS) return JSON.stringify({ error: "limit" });
  const result = {
    sessions: all.slice(0, MOST_SESSIONS).map(({ id, program, persistent, wake, name, status, maybeClosed }) => ({ id, program: program === "codex" ? program : undefined, persistent, wake, name: shortName(name) ?? undefined, status: shortStatus(status), maybeClosed })),
    canStart: !!folder,
    more,
    findsCodex,
    searchesCodex,
    incomplete: search.incomplete,
  };
  if (!query.connect) return JSON.stringify(canBeNew && !all.length && ambiguous ? { error: "ambiguous" } : result);
  const eligible = query.new ? [] : query.session ? all.filter((s) => s.id === query.session) : all;
  const selected = eligible[0];
  if (eligible.length > 1 || (selected && query.title !== undefined && search.incomplete)) return JSON.stringify({ ...result, error: "choose" });
  if (!selected && (!canBeNew || query.session)) return JSON.stringify({ error: "missing", findsCodex, searchesCodex, incomplete: search.incomplete });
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
  const owner = selected?.program === "codex" ? ofCodex!.config : config;
  const desktop = !selected && await showsInDesktop(folder!) ? true : undefined;
  pending.set(channel, {
    owner: keyHash(owner.keys.sign.public), program: selected?.program ?? "claude", peer, expires: now + 30_000, name: query.name, fresh: query.new === true, desktop,
    explicitSession: !canBeNew || query.session !== undefined, normalTrust: query.normalTrust, folder: selected?.folder ?? folder!, session: selected?.id, registration: selected?.registration, maybeClosed: selected?.maybeClosed,
  });
  return JSON.stringify({ ...result, channel, session: selected?.id, agent: owner === config ? undefined : owner.agent, desktop });
}

export async function takeSelection(config: Config, peer: Peer, channel: string): Promise<Selection | undefined> {
  const route = pending.get(channel);
  if (!route || route.owner !== keyHash(config.keys.sign.public) || route.peer.address !== peer.address || !sameKeys(peer.keys, route.peer.keys)) return;
  pending.delete(channel);
  if (route.expires <= Date.now()) return;
  const found = route.maybeClosed ? { folder: undefined, matches: codexIn(route.name, (await unregisteredCodex([], route.session)).sessions) }
    : route.program === "codex" ? { folder: undefined, ...await codexMatches(route.name) } : await matches(config, route.name);
  if (!found?.matches) return;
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

interface Summary { id: string; program: Listed; persistent: boolean; wake: boolean; name: string | null; status?: string; maybeClosed?: true }
interface Lookup { onlyClaude?: string; howToFind: string; incomplete: boolean; sessions: Summary[]; canStart: boolean; more: number; channel?: string; session?: string; existing?: boolean; desktop?: boolean }

const noReply = (device: string) => new Exit(EXIT.network, `No reply from ${device}.\nCheck its watcher, remote session settings and client version.`);
const MOST_APPROVAL_SECONDS = 120;
const ASK_AGAIN_MS = 3000;
const WORTH_WAITING_MS = 10_000;

/** Asks one device. While the person has not approved this computer there, it asks again until `until`, so that one click lets the command go on. */
function asker(config: Config, device: string, replyMs: number, until: number) {
  let told = false;
  return async (peer: Peer, payload: string, silent = noReply(device)): Promise<string> => {
    for (;;) {
      const target: Target = { peer };
      await ask(config, [target], DEVICE_COMMAND, payload, Date.now() + replyMs);
      const body = target.reply?.body;
      if (body !== undefined && body !== NEEDS_APPROVAL) return body;
      if (body === undefined && !told) {
        await refuseNewKeys(config, device, peer);
        throw silent;
      }
      const left = until - Date.now();
      if (told && left < ASK_AGAIN_MS) throw new Exit(EXIT.refused, `${notApprovedThere(config, device)}\n\nThen run this command again.`);
      if (!told && left < WORTH_WAITING_MS) throw new Exit(EXIT.refused, `${notApprovedThere(config, device)}\n\nThen run this command again.\nWith --wait ${MOST_APPROVAL_SECONDS}, this command waits for the approval.`);
      if (!told) process.stderr.write(`${notApprovedThere(config, device)}\n\nThis command waits ${Math.ceil(left / 1000)} seconds for the approval, and then goes on.\n`);
      told = true;
      await sleep(ASK_AGAIN_MS);
    }
  };
}

/** The agent of a device to ask about its sessions: that of Claude Code, or any agent when the device has none for it. */
async function projectPeer(config: Config, device: string, agents: AgentView[], replyMs: number, answerOf: ReturnType<typeof asker>) {
  const there = agents.filter((a) => !a.old && a.device === device);
  const peerIn = async (some: AgentView[]) => usable(device, (await otherDevices(config, some, Date.now() + replyMs)).get(device));
  const peer = await peerIn(there);
  if (there.length === 1) return peer;
  const name = await answerOf(peer, CLAUDE_AGENT);
  if (name === "-") return peer;
  const claude = there.filter((a) => a.agent === name);
  if (!claude.length) throw new Exit(EXIT.refused, errors.unavailable);
  return peerIn(claude);
}

function summaryOf(value: unknown): Summary | undefined {
  const s = value as Partial<Summary> | null;
  if (typeof s?.id !== "string" || !UUID.test(s.id) || typeof s.wake !== "boolean" || typeof s.persistent !== "boolean") return;
  return { id: s.id, program: s.program === "codex" ? "codex" : "claude", persistent: s.persistent, wake: s.wake, name: shortName(s.name), status: shortStatus(s.status), maybeClosed: s.maybeClosed === true || undefined };
}

const lineFor = (s: Summary) =>
  `- ${s.name === null ? "A session without a name" : JSON.stringify(s.name)}  ${PROGRAMS[s.program]}${s.status ? ` (${s.status})` : ""}  ${s.maybeClosed ? "Can be closed." : s.wake ? "Wake available." : "No idle wake hook."}\n  ID: ${s.id}`;

const lineForMore = (more: number) => `${more} more ${more === 1 ? "session is" : "sessions are"} open.\nTo find one, add --session with a part of its name.`;

/** Looks up the open Claude Code and Codex sessions of another device: those in a project, those with a name, or all that are open. */
export async function lookupSessions(config: Config, device: string, args: Args, connect: boolean) {
  const name = flag(args, "project");
  const wanted = flag(args, "session");
  const session = wanted !== undefined && UUID.test(wanted) ? wanted : undefined;
  const title = session === undefined ? wanted : undefined;
  const fresh = flag(args, "new") === "true";
  const normalTrust = askedTrust(args) === "normal" || undefined;
  const wait = Number(flag(args, "wait") ?? (connect ? MOST_APPROVAL_SECONDS : 5));
  if (!AGENT_NAME.test(device) || device === config.device || (name === undefined ? connect && wanted === undefined : !projectName.test(name)) ||
      (title !== undefined && (cleanName(title) === null || title.length > TITLE_CHARS)) || !Number.isInteger(wait) || (!connect && (wait < 1 || wait > MOST_APPROVAL_SECONDS)) ||
      [...args.flags.values()].some((values) => values.length !== 1)) {
    throw new Exit(EXIT.usage, `Give one remote device, and one project name or one session.\nA session is its ID, or its name of up to ${TITLE_CHARS} characters.\nFor a list, --wait takes 1 to 120 seconds.`);
  }
  if (fresh && wanted !== undefined) throw new Exit(EXIT.usage, "Use --new or --session, not both.");
  if (fresh && name === undefined) throw new Exit(EXIT.usage, "Use --new with --project.");
  const me = await whoAmI(config);
  const replyMs = connect ? 8000 : Math.min(wait, 10) * 1000;
  const answerOf = asker(config, device, replyMs, Date.now() + Math.min(wait, MOST_APPROVAL_SECONDS) * 1000);
  const peer = await projectPeer(config, device, me.agents, replyMs, answerOf);
  const byName = name === undefined || title !== undefined || (wanted !== undefined && !connect);
  const codex = byName || session !== undefined || undefined;
  const query = JSON.stringify({ op: byName ? "claude-session" : "claude-project", name, connect, full: !normalTrust, normalTrust, session, title, new: fresh || undefined, codex });
  const reply = await answerOf(peer, query, byName ? new Exit(EXIT.network, `No reply from ${device}.\nAn older Modelhum there cannot find a session by its name.\n\nTo update it, run on ${device}:\n  ${COMMAND} update\n\nIf it is up to date, check its watcher and remote session settings.`) : undefined);
  const invalid = () => new Exit(EXIT.refused, "The remote device did not confirm the project or session.");
  const outdated = () => new Exit(EXIT.refused, `Modelhum on ${device} cannot start a new session while others are open.\n\nTo update it, run on ${device}:\n  ${COMMAND} update`);
  let value;
  try { value = JSON.parse(reply); } catch { throw invalid(); }
  const onlyClaude = codex && value?.findsCodex !== true ? `Modelhum on ${device} finds only Claude Code sessions.\nTo find Codex sessions too, update it. Run on ${device}:\n  ${COMMAND} update` : undefined;
  const incomplete = value?.incomplete === true;
  const howToFind = onlyClaude ?? (incomplete ? SEARCH_INCOMPLETE : value?.searchesCodex === true ? "Check the name in Claude Code or Codex on that computer." : WHEN_CODEX_SHOWS);
  if (value?.error === "unavailable" && codex) throw new Exit(EXIT.refused, onlyClaude ? `No Claude Code agent is set up on ${device}.\n${onlyClaude}` : `No Claude Code or Codex agent is set up on ${device}.`);
  if (value?.error === "missing" && codex) throw new Exit(EXIT.refused, `No ${onlyClaude ? "open Claude Code" : "Claude Code or Codex"} session on ${device} has this name or ID.\n${howToFind}\n\nTo see the open sessions, run:\n  ${COMMAND} sessions --device ${device}`);
  if (typeof value?.error === "string" && Object.hasOwn(errors, value.error)) throw new Exit(EXIT.refused, errors[value.error as keyof typeof errors]);
  if (!Array.isArray(value?.sessions) || value.sessions.length > MOST_SESSIONS || typeof value.canStart !== "boolean") throw invalid();
  const sessions = value.sessions.map(summaryOf).filter((s: Summary | undefined) => s !== undefined);
  if (sessions.length !== value.sessions.length) throw invalid();
  const { canStart, channel, existing } = value;
  const info: Lookup = { onlyClaude, howToFind, incomplete, sessions, canStart, more: Number.isInteger(value.more) && value.more > 0 ? value.more : 0, channel, session: value.session, existing, desktop: value.desktop === true };
  // A client before 0.65 ignores the request for a new session, and selects one that is open.
  if (fresh && (value.error === "choose" || info.session !== undefined)) throw outdated();
  if (value.error === "choose") throw new Exit(EXIT.refused, `${incomplete ? "Codex did not give its full list of sessions, so another session can match this name." : `Several sessions match this ${byName ? "name" : "project"}.`}\nChoose a session with --session${byName ? " and its ID" : ", or start another one with --new"}.\n${[...info.sessions.map(lineFor), ...(info.more ? [lineForMore(info.more)] : [])].join("\n")}`);
  if (value.error !== undefined) throw invalid();
  if (connect) {
    if (typeof info.channel !== "string" || !THREAD_ID.test(info.channel) || (session && session !== info.session) ||
        (info.session === undefined ? (byName || !info.canStart || (!fresh && info.sessions.length) || info.existing) :
          !info.sessions.some((s) => s.id === info.session))) throw invalid();
    if (info.existing) {
      const held = endFor(loadEnds(), info.channel, config, sessionHere());
      if (!held || fullTrust(held, config) !== !normalTrust || held.session !== sessionHere() || held.peer !== peer.address || !held.peerKeys || !sameKeys(held.peerKeys, peer.keys)) throw invalid();
      const { channels } = await listChannelsAndRooms(config);
      if (!channels.some((c) => c.thread === info.channel && c.closesAt === null)) throw invalid();
    } else if (loadEnds().some((e) => e.channel === info.channel)) throw invalid();
  }
  if (!connect || info.sessions.find((s) => s.id === info.session)?.program !== "codex") return { ...info, peer };
  // The Codex session acts as an agent of its own, so the request goes there.
  const there = me.agents.filter((a) => !a.old && a.device === device && a.agent === value.agent);
  if (value.agent === undefined) return { ...info, peer };
  if (there.length !== 1) throw invalid();
  return { ...info, peer: usable(device, (await otherDevices(config, there, Date.now() + replyMs)).get(device)) };
}

export async function listRemoteSessions(args: Args) {
  only(args, ["device", "project", "session", "json", "wait"]);
  const device = flag(args, "device");
  if (!device || args.positional.length) throw new Exit(EXIT.usage, `usage: ${COMMAND} sessions --device <device> [--project <name>] [--session <name or ID>] [--wait <1-120>] [--json]`);
  const { sessions, canStart, more, onlyClaude, howToFind, incomplete } = await lookupSessions(await ready(), device, args, false);
  if (onlyClaude) process.stderr.write(`${onlyClaude}\n\n`);
  if (incomplete) process.stderr.write(`${SEARCH_INCOMPLETE}\n\n`);
  if (flag(args, "json") === "true") return out(JSON.stringify({ device, project: flag(args, "project"), sessions: sessions.map(({ program, ...s }) => ({ ...s, harness: program })), canStart, more: more || undefined, incomplete: incomplete || undefined }));
  const inProject = args.flags.has("project");
  if (!sessions.length && args.flags.has("session")) return out(`No session has this name or ID.${onlyClaude || incomplete ? "" : `\n${howToFind}`}`);
  if (!sessions.length && !inProject) return out(`No Claude Code${onlyClaude ? "" : " or Codex"} session is open there.${onlyClaude ? "" : `\n${HOW_TO_FIND_CODEX}`}`);
  if (!sessions.length) return out(canStart ? "This project has no open Claude Code session.\nA new session can start there." : "No session or project matches this name.");
  out(inProject ? "These sessions match the project." : sessions.some((s) => s.maybeClosed) ? `These AI sessions on ${device} match.` : `These AI sessions are open on ${device}.`);
  for (const s of sessions) out(lineFor(s));
  if (sessions.some((s) => s.maybeClosed)) out(MAYBE_CLOSED);
  if (more) out(lineForMore(more));
}
