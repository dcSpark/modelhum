// modelhum doctor [--json]: checks that Modelhum works on this computer, and says what to do about
// each problem. It only reads. It writes no file, and it starts only programs that end before it
// does: the installed client with `version`, the MCP server for one tools/list, ps, and the person's
// shell for its PATH when this process's PATH has no modelhum. A request to the relay can start an
// update in the background, as with every command (api in lib.ts).

import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { platform } from "node:os";
import { basename, dirname, join } from "node:path";
import { CLAUDE_SYNCED, claudeDir, claudeInstalledVersion, claudeMarketplace, claudePlugin, claudeSkillFiles, claudeSkills, runsShHooks } from "../../plugins/claude-code/profile.ts";
import { CODEX_HOOK_REVIEW_CLI } from "./codex-hook-review.ts";
import { cachedVersions, codexHome, codexMarketplace, codexPlugin } from "../../plugins/chatgpt/desktop/profile.ts";
import { findCommand, onPath, PLUGIN_KEY, samePath } from "../../plugins/commands.ts";
import {
  api,
  BUILT_IN_RELAY,
  checkRelayUrl,
  clientCommand,
  Exit,
  EXIT,
  flag,
  harness,
  home,
  installedClient,
  loadStored,
  NOT_SET_UP,
  only,
  out,
  plural,
  PROGRAMS,
  programList,
  programsHere,
  RelayError,
  relayProblem,
  shown,
  skillsToPut,
  Unreachable,
  VERSION,
  type Args,
  type Me,
  type Stored,
} from "./lib.ts";
import { acceptDeviceKeys, newKeysOf, standingOf, type NewKey, type Standing } from "./keys.ts";
import { AGENT_VARIABLE, appProcesses, installedApp } from "./logs.ts";
import { opensAtLogin } from "./menu.ts";
import { hooksState, selfCommand, watcherState } from "./notices.ts";
import { pluginReview } from "../../plugins/chatgpt/desktop/install.ts";
import { firstLine, pluginCopy, versionOf } from "../../plugins/install.ts";
import { clientVersion, interrupted, isNewer, isRelease, lookNow, NoReleases, type ClientVersion } from "./update.ts";
import { COMMAND, FLAVOR } from "./flavor.ts";

type Part = "client" | "PATH" | "setup" | "relay" | "other devices" | "updates" | "app" | "Claude Code" | "Codex" | "other AI programs" | "MCP server" | "watcher";

/** What doctor found about one part of Modelhum on this computer. */
interface Check {
  part: Part;
  /** One line for the list of what was checked. */
  found: string;
  /** Each one a block: what is wrong, then what to do. A problem makes doctor exit 3. */
  problems: string[];
  /** Each one a block: worth doing, but nothing is broken. */
  notes: string[];
  /** The computers that the first problems are about, in the same order, for the app's question about their new keys. */
  newKeys?: { device: string; agents: NewKey[] }[];
}

type Found = Omit<Check, "part">;

const RELAY_ASK_MS = 10_000;
const MCP_ANSWER_MS = 10_000;

const fine = (found: string): Found => ({ found, problems: [], notes: [] });
const problem = (found: string, text: string): Found => ({ found, problems: [text], notes: [] });
const note = (found: string, text: string): Found => ({ found, problems: [], notes: [text] });

const and = (words: string[]) => (words.length < 2 ? words.join("") : `${words.slice(0, -1).join(", ")} and ${words.at(-1)}`);

function saidBy(e: unknown): string {
  const said = e instanceof RelayError ? relayProblem(e) : e instanceof Error ? e.message : String(e);
  const sentence = said.charAt(0).toUpperCase() + said.slice(1);
  return e instanceof Unreachable ? `${sentence}\n\nCheck the network, then run this again:\n  ${COMMAND} doctor` : sentence;
}

let installedAsked: Promise<ClientVersion> | undefined;
/** What the installed client says its version is, asked once for all the checks. */
const installed = () => (installedAsked ??= clientVersion(installedClient()));
const installedVersion = async () => {
  const asked = await installed();
  return asked.state === "runs" ? asked.version : null;
};

/** README's install command, from the relay of this computer's setup when it has one. */
function installCommand(): string {
  let relay = "https://modelhum.com";
  try {
    relay = loadStored()?.relay ?? relay;
  } catch {
    // The setup check says that config.json cannot be read.
  }
  return platform() === "win32" ? `irm ${relay}/install.ps1 | iex` : `curl -fsSL ${relay}/install.sh | sh`;
}

async function checkClient(): Promise<Found> {
  const path = shown(installedClient());
  const asked = await installed();
  if (asked.state === "runs") return fine(`${asked.version} at ${path}`);
  if (asked.state === "missing") {
    return problem(`not installed at ${path}`, `The ${COMMAND} client is not installed at ${path}.\nThe plugins' hooks, the MCP server and the ${FLAVOR.app} app run it from there.\n\nTo install it, run:\n  ${installCommand()}`);
  }
  return problem(`at ${path}, and it does not run`, `The ${COMMAND} client at ${path} does not run.\nIt said: ${asked.said}\n\nTo install it again, run:\n  ${installCommand()}`);
}

/** How to put the installed client's folder on PATH, for the shell that runs this. */
function pathFix(): string {
  const folder = dirname(installedClient());
  if (platform() === "win32") {
    return `To put it on PATH, run this in PowerShell:\n  [Environment]::SetEnvironmentVariable("Path", [Environment]::GetEnvironmentVariable("Path", "User") + ";${folder}", "User")`;
  }
  const written = process.env.MODELHUM_HOME ? folder : `$HOME/${FLAVOR.home}/bin`;
  const shell = basename(process.env.SHELL ?? "");
  if (shell === "fish") return `To put it on PATH, run this in fish:\n  fish_add_path "${written}"`;
  const file = shell === "zsh" ? "~/.zshrc" : shell !== "bash" ? "~/.profile" : platform() === "darwin" ? "~/.bash_profile" : "~/.bashrc";
  return `To put it on PATH, add this line to ${file}:\n  export PATH="${written}:$PATH"`;
}

/**
 * The PATH that new terminals and AI sessions get: this process's, which is an AI's shell PATH when
 * an AI runs doctor, else the person's shell's. The Modelhum app runs doctor with the system's PATH.
 */
async function checkPath(): Promise<Found> {
  const client = installedClient();
  const here = onPath(COMMAND);
  const found = here ?? (await findCommand(COMMAND));
  if (found === null) {
    return problem(`no ${COMMAND} command`, `The ${COMMAND} command is not on PATH.\nAn AI then has to run it as ${shown(client)}.\n\n${pathFix()}\nNew terminals and new AI sessions then find it.`);
  }
  if (samePath(found, client)) return fine(`${COMMAND} is ${shown(found)}${here === null ? ", on the PATH of the person's shell" : ""}`);
  const [other, own] = await Promise.all([clientVersion(found), installed()]);
  const version = (asked: ClientVersion) => (asked.state === "runs" ? `, version ${asked.version}` : "");
  return problem(
    `${COMMAND} is ${shown(found)}, another client`,
    `The ${COMMAND} command on PATH is ${shown(found)}${version(other)}.\nIt is not the installed client ${shown(client)}${version(own)}.\n\nTo use the installed client, remove ${shown(found)}, or put ${shown(dirname(client))} first on PATH.`,
  );
}

async function checkSetup(): Promise<Found> {
  const stored = loadStored();
  if (!stored) return problem("not set up", NOT_SET_UP);
  const agents = Object.keys(stored.agents);
  return fine(`${stored.email}, ${stored.device ? `the device ${stored.device}` : "a device that is not named yet"}, ${agents.length === 1 ? "the agent" : "the agents"} ${and(agents)}`);
}

// forgetRemoved, which setup and agents add run first, forgets each agent that the relay does not accept.
const goneAgent = (name: string) =>
  `The relay does not accept the agent ${name} of this computer.\nIt was removed from the person's account, perhaps on another computer.\n\n- To add it again, run:\n    ${COMMAND} agents add ${name}\n- To forget it here, run:\n    ${COMMAND} setup`;
const ALL_GONE = `The relay does not accept any agent of this computer.\nThey were removed from the person's account, or the account was removed.\n\nTo set up this computer again, run:\n  ${COMMAND} setup`;

async function checkRelay(): Promise<Found> {
  let stored: Stored | null;
  try {
    stored = loadStored();
  } catch {
    return fine("not asked, because the setup cannot be read");
  }
  const relay = stored?.relay ?? checkRelayUrl(process.env.MODELHUM_RELAY ?? BUILT_IN_RELAY);
  if (!stored) {
    try {
      await api(relay, "GET", "/v1/config", { timeoutMs: RELAY_ASK_MS });
    } catch (e) {
      return problem(`could not ask ${relay}`, saidBy(e));
    }
    return fine(`${relay} answers`);
  }
  const agents = Object.keys(stored.agents);
  const asked = await Promise.allSettled(agents.map((name) => api<Me>(relay, "GET", "/v1/me", { token: stored.agents[name]!.token, timeoutMs: RELAY_ASK_MS })));
  const failed = asked.flatMap((result, at) => (result.status === "rejected" ? [{ agent: agents[at]!, error: result.reason as unknown }] : []));
  const isGone = (error: unknown) => error instanceof RelayError && error.status === 401;
  const gone = failed.filter(({ error }) => isGone(error)).map(({ agent }) => agent);
  const other = [...new Set(failed.filter(({ error }) => !isGone(error)).map(({ error }) => saidBy(error)))];
  const problems = [...other, ...(gone.length === agents.length ? [ALL_GONE] : gone.map(goneAgent))];
  if (problems.length === 0) return fine(`${relay} answers, and accepts ${agents.length === 1 ? "the agent" : "each of the agents"} ${and(agents)}`);
  return { found: other.length > 0 ? `could not ask ${relay}` : `${relay} answers, and does not accept ${and(gone)}`, problems, notes: [] };
}

/** What the keys of one of the person's other devices are to this computer, the worst of its agents first. */
const DEVICE_KEYS: [Standing, (device: string) => string][] = [
  ["changed", (device) => `${device} has other keys than this computer remembers`],
  ["not signed", (device) => `${device} has keys that their holder did not sign`],
  ["mismatched", (device) => `${device} has a key code that the person reported as different`],
  ["remembered", (device) => `${device} has the keys that this computer remembers`],
  ["never written to", (device) => `this computer did not write to ${device} yet`],
];

function changedKeys(device: string, addresses: string[]): string {
  return [
    `The device ${device} has other keys than this computer remembers.`,
    "This happens when that machine was reset and set up again.",
    "A relay that wants to read the messages can also do this.",
    `This computer sends nothing to ${device}, and holds what comes from it, until the person accepts the new keys.`,
    "",
    `Only if the person set up ${device} again themselves, ${acceptDeviceKeys(device, addresses)}`,
  ].join("\n");
}

/**
 * The person's other devices, by the keys that the relay gives for each of their agents now. A
 * machine learns that keys changed only when it writes there or hears from there, so without this
 * a device that was set up again shows nowhere until then. It asks the relay, and writes to no
 * agent.
 */
async function checkOtherDevices(): Promise<Found> {
  let stored: Stored | null;
  try {
    stored = loadStored();
  } catch {
    return fine("not asked, because the setup cannot be read");
  }
  if (!stored) return fine("not asked, because this computer is not set up");
  const asker = Object.values(stored.agents).find((agent) => agent.keys && agent.registered);
  if (!asker) return fine("not asked, because no agent of this computer is on the relay");
  const who = { relay: stored.relay, token: asker.token };
  let me: Me;
  try {
    me = await api<Me>(who.relay, "GET", "/v1/me", { token: who.token, timeoutMs: RELAY_ASK_MS });
  } catch {
    return fine("not asked, because the relay did not answer for this computer");
  }
  const others = me.agents.filter((agent) => agent.device !== me.device);
  if (others.length === 0) return fine("none");
  const stood = await Promise.all(others.map(async (agent) => ({ agent, standing: await standingOf(who, agent.address) })));
  const devices = [...new Set(others.map((agent) => agent.device))].map((device) => {
    const here = stood.filter(({ agent }) => agent.device === device);
    const [, words] = DEVICE_KEYS.find(([kind]) => here.some((one) => one.standing === kind))!;
    return { device, found: words(device), agents: here.filter(({ agent }) => !agent.old).map(({ agent }) => agent.address), changed: here.filter((one) => one.standing === "changed").map(({ agent }) => agent.address) };
  });
  const withNewKeys = devices.filter(({ changed }) => changed.length > 0);
  const newKeys = (await Promise.all(withNewKeys.map(async ({ device, agents }) => ({ device, agents: await newKeysOf(who, agents) })))).filter(({ agents }) => agents.length > 0);
  const affected = (kind: Standing) => [...new Set(stood.filter(({ standing }) => standing === kind).map(({ agent }) => agent.device))];
  return {
    found: devices.map(({ found }) => found).join(", "),
    problems: [
      ...withNewKeys.map(({ device, changed }) => changedKeys(device, changed)),
      ...affected("mismatched").map((device) => `The key code for ${device} did not match. Check the code on both devices before you send a message.`),
      ...affected("not signed").map((device) => `The relay gives keys for the device ${device} that their holder did not sign for that address.\nThis computer sends nothing there.\n\nTell the person that the relay is broken, or does not act as a relay must.`),
    ],
    notes: [],
    ...(newKeys.length ? { newKeys } : {}),
  };
}

async function checkUpdates(): Promise<Found> {
  if (!isRelease) return fine("a development build, so it does not look for releases");
  const pending = interrupted();
  if (pending) {
    const version = pending.tag.slice(1);
    return problem(`the update to ${version} did not finish`, `The update to Modelhum ${version} did not finish.\n\nTo finish it, run:\n  ${clientCommand()} update`);
  }
  let found: Awaited<ReturnType<typeof lookNow>>["found"];
  try {
    found = (await lookNow(await installedVersion())).found;
  } catch (e) {
    if (e instanceof NoReleases) return fine("the relay holds no releases, so updates come from the install command");
    return note("could not look for a new release", `Could not look for a new release of Modelhum.\n${saidBy(e)}`);
  }
  const { current, latest } = found;
  if (found.available) return note(`${current}, and ${latest} is available`, `Modelhum ${latest} is available, and this computer has ${current}.\n\nTo update, run:\n  ${clientCommand()} update`);
  return fine(current === latest ? `${current}, the latest release` : `${current}, and the latest release is ${latest}`);
}

async function checkApp(): Promise<Found> {
  const app = installedApp();
  if (!app) return fine("not installed. It is optional.");
  // Only macOS names a process by its program's whole path, which tells this app from another copy.
  const running = appProcesses().filter(({ program }) => platform() !== "darwin" || samePath(program, join(app.path, "Contents", "MacOS", "Modelhum")));
  const client = await installedVersion();
  const problems: string[] = [];
  if (app.version !== null && client !== null && app.version !== client) {
    // modelhum update changes nothing when the client has the latest release already.
    const fix = isNewer(`v${client}`, app.version)
      ? `To get the app of the client's release, run the install command again:\n  ${installCommand()}`
      : `To bring both to the latest release, run:\n  ${clientCommand()} update`;
    problems.push(`The ${FLAVOR.app} app is version ${app.version}, and the installed client is version ${client}.\nThe app cannot read what a client of another version answers.\n\n${fix}`);
  }
  const marked = [...new Set(running.flatMap(({ variables }) => (variables ?? []).filter((name) => AGENT_VARIABLE.test(name))))];
  if (marked.length > 0) {
    const from = platform() === "darwin" ? "Applications" : platform() === "win32" ? "the Start menu" : "the app menu";
    problems.push(`The ${FLAVOR.app} app runs with ${and(marked)}, which an AI program sets.\nIts client commands then act as that AI, and refuse what is only for a person.\n\nQuit the app, then open it again from ${from}.`);
  }
  const state = `${running.length > 0 ? "running" : "not running"}, ${opensAtLogin() ? "opens at login" : "does not open at login"}`;
  return { found: `${app.version ?? "an unknown version"} at ${shown(app.path)}, ${state}`, problems, notes: [] };
}

const hooksOf = (program: "claude" | "codex") => hooksState(program === "claude").find((hooks) => hooks.program === program)!;

async function checkClaudeCode(): Promise<Found> {
  if (!existsSync(claudeDir())) return fine("not on this computer");
  const hooks = hooksOf("claude");
  const plugin = hooks.plugin ? { key: hooks.plugin, enabled: true } : claudePlugin();
  const files = claudeSkillFiles();
  const addPlugin = `To add the plugin, run:\n  ${COMMAND} plugin install --only claude`;
  if (plugin === null && files.length === 0) {
    return problem(`neither the ${FLAVOR.app} plugin nor the Modelhum skills`, `Claude Code has neither the ${FLAVOR.app} plugin nor the Modelhum skills.\nIts sessions do not know how to use Modelhum.\n\n${addPlugin}`);
  }
  if (plugin === null) {
    const without = hooks.wake ? "it has no Modelhum MCP server" : "it has no Modelhum MCP server, and an idle session does not wake when a message arrives";
    return note(`the Modelhum skills as files, without the ${FLAVOR.app} plugin`, `Claude Code has the Modelhum skills as files, without the ${FLAVOR.app} plugin.\nWithout the plugin, ${without}.\n\n${addPlugin}`);
  }
  if (!plugin.enabled) return note(`the ${FLAVOR.app} plugin is turned off`, `The ${FLAVOR.app} plugin is turned off in Claude Code.\n\nTo turn it on, run:\n  ${COMMAND} plugin install --only claude`);
  const version = claudeInstalledVersion(plugin.key);
  const source = plugin.key === CLAUDE_SYNCED ? null : claudeMarketplace(plugin.key.slice(plugin.key.indexOf("@") + 1));
  const fromCopy = source !== null && samePath(source, pluginCopy());
  const copy = versionOf(pluginCopy(), "claude-code/.claude-plugin");
  const problems: string[] = [];
  if (fromCopy && copy !== "" && version !== copy) {
    problems.push(`Claude Code runs the ${FLAVOR.app} plugin ${version || "of an unknown version"}, and this computer has version ${copy}.\n\nTo update it, run:\n  ${COMMAND} plugin update`);
  }
  // With the plugin on, notices on also removes the skills as files (tidySkills in notices.ts).
  if (files.length > 0) {
    problems.push(`Claude Code has the ${FLAVOR.app} plugin, and also the Modelhum skills as files in ${shown(claudeSkills())}.\nEach Modelhum skill shows two times.\n\nTo remove the files, run:\n  ${COMMAND} notices on --only claude`);
  }
  if (hooks.twice) {
    problems.push(`Claude Code has the Modelhum hooks in the plugin, and also in ${shown(join(claudeDir(), "settings.json"))}.\nEach hook runs two times.\n\nTo remove them from settings.json, run:\n  ${COMMAND} notices on --only claude`);
  }
  if (platform() === "win32" && !runsShHooks()) {
    problems.push(`Claude Code finds no Git Bash on this computer, so it cannot run the plugin's hooks.\n\nInstall Git for Windows, then run:\n  ${COMMAND} plugin install --only claude`);
  }
  const origin = plugin.key === CLAUDE_SYNCED ? ", from your Claude account" : fromCopy ? "" : `, from another marketplace, ${source || plugin.key}`;
  return { found: `the ${FLAVOR.app} plugin${version ? ` ${version}` : ""} is on${origin}`, problems, notes: [] };
}

async function checkCodex(): Promise<Found> {
  if (!existsSync(codexHome())) return fine("not on this computer");
  const plugin = codexPlugin();
  if (plugin === null) {
    return problem(`no ${FLAVOR.app} plugin`, `Codex does not have the ${FLAVOR.app} plugin.\nCodex gets the Modelhum skills, notices and MCP server only from the plugin.\n\nTo add it, run:\n  ${COMMAND} plugin install --only codex`);
  }
  if (!plugin.enabled) return note(`the ${FLAVOR.app} plugin is turned off`, `The ${FLAVOR.app} plugin is turned off in Codex.\n\nTo turn it on, run:\n  ${COMMAND} plugin install --only codex`);
  const source = codexMarketplace();
  const fromCopy = plugin.key === PLUGIN_KEY && source !== null && samePath(source, pluginCopy());
  const copy = versionOf(pluginCopy(), "modelhum/.codex-plugin");
  const cached = copy !== "" && cachedVersions(plugin.key).includes(copy);
  const problems: string[] = [];
  const notes: string[] = [];
  if (fromCopy && copy !== "" && !cached) problems.push(`Codex does not run version ${copy} of the ${FLAVOR.app} plugin, which this computer has.\n\nTo update it, run:\n  ${COMMAND} plugin update`);
  if (hooksOf("codex").twice) {
    problems.push(`Codex has the Modelhum hooks in the plugin, and also in ${shown(join(codexHome(), "hooks.json"))}.\nEach hook runs two times.\n\nTo remove them from hooks.json, run:\n  ${COMMAND} notices on --only codex`);
  }
  if (pluginReview()) notes.push(`Codex asks for a review of the ${FLAVOR.app} plugin's hooks, because the plugin changed.\n${CODEX_HOOK_REVIEW_CLI}\n\nWhen that is done, run:\n  ${COMMAND} plugin dismiss`);
  const from = fromCopy ? "" : `, from another marketplace, ${plugin.key === PLUGIN_KEY && source ? source : plugin.key}`;
  return { found: `the ${FLAVOR.app} plugin${cached ? ` ${copy}` : ""} is on${from}`, problems, notes };
}

async function checkOtherPrograms(): Promise<Found> {
  const programs = programsHere().filter((program) => program !== "claude" && program !== "codex");
  if (programs.length === 0) return fine("none of them is on this computer");
  const problems = programs.flatMap((program) => {
    const stale = skillsToPut(program).map(({ name }) => name);
    if (stale.length === 0) return [];
    const [skills, them] = stale.length === 1 ? ["skill", "it"] : ["skills", "them"];
    return [`The Modelhum ${skills} ${and(stale)} of ${PROGRAMS[program] ?? program} ${stale.length === 1 ? "is" : "are"} missing or out of date.\n\nTo copy ${them}, run the install command again:\n  ${installCommand()}`];
  });
  return { found: problems.length === 0 ? `${programList(programs)} ${programs.length === 1 ? "has" : "have"} the Modelhum skills` : programList(programs), problems, notes: [] };
}

/** The number of tools that an MCP server of this command lists, as an AI program starts it, or the first line it printed. */
function toolsOf(command: string[], program: string): Promise<{ tools: number } | { said: string }> {
  const requests = [
    { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: `${COMMAND} doctor`, version: VERSION } } },
    { jsonrpc: "2.0", method: "notifications/initialized" },
    { jsonrpc: "2.0", id: 2, method: "tools/list" },
  ];
  return new Promise((resolve) => {
    let printed = "";
    let complained = "";
    const child = spawn(command[0]!, [...command.slice(1), "mcp", "--harness", program], { stdio: ["pipe", "pipe", "pipe"], timeout: MCP_ANSWER_MS, windowsHide: true });
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => (printed += chunk));
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => (complained += chunk));
    child.on("error", (e) => resolve({ said: e.message }));
    child.on("close", (_code, signal) => {
      const answers = printed.split("\n").flatMap((line) => {
        try {
          return [JSON.parse(line) as { id?: unknown; result?: { tools?: unknown } }];
        } catch {
          return [];
        }
      });
      const tools = answers.find((answer) => answer.id === 2)?.result?.tools;
      if (Array.isArray(tools)) return resolve({ tools: tools.length });
      const output = `${complained}\n${printed}`;
      resolve({ said: output.trim() === "" && signal !== null ? `nothing in ${MCP_ANSWER_MS / 1000} seconds` : firstLine(output) });
    });
    child.stdin.on("error", () => {});
    child.stdin.end(requests.map((request) => `${JSON.stringify(request)}\n`).join(""));
  });
}

async function checkMcpServer(): Promise<Found> {
  const command = (await installed()).state === "missing" ? selfCommand() : [installedClient()];
  const answered = await toolsOf(command, harness() ?? "claude");
  if ("tools" in answered) return fine(`answers, with ${plural(answered.tools, "tool")}`);
  return problem("does not answer", `The Modelhum MCP server did not answer.\nIt said: ${answered.said}\n\nTo see what went wrong, run:\n  ${COMMAND} logs`);
}

async function checkWatcher(): Promise<Found> {
  const watcher = watcherState();
  if (!watcher.running) {
    if (!watcher.service) return fine(`not running, so this computer does not answer the person's other devices. ${COMMAND} watch install starts it, and so does an AI that opens or joins a channel, or sends a message.`);
    return problem(
      "installed as a background service, and not running",
      `The watcher is installed as a background service, and it does not run.\nWithout it, no notification shows when a message arrives.\n\nTo start it again, run:\n  ${COMMAND} watch install`,
    );
  }
  const client = await installedVersion();
  const expected = client ?? VERSION;
  const found = `runs ${watcher.version === null ? "an older Modelhum" : `Modelhum ${watcher.version}`}, and ${watcher.service ? "starts at login" : "does not start at login"}`;
  if (watcher.version === expected) return fine(found);
  return problem(
    found,
    `The watcher runs ${watcher.version === null ? "an older Modelhum" : `Modelhum ${watcher.version}`}, and ${client === null ? "this client" : "the installed client"} is ${expected}.\n\nTo restart it with the installed client, run:\n  ${COMMAND} watch install`,
  );
}

const CHECKS: { part: Part; check: () => Promise<Found> }[] = [
  { part: "client", check: checkClient },
  { part: "PATH", check: checkPath },
  { part: "setup", check: checkSetup },
  { part: "relay", check: checkRelay },
  { part: "other devices", check: checkOtherDevices },
  { part: "updates", check: checkUpdates },
  { part: "app", check: checkApp },
  { part: "Claude Code", check: checkClaudeCode },
  { part: "Codex", check: checkCodex },
  { part: "other AI programs", check: checkOtherPrograms },
  { part: "MCP server", check: checkMcpServer },
  { part: "watcher", check: checkWatcher },
];

async function run({ part, check }: (typeof CHECKS)[number]): Promise<Check> {
  try {
    return { part, ...(await check()) };
  } catch (e) {
    return { part, found: "could not be checked", problems: [saidBy(e)], notes: [] };
  }
}

export async function doctor(args: Args): Promise<void> {
  only(args, ["json"]);
  if (args.positional.length > 0) throw new Exit(EXIT.usage, `usage: ${COMMAND} doctor [--json]`);
  const checks = await Promise.all(CHECKS.map(run));
  const problems = checks.flatMap((check) => check.problems);
  if (flag(args, "json") === "true") {
    out(JSON.stringify({ version: VERSION, problems: problems.length, checks }, null, 2));
  } else {
    const head = problems.length === 0 ? "Found no problems." : `Found ${plural(problems.length, "problem")}.`;
    const checked = ["Checked:", ...checks.map(({ part, found }) => `- ${part}: ${found}`)].join("\n");
    out([head, ...problems, ...checks.flatMap((check) => check.notes), checked].join("\n\n"));
  }
  if (problems.length > 0) throw new Exit(EXIT.refused, `fix the problems above.\nThen, to check again, run:\n  ${COMMAND} doctor`);
}
