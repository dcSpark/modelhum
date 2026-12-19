// modelhum plugin install|update|dismiss [--only claude|codex] adds the copy of the plugins that the
// installers keep in ~/.modelhum/plugin to Claude Code and Codex, with each program's own command,
// or brings the program's copy up to it. update, which the installers run, leaves alone a plugin
// that the person removed or turned off. The release keeps plugins/claude-code
// and plugins/modelhum because installed clients look for these paths.

import { existsSync, readFileSync, rmSync } from "node:fs";
import { platform } from "node:os";
import { join, resolve } from "node:path";
import { claudeDir, claudeInstalledVersion, claudeMarketplace, claudePlugin, claudePluginOn, runsShHooks, syncedClaudePaths, syncedClaudePlugin, tidyClaudeSkills } from "./claude.ts";
import { cachedVersions, codexHome, codexMarketplace, codexPlugin, findCommand, MARKETPLACE, PLUGIN_KEY, runCodex as runProgram, samePath } from "./codex.ts";
import { clientCommand, Exit, EXIT, flag, harness, home, only, out, PROGRAMS, putSkills, writeAtomic, type Args } from "./lib.ts";
import { CODEX_HOOK_REVIEW, CODEX_HOOK_REVIEW_CLI } from "./codex-hook-review.ts";
import { dropHooksOf } from "./notices.ts";
import { isNewer } from "./update.ts";
import { COMMAND, FLAVOR } from "./flavor.ts";

export const pluginCopy = () => join(home(), "plugin");
const installRecord = () => join(home(), "plugin-installed");
const reviewNote = () => join(home(), "plugin-review");

/** What the person still has to do in Codex after the plugin changed, for the Modelhum app, until it is dismissed. */
export function pluginReview(): string | null {
  try {
    return readFileSync(reviewNote(), "utf8").trim() ? CODEX_HOOK_REVIEW : null;
  } catch {
    return null;
  }
}

function installedHomes(): string[] {
  try {
    return readFileSync(installRecord(), "utf8").split("\n").filter((line) => line !== "");
  } catch {
    return [];
  }
}

const installedHere = () => installedHomes().some((folder) => samePath(folder, codexHome()));

function recordInstall(): void {
  if (installedHere()) return;
  writeAtomic(installRecord(), [...installedHomes(), resolve(codexHome())].map((folder) => `${folder}\n`).join(""));
}

const TAKERS = ["claude", "codex"] as const;
type Taker = (typeof TAKERS)[number];

export function versionOf(folder: string, manifest: string): string {
  try {
    const parsed = JSON.parse(readFileSync(join(folder, "plugins", manifest, "plugin.json"), "utf8")) as { version?: unknown };
    return typeof parsed.version === "string" && /^[0-9A-Za-z.-]{1,40}$/.test(parsed.version) ? parsed.version : "";
  } catch {
    return "";
  }
}

const typed = (path: string) => (/^[A-Za-z0-9_.:/\\-]+$/.test(path) ? path : platform() === "win32" ? `"${path}"` : `'${path.replaceAll("'", `'\\''`)}'`);

export const firstLine = (output: string) => output.split(/\r?\n/).find((line) => line.trim() !== "")?.trim().slice(0, 300) ?? "nothing";

const isHere = (program: Taker) => existsSync(program === "claude" ? claudeDir() : codexHome()) || harness() === program;

/**
 * Looks for the command of each program here, which puts the folders of the person's shell on
 * PATH when a command is in none of this process's. `modelhum update` does it before the
 * installer runs, because the installer looks for the claude command on the PATH that it gets.
 */
export async function findPrograms(): Promise<void> {
  for (const program of TAKERS) {
    if (isHere(program)) await findCommand(program);
  }
}

export async function plugin(args: Args): Promise<void> {
  only(args, ["only"]);
  const [action, ...extra] = args.positional;
  const named = flag(args, "only")?.toLowerCase();
  if (extra.length > 0 || (action !== "install" && action !== "update" && action !== "dismiss") || (named !== undefined && !(TAKERS as readonly string[]).includes(named))) {
    throw new Exit(EXIT.usage, `usage: ${COMMAND} plugin install|update|dismiss [--only claude|codex]`);
  }
  if (action === "dismiss") return rmSync(reviewNote(), { force: true });
  const asked = action === "install";
  // From an AI, install changes the program it runs in and no other. update is the installers'
  // step, so it does each program here, as the installers give each program its skills.
  const running = harness();
  if (asked && named === undefined && running !== null && !(TAKERS as readonly string[]).includes(running)) {
    return out(`${PROGRAMS[running] ?? running} takes no plugin, so nothing changed.\n\nIt has the ${FLAVOR.app} skills as files.`);
  }
  const one = (named ?? (asked && running !== null ? running : undefined)) as Taker | undefined;
  const programs = TAKERS.filter((program) => (one === undefined || program === one) && isHere(program));
  if (programs.length === 0) {
    if (asked) out(one ? `${PROGRAMS[one]} is not on this machine, so there is nothing to change.` : "Found neither Claude Code nor Codex on this machine, so there is nothing to change.");
    return;
  }
  for (const [at, program] of programs.entries()) {
    const said = await (program === "claude" ? forClaude : forCodex)(asked, pluginCopy());
    if (said && at < programs.length - 1) out("");
  }
}

const problemFor = (asked: boolean) => (text: string) => {
  if (asked) throw new Exit(EXIT.refused, text);
  out(text.charAt(0).toUpperCase() + text.slice(1));
};

const tryAgain = (program: Taker) => `\n\nTo try again, run:\n  ${COMMAND} plugin install --only ${program}`;

const noCopy = (folder: string, name: string) => `this machine has no copy of the ${FLAVOR.app} plugin for ${name}.\nThe installer of a newer Modelhum puts one in ${folder}.\n\nTo get it, run:\n  ${clientCommand()} update`;

export async function repairCodexPlugin(): Promise<void> {
  const plugin = codexPlugin();
  if (!plugin?.enabled || plugin.key !== PLUGIN_KEY) return;
  const folder = pluginCopy();
  const source = codexMarketplace();
  if (!source || !samePath(source, folder)) return;
  const version = versionOf(folder, "modelhum/.codex-plugin");
  if (version && cachedVersions(plugin.key).every((cached) => isNewer(`v${version}`, cached))) await forCodex(false, folder);
}

async function forCodex(asked: boolean, folder: string): Promise<boolean> {
  const problem = problemFor(asked);
  if (!existsSync(join(folder, ".agents", "plugins", "marketplace.json"))) {
    if (!asked) return false;
    throw new Exit(EXIT.refused, noCopy(folder, "Codex"));
  }
  let version = versionOf(folder, "modelhum/.codex-plugin");
  const before = codexPlugin();
  const registered = codexMarketplace();
  if (before && before.key !== PLUGIN_KEY) {
    out(`Codex has the ${FLAVOR.app} plugin from another marketplace, ${before.key}, so it was left as it is.`);
    return true;
  }
  // A plugin that the person removed or turned off stays so, until they ask for it.
  const removedOrOff = (before === null && installedHere()) || before?.enabled === false;
  if (!asked && removedOrOff) return false;

  const codex = await findCommand("codex");
  if (!codex) {
    if (before?.enabled) out(`The ${FLAVOR.app} plugin in Codex stays at its old version, because the codex command is not on PATH.\n\nTo update it, run:\n  codex plugin add ${PLUGIN_KEY}`);
    else out(`Did not add the ${FLAVOR.app} plugin to Codex, because the codex command is not on PATH.\n\nCodex gets the ${FLAVOR.app} skills and hooks only from the ${FLAVOR.app} plugin.\n\nTo add it, run:\n  codex plugin marketplace add ${typed(folder)}\n  codex plugin add ${PLUGIN_KEY}`);
    return true;
  }
  if (registered === null) {
    const added = runProgram(codex, ["plugin", "marketplace", "add", folder]);
    if (!added.ok) {
      problem(`Codex did not add the ${FLAVOR.app} marketplace in ${folder}.\n\nIt said: ${firstLine(added.output)}${tryAgain("codex")}`);
      return true;
    }
  } else if (!samePath(registered, folder)) {
    // Codex takes one source for each marketplace name, as when the person added the repository.
    out(`Codex gets the ${FLAVOR.app} plugin from ${registered || "another marketplace"}, so ${folder} was not added.`);
    if (!asked) return true;
    version = "";
  }
  // Codex asks for a new review of the hooks after any change to the plugin's files, a new version too.
  const known = before?.enabled === true && version !== "" && cachedVersions(before.key).includes(version);
  const installed = runProgram(codex, ["plugin", "add", PLUGIN_KEY]);
  if (!installed.ok || codexPlugin()?.enabled !== true) {
    problem(`Codex did not install the ${FLAVOR.app} plugin.\n\nIt said: ${firstLine(installed.output)}${tryAgain("codex")}`);
    return true;
  }
  recordInstall();

  const hooks = dropSettingsHooks("codex");
  const numbered = version ? ` ${version}` : "";
  const changed = before?.enabled === true && version !== "" && !known;
  if (!before?.enabled) out(`Added the ${FLAVOR.app} plugin${numbered} to Codex.`);
  else if (known) out(`The ${FLAVOR.app} plugin in Codex is up to date, at version ${version}.`);
  else if (version) out(`The ${FLAVOR.app} plugin in Codex is now version ${version}.`);
  else out(`Codex installed the ${FLAVOR.app} plugin again, from where it gets it.`);
  details([
    !before?.enabled ? `It gives Codex the ${FLAVOR.app} skills and hooks for new messages.` : "",
    hooks ? `Removed the ${FLAVOR.app} hooks from ${hooks}, because the plugin has the same hooks.` : "",
  ]);
  if (!before?.enabled || hooks || changed) {
    if (!before?.enabled || hooks) out("\nNew Codex sessions get the plugin.");
    out(`\n${CODEX_HOOK_REVIEW_CLI}`);
    writeAtomic(reviewNote(), `${CODEX_HOOK_REVIEW}\n`);
  }
  return true;
}

// Where the claude command is here, the installers leave the skills out of ~/.claude/skills, so a
// plugin that cannot be on gets them as files.
async function forClaude(asked: boolean, folder: string): Promise<boolean> {
  const problem = problemFor(asked);
  if (!existsSync(join(folder, ".claude-plugin", "marketplace.json"))) {
    if (!asked) return false;
    throw new Exit(EXIT.refused, noCopy(folder, "Claude Code"));
  }
  let version = versionOf(folder, "claude-code/.claude-plugin");
  const before = claudePlugin();
  // The key names the marketplace, so a plugin that is there already is changed by its own key, such as modelhum@company.
  const key = before?.key ?? PLUGIN_KEY;
  const registered = claudeMarketplace(key.slice(key.indexOf("@") + 1));
  // A plugin that the person removed or turned off stays so, until they ask for it.
  if (!asked && ((before === null && registered !== null) || before?.enabled === false)) return false;

  const asFiles = () => {
    const skills = putSkills("claude");
    return skills ? `\n\nPut the ${FLAVOR.app} skills in ${skills}, because Claude Code does not have them from the plugin.` : "";
  };
  const claude = await findCommand("claude");
  if (!claude) {
    if (!before && claudePluginOn(home(), false)) {
      out(`Kept the ${FLAVOR.app} plugin from your Claude account.\nThe claude command is not on PATH.`);
      return true;
    }
    if (before?.enabled) {
      out(`The ${FLAVOR.app} plugin in Claude Code stays at its old version, because the claude command is not on PATH.\n\nTo update it, run:\n  claude plugin update ${key}`);
    } else {
      out(`Did not add the ${FLAVOR.app} plugin to Claude Code, because the claude command is not on PATH.${asFiles()}\n\nTo add it, run:\n  claude plugin marketplace add ${typed(folder)}\n  claude plugin install ${PLUGIN_KEY}`);
    }
    return true;
  }
  if (!runsShHooks()) {
    // Without Git Bash, Claude Code on Windows runs hooks with PowerShell, which cannot run the plugin's.
    out(`Did not add the ${FLAVOR.app} plugin to Claude Code, because Claude Code runs the plugin's hooks with Git Bash, which this computer does not have.${before?.enabled ? "" : asFiles()}\n\nTo add it, install Git for Windows, then run:\n  ${COMMAND} plugin install --only claude`);
    return true;
  }
  const synced = !before && syncedClaudePlugin(claude);
  if (synced) {
    const { file, paths, profile } = syncedClaudePaths(home());
    if (paths[profile] !== synced) writeAtomic(file, JSON.stringify({ ...paths, [profile]: synced }));
    out(`Claude Code already uses the ${FLAVOR.app} plugin from your Claude account.`);
    reportClaudeSetup(false);
    return true;
  }
  if (registered === null) {
    const added = runProgram(claude, ["plugin", "marketplace", "add", folder]);
    if (!added.ok) {
      problem(`Claude Code did not add the ${FLAVOR.app} marketplace in ${folder}.\n\nIt said: ${firstLine(added.output)}${asFiles()}${tryAgain("claude")}`);
      return true;
    }
  } else if (!samePath(registered, folder)) {
    // Claude Code takes one source for each marketplace name, as when the person added the repository.
    out(`Claude Code gets the ${FLAVOR.app} plugin from ${registered || "another marketplace"}, so ${folder} was not added.`);
    if (!asked) return true;
    version = "";
  }
  // Claude Code keeps an installed plugin by its version, and takes new files only with a new version.
  const installedVersion = before ? claudeInstalledVersion(before.key) : "";
  const known = before?.enabled === true && version !== "" && installedVersion === version;
  // An installed plugin that is turned off is turned on with enable (https://code.claude.com/docs/en/plugins/cli-reference).
  const turnOn = before !== null && !before.enabled && installedVersion !== "";
  // Without --scope, enable and update pick the scope themselves, which can be a project's. The client reads the user's.
  const user = ["--scope", "user"];
  const update = ["plugin", "update", key, ...user];
  const steps = before?.enabled ? [update] : turnOn ? [["plugin", "enable", key, ...user], ...(version !== "" && installedVersion !== version ? [update] : [])] : [["plugin", "install", PLUGIN_KEY, ...user]];
  let done = { ok: true, output: "" };
  for (const step of steps) {
    done = runProgram(claude, step);
    if (!done.ok) break;
  }
  if (!done.ok || claudePlugin()?.enabled !== true) {
    if (registered === null) forgetMarketplace(claude);
    problem(`Claude Code did not ${before?.enabled ? "update" : turnOn ? "turn on" : "install"} the ${FLAVOR.app} plugin.\n\nIt said: ${firstLine(done.output)}${before?.enabled ? "" : asFiles()}${tryAgain("claude")}`);
    return true;
  }

  const numbered = version ? ` ${version}` : "";
  if (turnOn) out(`Turned on the ${FLAVOR.app} plugin${numbered} in Claude Code again.`);
  else if (!before?.enabled) out(`Added the ${FLAVOR.app} plugin${numbered} to Claude Code.`);
  else if (known) out(`The ${FLAVOR.app} plugin in Claude Code is up to date, at version ${version}.`);
  else if (version) out(`The ${FLAVOR.app} plugin in Claude Code is now version ${version}.`);
  else out(`Claude Code updated the ${FLAVOR.app} plugin from where it gets it.`);
  reportClaudeSetup(!before?.enabled && !turnOn);
  if (!before?.enabled) out("\nNew Claude Code sessions get the plugin.\n\nTo get it in a session that is open now, run there:\n  /reload-plugins");
  return true;
}

function reportClaudeSetup(added: boolean): void {
  const hooks = dropSettingsHooks("claude");
  const skills = tidyClaudeSkills();
  details([
    added ? `It gives Claude Code the ${FLAVOR.app} skills, and hooks that tell a session about new messages when it starts and at each prompt, and wake an idle session when one arrives.` : "",
    hooks ? `Removed the ${FLAVOR.app} hooks from ${hooks}, because the plugin has the same hooks.` : "",
    skills ? `Removed the ${FLAVOR.app} skills from ${skills}, because the plugin has them.` : "",
  ]);
}

function details(lines: string[]): void {
  const said = lines.filter((line) => line !== "");
  if (said.length > 0) out(`\n${said.join("\n")}`);
}

/** A marketplace without the plugin looks like a plugin that the person removed, which update leaves alone, so a failed first install takes it out again. */
function forgetMarketplace(program: string): void {
  runProgram(program, ["plugin", "marketplace", "remove", MARKETPLACE]);
}

/** notices on says when the settings file is not valid JSON, so this leaves such a file as it is. */
function dropSettingsHooks(program: Taker): string | null {
  try {
    return dropHooksOf(program);
  } catch (e) {
    if (!(e instanceof Exit)) throw e;
    return null;
  }
}
