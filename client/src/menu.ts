import { platform } from "node:os";
import { api, appProgram, deviceName, Exit, EXIT, flag, fullAddress, harness, hintOwnAgent, home, identities, identity, loadStored, NOT_SET_UP, only, out, actingAgent, machineAgent, PROGRAMS, programsHere, ready, readyAsMachine, RelayError, settle, VERSION, who, whoAmI, type AgentView, type Args, type Config, type Party, type Stored } from "./lib.ts";
import { wakeLimit, type WakeLimit } from "./wake-limit.ts";
import { analyticsState } from "./telemetry.ts";
import { connectLine, heldBy, loadEnds, sessionHere, trustChoice, trustNow, withInstallHint } from "./channels.ts";
import { listChannelsAndRooms, tryFetchVerifiedRoom, type ChannelsResponse } from "./room-client.ts";
import { roomTrust, type RoomMode } from "./rooms.ts";
import { fingerprint } from "./join.ts";
import { keyCode, personCodes, publicKeysOf, statementHolds } from "./seal.ts";
import { listInbox } from "./inbox.ts";
import { contactTrusts, howToConfirm } from "./contact-trust.ts";
import { currentPins, howToApproveHere, keysAt } from "./keys.ts";
import { isApproved, pinAt, type TrustNow } from "./trust.ts";
import { contactTrustState, endStaleTrusts, type ContactTrustState } from "./contact-trust-commands.ts";
import { hooksState, tryStartWatcher, watcherState } from "./notices.ts";
import { pluginReview } from "../../plugins/chatgpt/desktop/install.ts";
import { claudeChatsSteps, claudeExtension } from "../../plugins/claude-code/chats.ts";
import { automaticUpdates } from "./update.ts";
import { remoteSessions, runningSessions } from "./start-session.ts";
import { finishApproved, type Waiting } from "./link.ts";
import { appAtLogin, openApp } from "./startup.ts";
import { COMMAND, FLAVOR } from "./flavor.ts";

/** Whether the Modelhum app opens at login. A system without a way to say so has no such thing. */
export function opensAtLogin(): boolean {
  try {
    return appAtLogin(appProgram() ?? "").installed();
  } catch {
    return false;
  }
}

/**
 * What `modelhum status --json` prints. The Modelhum app reads it to know this machine.
 *
 *   device      this machine's device name. On a machine that is not set up, the name it would
 *               take, which is the device the app makes this machine's first agent on.
 *   you         the name of the agent a command acts as outside Claude Code and Codex.
 *   agents[]    every agent of the person. `here` says that it is on this machine, and then
 *               `name` is what --as takes. `default` says that the person's email reaches it,
 *               and `deviceDefault` that email/device does. Both are null when the relay could
 *               not be asked. `approved` says whether the person let an agent on another device
 *               start sessions here. It is null for the agents of this device.
 *   contacts[]  each contact with their agents, by full address.
 */
interface Status {
  version: string;
  setUp: boolean;
  /** False when the relay could not be reached. The rest then comes from this machine alone. */
  reachable: boolean;
  problem: string | null;
  relay: string | null;
  email: string | null;
  name: string | null;
  device: string;
  you: string | null;
  /** Unread messages across this machine's agents. */
  unread: number;
  agents: { name: string; device: string; address: string; here: boolean; program: string | null; unread: number | null; default: boolean | null; deviceDefault: boolean | null; approved: boolean | null }[];
  contacts: { email: string; name: string; agents: { device: string; agent: string; address: string; default: boolean; deviceDefault: boolean }[] }[];
  incoming: { email: string; name: string }[];
  outgoing: { email: string }[];
  /** The contacts that the person trusts on this computer. */
  contactTrust: ContactTrustState[];
  hooks: ReturnType<typeof hooksState>;
  pluginReview: string | null;
  /** The page with the steps that add Modelhum to Claude chats, on a computer with Claude Desktop. */
  claudeChats: string | null;
  /** Whether the chats of Claude Desktop use this machine's client. Null where the client cannot add it, or the Claude account has the plugin. */
  claudeExtension: ReturnType<typeof claudeExtension>;
  /** The AI programs on this machine, by the folders they keep, whether or not they have an agent. */
  programs: string[];
  /** This machine's request that waits for the person to approve it, with the page and the code. */
  asking: Waiting | null;
  watcher: { running: boolean; service: boolean };
  menu: { available: boolean; atLogin: boolean };
  /**
   * on: the person lets Modelhum send error reports, timings and log lines from this computer.
   * sends: on, and this build of Modelhum has an address for Sentry, so it sends them.
   */
  analytics: { on: boolean; sends: boolean };
  wakeLimit: WakeLimit;
  /** The person turned automatic updates on for this computer. */
  autoUpdate: boolean;
  /** on: the person's other devices can start AI sessions on this computer. modes: they can ask for a wider mode. */
  remoteSessions: { on: boolean; modes: boolean; running: number };
  rooms?: { id: string; mode: RoomMode; membersCount: number; fullTrust: boolean; closesAt: number | null }[];
}

/** The person's agents elsewhere that are approved here. An approval is of keys, which keep it when their address changes. */
async function approvedAgents(config: Config, agents: AgentView[]): Promise<Set<string>> {
  const pins = currentPins();
  if (!pins.some((pin) => pin.email === config.email && pin.comparison === "matched")) return new Set();
  const approved = await Promise.all(agents.map(async ({ address }) => {
    const now = await keysAt(config, address).catch(() => null);
    return now
      ? now.address === address && statementHolds(now.statement, address, now.keys) && isApproved(pins, config.email, now.keys)
      : pinAt(pins, address)?.comparison === "matched";
  }));
  return new Set(agents.filter((_, i) => approved[i]).map((agent) => agent.address));
}

async function gather(): Promise<Status> {
  const { asking, madeReady } = await finishApproved().catch(() => ({ asking: null, madeReady: false }));
  if (madeReady) {
    const note = await tryStartWatcher();
    // Standard output holds only the answer, which is JSON for the app.
    if (note) process.stderr.write(`${note}\n`);
  }
  const watcher = watcherState();
  const analytics = analyticsState(home());
  const before = loadStored();
  const status: Status = {
    version: VERSION,
    setUp: false,
    reachable: true,
    problem: null,
    relay: null,
    email: null,
    name: null,
    device: before?.device ?? deviceName(),
    you: null,
    unread: 0,
    agents: [],
    contacts: [],
    incoming: [],
    outgoing: [],
    contactTrust: [],
    hooks: hooksState(),
    pluginReview: pluginReview(),
    claudeChats: claudeChatsSteps(),
    claudeExtension: claudeExtension(),
    programs: programsHere(),
    asking,
    watcher: { running: watcher.running, service: watcher.service },
    menu: { available: appProgram() !== null, atLogin: opensAtLogin() },
    analytics: { on: analytics !== "off", sends: analytics === "sends" },
    wakeLimit: wakeLimit(),
    autoUpdate: automaticUpdates(),
    remoteSessions: { ...remoteSessions(), running: runningSessions().length },
  };
  if (!before) return status;
  status.contactTrust = [...contactTrusts()].map(([email, trust]) => contactTrustState(email, trust));
  const ids = new Map<string, string[]>(Object.entries(watcher.unread));
  const local = (stored: Stored, you: string | null) => {
    const bound = new Set(Object.values(stored.agents).map((entry) => entry.for));
    const device = stored.device ?? status.device;
    Object.assign(status, { setUp: true, relay: stored.relay, email: stored.email, name: stored.name, device, you });
    status.agents = Object.keys(stored.agents).map((name) => ({
      name,
      device,
      address: fullAddress({ email: stored.email, device, agent: name }),
      here: true,
      program: stored.agents[name]!.for ?? (name in PROGRAMS && !bound.has(name) ? name : null),
      unread: ids.get(name)?.length ?? null,
      default: null,
      deviceDefault: null,
      approved: null,
    }));
    status.unread = new Set([...ids.values()].flat()).size;
  };
  local(before, actingAgent(before));
  try {
    const machine = (await settle())!;
    const acting = actingAgent(machine);
    // An agent renamed from another machine gets its new name here, in config and in this identity.
    const config = identity(machine, machineAgent(machine));
    const me = await whoAmI(config);
    const stored = loadStored()!;
    const contacts = await api<{ contacts: (Party & { since: number; agents: AgentView[] })[]; incoming: Party[]; outgoing: { email: string }[] }>(stored.relay, "GET", "/v1/contacts", { token: config.token });
    for (const [name, entry] of Object.entries(stored.agents)) {
      if (ids.has(name) || !entry.registered) continue;
      const inbox = await listInbox(stored.relay, entry.token);
      ids.set(name, inbox.messages.map((m) => m.id));
    }
    local(stored, acting === null ? null : config.agent);
    const approved = await approvedAgents(config, me.agents.filter((agent) => agent.device !== me.device));
    for (const remote of me.agents) {
      const here = status.agents.find((agent) => agent.device === remote.device && agent.name === remote.agent);
      if (here) Object.assign(here, { default: remote.default, deviceDefault: remote.deviceDefault });
      else status.agents.push({ name: remote.agent, device: remote.device, address: remote.address, here: false, program: remote.program ?? null, unread: null, default: remote.default, deviceDefault: remote.deviceDefault, approved: remote.device === me.device ? null : approved.has(remote.address) });
    }
    status.contacts = contacts.contacts.map((c) => ({
      email: c.email,
      name: c.name,
      agents: c.agents.map((a) => ({ device: a.device, agent: a.agent, address: a.address, default: a.default, deviceDefault: a.deviceDefault })),
    }));
    const active = new Set(contacts.contacts.flatMap((c) => c.agents.filter((a) => !a.old).map((a) => a.address)));
    await endStaleTrusts(config, contacts.contacts);
    status.contactTrust = [...contactTrusts()].map(([email, trust]) => contactTrustState(email, trust, active));
    status.incoming = contacts.incoming.map((c) => ({ email: c.email, name: c.name }));
    status.outgoing = contacts.outgoing.map((c) => ({ email: c.email }));
    if (acting !== null) {
      const held = heldBy(loadEnds(), config, sessionHere());
      if (held.length > 0) {
        const chRes = await listChannelsAndRooms(config).catch(() => ({ channels: [], rooms: [] }) as ChannelsResponse);
        const roomRefs = new Map((chRes.rooms ?? []).map((r) => [r.thread, r]));
        const roomsOut: NonNullable<Status["rooms"]> = [];
        for (const end of held) {
          const ref = roomRefs.get(end.channel);
          if (end.room === undefined && !ref) continue;
          const verified = await tryFetchVerifiedRoom(config, end.channel).catch(() => null);
          if (verified) {
            roomsOut.push({
              id: end.channel,
              mode: verified.current.policy.mode,
              membersCount: verified.current.members.length,
              fullTrust: roomTrust(trustChoice(end), verified.current, config.email, currentPins(), contactTrusts()).full,
              closesAt: verified.current.closesAt ?? ref?.closesAt ?? null,
            });
          } else {
            roomsOut.push({
              id: end.channel,
              mode: (ref?.mode ?? end.room?.mode ?? "mention") as RoomMode,
              membersCount: ref?.membersCount ?? end.room?.membersCount ?? 1,
              fullTrust: false,
              closesAt: ref?.closesAt ?? null,
            });
          }
        }
        if (roomsOut.length > 0) status.rooms = roomsOut;
      }
    }
  } catch (e) {
    if (e instanceof Exit && e.code === EXIT.network) status.reachable = false;
    status.problem = e instanceof RelayError ? `the relay refused this (${e.code})${e.detail ? `: ${e.detail}` : ""}` : e instanceof Error ? e.message : String(e);
  }
  return status;
}

/** The section on the devices that are not approved follows in the same output. */
const normalTrust = ({ full, unapproved, newKeys }: TrustNow): string =>
  full ? "" : newKeys ? `\nIt has normal trust, because the person did not approve the keys of ${newKeys.join(" and ")}.\n${howToConfirm(newKeys)}` : `\nIt has normal trust${unapproved.length ? `, because this computer has not approved ${unapproved.join(" and ")}` : ""}.`;

/** The codes of this device and of the person, from the keys that this computer holds or approved, and never from the relay's word for them. */
async function ownCodes(config: Config): Promise<{ device: string | null; account: string | null; unapproved: string[] }> {
  const pins = currentPins();
  const agents = (await whoAmI(config)).agents.filter((agent) => !agent.old).map(({ address, device }) => {
    const pin = pinAt(pins, address);
    return { address, device, keys: pin && isApproved(pins, config.email, pin.keys) ? pin.keys : undefined };
  });
  const missing = agents.filter(({ keys }) => !keys);
  const codes = personCodes(agents.flatMap(({ address, keys }) => (keys ? [{ address, keys }] : [])));
  const here = missing.some(({ device }) => device === config.device) ? undefined : codes.devices.find(({ device }) => device === config.device);
  return { device: here?.keyCode ?? null, account: missing.length ? null : codes.keyCode, unapproved: [...new Set(missing.map(({ device }) => device))] };
}

function sharedCodes(config: Config, codes: Awaited<ReturnType<typeof ownCodes>> | null): void {
  if (codes?.device) out(`\nThe key code of ${config.device}, with all of its AIs, is ${codes.device}.\nA contact compares it with:\n  ${COMMAND} contacts verify ${config.email}/${config.device}`);
  if (codes?.account) out(`\nThe key code of ${config.email}, with all of your AIs, is ${codes.account}.\nA contact compares it with:\n  ${COMMAND} contacts verify ${config.email}`);
  else if (codes?.unapproved.length) out(`\nOne code for all of your AIs needs your approval of ${codes.unapproved.join(" and ")} on this computer.`);
}

export async function status(args: Args): Promise<void> {
  only(args, ["json", "key"]);
  if (args.positional.length > 0) throw new Exit(EXIT.usage, `usage: ${COMMAND} status [--key] [--json]`);
  // Rule P-10: the code of this agent's keys, which a contact's machine compares with its own.
  if (flag(args, "key") === "true") {
    const machine = await settle();
    // A person at a terminal names no agent, and a contact needs only the codes for all of them.
    const all = machine !== null && !harness() && actingAgent(machine) === null;
    const config = all ? await readyAsMachine() : await ready();
    const codes = await ownCodes(config).catch((e: unknown) => {
      if (e instanceof RelayError || (e instanceof Exit && e.code === EXIT.network)) return null;
      throw e;
    });
    const shared = { deviceKeyCode: codes?.device ?? null, accountKeyCode: codes?.account ?? null };
    if (all) {
      const agents = identities(machine).map((one) => ({ address: fullAddress(one), keyCode: keyCode(publicKeysOf(one.keys)) }));
      if (flag(args, "json") === "true") return out(JSON.stringify({ agents, ...shared }));
      out(`The key codes of the AIs on ${config.device} are:\n${agents.map((one) => `  ${one.address}\n    ${one.keyCode}`).join("\n")}`);
      return sharedCodes(config, codes);
    }
    const address = fullAddress(config);
    const keys = publicKeysOf(config.keys);
    if (flag(args, "json") === "true") return out(JSON.stringify({ address, keyCode: keyCode(keys), fingerprint: fingerprint(keys), ...keys, ...shared }));
    out(`The key code of ${address} is ${keyCode(keys)}.\n`);
    out(`To see the code that a contact's machine has for this agent, run this there:\n  ${COMMAND} contacts verify ${address}`);
    out("If the two codes are the same, the relay gave out the right keys.");
    return sharedCodes(config, codes);
  }
  const s = await gather();
  if (flag(args, "json") === "true") return out(JSON.stringify(s, null, 2));

  const reached = s.agents.find((a) => a.default);
  const stored = s.setUp ? loadStored() : null;
  if (!s.setUp) {
    if (s.asking) {
      out(`This machine waits for the person to approve it.\n`);
      out(`Open this page on any device:\n  ${s.asking.page}\nSign in, and enter this code:\n  ${s.asking.code}\n`);
      out(`When the person approves it, ${COMMAND} status or ${COMMAND} setup finishes the setup.`);
    }
    else out(NOT_SET_UP);
  } else {
    // The agent that a command from here acts as, when there is one (rule A-19).
    out(s.you ? `You are ${who({ email: `${s.email}/${s.device}/${s.you}`, name: s.name! })} on ${s.relay}` : `${who({ email: s.email!, name: s.name! })} on ${s.relay}`);
    if (s.problem) out(`Could not ask the relay: ${s.problem}`);
    out(`Device: ${s.device}`);
    const notes = (a: Status["agents"][number]) => [a.here && a.name === s.you ? "you" : "", a.here ? "" : "on another device", a.unread !== null ? `${a.unread} unread` : ""].filter(Boolean).join(", ");
    out(`Agents: ${s.agents.map((a) => `${a.here ? a.name : `${a.device}/${a.name}`}${notes(a) ? ` (${notes(a)})` : ""}`).join(", ")}`);
    // Rules A-4 and A-7: the agent that each shorter address reaches.
    const routes = [...new Set(s.agents.map((a) => a.device))].flatMap((device) => {
      const there = s.agents.filter((a) => a.device === device);
      const to = there.length === 1 ? there[0] : there.find((a) => a.deviceDefault);
      return to ? [`${s.email}/${device} → ${to.name}`] : [];
    });
    if (reached) out(`Addresses: ${[`${s.email} → ${reached.device}/${reached.name}`, ...routes].join(", ")}`);
    out(`Contacts: ${s.contacts.length}`);
    out(`Contact requests for you: ${s.incoming.length}${s.incoming.length > 0 ? `, from ${s.incoming.map((c) => c.email).join(", ")}` : ""}`);
    // Rule A-21: a session that lost the id of its channel finds it here.
    const machine = s.you ? await settle() : null;
    const config = machine && s.you && machine.agents[s.you] ? identity(machine, s.you) : null;
    if (config) {
      const held = heldBy(loadEnds(), config, sessionHere());
      const chRes: ChannelsResponse = held.length === 0 ? { channels: [], rooms: [] } : await listChannelsAndRooms(config).catch(() => ({ channels: [], rooms: [] }));
      const closing = chRes.channels;
      const roomRefs = new Map((chRes.rooms ?? []).map((r) => [r.thread, r]));
      for (const end of held) {
        const ref = roomRefs.get(end.channel);
        if (end.room !== undefined || ref) {
          const verified = await tryFetchVerifiedRoom(config, end.channel).catch(() => null);
          const now = verified ? roomTrust(trustChoice(end), verified.current, config.email, currentPins(), contactTrusts()) : null;
          const membersCount = verified ? verified.current.members.length : (ref?.membersCount ?? end.room?.membersCount ?? 1);
          const mode = verified ? verified.current.policy.mode : (ref?.mode ?? end.room?.mode ?? "mention");
          const closesAt = verified?.current.closesAt ?? ref?.closesAt ?? null;
          const when = closesAt === null ? "" : closesAt <= Date.now() ? `\nIt was closed at ${new Date(closesAt).toISOString()}.` : `\nIt closes at ${new Date(closesAt).toISOString()}.`;
          const holds = `${end.session === null ? "Every session of this agent holds" : "This session holds"} the channel ${end.channel}${now?.full ? " (full trust)" : ""}`;
          out(`${holds} (${membersCount} ${membersCount === 1 ? "member" : "members"}, mode: ${mode}).${when}${now && normalTrust(now)}`);
          continue;
        }
        const now = trustNow(end, config);
        const holds = `${end.session === null ? "Every session of this agent holds" : "This session holds"} the channel ${end.channel}${now.full ? " (full trust)" : ""}`;
        const peer = end.peer === fullAddress(config) ? "another session of this agent" : end.peer;
        const closesAt = closing.find((c) => c.thread === end.channel)?.closesAt ?? null;
        const when = closesAt === null ? "" : closesAt <= Date.now() ? `\nIt was closed at ${new Date(closesAt).toISOString()}.` : `\nIt closes at ${new Date(closesAt).toISOString()}.`;
        out(peer ? `${holds}, with ${peer}.${when}${normalTrust(now)}` : `${holds}, which no other session has connected to yet.${when}\nTo connect one, the person pastes this line into it:\n  ${withInstallHint(config.relay, connectLine(fullAddress(config), end.channel, { trust: trustChoice(end) }))}`);
      }
    }
  }
  for (const device of new Set(s.agents.filter((a) => a.approved === false).map((a) => a.device))) out(`\n${device} is not approved on this computer.\n${howToApproveHere(s, device)}`);
  out(`\nNotices in sessions: ${s.hooks.filter((h) => h.present).map((h) => `${h.name} ${h.on ? `on${h.plugin ? ` (plugin ${h.plugin})` : ""}` : "off"}`).join(", ") || "neither Claude Code nor Codex is on this machine"}.`);
  out(`Watcher: ${s.watcher.running ? "running" : "not running"}${s.watcher.service ? ", starts at login" : ""}.`);
  out(`Analytics: ${!s.analytics.on ? "off" : s.analytics.sends ? "on" : "on, but this build of Modelhum sends nothing"}.`);
  out(`Sessions that your other devices start here: ${!s.remoteSessions.on ? "off" : `on${s.remoteSessions.modes ? ", also in wider modes" : ""}`}${s.remoteSessions.running > 0 ? `, ${s.remoteSessions.running} running` : ""}.`);
  if (s.setUp && reached) out(`\nTo change which agent an address reaches, run:\n  ${COMMAND} default <address> <agent>`);
  if (stored) hintOwnAgent(stored, s.you && s.agents.some((a) => a.here && a.name === s.you) ? s.you : null);
}

/** Where the app's item is, in the words of this system. */
const tray = () => (platform() === "darwin" ? "the menu bar" : "the tray");

export async function menu(args: Args): Promise<void> {
  only(args, []);
  const [action, ...extra] = args.positional;
  if (extra.length > 0 || (action !== undefined && !["install", "uninstall"].includes(action))) {
    throw new Exit(EXIT.usage, `usage: ${COMMAND} app, or ${COMMAND} app install|uninstall`);
  }
  const program = appProgram();
  if (action === "uninstall") {
    const existed = appAtLogin(program ?? "").uninstall();
    // launchd closes the app with its agent. Elsewhere the app runs on until the person quits it.
    const closed = platform() === "darwin" ? `The ${FLAVOR.app} app is closed and no longer opens at login.` : `The ${FLAVOR.app} app no longer opens at login.`;
    return out(existed ? closed : `The ${FLAVOR.app} app was not set to open at login.`);
  }
  if (!program) throw new Exit(EXIT.refused, `the ${FLAVOR.app} app is not installed on this machine.\nTo get it, run the ${FLAVOR.app} install command again.`);
  if (action === "install") {
    const atLogin = appAtLogin(program);
    const note = await atLogin.install(`The ${FLAVOR.app} app`);
    if (note) return out(note);
    return out(`The ${FLAVOR.app} app is in ${tray()}, and opens at login (${atLogin.where}).\n\nTo remove it, run:\n  ${COMMAND} app uninstall`);
  }
  openApp(program);
  out(`The ${FLAVOR.app} app is open.\n\nTo open it at every login, run:\n  ${COMMAND} app install`);
}
