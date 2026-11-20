// What Claude Code 2.1 writes for a plugin (https://code.claude.com/docs/en/plugins/loading.md):
// `claude plugin marketplace add <folder>` puts {"source": {"source": "directory", "path": <folder>}}
// under extraKnownMarketplaces in settings.json, and `claude plugin install <key>` puts true under
// enabledPlugins and records the install in plugins/installed_plugins.json. Turning a plugin off
// writes false, and removing it takes the key out of both files and keeps the marketplace.
// A copy of a skill in ~/.claude/skills would show next to the plugin's /handoff:<skill>, and take
// its short name /<skill>.
// This file imports nothing of the client but codex.ts, so that lib.ts and notices.ts can both use it.

import { existsSync, readdirSync, readFileSync, rmdirSync, rmSync } from "node:fs";
import { homedir, platform } from "node:os";
import { dirname, join } from "node:path";
import { MARKETPLACE, onPath, PLUGIN } from "./codex.ts";

export const claudeDir = () => process.env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude");
// The profile that CLAUDE_CONFIG_DIR selects has its own skills, so another profile's stay as they are.
export const claudeSkills = () => join(claudeDir(), "skills");
/** Where Claude Code keeps its plugins and what it knows of them. */
const pluginsDir = () => process.env.CLAUDE_CODE_PLUGIN_CACHE_DIR || join(claudeDir(), "plugins");

type Json = Record<string, unknown>;

/** A JSON object in this file, or {} when the file is missing, cannot be read, or holds something else. */
function readObject(file: string): Json {
  try {
    return objectIn(JSON.parse(readFileSync(file, "utf8")));
  } catch {
    return {};
  }
}

const objectIn = (value: unknown): Json => (typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Json) : {});

/**
 * Where Claude Code gets the marketplace of this name from: a folder or a repository, or "" for a
 * source of another kind. Null when Claude Code does not know the marketplace.
 */
function marketplaceSource(name: string): string | null {
  const declared = objectIn(objectIn(readObject(join(claudeDir(), "settings.json")).extraKnownMarketplaces)[name]);
  const known = objectIn(readObject(join(pluginsDir(), "known_marketplaces.json"))[name]);
  if (Object.keys(declared).length === 0 && Object.keys(known).length === 0) return null;
  const source = objectIn(declared.source ?? known.source);
  for (const key of ["path", "repo", "url"]) {
    if (typeof source[key] === "string") return source[key];
  }
  return "";
}

/** Where Claude Code gets the marketplace named handoff from, or null when it does not know it. */
export const claudeMarketplace = (name: string = MARKETPLACE): string | null => marketplaceSource(name);

/**
 * Handoff's plugin as Claude Code has it in the person's own settings: its key, handoff@<marketplace>,
 * and whether it is on. On means that the settings turn it on, and that Claude Code has it
 * installed or knows the marketplace to get it from. Null when Claude Code has not got it. One that
 * is on comes before one that is off.
 */
export function claudePlugin(): { key: string; enabled: boolean } | null {
  const turnedOn = objectIn(readObject(join(claudeDir(), "settings.json")).enabledPlugins);
  const installed = objectIn(readObject(join(pluginsDir(), "installed_plugins.json")).plugins);
  const keys = [...new Set([...Object.keys(turnedOn), ...Object.keys(installed)])].filter((key) => key.startsWith(`${PLUGIN}@`) && key.length > PLUGIN.length + 1);
  const found = keys.map((key) => ({ key, enabled: turnedOn[key] === true && (key in installed || marketplaceSource(key.slice(PLUGIN.length + 1)) !== null) }));
  return found.find((plugin) => plugin.enabled) ?? found[0] ?? null;
}

/** The version of the plugin that Claude Code has installed for the person, or "" when it has none. */
export function claudeInstalledVersion(key: string): string {
  const installs = objectIn(readObject(join(pluginsDir(), "installed_plugins.json")).plugins)[key];
  const user = Array.isArray(installs) ? installs.map(objectIn).find((install) => install.scope === "user") : undefined;
  return typeof user?.version === "string" ? user.version : "";
}

/** The key of Handoff's plugin when Claude Code has it installed and on, otherwise null. */
export const claudePluginOn = (): string | null => {
  const plugin = claudePlugin();
  return plugin?.enabled ? plugin.key : null;
};

const SKILL_NAMES = ["handoff", "create-channel-here", "connect-to-channel"];

/**
 * With Handoff's plugin on in Claude Code, removes the Handoff skills that the installers put in
 * the profile's skills folder before the plugin: only a SKILL.md whose name is that skill's, and
 * its folder when nothing else is left in it. Returns the folder when it removed any.
 */
export function tidyClaudeSkills(): string | null {
  if (!claudePluginOn()) return null;
  let dropped = false;
  for (const name of SKILL_NAMES) {
    const folder = join(claudeSkills(), name);
    const file = join(folder, "SKILL.md");
    let text: string;
    try {
      text = readFileSync(file, "utf8");
    } catch {
      continue;
    }
    if (!new RegExp(`^---\\r?\\n(?:.*\\r?\\n)*?name:\\s*["']?${name}["']?\\s*\\r?\\n`).test(text)) continue;
    rmSync(file, { force: true });
    dropped = true;
    try {
      if (readdirSync(folder).length === 0) rmdirSync(folder);
    } catch {
      // Another file stays in the folder, or the folder is gone.
    }
  }
  return dropped ? claudeSkills() : null;
}

/**
 * Whether Claude Code here can run the plugin's hooks, which are sh scripts. On Windows it runs
 * them with Git Bash, and with PowerShell when it finds no Git Bash. It finds Git Bash as this
 * does: CLAUDE_CODE_GIT_BASH_PATH, or the bash of the Git for Windows whose git is on PATH.
 */
export function runsShHooks(): boolean {
  if (platform() !== "win32") return true;
  const named = process.env.CLAUDE_CODE_GIT_BASH_PATH;
  if (named && existsSync(named)) return true;
  const git = onPath("git");
  return git !== null && [join(dirname(dirname(git)), "bin", "bash.exe"), join(dirname(git), "bash.exe")].some((bash) => existsSync(bash));
}
