import { AsyncLocalStorage } from "node:async_hooks";
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { appendFileSync, chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir, hostname, platform } from "node:os";
import { dirname, join, sep } from "node:path";
import { isBoxKey, isBoxSeed, isSignKey, isSignSeed, newAgentKeys, publicKeysOf, registration, statementHolds, type AgentKeys, type PublicKeys, type Statement } from "./seal.ts";
import { CLOUD_PROGRAMS, isCloudProgram } from "../../relay/src/cloud.ts";
import { LOCAL_PROGRAMS, type ProgramThatGets, type ProgramThatKnowsItself } from "../../relay/src/programs.ts";
import { claudePluginOn, claudeSkillFiles, claudeSkills } from "../../plugins/claude-code/profile.ts";
import { codexPluginOn } from "../../plugins/chatgpt/desktop/profile.ts";
import { report, timed, type Failure } from "./telemetry.ts";
import { COMMAND, FLAVOR, SKILLS as SKILL_FILES, skillFolder } from "./flavor.ts";
import { macAppFolders } from "./mac-apps.ts";

declare const MODELHUM_DEFAULT_RELAY: string | undefined;
declare const MODELHUM_VERSION: string | undefined;

export const VERSION = typeof MODELHUM_VERSION === "string" ? MODELHUM_VERSION : "dev";
export const BUILT_IN_RELAY = typeof MODELHUM_DEFAULT_RELAY === "string" && MODELHUM_DEFAULT_RELAY !== "" ? MODELHUM_DEFAULT_RELAY : "http://localhost:8787";

export const EXIT = { ok: 0, usage: 1, network: 2, refused: 3 } as const;
export const BODY_BYTES = 256 * 1024;
export const TITLE_CHARS = 120;

export class Exit extends Error {
  readonly code: number;
  constructor(code: number, message: string) {
    super(message);
    this.code = code;
  }
}

/** A request that reached no relay, or got an answer that it could not read: the next try can work. */
export class Unreachable extends Exit {
  constructor(message: string) {
    super(EXIT.network, message);
  }
}

let lastWrite: Promise<void> = Promise.resolve();

export function out(line = ""): void {
  lastWrite = new Promise((taken) => process.stdout.write(`${line}\n`, () => taken()));
}

/** Resolves once standard output took all that `out` wrote. */
export const allWritten = (): Promise<void> => lastWrite;

export interface Args {
  positional: string[];
  flags: Map<string, string[]>;
}

const BOOLEAN_FLAGS = new Set(["answer", "export", "release", "save-trusted", "help", "once", "sent", "sessions", "listen", "json", "check", "background", "key", "new", "new-agent", "normal-trust", "same", "differ", "browser", "no-browser", "yes", "pair", "full", "full-trust", "fyi", "all", "here", "desktop", "unless-kept", "local-only", "chats"]);
export const GLOBAL_FLAGS = { as: "MODELHUM_AGENT", harness: "MODELHUM_HARNESS" } as const;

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

export interface LocalAgent {
  token: string;
  for?: string;
  keys?: AgentKeys;
  registered?: boolean;
}

export interface Stored {
  relay: string;
  email: string;
  name: string;
  device?: string;
  upgradedAt?: number;
  machine?: string;
  accountId?: string;
  agents: Record<string, LocalAgent>;
}

export interface Machine extends Stored {
  device: string;
  machine: string;
}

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

export const FIRST_AGENT = "main";
export const AGENT_NAME = /^[a-z0-9](?:[a-z0-9-]{0,22}[a-z0-9])?$/;

const MACHINE_ID = /^[A-Za-z0-9_-]{1,64}$/;
const ACCOUNT_ID = /^acc_[0-9A-Za-z]{1,64}$/;
export const newMachineId = () => randomBytes(16).toString("base64url");

export const home = () => process.env.MODELHUM_HOME || join(homedir(), FLAVOR.home);

/** The client that the installer puts in place. The plugins' hooks, the MCP server and the Modelhum app run it from here. */
export const installedClient = () => join(home(), "bin", platform() === "win32" ? `${FLAVOR.command}.exe` : FLAVOR.command);

/** A path under the person's home folder as ~/..., the way the person knows it. */
export function shown(path: string, own: string = homedir()): string {
  return path === own || path.startsWith(own + sep) ? `~${path.slice(own.length)}` : path;
}

/**
 * The installed client as a terminal of this computer runs it. The installer puts no `modelhum`
 * on PATH, so a message that a person can act on gives this, and not the name alone. A path that
 * a shell would split is quoted whole, for sh, or for PowerShell on Windows.
 */
export function clientCommand(client: string = installedClient(), own: string = homedir(), system: string = platform()): string {
  const short = shown(client, own);
  if (system === "win32") return /^[A-Za-z0-9_.~:\\/-]+$/.test(short) ? short : `& '${client.replaceAll("'", "''")}'`;
  return /^[A-Za-z0-9_.~/-]+$/.test(short) ? short : `'${client.replaceAll("'", `'\\''`)}'`;
}

export function appProgram(): string | null {
  const inside = (app: string) => (app.endsWith(".app") ? join(app, "Contents", "MacOS", FLAVOR.appFile) : app);
  if (process.env.MODELHUM_APP) return existsSync(inside(process.env.MODELHUM_APP)) ? inside(process.env.MODELHUM_APP) : null;
  if (platform() === "darwin") {
    return macAppFolders().map((folder) => inside(join(folder, `${FLAVOR.app}.app`))).find((file) => existsSync(file)) ?? null;
  }
  const name = platform() === "win32" ? `${FLAVOR.appFile}.exe` : `${FLAVOR.appFile}.AppImage`;
  return [home(), join(homedir(), FLAVOR.home)].map((folder) => join(folder, name)).find((file) => existsSync(file)) ?? null;
}
export const configPath = () => join(home(), "config.json");

/** Keys of another form, such as those from before ML-KEM and ML-DSA, are no keys: settle() then makes new ones and gives them to the relay. */
const isAgentKeys = (keys: Partial<AgentKeys> | undefined): keys is AgentKeys =>
  isSignKey(keys?.sign?.public) && isSignSeed(keys.sign.private) && isBoxKey(keys.box?.public) && isBoxSeed(keys.box.private);

export function loadStored(): Stored | null {
  if (!existsSync(configPath())) return null;
  try {
    const raw = JSON.parse(readFileSync(configPath(), "utf8")) as Record<string, unknown>;
    if (typeof raw.relay === "string" && typeof raw.email === "string") {
      const person = { relay: raw.relay, email: raw.email, name: typeof raw.name === "string" ? raw.name : "" };
      if (typeof raw.token === "string") return { ...person, agents: { [FIRST_AGENT]: { token: raw.token } } };
      const agents: Record<string, LocalAgent> = {};
      for (const [name, value] of Object.entries((raw.agents ?? {}) as Record<string, Partial<LocalAgent> | null>)) {
        if (AGENT_NAME.test(name) && value && typeof value.token === "string") {
          const keys = isAgentKeys(value.keys) ? { sign: value.keys.sign, box: value.keys.box } : undefined;
          agents[name] = { token: value.token, ...(typeof value.for === "string" ? { for: value.for } : {}), ...(keys ? { keys, registered: value.registered === true } : {}) };
        }
      }
      const device = typeof raw.device === "string" && AGENT_NAME.test(raw.device) ? { device: raw.device } : {};
      const upgraded = typeof raw.upgradedAt === "number" ? { upgradedAt: raw.upgradedAt } : {};
      const machine = typeof raw.machine === "string" && MACHINE_ID.test(raw.machine) ? { machine: raw.machine } : {};
      const accountId = typeof raw.accountId === "string" && ACCOUNT_ID.test(raw.accountId) ? { accountId: raw.accountId } : {};
      if (Object.keys(agents).length > 0) return { ...person, ...device, ...upgraded, ...machine, ...accountId, agents };
    }
  } catch {
  }
  throw new Exit(EXIT.refused, `${configPath()} cannot be read.\n\nDelete it, then run:\n  ${COMMAND} setup`);
}

export function saveStored(stored: Stored): void {
  mkdirSync(home(), { recursive: true, mode: 0o700 });
  writeAtomic(configPath(), `${JSON.stringify(stored, null, 2)}\n`);
  chmodSync(configPath(), 0o600);
}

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

export function deviceName(): string {
  if (process.env.MODELHUM_DEVICE) return fitDeviceName(process.env.MODELHUM_DEVICE);
  if (platform() === "darwin") {
    // The name a person gave their Mac. The host name can be one that the network chose.
    const asked = spawnSync("scutil", ["--get", "ComputerName"], { encoding: "utf8", timeout: 2000 });
    if (asked.status === 0 && asked.stdout.trim() !== "") return fitDeviceName(asked.stdout.trim());
  }
  return fitDeviceName(hostname().split(".")[0] ?? "");
}

export const PROGRAMS: Record<string, string> = { ...Object.fromEntries(LOCAL_PROGRAMS.map(({ id, name }) => [id, name])), ...CLOUD_PROGRAMS };

export const cloudProgram = isCloudProgram;

/** The folders that show that a program is on this machine: any one of them. */
function foldersOf(program: string): string[] {
  if (program === "gemini" || cloudProgram(program)) return [];
  if (program === "muse") return [join(process.env.XDG_CONFIG_HOME || join(homedir(), ".config"), "muse")];
  // The Antigravity App, CLI and IDE each keep their own: https://antigravity.google/docs/hooks
  if (program === "antigravity") return ["antigravity", "antigravity-cli", "antigravity-ide"].map((folder) => join(homedir(), ".gemini", folder));
  return [join(homedir(), `.${program}`)];
}

export const programsHere = (): string[] => Object.keys(PROGRAMS).filter((program) => foldersOf(program).some((folder) => existsSync(folder)));

/** --harness and MODELHUM_HARNESS take precedence over program markers. */
export function harness(): string | null {
  const forced = process.env.MODELHUM_HARNESS;
  if (forced !== undefined) return AGENT_NAME.test(forced) && forced !== "none" ? forced : null;
  return markedBy();
}

const MARKS_IN_DETECTION_ORDER = {
  // Gemini CLI sets GEMINI_CLI in its shell, which may also inherit Codex variables. https://geminicli.com/docs/tools/shell/#environment-variables
  gemini: ["GEMINI_CLI", "GEMINI_SESSION_ID"],
  codex: ["CODEX_THREAD_ID", "CODEX_SESSION_ID", "CODEX_SANDBOX"],
  openclaw: ["OPENCLAW_SHELL"],
  claude: ["CLAUDECODE"],
} satisfies Record<ProgramThatKnowsItself, string[]>;

export const markedBy = (): string | null => Object.entries(MARKS_IN_DETECTION_ORDER).find(([, variables]) => variables.some((variable) => process.env[variable]))?.[0] ?? null;

/** Whether a run of the app with --do gives this command. Nobody clicks in it, and an AI can start one. */
export const nobodyClicks = (): boolean => Boolean(process.env.MODELHUM_ONE_ACTION);

/** Whether the person gives this command, in the app or at a terminal, and not an AI for them. */
export const givenByPerson = (): boolean => !harness() && !markedBy() && !nobodyClicks();

/** Whether a decision that only the person may take can come from this command. A program in the cloud has no app and no terminal, so there the person decides through its chat. */
export function personDecides(): boolean {
  const program = harness();
  return givenByPerson() || (cloudProgram(program) && Object.values(loadStored()?.agents ?? {}).some((agent) => agent.for === program));
}

export const unmarked = (): NodeJS.ProcessEnv => Object.fromEntries(Object.entries(process.env).filter(([name]) => name !== "MODELHUM_LAUNCH" && !Object.values(MARKS_IN_DETECTION_ORDER).some((variables) => variables.includes(name))));

export function actingAgent(stored: Stored): string | null {
  const names = Object.keys(stored.agents);
  const asked = process.env.MODELHUM_AGENT?.trim().toLowerCase();
  if (asked) {
    if (!stored.agents[asked]) {
      throw new Exit(EXIT.refused, `this machine has no agent named ${asked} for ${stored.email}.\nIts agents are:\n${names.map((name) => `  ${name}`).join("\n")}\n\nTo add it, run:\n  ${COMMAND} agents add ${asked}`);
    }
    return asked;
  }
  const program = harness();
  if (!program) return names.length === 1 ? names[0]! : null;
  return agentForProgram(stored, program);
}

export function agentForProgram(stored: Stored, program: string): string | null {
  const names = Object.keys(stored.agents);
  const bound = (name: string) => stored.agents[name]!.for;
  const own = names.find((name) => bound(name) === program) ??
    names.find((name) => name === program && bound(name) === undefined);
  if (own !== undefined || program === "gemini" || (cloudProgram(program) && program !== "chatgpt-work")) return own ?? null;
  return names.find((name) => bound(name) === undefined && !(name in PROGRAMS)) ?? null;
}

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
    `${PROGRAMS[program] ?? program} has no agent of its own on this machine.\nIt cannot act as the agent of another program.\n\nTo give it one, run:\n  ${COMMAND} agents add`,
  );
}

export const machineAgent = (stored: Stored): string => actingAgent(stored) ?? Object.keys(stored.agents)[0]!;

// Codex has none: it gets the skills from the Modelhum plugin.
const SKILL_FOLDERS: Record<string, string> = {
  claude: ".claude/skills",
  grok: ".grok/skills",
  muse: ".agents/skills",
  openclaw: ".openclaw/skills",
  hermes: ".hermes/skills",
  // The Antigravity App, CLI and IDE all read it: https://antigravity.google/docs/skills
  antigravity: ".gemini/config/skills",
} satisfies Record<"claude" | ProgramThatGets<"skills">, string>;

const SKILLS = SKILL_FILES.map(({ name, file, installed }) => ({
  name: skillFolder(FLAVOR, name),
  kept: file,
  installed,
}));

export function giveSkill(programs: string[]): { given: string[]; missing: string[]; plugin: boolean } {
  const given: string[] = [];
  const missing: string[] = [];
  let plugin = false;
  const running = harness();
  for (const program of new Set(programs)) {
    if (program === "codex" && program !== running && !codexPluginOn()) plugin = true;
    const folder = SKILL_FOLDERS[program];
    if (!folder || program === running || (program === "claude" && claudePluginOn(home()))) continue;
    let gave = false;
    for (const { name, kept, installed } of SKILLS) {
      const file = join(homedir(), folder, name, installed);
      const copy = join(home(), kept);
      if (existsSync(file)) continue;
      if (!existsSync(copy)) {
        if (name === COMMAND) missing.push(program);
        continue;
      }
      mkdirSync(dirname(file), { recursive: true });
      copyFileSync(copy, file);
      gave = true;
    }
    if (gave) given.push(program);
  }
  return { given, missing, plugin };
}

const skillsFolderOf = (program: string): string | null => (program === "claude" ? claudeSkills() : SKILL_FOLDERS[program] ? join(homedir(), SKILL_FOLDERS[program]) : null);

/** The skills that the installer kept a copy of, and that this program's skills folder lacks or has in another version. */
export function skillsToPut(program: string): { name: string; copy: string; file: string }[] {
  const folder = skillsFolderOf(program);
  if (!folder) return [];
  return SKILLS.map(({ name, kept, installed }) => ({ name, copy: join(home(), kept), file: join(folder, name, installed) })).filter(
    ({ copy, file }) => existsSync(copy) && !(existsSync(file) && readFileSync(file).equals(readFileSync(copy))),
  );
}

/** Writes the installer's kept copies of the skills where this program reads skills. Returns the folder when a file changed. */
export function putSkills(program: string): string | null {
  const stale = skillsToPut(program);
  for (const { copy, file } of stale) {
    mkdirSync(dirname(file), { recursive: true });
    copyFileSync(copy, file);
  }
  if (program === "claude" && existsSync(join(home(), "message-an-agent.SKILL.md"))) {
    const previous = join(claudeSkills(), COMMAND, "SKILL.md");
    if (claudeSkillFiles().includes(previous)) {
      rmSync(previous);
      return claudeSkills();
    }
  }
  return stale.length > 0 ? skillsFolderOf(program) : null;
}

export const programList = (programs: string[]): string => {
  const names = programs.map((program) => PROGRAMS[program] ?? program);
  return names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
};

export function tellSkill({ given, missing, plugin }: { given: string[]; missing: string[]; plugin: boolean }): void {
  if (given.length > 0) out(`Gave the ${FLAVOR.app} skills to ${programList(given)}.`);
  if (missing.length > 0) out(`${programList(missing)} ${missing.length === 1 ? "has" : "have"} no ${FLAVOR.app} skill, and this machine has no copy of it.\nTo install it, run the ${FLAVOR.app} install command again.`);
  if (plugin) out(`Codex gets the ${FLAVOR.app} skills and hooks from the ${FLAVOR.app} plugin.\n\nTo add the plugin to Codex, run:\n  ${COMMAND} plugin install --only codex`);
}

export const NOT_SET_UP = `Modelhum is not set up on this machine.\n\nTo set it up, run:\n  ${COMMAND} setup`;

export function nextAfterSetup(program: string | null): string {
  if (program === "grok-bot") {
    return "Follow the Grok Bot skill to set up idle notices with one personal webhook routine.\nCheck for an existing routine first.\nAsk before you create, change or resume a routine.\nTell the person that you then answer their own AIs by yourself.\nCheck the relay with the Grok Bot launcher and wake grok status.\nAfter approval, use wake grok register once for this agent.";
  }
  return `To add a contact, run:\n  ${COMMAND} contacts add <colleague's email>`;
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

const insideLock = new AsyncLocalStorage<true>();
/** Work that came up under the lock and writes config.json itself. Under the lock, the holder's own copy would be saved over it. */
const onceUnlocked: (() => Promise<void>)[] = [];

/** Windows refuses to make a file for a moment while another file of that name is being deleted. */
const REFUSED_LOCK_MS = 2000;

export async function locked<T>(work: () => Promise<T>, signal?: AbortSignal): Promise<T> {
  return withProcessLock("config.lock", () => insideLock.run(true, work), signal);
}

export async function withProcessLock<T>(name: "config.lock" | `join-${string}.lock` | `reply-${string}.lock`, work: () => Promise<T>, signal?: AbortSignal): Promise<T> {
  mkdirSync(home(), { recursive: true, mode: 0o700 });
  const lock = join(home(), name);
  let refusedSince: number | null = null;
  for (const deadline = Date.now() + 30_000; ; ) {
    signal?.throwIfAborted();
    try {
      writeFileSync(lock, String(process.pid), { flag: "wx" });
      break;
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      if (code !== "EEXIST") {
        refusedSince ??= Date.now();
        if (Date.now() - refusedSince > REFUSED_LOCK_MS) {
          throw new Exit(EXIT.refused, `could not make the file ${lock} (${code ?? String(e)}).\nThis user may not be allowed to write in ${home()}.`);
        }
        await sleep(50);
        continue;
      }
      refusedSince = null;
      try {
        if (!alive(Number(readFileSync(lock, "utf8"))) || Date.now() - statSync(lock).mtimeMs > 120_000) rmSync(lock, { force: true });
      } catch {
      }
      if (Date.now() > deadline) throw new Exit(EXIT.refused, `another ${COMMAND} command is ${name === "config.lock" ? "setting up this machine" : name.startsWith("reply-") ? "sending this reply" : "joining this channel"}.\nTry again in a moment.`);
      await sleep(50);
    }
  }
  try {
    return await work();
  } finally {
    rmSync(lock, { force: true });
    if (name === "config.lock") {
      for (const task of onceUnlocked.splice(0)) await task();
    }
  }
}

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
      }
      if (Date.now() > deadline) {
        if (required) throw new Exit(EXIT.refused, `another ${COMMAND} command is changing this machine's state.\nTry again in a moment.`);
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

export const isSettled = (stored: Stored): stored is Machine =>
  stored.device !== undefined && stored.machine !== undefined && stored.accountId !== undefined && Object.values(stored.agents).every((agent) => agent.keys !== undefined && agent.registered === true);

function deviceNames(chosen: string | undefined, devices: number): string[] {
  if (chosen !== undefined) return [chosen];
  const own = deviceName();
  return Array.from({ length: devices + 1 }, (_, i) => (i === 0 ? own : `${own.slice(0, 24 - `-${i + 1}`.length).replace(/-+$/, "")}-${i + 1}`));
}

const sameRegisteredKeys = (a: PublicKeys | null, b: PublicKeys) => a !== null && a.sign === b.sign && a.box === b.box;

async function settleLocked(stored: Stored, chosen?: string, signal?: AbortSignal): Promise<Machine> {
  signal?.throwIfAborted();
  if (stored.device === undefined) stored.upgradedAt ??= Date.now();
  let gone: RelayError | null = null;
  const asked = new Map<LocalAgent, Me>();
  for (const [name, agent] of Object.entries(stored.agents)) {
    if (stored.device !== undefined && agent.keys && agent.registered) continue;
    try {
      const me = await api<Me>(stored.relay, "GET", "/v1/me", { token: agent.token, signal });
      // An invite already bound these keys to a device and agent, including on registration retries.
      if (stored.device && stored.machine && agent.keys &&
          (me.email !== stored.email || me.device !== stored.device || me.agent !== name || me.machine !== stored.machine || me.old)) {
        throw new Exit(EXIT.refused, "The relay did not confirm this computer’s address. No keys were registered.");
      }
      asked.set(agent, me);
    } catch (e) {
      if (!(e instanceof RelayError && e.status === 401)) throw e;
      gone = e;
    }
  }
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
  const move = (agent: LocalAgent, device: string) => api(stored.relay, "POST", "/v1/agents/move", { token: agent.token, body: { device, machine }, signal });
  const moved = new Set<LocalAgent>();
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
      throw new Exit(EXIT.refused, `${taken}.\n\nTo choose another name, run:\n  ${COMMAND} setup --device <name>`);
    }
  }
  for (const [agent, me] of asked) {
    if (!moved.has(agent) && (me.old || me.machine === null)) await move(agent, stored.device!);
    agent.keys ??= newAgentKeys();
    agent.registered = false;
    saveStored(stored);
    const address = fullAddress({ email: stored.email, device: stored.device!, agent: me.agent });
    if (!sameRegisteredKeys(me.keys, publicKeysOf(agent.keys)) || !statementHolds(me.statement, address, publicKeysOf(agent.keys))) await api(stored.relay, "POST", "/v1/agents/keys", { token: agent.token, body: registration(agent.keys, address), signal });
    agent.registered = true;
    saveStored(stored);
  }
  if (stored.device === undefined) throw gone ?? new Exit(EXIT.refused, NOT_SET_UP);
  if (stored.accountId === undefined) keepAccountId(stored, await askAccountId(stored, asked.values(), signal));
  return stored as Machine;
}

const ACCOUNT_ASK_MS = 1500;

/** The id from an answer of GET /v1/me that came already, or from one that the first agent the relay accepts asks for. */
async function askAccountId(stored: Stored, asked: Iterable<Me>, signal?: AbortSignal): Promise<string | null> {
  let me = [...asked][0];
  for (const agent of Object.values(stored.agents)) {
    if (me) break;
    try {
      me = await api<Me>(stored.relay, "GET", "/v1/me", { token: agent.token, timeoutMs: ACCOUNT_ASK_MS, signal });
    } catch (e) {
      signal?.throwIfAborted();
      if (!(e instanceof RelayError && e.status === 401)) return null;
    }
  }
  return typeof me?.id === "string" && ACCOUNT_ID.test(me.id) ? me.id : null;
}

function keepAccountId(stored: Stored, id: string | null): void {
  if (id === (stored.accountId ?? null)) return;
  if (id === null) delete stored.accountId;
  else stored.accountId = id;
  saveStored(stored);
}

async function replaceWrongAccountId(relay: string, wrong: string, signal?: AbortSignal): Promise<void> {
  await locked(async () => {
    const stored = loadStored();
    if (stored?.relay !== relay || stored.accountId !== wrong) return;
    const id = await askAccountId(stored, [], signal);
    signal?.throwIfAborted();
    keepAccountId(stored, id);
  }, signal);
}

export async function settle(chosenDevice?: string, signal?: AbortSignal): Promise<Machine | null> {
  const stored = loadStored();
  if (!stored) return null;
  if (isSettled(stored)) return stored;
  return locked(() => settleLocked(loadStored() ?? stored, chosenDevice, signal), signal);
}

export type NewAgents = Record<string, { token: string; for?: string; keys?: AgentKeys }>;

export const enroll = (first: Stored, agents: NewAgents): Promise<Machine> => locked(async () => (await enrollLocked(first, agents, () => true))!);

export async function enrollLocked(first: Stored, agents: NewAgents, fits: (stored: Stored) => boolean): Promise<Machine | null> {
  const there = loadStored();
  if (there && !fits(there)) return null;
  const stored = there ?? first;
  for (const [name, { keys: made, ...agent }] of Object.entries(agents)) {
    const keys = made ?? stored.agents[name]?.keys;
    stored.agents[name] = { ...agent, ...(keys ? { keys } : {}) };
  }
  saveStored(stored);
  return settleLocked(stored);
}

export async function updateStored(change: (stored: Stored) => void): Promise<void> {
  await locked(async () => {
    const stored = loadStored();
    if (!stored) return;
    change(stored);
    saveStored(stored);
  });
}

export function identity(machine: Machine, agent: string): Config {
  const entry = machine.agents[agent]!;
  if (!entry.keys || !entry.registered) {
    throw new Exit(EXIT.refused, `the relay no longer knows this machine's agent ${agent}.\n\nTo add it again, run:\n  ${COMMAND} agents add ${agent}`);
  }
  return { relay: machine.relay, email: machine.email, name: machine.name, device: machine.device, machine: machine.machine, agent, token: entry.token, keys: entry.keys };
}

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

export const identities = (machine: Machine): Config[] =>
  Object.keys(machine.agents)
    .filter((name) => machine.agents[name]!.keys && machine.agents[name]!.registered)
    .map((name) => identity(machine, name));

/** A synchronous tool hook cannot wait for setup or an account migration. */
export function localConfig(agent?: string): Config | null {
  const machine = loadStored();
  if (!machine || !isSettled(machine)) return null;
  const name = agent ?? actingAgent(machine);
  return name && machine.agents[name] ? identity(machine, name) : null;
}

export async function loadConfig(signal?: AbortSignal): Promise<Config | null> {
  const machine = await settle(undefined, signal);
  return machine ? identity(machine, pickAgent(machine)) : null;
}

export async function ready(): Promise<Config> {
  const config = await loadConfig();
  if (!config) throw new Exit(EXIT.refused, NOT_SET_UP);
  return config;
}

export async function readyAsMachine(): Promise<Config> {
  const machine = await settle();
  if (!machine) throw new Exit(EXIT.refused, NOT_SET_UP);
  return identity(machine, machineAgent(machine));
}

export function checkRelayUrl(raw: string): string {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Exit(EXIT.usage, `"${raw}" is not a relay address`);
  }
  const local = url.hostname === "localhost" || url.hostname === "127.0.0.1" || url.hostname === "[::1]";
  if (url.protocol !== "https:" && !(url.protocol === "http:" && local)) {
    throw new Exit(EXIT.refused, `the relay address must start with https:// (got ${url.origin})`);
  }
  return url.origin;
}

const OUTAGE_MS = 60_000;

/**
 * For a wait that polls the relay. A poll that reaches no relay, or that the relay fails, gives
 * `instead`, so the wait goes on, for at most a minute in a row. After that its error ends the wait.
 */
export function throughOutages<T>(instead: T): (poll: () => Promise<T>) => Promise<T> {
  let since: number | null = null;
  return async (poll) => {
    try {
      const answer = await poll();
      since = null;
      return answer;
    } catch (e) {
      if (!(e instanceof Unreachable || (e instanceof RelayError && e.status >= 500))) throw e;
      since ??= Date.now();
      if (Date.now() - since >= OUTAGE_MS) throw e;
      return instead;
    }
  };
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

/** What a command says when the relay did not do what it asked. A change that the relay keeps, and that is not in effect yet, is no refusal (rule S-4). */
export function relayProblem(e: RelayError): string {
  if (e.code === "change_waits") {
    return [
      "the relay keeps this change, but the change is not in effect yet.",
      "Until it is, everything works as before the change.",
      "",
      "The relay tries again by itself, at least one time each hour.",
      "Do not do the change again.",
    ].join("\n");
  }
  return `the relay refused this (${e.code})${e.detail ? `: ${e.detail}` : ""}`;
}

/**
 * The version of the requests and answers between this client and the relay. Each request
 * carries it in a header of this name, and so does each answer of a relay that speaks it. A
 * relay answers a request without it as one from a client from before devices and encryption.
 */
const PROTOCOL = { header: "modelhum-protocol", version: "5" } as const;

export const relayHeaders = (token?: string, accountId?: string): Record<string, string> => ({
  ...(token ? { authorization: `Bearer ${token}` } : {}),
  ...(accountId ? { "modelhum-account": accountId } : {}),
  "user-agent": `modelhum/${VERSION}`,
  [PROTOCOL.header]: PROTOCOL.version,
});

const refusedAccountIds = new Set<string>();

export function accountIdFor(relay: string, token: string): string | undefined {
  try {
    const stored = loadStored();
    if (stored?.relay !== relay || !stored.accountId || refusedAccountIds.has(stored.accountId)) return undefined;
    return Object.values(stored.agents).some((agent) => agent.token === token) ? stored.accountId : undefined;
  } catch {
    return undefined;
  }
}

type Asking = { token?: string; body?: object; timeoutMs?: number; signal?: AbortSignal };

const relayDeadline = new AsyncLocalStorage<AbortSignal>();

export function withRelayDeadline<T>(ms: number, work: () => Promise<T>): Promise<T> {
  return relayDeadline.run(AbortSignal.timeout(ms), work);
}

export async function api<T>(relay: string, method: string, path: string, opts: Asking = {}): Promise<T> {
  const deadline = relayDeadline.getStore();
  if (deadline) opts = { ...opts, signal: opts.signal ? AbortSignal.any([deadline, opts.signal]) : deadline };
  const accountId = opts.token ? accountIdFor(relay, opts.token) : undefined;
  try {
    return await ask<T>(relay, method, path, opts, accountId);
  } catch (e) {
    if (accountId && e instanceof RelayError && e.status === 401) return askAgainWithoutAccountId<T>(relay, method, path, opts, accountId);
    throw e;
  }
}

/** When the relay answers this, and not a 401, the account id was wrong. */
async function askAgainWithoutAccountId<T>(relay: string, method: string, path: string, opts: Asking, wrong: string): Promise<T> {
  const answer = await ask<T>(relay, method, path, opts);
  refusedAccountIds.add(wrong);
  const replace = () => replaceWrongAccountId(relay, wrong, opts.signal).catch(() => {});
  if (insideLock.getStore()) onceUnlocked.push(replace);
  else await replace();
  return answer;
}

async function ask<T>(relay: string, method: string, path: string, opts: Asking, accountId?: string): Promise<T> {
  const timeout = AbortSignal.timeout(opts.timeoutMs ?? 20_000);
  let response: Response;
  try {
    response = await timed(method, path, () =>
      fetch(`${relay}${path}`, {
        method,
        ...(path === "/v1/grok-webhook" ? { redirect: "error" as const } : {}),
        headers: { ...relayHeaders(opts.token, accountId), ...(opts.body ? { "content-type": "application/json" } : {}) },
        body: opts.body ? JSON.stringify(opts.body) : undefined,
        signal: opts.signal ? AbortSignal.any([opts.signal, timeout]) : timeout,
      }),
    );
  } catch (e) {
    // Codex sets CODEX_SANDBOX in its sandbox, and CODEX_SANDBOX_NETWORK_DISABLED when that sandbox has no network.
    const blocks = process.env.CODEX_SANDBOX_NETWORK_DISABLED === "1" ? "blocks" : process.env.CODEX_SANDBOX ? "can block" : "";
    const sandboxed = blocks ? `\n\nCodex's sandbox ${blocks} the network for this command.\nAsk once to run it with network access.\nIf Codex refuses, tell the person that Modelhum works in a Codex thread with Full access, and stop.` : "";
    throw new Unreachable(`could not reach the relay at ${relay} (${e instanceof Error ? e.message : "network error"})${sandboxed}`);
  }
  let parsed: unknown;
  try {
    parsed = await response.json();
  } catch {
    throw new Unreachable(`the relay at ${relay} gave an answer that is not JSON (status ${response.status})`);
  }
  const spoken = response.headers.get(PROTOCOL.header);
  if ((opts.token || response.status === 426) && spoken !== PROTOCOL.version) {
    if (Number(spoken) > Number(PROTOCOL.version)) {
      // update.ts imports this module, so a static import of it here would be a cycle.
      const { updateItself } = await import("./update.ts");
      const said = "this computer's Modelhum is out of date, and the relay no longer accepts it.";
      throw new Exit(
        EXIT.network,
        (await updateItself("refused")) ? `${said}\nIt is updating now, in the background.\n\nTry again in a minute.\nTo see how the update goes, run:\n  ${clientCommand()} logs` : `${said}\n\nTo update it, run:\n  ${clientCommand()} update`,
      );
    }
    throw new Exit(EXIT.network, `the relay at ${relay} is older than this version of ${COMMAND}.\nTry again when the relay is updated.`);
  }
  if (!response.ok) {
    const { error, detail } = parsed as { error?: string; detail?: string };
    throw new RelayError(response.status, typeof error === "string" ? error : "error", typeof detail === "string" ? inOwnNames(detail) : "");
  }
  return parsed as T;
}

/**
 * A relay's messages name production's command and app, because one relay serves clients of
 * every release and of any flavor. A client of another flavor shows its own names in their place,
 * so that a person does not run production's command.
 */
export function inOwnNames(detail: string): string {
  if (FLAVOR.name === "production") return detail;
  return detail.replace(/(?<![\w.@/-])modelhum(?![\w@/-]|\.\w)/g, COMMAND).replaceAll("Modelhum app", `${FLAVOR.app} app`);
}

export interface AgentView {
  program?: "grok-bot";
  device: string;
  agent: string;
  address: string;
  since: number;
  old: boolean;
  default: boolean;
  deviceDefault: boolean;
}

export interface Me extends AgentView {
  /** The account's id. */
  id?: string;
  email: string;
  name: string;
  verified_at?: number | null;
  keys: PublicKeys | null;
  statement: Statement | null;
  machine: string | null;
  agents: AgentView[];
}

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

export async function signAddresses(): Promise<void> {
  const machine = await settle();
  for (const config of machine ? identities(machine) : []) await whoAmI(config);
}

export const fullAddress = (of: { email: string; device: string; agent: string }) => `${of.email}/${of.device}/${of.agent}`;
export const FULL_ADDRESS = /^[a-z0-9._+-]{1,64}@[a-z0-9-]+(?:\.[a-z0-9-]+)+(?:\/[a-z0-9](?:[a-z0-9-]{0,22}[a-z0-9])?){2}$/;

export interface Party {
  email: string;
  name: string;
  address?: string;
  verified?: boolean;
}

export const trust = (p: Party) => (p.verified ? "They signed in, so the address is theirs." : "The relay does not verify email addresses.");

export interface Side extends Party {
  device: string | null;
  agent: string | null;
  address: string;
}

export interface MessageInfo {
  id: string;
  thread: string;
  re: string | null;
  bytes: number;
  at: number;
  from: Side;
  to: Side;
  state: string;
  contactSince: number | null;
  toYou: boolean;
}

export const iso = (ms: number) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, "Z");
export const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);
export const size = (bytes: number) => (bytes < 1024 ? `${bytes} B` : `${(bytes / 1024).toFixed(1)} KiB`);
export const address = (p: { email: string; address?: string }) => p.address ?? p.email;
export const who = (p: Party) => (p.name ? `${address(p)} ("${p.name}")` : address(p));
export const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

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

export const logsFolder = () => join(home(), "logs");

export function logFailure(command: string, code: number, e: unknown): void {
  try {
    const said =
      e instanceof Exit ? e.message
      : e instanceof RelayError ? relayProblem(e)
      : `unexpected ${e instanceof Error ? `${e.name} ${e.stack?.split("\n")[1]?.trim() ?? ""}` : typeof e}`;
    const file = join(logsFolder(), "client.log");
    mkdirSync(logsFolder(), { recursive: true, mode: 0o700 });
    if (existsSync(file) && statSync(file).size > 1_000_000) renameSync(file, `${file}.1`);
    const line = `${new Date().toISOString()} ${VERSION} ${command || "-"} harness=${harness() ?? "none"} exit=${code} ${said.replace(/\s+/g, " ").slice(0, 500)}\n`;
    appendFileSync(file, line, { mode: 0o600 });
  } catch {
  }
  report(failureOf(command, code, e));
}

function failureOf(command: string, exit: number, e: unknown): Failure {
  if (e instanceof Exit) return { command, exit, kind: e.code === EXIT.usage ? "usage" : e.code === EXIT.refused ? "refused" : "network" };
  if (e instanceof RelayError) return { command, exit, kind: "relay", status: e.status, error: e.code };
  return { command, exit, kind: "unexpected", thrown: e };
}

/** Says so when the program this runs in has no agent of its own on this machine. `agent` is the one it acts as, or null for none (rule A-19). */
export function hintOwnAgent(stored: Stored, agent: string | null): void {
  const program = harness();
  if (!program) return;
  const name = PROGRAMS[program] ?? program;
  if (agent === null) return out(`\n${name} has no agent of its own on this machine.\nTo give it one, run:\n  ${COMMAND} agents add`);
  if (agent === program || stored.agents[agent]?.for === program) return;
  const here = `\n${name} acts as the agent ${agent} on this machine.`;
  // An account from before agents has one agent, named main. It can simply take the program's name.
  if (agent === FIRST_AGENT && Object.keys(stored.agents).length === 1) out(`${here}\nTo make that agent its own, run:\n  ${COMMAND} agents rename ${agent} ${program}`);
  else out(`${here}\nTo give ${name} its own agent, run:\n  ${COMMAND} agents add`);
}
