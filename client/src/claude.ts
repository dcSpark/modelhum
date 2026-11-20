// What Handoff reads of Claude Code's settings, for the Handoff plugin.
//
// Claude Code keeps its settings in $CLAUDE_CONFIG_DIR/settings.json, ~/.claude/settings.json by
// default. `claude plugin marketplace add <folder>` declares the marketplace there under
// extraKnownMarketplaces, as {"source": {"source": "directory", "path": <folder>}}.
// `claude plugin install handoff@handoff` writes "handoff@handoff": true under enabledPlugins, and
// records the install in plugins/installed_plugins.json. Turning the plugin off writes false there,
// and removing it takes the key out of both files and keeps the marketplace. Handoff's plugin is
// the plugin handoff of the marketplace handoff: the copy that the installers keep in
// ~/.handoff/plugin, or the repository itself.
//
// The plugin has the Handoff skills, so with it Claude Code needs no copies in ~/.claude/skills,
// where the installers put them before. Claude Code would list each one there as a skill of the
// person's own, next to the plugin's /handoff:<skill>, and that copy would also take the short
// name /<skill> from the plugin's.
//
// This file uses nothing else of the client but codex.ts, so that lib.ts and notices.ts can both use it.

import { existsSync, readFileSync } from "node:fs";
import { homedir, platform } from "node:os";
import { dirname, join } from "node:path";
import { dropSharedSkills, MARKETPLACE, onPath, PLUGIN } from "./codex.ts";

export const claudeDir = () => process.env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude");
/** Where the installers put the Handoff skills for Claude Code without the plugin. */
export const claudeSkills = () => join(homedir(), ".claude", "skills");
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
export const claudeMarketplace = (): string | null => marketplaceSource(MARKETPLACE);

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

/** The key of Handoff's plugin when Claude Code has it installed and on, otherwise null. */
export const claudePluginOn = (): string | null => {
  const plugin = claudePlugin();
  return plugin?.enabled ? plugin.key : null;
};

/**
 * With Handoff's plugin on in Claude Code, removes the Handoff skills that the installers put in
 * ~/.claude/skills before the plugin. Only Claude Code reads that folder. Returns the folder when
 * it removed any, otherwise null.
 */
export function tidyClaudeSkills(): string | null {
  if (!claudePluginOn()) return null;
  return dropSharedSkills(claudeSkills()) ? claudeSkills() : null;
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
