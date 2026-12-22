import { existsSync } from "node:fs";
import { join } from "node:path";
import { findCommand, MARKETPLACE, PLUGIN_KEY, runProgram, samePath } from "../commands.ts";
import { COMMAND, FLAVOR } from "../../client/src/flavor.ts";
import { Exit, EXIT, home, out, putSkills, writeAtomic } from "../../client/src/lib.ts";
import { details, dropSettingsHooks, firstLine, noCopy, problemFor, tryAgain, typed, versionOf } from "../install.ts";
import { claudeInstalledVersion, claudeMarketplace, claudePlugin, claudePluginOn, runsShHooks, syncedClaudePaths, syncedClaudePlugin, tidyClaudeSkills } from "./profile.ts";

// Where the claude command is here, the installers leave the skills out of ~/.claude/skills, so a
// plugin that cannot be on gets them as files.
export async function forClaude(asked: boolean, folder: string): Promise<boolean> {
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

/** A marketplace without the plugin looks like a plugin that the person removed, which update leaves alone, so a failed first install takes it out again. */
function forgetMarketplace(program: string): void {
  runProgram(program, ["plugin", "marketplace", "remove", MARKETPLACE]);
}
