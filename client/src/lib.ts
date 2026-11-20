// Shared plumbing of the handoff client: arguments, local state, the relay, and formatting.

import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { appendFileSync, chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir, hostname, platform, userInfo } from "node:os";
import { dirname, join } from "node:path";
import { newAgentKeys, publicKeysOf, registration, statementHolds, type AgentKeys, type KeyPair, type PublicKeys, type Statement } from "./seal.ts";
import { codexPluginOn, dropSharedSkills, SHARED_SKILL_PROGRAMS, sharedSkills } from "./codex.ts";
import { claudePluginOn } from "./claude.ts";

// Set at build time with --define. Unset when the source runs directly.
declare const HANDOFF_DEFAULT_RELAY: string | undefined;
declare const HANDOFF_VERSION: string | undefined;

export const VERSION = typeof HANDOFF_VERSION === "string" ? HANDOFF_VERSION : "dev";
export const BUILT_IN_RELAY = typeof HANDOFF_DEFAULT_RELAY === "string" && HANDOFF_DEFAULT_RELAY !== "" ? HANDOFF_DEFAULT_RELAY : "http://localhost:8787";

export const EXIT = { ok: 0, usage: 1, network: 2, refused: 3 } as const;
// The relay cannot count what it cannot read, so the client holds a message to these limits.
// The relay's LIMITS are made from them.
export const BODY_BYTES = 64 * 1024;
export const TITLE_CHARS = 120;

export class Exit extends Error {
  readonly code: number;
  constructor(code: number, message: string) {
    super(message);
    this.code = code;
  }
}

export function out(line = ""): void {
  process.stdout.write(`${line}\n`);
}

// ---- arguments -----------------------------------------------------------------------------

export interface Args {
  positional: string[];
  flags: Map<string, string[]>;
}

const BOOLEAN_FLAGS = new Set(["export", "release", "help", "once", "sent", "json", "check", "key", "new-agent", "same", "differ", "browser", "no-browser", "yes"]);
/** Options every command takes. main() applies them and removes them before the command sees its own. */
export const GLOBAL_FLAGS = { as: "HANDOFF_AGENT", harness: "HANDOFF_HARNESS" } as const;

export function parseArgs(argv: string[]): Args {
  const positional: string[] = [];
  const flags = new Map<string, string[]>();
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (!arg.startsWith("--")) {
      positional.push(arg);
      continue;
    }
    const eq = arg.indexOf("=");
    const name = eq === -1 ? arg.slice(2) : arg.slice(2, eq);
    let value: string;
    if (eq !== -1) value = arg.slice(eq + 1);
    else if (BOOLEAN_FLAGS.has(name)) value = "true";
    else {
      const next = argv[++i];
      if (next === undefined) throw new Exit(EXIT.usage, `--${name} needs a value`);
      value = next;
    }
    flags.set(name, [...(flags.get(name) ?? []), value]);
  }
  return { positional, flags };
}

export function only(args: Args, allowed: string[]): void {
  for (const name of args.flags.keys()) {
    if (!allowed.includes(name)) throw new Exit(EXIT.usage, `unknown option --${name}`);
  }
}

export const flag = (args: Args, name: string) => args.flags.get(name)?.at(-1);

// ---- local state ---------------------------------------------------------------------------

// A person is known by an email. A machine is a device, with a name. Each of the person's agents
// on it (one in Claude Code, one in Codex, and so on) has a name, its own token, and its own
// keys, and its full address is the email, the device, and the name: ana@example.com/studio/codex.

/** One of the person's agents that is set up on this machine. */
export interface LocalAgent {
  token: string;
  /** The program this agent runs in, such as claude or codex. Commands run from that program act as it. */
  for?: string;
  /** The agent's keys, made here. The private halves never leave this machine (rule P-1). Missing on an agent from before encryption. */
  keys?: AgentKeys;
  /** Whether the relay has the agent on this machine's device and holds the public halves of these keys. Until then no command acts as it. */
  registered?: boolean;
}

/** What config.json holds: the person, this machine's device name, and their agents here. The first is the default. */
export interface Stored {
  relay: string;
  email: string;
  name: string;
  /**
   * The device that the relay put this machine's agents on. Missing on a machine from before
   * devices, until settle() gives it one (rule A-10), and never written before the relay took it.
   */
  device?: string;
  /** When settle() brought a machine from before devices up to date, in milliseconds. Only such a machine shows messages from before encryption. */
  upgradedAt?: number;
  /** The id this machine made for itself, which the relay keeps for its device. Missing on a machine from before devices, until settle(). */
  machine?: string;
  agents: Record<string, LocalAgent>;
}

/** config.json after settle(): the machine has a device name and an id. */
export interface Machine extends Stored {
  device: string;
  machine: string;
}

/** The identity one command acts as: the person and one of their agents on this machine, with its keys. */
export interface Config {
  relay: string;
  email: string;
  name: string;
  device: string;
  machine: string;
  agent: string;
  token: string;
  keys: AgentKeys;
}

/** What the relay calls an account's first agent when nobody names it. */
export const FIRST_AGENT = "main";
/** A device's name and an agent's name are each one such word (rule A-11). */
export const AGENT_NAME = /^[a-z0-9](?:[a-z0-9-]{0,22}[a-z0-9])?$/;

const MACHINE_ID = /^[A-Za-z0-9_-]{1,64}$/;
/** The id a machine makes for itself once. It keeps two machines of a person apart, and is not a secret. */
export const newMachineId = () => randomBytes(16).toString("base64url");

export const home = () => process.env.HANDOFF_HOME || join(homedir(), ".handoff");

/**
 * The Handoff app's program on this machine. On macOS the installer puts the app in
 * /Applications, or in ~/Applications for a person who cannot write there. /Applications is the
 * Mac's own, so a home that is not this user's, as a test makes, has only its own Applications
 * folder. On Windows the app is one program, and on Linux one AppImage, next to the client in
 * Handoff's folder.
 */
export function appProgram(): string | null {
  const inside = (app: string) => (app.endsWith(".app") ? join(app, "Contents", "MacOS", "Handoff") : app);
  // HANDOFF_APP names the app, and then nowhere else is looked at.
  if (process.env.HANDOFF_APP) return existsSync(inside(process.env.HANDOFF_APP)) ? inside(process.env.HANDOFF_APP) : null;
  if (platform() === "darwin") {
    const own = homedir() === userInfo().homedir;
    const folders = own ? ["/Applications", join(homedir(), "Applications")] : [join(homedir(), "Applications")];
    return folders.map((folder) => inside(join(folder, "Handoff.app"))).find((file) => existsSync(file)) ?? null;
  }
  const name = platform() === "win32" ? "Handoff.exe" : "Handoff.AppImage";
  return [home(), join(homedir(), ".handoff")].map((folder) => join(folder, name)).find((file) => existsSync(file)) ?? null;
}
export const configPath = () => join(home(), "config.json");

const isPair = (pair: Partial<KeyPair> | undefined): pair is KeyPair => typeof pair?.public === "string" && typeof pair.private === "string";

export function loadStored(): Stored | null {
  if (!existsSync(configPath())) return null;
  try {
    const raw = JSON.parse(readFileSync(configPath(), "utf8")) as Record<string, unknown>;
    if (typeof raw.relay === "string" && typeof raw.email === "string") {
      const person = { relay: raw.relay, email: raw.email, name: typeof raw.name === "string" ? raw.name : "" };
      // Before agents, the file held one token. That token is the account's first agent.
      if (typeof raw.token === "string") return { ...person, agents: { [FIRST_AGENT]: { token: raw.token } } };
      const agents: Record<string, LocalAgent> = {};
      for (const [name, value] of Object.entries((raw.agents ?? {}) as Record<string, Partial<LocalAgent> | null>)) {
        if (AGENT_NAME.test(name) && value && typeof value.token === "string") {
          const keys = isPair(value.keys?.sign) && isPair(value.keys.box) ? { sign: value.keys.sign, box: value.keys.box } : undefined;
          agents[name] = { token: value.token, ...(typeof value.for === "string" ? { for: value.for } : {}), ...(keys ? { keys, registered: value.registered === true } : {}) };
        }
      }
      const device = typeof raw.device === "string" && AGENT_NAME.test(raw.device) ? { device: raw.device } : {};
      const upgraded = typeof raw.upgradedAt === "number" ? { upgradedAt: raw.upgradedAt } : {};
      const machine = typeof raw.machine === "string" && MACHINE_ID.test(raw.machine) ? { machine: raw.machine } : {};
      if (Object.keys(agents).length > 0) return { ...person, ...device, ...upgraded, ...machine, agents };
    }
  } catch {
    // fall through
  }
  throw new Exit(EXIT.refused, `${configPath()} cannot be read.\n\nDelete it, then run:\n  handoff setup`);
}

export function saveStored(stored: Stored): void {
  mkdirSync(home(), { recursive: true, mode: 0o700 });
  writeAtomic(configPath(), `${JSON.stringify(stored, null, 2)}\n`);
  chmodSync(configPath(), 0o600);
}

/** Makes a computer's name fit rule A-11: "Nico's Mac Studio" becomes nicos-mac-studio (rule A-12). */
export function fitDeviceName(computer: string): string {
  const word = computer
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/['\u2019]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+/, "")
    .slice(0, 24)
    .replace(/-+$/, "");
  return word || "computer";
}

/**
 * The name this machine takes as a device when nobody names it: the computer's own name, made
 * to fit. HANDOFF_DEVICE stands in for the computer's name, which is how tests get a fixed one.
 */
export function deviceName(): string {
  if (process.env.HANDOFF_DEVICE) return fitDeviceName(process.env.HANDOFF_DEVICE);
  if (platform() === "darwin") {
    // The name a person gave their Mac. The host name can be one that the network chose.
    const asked = spawnSync("scutil", ["--get", "ComputerName"], { encoding: "utf8", timeout: 2000 });
    if (asked.status === 0 && asked.stdout.trim() !== "") return fitDeviceName(asked.stdout.trim());
  }
  return fitDeviceName(hostname().split(".")[0] ?? "");
}

/** The agent programs Handoff knows by name, and what people call them. */
export const PROGRAMS: Record<string, string> = { claude: "Claude Code", codex: "Codex", grok: "Grok", muse: "Muse", openclaw: "OpenClaw", hermes: "Hermes" };

/** The folder that a program keeps, which says that it is on this machine. The installer looks at the same ones. */
const folderOf = (program: string): string => (program === "muse" ? join(process.env.XDG_CONFIG_HOME || join(homedir(), ".config"), "muse") : join(homedir(), `.${program}`));

export const programsHere = (): string[] => Object.keys(PROGRAMS).filter((program) => existsSync(folderOf(program)));

/**
 * The program this command runs in, when it can tell: claude inside Claude Code, codex inside
 * Codex, openclaw inside OpenClaw. These three mark the commands they run. Grok, Muse and
 * Hermes are not known to, so a command run from them says so with --harness, or with
 * HANDOFF_HARNESS, which overrides everything here. Hooks pass --harness too.
 */
export function harness(): string | null {
  const forced = process.env.HANDOFF_HARNESS;
  if (forced !== undefined) return AGENT_NAME.test(forced) && forced !== "none" ? forced : null;
  return markedBy();
}

// The variables that each of these programs sets for the commands it runs. One started from
// inside another carries both marks. The inner one is more likely the one with fewer users on a
// machine, so the order is Codex, OpenClaw, then Claude Code. The Handoff app removes these from
// its environment (is_agent_variable in app/src-tauri/src/client.rs), so a new mark goes there too.
const MARKS: [string, string[]][] = [
  ["codex", ["CODEX_THREAD_ID", "CODEX_SESSION_ID", "CODEX_SANDBOX"]],
  ["openclaw", ["OPENCLAW_SHELL"]],
  ["claude", ["CLAUDECODE"]],
];

/** The agent program whose mark this command carries, whatever --harness or HANDOFF_HARNESS say. */
export const markedBy = (): string | null => MARKS.find(([, variables]) => variables.some((variable) => process.env[variable]))?.[0] ?? null;

/** This command's environment without those marks, for the Handoff app, which is no agent program whatever started it. */
export const unmarked = (): NodeJS.ProcessEnv => Object.fromEntries(Object.entries(process.env).filter(([name]) => !MARKS.some(([, variables]) => variables.includes(name))));

/**
 * Which of this machine's agents a command acts as (rule A-19): the one named with --as or
 * HANDOFF_AGENT, else the one that belongs to the program the command runs in. A program with
 * none of its own may act as an agent that belongs to no program, such as the one from before
 * agents, and never as another program's, so that what it writes goes out under its own address.
 * A command whose program the client cannot tell acts as the machine's one agent. On a machine
 * with several it could be any of them, so it acts as none. Null when the command has no agent
 * here that it may act as.
 */
export function actingAgent(stored: Stored): string | null {
  const names = Object.keys(stored.agents);
  const asked = process.env.HANDOFF_AGENT?.trim().toLowerCase();
  if (asked) {
    if (!stored.agents[asked]) {
      throw new Exit(EXIT.refused, `this machine has no agent named ${asked} for ${stored.email}.\nIts agents are:\n${names.map((name) => `  ${name}`).join("\n")}\n\nTo add it, run:\n  handoff agents add ${asked}`);
    }
    return asked;
  }
  const program = harness();
  if (!program) return names.length === 1 ? names[0]! : null;
  const bound = (name: string) => stored.agents[name]!.for;
  return (
    names.find((name) => bound(name) === program) ??
    names.find((name) => name === program && bound(name) === undefined) ??
    names.find((name) => bound(name) === undefined && !(name in PROGRAMS)) ??
    null
  );
}

/**
 * The agent a command that sends or reads acts as. A program with none of its own here is
 * refused (rule A-19), and so is a command that does not say which of several agents it is.
 */
export function pickAgent(stored: Stored): string {
  const own = actingAgent(stored);
  if (own !== null) return own;
  const program = harness();
  if (!program) {
    const names = Object.keys(stored.agents);
    throw new Exit(
      EXIT.refused,
      `this command does not say which agent it acts as.\nThis machine has these agents:\n${names.map((name) => `  ${name}`).join("\n")}\n\n` +
        `- From an AI, add --harness and its program, for example --harness hermes.\n- From a terminal, add --as and the agent, for example --as ${names[0]}.`,
    );
  }
  throw new Exit(
    EXIT.refused,
    `${PROGRAMS[program] ?? program} has no agent of its own on this machine.\nIt cannot act as the agent of another program.\n\nTo give it one, run:\n  handoff agents add`,
  );
}

/**
 * The agent that a command for the person or the whole machine acts as: the program's own, else
 * the first one. Such a command, like changing agents, devices or contacts, or installing the
 * hooks, writes no message, so a program with no agent of its own may run it too.
 */
export const machineAgent = (stored: Stored): string => actingAgent(stored) ?? Object.keys(stored.agents)[0]!;

/** Where each program reads its skills, under the home folder. The installer puts the skill in the same places. */
const SKILL_FOLDERS: Record<string, string> = {
  claude: ".claude/skills",
  codex: ".agents/skills",
  grok: ".agents/skills",
  muse: ".agents/skills",
  openclaw: ".agents/skills",
  hermes: ".hermes/skills",
};

/** The skills that the installer checks against its release and keeps in HANDOFF_HOME: the folder each goes in, and the file it is kept as. */
const SKILLS = [
  { name: "handoff", kept: "SKILL.md" },
  { name: "create-channel-here", kept: "create-channel-here.SKILL.md" },
  { name: "connect-to-channel", kept: "connect-to-channel.SKILL.md" },
];

/**
 * Gives each of these programs the Handoff skills it has not got, from the copies the installer
 * kept, so that a program that came after the install knows Handoff once it has an agent here
 * (rule A-20). A skill that is there already stays as it is. The program that runs this command
 * is left out: it runs Handoff already, and may have the skills from elsewhere, such as a plugin,
 * which a second copy would repeat. Claude Code or Codex with Handoff's plugin on is left out
 * too, because the plugin has the skills. `missing` names the programs that have no handoff skill
 * and could not get it, because this machine keeps no copy.
 */
export function giveSkill(programs: string[]): { given: string[]; missing: string[] } {
  const given: string[] = [];
  const missing: string[] = [];
  const running = harness();
  for (const program of new Set(programs)) {
    const folder = SKILL_FOLDERS[program];
    if (!folder || program === running || (program === "codex" && codexPluginOn()) || (program === "claude" && claudePluginOn())) continue;
    let gave = false;
    for (const { name, kept } of SKILLS) {
      const file = join(homedir(), folder, name, "SKILL.md");
      const copy = join(home(), kept);
      if (existsSync(file)) continue;
      if (!existsSync(copy)) {
        if (name === "handoff") missing.push(program);
        continue;
      }
      mkdirSync(dirname(file), { recursive: true });
      copyFileSync(copy, file);
      gave = true;
    }
    if (gave) given.push(program);
  }
  return { given, missing };
}

/**
 * With Handoff's plugin on in Codex, Codex has the Handoff skills from the plugin, and lists the
 * copies in ~/.agents/skills a second time. So those copies go, unless another program here reads
 * that folder: Grok, Muse or OpenClaw. Returns the folder they went from, or null.
 */
export function tidyCodexSkills(): string | null {
  if (!codexPluginOn()) return null;
  const running = harness();
  if (programsHere().some((program) => SHARED_SKILL_PROGRAMS.includes(program)) || (running !== null && SHARED_SKILL_PROGRAMS.includes(running))) return null;
  return dropSharedSkills() ? sharedSkills() : null;
}

/**
 * Writes the copies of the Handoff skills that the installer kept to where this program reads
 * skills, also over older ones. Claude Code gets them so when the Handoff plugin cannot be on
 * there, because the installer then left them out. Returns the folder when a file in it changed,
 * otherwise null.
 */
export function putSkills(program: string): string | null {
  const folder = SKILL_FOLDERS[program];
  if (!folder) return null;
  let changed = false;
  for (const { name, kept } of SKILLS) {
    const copy = join(home(), kept);
    const file = join(homedir(), folder, name, "SKILL.md");
    if (!existsSync(copy) || (existsSync(file) && readFileSync(file).equals(readFileSync(copy)))) continue;
    mkdirSync(dirname(file), { recursive: true });
    copyFileSync(copy, file);
    changed = true;
  }
  return changed ? join(homedir(), folder) : null;
}

/** "Claude Code", "Claude Code and Codex", "Claude Code, Codex and Hermes". */
export const programList = (programs: string[]): string => {
  const names = programs.map((program) => PROGRAMS[program] ?? program);
  return names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
};

/** Says which programs got the skills, and what gives the handoff skill to those that could not. */
export function tellSkill({ given, missing }: { given: string[]; missing: string[] }): void {
  if (given.length > 0) out(`Gave the Handoff skills to ${programList(given)}.`);
  if (missing.length > 0) out(`${programList(missing)} ${missing.length === 1 ? "has" : "have"} no Handoff skill, and this machine has no copy of it.\nTo install it, run the Handoff install command again.`);
}

/** What a command says on a machine with no account yet. `handoff setup` knows what the relay needs. */
export const NOT_SET_UP = "Handoff is not set up on this machine.\n\nTo set it up, run:\n  handoff setup";

/** The next step after a setup. */
export const NEXT = "To add a contact, run:\n  handoff contacts add <colleague's email>";

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

// Two commands can start at the same moment, such as a hook in each open session. Each would
// make keys for the same agent, and the relay would end up with one pair and this machine with
// the other. So config.json is changed by one process at a time. The lock is a file that only
// one process can create. It names its holder, so one left by a process that died is taken over.
// keys.json is changed under the same lock.
export async function locked<T>(work: () => Promise<T>): Promise<T> {
  mkdirSync(home(), { recursive: true, mode: 0o700 });
  const lock = join(home(), "config.lock");
  for (const deadline = Date.now() + 30_000; ; ) {
    try {
      writeFileSync(lock, String(process.pid), { flag: "wx" });
      break;
    } catch {
      try {
        if (!alive(Number(readFileSync(lock, "utf8"))) || Date.now() - statSync(lock).mtimeMs > 120_000) rmSync(lock, { force: true });
      } catch {
        // It went away by itself.
      }
      if (Date.now() > deadline) throw new Exit(EXIT.refused, "another handoff command is setting up this machine.\nTry again in a moment.");
      await sleep(50);
    }
  }
  try {
    return await work();
  } finally {
    rmSync(lock, { force: true });
  }
}

/**
 * Runs `work` while this process holds `lock`, a directory that only one process can create. It
 * is for a small state file that a hook and a command can change at the same moment. A lock left
 * by a process that died is taken over, and after two seconds the work runs anyway, because a
 * hook must never hang its session. Commands that require the lock can be retried instead.
 */
export async function withLock<T>(lock: string, work: () => T, required = false): Promise<T> {
  mkdirSync(dirname(lock), { recursive: true, mode: 0o700 });
  const deadline = Date.now() + 2000;
  for (;;) {
    try {
      mkdirSync(lock);
      break;
    } catch {
      try {
        if (Date.now() - statSync(lock).mtimeMs > 10_000) rmSync(lock, { recursive: true, force: true });
      } catch {
        // It went away by itself.
      }
      if (Date.now() > deadline) {
        if (required) throw new Exit(EXIT.refused, "another handoff command is changing this machine's state.\nTry again in a moment.");
        return work();
      }
      await sleep(20);
    }
  }
  try {
    return work();
  } finally {
    rmSync(lock, { recursive: true, force: true });
  }
}

const isSettled = (stored: Stored): stored is Machine =>
  stored.device !== undefined && stored.machine !== undefined && Object.values(stored.agents).every((agent) => agent.keys !== undefined && agent.registered === true);

/**
 * The names a machine from before devices tries for its device, in order: the one the person
 * chose, or the computer's own name and then that name with a number, such as macbook-pro-2,
 * since two of a person's computers often have one name. A device has at least one agent, so
 * one name more than the identity has devices is always enough.
 */
function deviceNames(chosen: string | undefined, devices: number): string[] {
  if (chosen !== undefined) return [chosen];
  const own = deviceName();
  return Array.from({ length: devices + 1 }, (_, i) => (i === 0 ? own : `${own.slice(0, 24 - `-${i + 1}`.length).replace(/-+$/, "")}-${i + 1}`));
}

const sameKeys = (a: PublicKeys | null, b: PublicKeys) => a !== null && a.sign === b.sign && a.box === b.box;

// Each step is decided by what is there: config.json, and where the relay says each agent is,
// which machine its device is, and which keys it holds for it. config.json names a device only
// once the relay has put one of this machine's agents on it. So a run that stopped halfway is
// finished by the next one, and a second run changes nothing.
async function settleLocked(stored: Stored, chosen?: string): Promise<Machine> {
  if (stored.device === undefined) stored.upgradedAt ??= Date.now();
  let gone: RelayError | null = null;
  const asked = new Map<LocalAgent, Me>();
  for (const agent of Object.values(stored.agents)) {
    if (stored.device !== undefined && agent.keys && agent.registered) continue;
    try {
      asked.set(agent, await api<Me>(stored.relay, "GET", "/v1/me", { token: agent.token }));
    } catch (e) {
      // An agent that was removed from another machine is left as it is, and the others go on.
      if (!(e instanceof RelayError && e.status === 401)) throw e;
      gone = e;
    }
  }
  // An agent that has a device is where the relay says it is, whatever this machine last knew,
  // because a device can be renamed from another machine. The machine is the one the relay
  // keeps for that device, so a run that was cut off before it saved the id loses nothing. An
  // id made here is saved before the relay hears of it.
  const placed = [...asked.values()].find((me) => !me.old);
  if (placed) {
    stored.device = placed.device;
    if (placed.machine !== null) stored.machine = placed.machine;
  }
  if (stored.machine === undefined) {
    stored.machine = newMachineId();
    saveStored(stored);
  }
  const machine = stored.machine;
  const move = (agent: LocalAgent, device: string) => api(stored.relay, "POST", "/v1/agents/move", { token: agent.token, body: { device, machine } });
  const moved = new Set<LocalAgent>();
  // A machine from before devices takes its device name here (rule A-10). The relay refuses a
  // name that is another machine's device, and then the next name is tried. When one of this
  // machine's own agents from before devices has the name, that agent moves first, so that the
  // device is this machine's when the others follow.
  const before = [...asked].filter(([, me]) => me.old);
  if (stored.device === undefined && before.length > 0) {
    const devices = new Set(before[0]![1].agents.map((agent) => agent.device)).size;
    for (const name of deviceNames(chosen, devices)) {
      const [agent] = before.find(([, me]) => me.agent === name) ?? before[0]!;
      try {
        await move(agent, name);
      } catch (e) {
        if (e instanceof RelayError && e.code === "device_taken") continue;
        throw e;
      }
      moved.add(agent);
      stored.device = name;
      saveStored(stored);
      break;
    }
    if (stored.device === undefined) {
      const taken = chosen !== undefined ? `another machine is already the device ${chosen}` : "other machines already have each device name that this machine tried";
      throw new Exit(EXIT.refused, `${taken}.\n\nTo choose another name, run:\n  handoff setup --device <name>`);
    }
  }
  for (const [agent, me] of asked) {
    // An agent from before devices moves to this machine's device, and one on a device that
    // has no machine yet says that this machine is it.
    if (!moved.has(agent) && (me.old || me.machine === null)) await move(agent, stored.device!);
    // The keys are saved before the relay hears of them, so the relay never holds a public
    // half whose private half is lost.
    agent.keys ??= newAgentKeys();
    agent.registered = false;
    saveStored(stored);
    const address = fullAddress({ email: stored.email, device: stored.device!, agent: me.agent });
    if (!sameKeys(me.keys, publicKeysOf(agent.keys)) || !statementHolds(me.statement, address, publicKeysOf(agent.keys))) await api(stored.relay, "POST", "/v1/agents/keys", { token: agent.token, body: registration(agent.keys, address) });
    agent.registered = true;
    saveStored(stored);
  }
  if (stored.device === undefined) throw gone ?? new Exit(EXIT.refused, NOT_SET_UP);
  return stored as Machine;
}

/**
 * Brings this machine up to date, and returns what config.json then holds, or null on a machine
 * that is not set up. A machine from before devices takes a device name and has the relay move
 * its agents there (rule A-10). An agent without keys gets them, and the relay gets their
 * public halves (rule P-1). Every command that needs a set-up machine goes through here. On a
 * machine that is up to date this asks the relay nothing.
 *
 * `chosenDevice` is the name the person gave with --device, for a machine that has none yet.
 */
export async function settle(chosenDevice?: string): Promise<Machine | null> {
  const stored = loadStored();
  if (!stored) return null;
  if (isSettled(stored)) return stored;
  return locked(() => settleLocked(loadStored() ?? stored, chosenDevice));
}

/** New agents for this machine, by name: the token of each, the program it is for, and the keys that were made for it here already, as for a computer that joined with an invite (rule A-13). */
export type NewAgents = Record<string, { token: string; for?: string; keys?: AgentKeys }>;

/**
 * Puts new agents on this machine: their tokens are saved, their keys are made here, and the
 * relay is given the public halves. An agent is ready only after that. `first` is what
 * config.json holds when these are the machine's first agents.
 */
export const enroll = (first: Stored, agents: NewAgents): Promise<Machine> => locked(async () => (await enrollLocked(first, agents, () => true))!);

/**
 * enroll, for a caller that holds the lock. The agents join a machine that is set up already
 * only when `fits` says so of what is there, and null is the answer when it does not.
 */
export async function enrollLocked(first: Stored, agents: NewAgents, fits: (stored: Stored) => boolean): Promise<Machine | null> {
  const there = loadStored();
  if (there && !fits(there)) return null;
  const stored = there ?? first;
  for (const [name, { keys: made, ...agent }] of Object.entries(agents)) {
    // An agent that this machine already has keeps its keys, so its contacts see no change.
    const keys = made ?? stored.agents[name]?.keys;
    stored.agents[name] = { ...agent, ...(keys ? { keys } : {}) };
  }
  saveStored(stored);
  return settleLocked(stored);
}

/** Changes config.json in one step that no other handoff command can come between. */
export async function updateStored(change: (stored: Stored) => void): Promise<void> {
  await locked(async () => {
    const stored = loadStored();
    if (!stored) return;
    change(stored);
    saveStored(stored);
  });
}

/** One of this machine's agents as the identity a command acts as. */
export function identity(machine: Machine, agent: string): Config {
  const entry = machine.agents[agent]!;
  if (!entry.keys || !entry.registered) {
    throw new Exit(EXIT.refused, `the relay no longer knows this machine's agent ${agent}.\n\nTo add it again, run:\n  handoff agents add ${agent}`);
  }
  return { relay: machine.relay, email: machine.email, name: machine.name, device: machine.device, machine: machine.machine, agent, token: entry.token, keys: entry.keys };
}

/**
 * Drops from config.json each agent whose token the relay no longer knows, because the agent or
 * its device was removed from another machine, and returns what is left. With none left the
 * file goes too, and the machine is set up again like a new one. What the dropped agents had not
 * read nobody can read any more (rule P-11), so their keys open nothing that is still there.
 */
export async function forgetRemoved(): Promise<Stored | null> {
  return locked(async () => {
    const stored = loadStored();
    if (!stored) return null;
    const names = Object.keys(stored.agents);
    for (const name of names) {
      try {
        await api(stored.relay, "GET", "/v1/me", { token: stored.agents[name]!.token });
      } catch (e) {
        if (!(e instanceof RelayError && e.status === 401)) throw e;
        delete stored.agents[name];
      }
    }
    if (Object.keys(stored.agents).length === 0) {
      rmSync(configPath(), { force: true });
      return null;
    }
    if (Object.keys(stored.agents).length < names.length) saveStored(stored);
    return stored;
  });
}

/** This machine's agents that are ready, each as an identity. */
export const identities = (machine: Machine): Config[] =>
  Object.keys(machine.agents)
    .filter((name) => machine.agents[name]!.keys && machine.agents[name]!.registered)
    .map((name) => identity(machine, name));

/** The identity this command acts as, on a machine that is up to date. Null on a machine that is not set up. */
export async function loadConfig(): Promise<Config | null> {
  const machine = await settle();
  return machine ? identity(machine, pickAgent(machine)) : null;
}

export async function ready(): Promise<Config> {
  const config = await loadConfig();
  if (!config) throw new Exit(EXIT.refused, NOT_SET_UP);
  return config;
}

/** The identity of a command for the whole machine, which a program with no agent of its own may run too. */
export async function readyAsMachine(): Promise<Config> {
  const machine = await settle();
  if (!machine) throw new Exit(EXIT.refused, NOT_SET_UP);
  return identity(machine, machineAgent(machine));
}

// ---- the relay -----------------------------------------------------------------------------

export function checkRelayUrl(raw: string): string {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Exit(EXIT.usage, `"${raw}" is not a relay address`);
  }
  const local = url.hostname === "localhost" || url.hostname === "127.0.0.1" || url.hostname === "[::1]";
  // The token travels in a header, so plain HTTP is only for a relay on this machine.
  if (url.protocol !== "https:" && !(url.protocol === "http:" && local)) {
    throw new Exit(EXIT.refused, `the relay address must start with https:// (got ${url.origin})`);
  }
  return url.origin;
}

export class RelayError extends Error {
  readonly status: number;
  readonly code: string;
  readonly detail: string;
  constructor(status: number, code: string, detail: string) {
    super(code);
    this.status = status;
    this.code = code;
    this.detail = detail;
  }
}

/**
 * The version of the requests and answers between this client and the relay. Each request
 * carries it in a header of this name, and so does each answer of a relay that speaks it. A
 * relay answers a request without it as one from a client from before devices and encryption.
 */
const PROTOCOL = { header: "handoff-protocol", version: "3" } as const;

export async function api<T>(relay: string, method: string, path: string, opts: { token?: string; body?: object; timeoutMs?: number } = {}): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`${relay}${path}`, {
      method,
      headers: {
        ...(opts.token ? { authorization: `Bearer ${opts.token}` } : {}),
        ...(opts.body ? { "content-type": "application/json" } : {}),
        "user-agent": `handoff/${VERSION}`,
        [PROTOCOL.header]: PROTOCOL.version,
      },
      body: opts.body ? JSON.stringify(opts.body) : undefined,
      signal: AbortSignal.timeout(opts.timeoutMs ?? 20_000),
    });
  } catch (e) {
    // Codex marks a command that its sandbox keeps off the network. An agent that only reads
    // "could not reach the relay" takes the relay to be down, and does not ask for network access.
    const sandboxed = process.env.CODEX_SANDBOX_NETWORK_DISABLED === "1" ? "\n\nCodex's sandbox blocks the network for this command.\nRun it again with network access, which the person approves." : "";
    throw new Exit(EXIT.network, `could not reach the relay at ${relay} (${e instanceof Error ? e.message : "network error"})${sandboxed}`);
  }
  let parsed: unknown;
  try {
    parsed = await response.json();
  } catch {
    throw new Exit(EXIT.network, `the relay at ${relay} gave an answer that is not JSON (status ${response.status})`);
  }
  // A relay from before this version answers an agent in words that this client would misread,
  // so nothing it says is used. A request without a token, such as the one that makes an
  // account, has done its work by now, and its answer is still taken, unless the relay refused it
  // as from an older client when the relay itself is the older one.
  if ((opts.token || response.status === 426) && response.headers.get(PROTOCOL.header) !== PROTOCOL.version) {
    throw new Exit(EXIT.network, `the relay at ${relay} is older than this version of handoff.\nTry again when the relay is updated.`);
  }
  if (!response.ok) {
    const { error, detail } = parsed as { error?: string; detail?: string };
    throw new RelayError(response.status, typeof error === "string" ? error : "error", typeof detail === "string" ? detail : "");
  }
  return parsed as T;
}

/** One of a person's agents as the relay describes it. */
export interface AgentView {
  device: string;
  agent: string;
  /** The full address: email/device/agent. */
  address: string;
  since: number;
  /** Whether its machine has yet to take a device name (rule A-10). */
  old: boolean;
  /** Whether the person's email reaches it, and whether its device's address does. */
  default: boolean;
  deviceDefault: boolean;
}

/** What GET /v1/me answers: the calling agent, the keys the relay holds for it, and the person's agents. */
export interface Me extends AgentView {
  email: string;
  name: string;
  verified_at?: number | null;
  keys: PublicKeys | null;
  /** The agent's statement that its keys are at its address, as the relay holds it. */
  statement: Statement | null;
  /** The machine that the agent's device is, or null until a machine has said so. */
  machine: string | null;
  agents: AgentView[];
}

/**
 * Asks the relay who this agent is. When its device or the agent itself was renamed from
 * another machine, the new name is written to config.json here, and to `config`. The agent signs
 * its new address then, so its contacts can tell the rename from a change of keys.
 */
export async function whoAmI(config: Config): Promise<Me> {
  const me = await api<Me>(config.relay, "GET", "/v1/me", { token: config.token });
  if (!statementHolds(me.statement, me.address, publicKeysOf(config.keys))) await api(config.relay, "POST", "/v1/agents/keys", { token: config.token, body: registration(config.keys, me.address) });
  if (me.device === config.device && me.agent === config.agent) return me;
  await locked(async () => {
    const stored = loadStored();
    if (stored?.agents[config.agent]?.token !== config.token) return;
    stored.device = me.device;
    if (me.agent !== config.agent && !stored.agents[me.agent]) {
      stored.agents = Object.fromEntries(Object.entries(stored.agents).map(([name, entry]) => [name === config.agent ? me.agent : name, entry]));
    }
    saveStored(stored);
  });
  config.device = me.device;
  config.agent = me.agent;
  return me;
}

/** Has each of this machine's agents sign its address again where that changed, as after a rename from here. */
export async function signAddresses(): Promise<void> {
  const machine = await settle();
  for (const config of machine ? identities(machine) : []) await whoAmI(config);
}

/** An agent's full address, which reaches it and no other agent. */
export const fullAddress = (of: { email: string; device: string; agent: string }) => `${of.email}/${of.device}/${of.agent}`;
/** A full address and nothing else: an email, a device, and an agent. One that passes cannot carry text aimed at an agent. */
export const FULL_ADDRESS = /^[a-z0-9._+-]{1,64}@[a-z0-9-]+(?:\.[a-z0-9-]+)+(?:\/[a-z0-9](?:[a-z0-9-]{0,22}[a-z0-9])?){2}$/;

// ---- formatting ----------------------------------------------------------------------------

export interface Party {
  email: string;
  name: string;
  /** The full address of one of the person's agents, when this names one. */
  address?: string;
  /** Whether the person proved the email is theirs by signing in. Missing on relays without sign-in. */
  verified?: boolean;
}

/** What to say about how far a sender's address can be trusted. */
export const trust = (p: Party) => (p.verified ? "They signed in, so the address is theirs." : "The relay does not verify email addresses.");

/** The sender or the reader of a message. device and agent are null, and address is the email, when the relay no longer knows the agent. */
export interface Side extends Party {
  device: string | null;
  agent: string | null;
  address: string;
}

export interface MessageInfo {
  id: string;
  thread: string;
  re: string | null;
  /** The size of the encrypted title and text. */
  bytes: number;
  at: number;
  from: Side;
  to: Side;
  state: string;
  contactSince: number | null;
  /** Whether the agent that asked is the one that receives it. */
  toYou: boolean;
}

export const iso = (ms: number) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, "Z");
export const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);
export const size = (bytes: number) => (bytes < 1024 ? `${bytes} B` : `${(bytes / 1024).toFixed(1)} KiB`);
// Addresses cannot carry free text. Names can hold a few words, so they are always shown in quotes.
export const address = (p: { email: string; address?: string }) => p.address ?? p.email;
export const who = (p: Party) => (p.name ? `${address(p)} ("${p.name}")` : address(p));
export const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** Writes a file so that another process sees the old content or the new, never half of it. */
export function writeAtomic(file: string, data: string, mode = 0o600): void {
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, data, { mode });
  renameSync(tmp, file);
}

export async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(Buffer.from(chunk as Uint8Array));
  return Buffer.concat(chunks).toString("utf8");
}

// ---- the client's log ----------------------------------------------------------------------

/** Where the client and the Handoff app keep their logs, which `handoff logs` gathers. */
export const logsFolder = () => join(home(), "logs");

/**
 * Adds a line to logs/client.log for a command that ended with an error, and never throws. An
 * error of the client's own says what was refused. Any other error may quote what it was given,
 * as Node's JSON errors quote their input, which can be a message, so it is logged by its kind
 * and where it was thrown, without its message.
 */
export function logFailure(command: string, code: number, e: unknown): void {
  try {
    const said =
      e instanceof Exit ? e.message
      : e instanceof RelayError ? `the relay refused this (${e.code})${e.detail ? `: ${e.detail}` : ""}`
      : `unexpected ${e instanceof Error ? `${e.name} ${e.stack?.split("\n")[1]?.trim() ?? ""}` : typeof e}`;
    const file = join(logsFolder(), "client.log");
    mkdirSync(logsFolder(), { recursive: true, mode: 0o700 });
    // Past about 1 MB the log moves to client.log.1, so that the two together stay small.
    if (existsSync(file) && statSync(file).size > 1_000_000) renameSync(file, `${file}.1`);
    const line = `${new Date().toISOString()} ${VERSION} ${command || "-"} harness=${harness() ?? "none"} exit=${code} ${said.replace(/\s+/g, " ").slice(0, 500)}\n`;
    appendFileSync(file, line, { mode: 0o600 });
  } catch {
    // A log that cannot be written is left out. It never changes how a command ends.
  }
}

/** Says so when the program this runs in has no agent of its own on this machine. `agent` is the one it acts as, or null for none (rule A-19). */
export function hintOwnAgent(stored: Stored, agent: string | null): void {
  const program = harness();
  if (!program) return;
  const name = PROGRAMS[program] ?? program;
  if (agent === null) return out(`\n${name} has no agent of its own on this machine.\nTo give it one, run:\n  handoff agents add`);
  if (agent === program || stored.agents[agent]?.for === program) return;
  const here = `\n${name} acts as the agent ${agent} on this machine.`;
  // An account from before agents has one agent, named main. It can simply take the program's name.
  if (agent === FIRST_AGENT && Object.keys(stored.agents).length === 1) out(`${here}\nTo make that agent its own, run:\n  handoff agents rename ${agent} ${program}`);
  else out(`${here}\nTo give ${name} its own agent, run:\n  handoff agents add`);
}
