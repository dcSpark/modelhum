// `handoff status` says in one answer how this machine is set up: the person, their agents,
// contacts and waiting requests, and whether sessions hear notices. With --json it is what the
// Handoff app reads about this machine. It carries counts, names, and addresses, and no message text.
//
// `handoff menu` opens the Handoff app on macOS, which lives in the menu bar, or makes it open
// at login.

import { spawn } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, rmSync } from "node:fs";
import { homedir, platform, userInfo } from "node:os";
import { dirname, join } from "node:path";
import { api, Exit, EXIT, flag, home, loadStored, NOT_SET_UP, only, out, pickAgent, plural, PROGRAMS, RelayError, VERSION, who, writeAtomic, type Args, type Party } from "./lib.ts";
import { hooksState, launchdStart, run, watcherState, xml } from "./notices.ts";

const MENU_LABEL = "io.dcspark.handoff.menu";
const menuPlist = () => join(homedir(), "Library", "LaunchAgents", `${MENU_LABEL}.plist`);

/** The Handoff app's program: where the installer puts the app, or where a person moved it. */
function menuProgram(): string | null {
  const inside = (app: string) => join(app, "Contents", "MacOS", "Handoff");
  // HANDOFF_APP names the app, and then nowhere else is looked at.
  if (process.env.HANDOFF_APP) return existsSync(inside(process.env.HANDOFF_APP)) ? inside(process.env.HANDOFF_APP) : null;
  const candidates = [
    inside(join(home(), "Handoff.app")),
    inside(join(homedir(), ".handoff", "Handoff.app")),
    inside(join(homedir(), "Applications", "Handoff.app")),
    inside("/Applications/Handoff.app"),
  ];
  return candidates.find((file): file is string => typeof file === "string" && existsSync(file)) ?? null;
}

/**
 * Asks the Handoff app on this Mac for something, through an address of its own that macOS
 * hands to it, starting the app if it is not open. Returns false where there is no app.
 * The app shows the person what was asked and does nothing until they agree.
 */
export function askApp(request: string): boolean {
  const address = `io.dcspark.handoff://${request}`;
  // Tests read what was asked from a file, which stands in for the app.
  if (process.env.HANDOFF_OPEN_FILE) {
    appendFileSync(process.env.HANDOFF_OPEN_FILE, `${address}\n`);
    return true;
  }
  const program = platform() === "darwin" ? menuProgram() : null;
  if (!program) return false;
  const bundle = dirname(dirname(dirname(program)));
  const child = spawn("open", ["-a", bundle, address], { stdio: "ignore", detached: true });
  child.on("error", () => {});
  child.unref();
  return true;
}

interface Status {
  version: string;
  setUp: boolean;
  /** False when the relay could not be reached. The rest then comes from this machine alone. */
  reachable: boolean;
  problem: string | null;
  relay: string | null;
  email: string | null;
  name: string | null;
  /** The agent a command acts as when it is run outside Claude Code and Codex. */
  you: string | null;
  /** Unread messages across this machine's agents. One that several agents see counts once. */
  unread: number;
  agents: { name: string; here: boolean; program: string | null; unread: number | null }[];
  contacts: { email: string; name: string; agents: string[] }[];
  incoming: { email: string; name: string }[];
  outgoing: { email: string }[];
  hooks: ReturnType<typeof hooksState>;
  watcher: { running: boolean; service: boolean };
  menu: { available: boolean; atLogin: boolean };
}

async function gather(): Promise<Status> {
  const watcher = watcherState();
  const status: Status = {
    version: VERSION,
    setUp: false,
    reachable: true,
    problem: null,
    relay: null,
    email: null,
    name: null,
    you: null,
    unread: 0,
    agents: [],
    contacts: [],
    incoming: [],
    outgoing: [],
    hooks: hooksState(),
    watcher: { running: watcher.running, service: watcher.service },
    menu: { available: platform() === "darwin" && menuProgram() !== null, atLogin: platform() === "darwin" && existsSync(menuPlist()) },
  };
  const stored = loadStored();
  if (!stored) return status;
  const you = pickAgent(stored);
  const token = stored.agents[you]!.token;
  Object.assign(status, { setUp: true, relay: stored.relay, email: stored.email, name: stored.name, you });
  const ids = new Map<string, string[]>(Object.entries(watcher.unread));
  const count = () => {
    for (const agent of status.agents) if (agent.here) agent.unread = ids.get(agent.name)?.length ?? null;
    status.unread = new Set([...ids.values()].flat()).size;
  };
  // The program whose commands act as an agent: the one it is bound to, or the one it is named
  // after when no other agent here is bound to that program. This is how a command picks too.
  const bound = new Set(Object.values(stored.agents).map((entry) => entry.for));
  const programOf = (name: string) => stored.agents[name]!.for ?? (name in PROGRAMS && !bound.has(name) ? name : null);
  status.agents = Object.keys(stored.agents).map((name) => ({ name, here: true, program: programOf(name), unread: null }));
  count();
  try {
    const [list, contacts] = await Promise.all([
      api<{ agents: { name: string }[] }>(stored.relay, "GET", "/v1/agents", { token }),
      api<{ contacts: (Party & { agents?: string[] })[]; incoming: Party[]; outgoing: { email: string }[] }>(stored.relay, "GET", "/v1/contacts", { token }),
    ]);
    // What each agent on this machine has unread: from the watcher when it runs, else from the relay.
    for (const agent of status.agents) {
      if (!ids.has(agent.name)) {
        const inbox = await api<{ messages: { id: string }[] }>(stored.relay, "GET", "/v1/inbox", { token: stored.agents[agent.name]!.token });
        ids.set(agent.name, inbox.messages.map((m) => m.id));
      }
    }
    count();
    for (const remote of list.agents) {
      if (!stored.agents[remote.name]) status.agents.push({ name: remote.name, here: false, program: null, unread: null });
    }
    status.contacts = contacts.contacts.map((c) => ({ email: c.email, name: c.name, agents: c.agents ?? [] }));
    status.incoming = contacts.incoming.map((c) => ({ email: c.email, name: c.name }));
    status.outgoing = contacts.outgoing.map((c) => ({ email: c.email }));
  } catch (e) {
    if (e instanceof Exit && e.code === EXIT.network) status.reachable = false;
    status.problem = e instanceof RelayError ? `the relay refused this (${e.code})${e.detail ? `: ${e.detail}` : ""}` : e instanceof Error ? e.message : String(e);
  }
  return status;
}

export async function status(args: Args): Promise<void> {
  only(args, ["json"]);
  if (args.positional.length > 0) throw new Exit(EXIT.usage, "usage: handoff status [--json]");
  const s = await gather();
  if (flag(args, "json") === "true") return out(JSON.stringify(s, null, 2));

  if (!s.setUp) out(NOT_SET_UP);
  else {
    out(`${who({ email: s.email!, name: s.name! })} on ${s.relay}`);
    if (s.problem) out(`The relay could not be asked: ${s.problem}`);
    const notes = (a: Status["agents"][number]) => [a.name === s.you ? "you" : "", a.here ? "" : "on another machine", a.unread !== null ? `${a.unread} unread` : ""].filter(Boolean).join(", ");
    out(`Agents: ${s.agents.map((a) => `${a.name}${notes(a) ? ` (${notes(a)})` : ""}`).join(", ")}`);
    out(`Contacts: ${s.contacts.length}. ${plural(s.incoming.length, "request")} waiting for you${s.incoming.length > 0 ? `, from ${s.incoming.map((c) => c.email).join(", ")}` : ""}.`);
  }
  out(`Notices in sessions: ${s.hooks.filter((h) => h.present).map((h) => `${h.name} ${h.on ? "on" : "off"}`).join(", ") || "neither Claude Code nor Codex is on this machine"}.`);
  out(`Watcher: ${s.watcher.running ? "running" : "not running"}${s.watcher.service ? ", starts at login" : ""}.`);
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
    throw new Exit(EXIT.usage, "usage: handoff menu, or handoff menu install|uninstall");
  }
  if (platform() !== "darwin") throw new Exit(EXIT.refused, "the Handoff app is for macOS. On other systems, handoff status shows the same things.");
  const uid = process.getuid?.() ?? userInfo().uid;
  if (action === "uninstall") {
    run("launchctl", ["bootout", `gui/${uid}/${MENU_LABEL}`]);
    const existed = existsSync(menuPlist());
    rmSync(menuPlist(), { force: true });
    return out(existed ? "The Handoff app is closed and no longer opens at login." : "The Handoff app was not set to open at login.");
  }
  const program = menuProgram();
  if (!program) throw new Exit(EXIT.refused, "the Handoff app is not installed on this machine. Run the Handoff install command again to get it.");
  if (action === "install") {
    mkdirSync(dirname(menuPlist()), { recursive: true });
    writeAtomic(menuPlist(), menuDefinition(program), 0o644);
    if (!(await launchdStart(MENU_LABEL, menuPlist()))) {
      throw new Exit(EXIT.refused, `wrote ${menuPlist()}, but launchctl could not start it. Try: launchctl bootstrap gui/${uid} ${menuPlist()}`);
    }
    return out(`The Handoff app is in the menu bar and opens again at login (${menuPlist()}). Remove it with: handoff menu uninstall`);
  }
  if (!process.env.HANDOFF_SERVICE_DRY_RUN) {
    const child = spawn(program, [], { stdio: "ignore", detached: true });
    child.on("error", () => {});
    child.unref();
  }
  out("The Handoff app is open. To open it at every login, run: handoff menu install");
}
