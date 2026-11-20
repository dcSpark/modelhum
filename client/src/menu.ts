// `handoff status` says in one answer how this machine is set up: the person, the device, their
// agents, contacts and waiting requests, and whether sessions hear notices. With --json it is
// what the Handoff app reads about this machine. It carries counts, names, and addresses, and no
// message text.
//
// `handoff app` opens the Handoff app on macOS, which lives in the menu bar, or makes it open
// at login.

import { spawn } from "node:child_process";
import { existsSync, mkdirSync, rmSync } from "node:fs";
import { homedir, platform, userInfo } from "node:os";
import { dirname, join } from "node:path";
import { api, appProgram, deviceName, Exit, EXIT, flag, fullAddress, hintOwnAgent, identity, loadStored, NOT_SET_UP, only, out, actingAgent, machineAgent, plural, PROGRAMS, programsHere, ready, RelayError, settle, unmarked, VERSION, who, whoAmI, writeAtomic, type AgentView, type Args, type Party, type Stored } from "./lib.ts";
import { heldBy, loadEnds, sessionHere } from "./channels.ts";
import { keyCode, publicKeysOf } from "./seal.ts";
import { listInbox } from "./inbox.ts";
import { hooksState, launchdStart, run, watcherState, xml } from "./notices.ts";
import { finishApproved, type Waiting } from "./link.ts";

const MENU_LABEL = "io.dcspark.handoff.menu";
const menuPlist = () => join(homedir(), "Library", "LaunchAgents", `${MENU_LABEL}.plist`);

/**
 * What `handoff status --json` prints. The Handoff app reads it to know this machine.
 *
 *   device      this machine's device name. On a machine that is not set up, the name it would
 *               take, which is the device the app makes this machine's first agent on.
 *   you         the name of the agent a command acts as outside Claude Code and Codex.
 *   agents[]    every agent of the person. `here` says that it is on this machine, and then
 *               `name` is what --as takes. `default` says that the person's email reaches it,
 *               and `deviceDefault` that email/device does. Both are null when the relay could
 *               not be asked.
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
  agents: { name: string; device: string; address: string; here: boolean; program: string | null; unread: number | null; default: boolean | null; deviceDefault: boolean | null }[];
  contacts: { email: string; name: string; agents: { device: string; agent: string; address: string; default: boolean; deviceDefault: boolean }[] }[];
  incoming: { email: string; name: string }[];
  outgoing: { email: string }[];
  hooks: ReturnType<typeof hooksState>;
  /** The AI programs on this machine, by the folders they keep, whether or not they have an agent. */
  programs: string[];
  /** This machine's request that waits for the person to approve it, with the page and the code. */
  asking: Waiting | null;
  watcher: { running: boolean; service: boolean };
  menu: { available: boolean; atLogin: boolean };
}

async function gather(): Promise<Status> {
  // A setup that stopped waiting finishes here once the person approved it (rule A-18).
  const asking = await finishApproved().catch(() => null);
  const watcher = watcherState();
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
    hooks: hooksState(),
    programs: programsHere(),
    asking,
    watcher: { running: watcher.running, service: watcher.service },
    menu: { available: platform() === "darwin" && appProgram() !== null, atLogin: platform() === "darwin" && existsSync(menuPlist()) },
  };
  if (!before) return status;
  const ids = new Map<string, string[]>(Object.entries(watcher.unread));
  // What this machine knows by itself, which is all there is when the relay is out of reach.
  const local = (stored: Stored, you: string | null) => {
    // The program whose commands act as an agent: the one it is bound to, or the one it is named
    // after when no other agent here is bound to that program. This is how a command picks too.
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
    // A name that was changed from another machine is in config.json by now.
    const stored = loadStored()!;
    const contacts = await api<{ contacts: (Party & { agents: AgentView[] })[]; incoming: Party[]; outgoing: { email: string }[] }>(stored.relay, "GET", "/v1/contacts", { token: config.token });
    // What each agent on this machine has unread: from the watcher when it runs, else from the relay.
    for (const [name, entry] of Object.entries(stored.agents)) {
      if (ids.has(name) || !entry.registered) continue;
      const inbox = await listInbox(stored.relay, entry.token);
      ids.set(name, inbox.messages.map((m) => m.id));
    }
    local(stored, acting === null ? null : config.agent);
    for (const remote of me.agents) {
      const here = status.agents.find((agent) => agent.device === remote.device && agent.name === remote.agent);
      if (here) Object.assign(here, { default: remote.default, deviceDefault: remote.deviceDefault });
      else status.agents.push({ name: remote.agent, device: remote.device, address: remote.address, here: false, program: null, unread: null, default: remote.default, deviceDefault: remote.deviceDefault });
    }
    status.contacts = contacts.contacts.map((c) => ({
      email: c.email,
      name: c.name,
      agents: c.agents.map((a) => ({ device: a.device, agent: a.agent, address: a.address, default: a.default, deviceDefault: a.deviceDefault })),
    }));
    status.incoming = contacts.incoming.map((c) => ({ email: c.email, name: c.name }));
    status.outgoing = contacts.outgoing.map((c) => ({ email: c.email }));
  } catch (e) {
    if (e instanceof Exit && e.code === EXIT.network) status.reachable = false;
    status.problem = e instanceof RelayError ? `the relay refused this (${e.code})${e.detail ? `: ${e.detail}` : ""}` : e instanceof Error ? e.message : String(e);
  }
  return status;
}

export async function status(args: Args): Promise<void> {
  only(args, ["json", "key"]);
  if (args.positional.length > 0) throw new Exit(EXIT.usage, "usage: handoff status [--key] [--json]");
  // Rule P-10: the code of this agent's keys, which a contact's machine compares with its own.
  if (flag(args, "key") === "true") {
    const config = await ready();
    const address = fullAddress(config);
    out(`The key code of ${address} is ${keyCode(publicKeysOf(config.keys))}.\n`);
    out(`To see the code that a contact's machine has for this agent, run this there:\n  handoff contacts verify ${address}`);
    out("If the two codes are the same, the relay gave out the right keys.");
    return;
  }
  const s = await gather();
  if (flag(args, "json") === "true") return out(JSON.stringify(s, null, 2));

  const reached = s.agents.find((a) => a.default);
  const stored = s.setUp ? loadStored() : null;
  if (!s.setUp) {
    if (s.asking) {
      out(`This machine waits for the person to approve it.\n`);
      out(`Open this page on any device:\n  ${s.asking.page}\nSign in, and enter this code:\n  ${s.asking.code}\n`);
      out("When the person approves it, handoff status or handoff setup finishes the setup.");
    }
    else out(NOT_SET_UP);
  } else {
    // The agent that a command from here acts as, when there is one (rule A-19).
    out(s.you ? `You are ${who({ email: `${s.email}/${s.device}/${s.you}`, name: s.name! })} on ${s.relay}` : `${who({ email: s.email!, name: s.name! })} on ${s.relay}`);
    if (s.problem) out(`Could not ask the relay: ${s.problem}`);
    out(`Device: ${s.device}`);
    // An agent on this machine is listed by its name, and one elsewhere with its device.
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
      const closing = held.length === 0 ? [] : (await api<{ channels: { thread: string; closesAt: number | null }[] }>(config.relay, "GET", "/v1/channels", { token: config.token }).catch(() => ({ channels: [] }))).channels;
      for (const end of held) {
        const holds = `${end.session === null ? "Every session of this agent holds" : "This session holds"} the channel ${end.channel}`;
        const peer = end.peer === fullAddress(config) ? "another session of this agent" : end.peer;
        const closesAt = closing.find((c) => c.thread === end.channel)?.closesAt ?? null;
        const when = closesAt === null ? "" : closesAt <= Date.now() ? `\nIt was closed at ${new Date(closesAt).toISOString()}.` : `\nIt closes at ${new Date(closesAt).toISOString()}.`;
        out(peer ? `${holds}, with ${peer}.${when}` : `${holds}, and has not heard from its other end yet.\nThe other session connects with:\n  handoff connect-to-channel ${fullAddress(config)} ${end.channel}`);
      }
    }
  }
  out(`\nNotices in sessions: ${s.hooks.filter((h) => h.present).map((h) => `${h.name} ${h.on ? "on" : "off"}`).join(", ") || "neither Claude Code nor Codex is on this machine"}.`);
  out(`Watcher: ${s.watcher.running ? "running" : "not running"}${s.watcher.service ? ", starts at login" : ""}.`);
  if (s.setUp && reached) out("\nTo change which agent an address reaches, run:\n  handoff default <address> <agent>");
  if (stored) hintOwnAgent(stored, s.you && s.agents.some((a) => a.here && a.name === s.you) ? s.you : null);
}

function menuDefinition(program: string): string {
  const env = process.env.HANDOFF_HOME ? `  <key>EnvironmentVariables</key>\n  <dict>\n    <key>HANDOFF_HOME</key>\n    <string>${xml(process.env.HANDOFF_HOME)}</string>\n  </dict>\n` : "";
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${MENU_LABEL}</string>
  <key>ProgramArguments</key>
  <array>
${[program, "--background"].map((part) => `    <string>${xml(part)}</string>`).join("\n")}
  </array>
  <key>RunAtLoad</key>
  <true/>
  <key>ProcessType</key>
  <string>Interactive</string>
${env}</dict>
</plist>
`;
}

export async function menu(args: Args): Promise<void> {
  only(args, []);
  const [action, ...extra] = args.positional;
  if (extra.length > 0 || (action !== undefined && !["install", "uninstall"].includes(action))) {
    throw new Exit(EXIT.usage, "usage: handoff app, or handoff app install|uninstall");
  }
  if (platform() !== "darwin") throw new Exit(EXIT.refused, "the Handoff app is only for macOS.\nOn other systems, handoff status shows the same information.");
  const uid = process.getuid?.() ?? userInfo().uid;
  if (action === "uninstall") {
    run("launchctl", ["bootout", `gui/${uid}/${MENU_LABEL}`]);
    const existed = existsSync(menuPlist());
    rmSync(menuPlist(), { force: true });
    return out(existed ? "The Handoff app is closed and no longer opens at login." : "The Handoff app was not set to open at login.");
  }
  const program = appProgram();
  if (!program) throw new Exit(EXIT.refused, "the Handoff app is not installed on this machine.\nTo get it, run the Handoff install command again.");
  if (action === "install") {
    mkdirSync(dirname(menuPlist()), { recursive: true });
    writeAtomic(menuPlist(), menuDefinition(program), 0o644);
    if (!(await launchdStart(MENU_LABEL, menuPlist()))) {
      throw new Exit(EXIT.refused, `wrote ${menuPlist()}, but launchctl could not start it.\n\nTry:\n  launchctl bootstrap gui/${uid} ${menuPlist()}`);
    }
    return out(`The Handoff app is in the menu bar, and opens at login (${menuPlist()}).\n\nTo remove it, run:\n  handoff app uninstall`);
  }
  if (!process.env.HANDOFF_SERVICE_DRY_RUN) {
    const child = spawn(program, [], { stdio: "ignore", detached: true, env: unmarked() });
    child.on("error", () => {});
    child.unref();
  }
  out("The Handoff app is open.\n\nTo open it at every login, run:\n  handoff app install");
}
