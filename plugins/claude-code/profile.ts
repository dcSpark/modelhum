// What Claude Code 2.1 writes for a plugin (https://code.claude.com/docs/en/plugins/loading.md):
// `claude plugin marketplace add <folder>` puts {"source": {"source": "directory", "path": <folder>}}
// under extraKnownMarketplaces in settings.json, and `claude plugin install <key>` puts true under
// enabledPlugins and records the install in plugins/installed_plugins.json. Turning a plugin off
// writes false, and removing it takes the key out of both files and keeps the marketplace.
// A copy of a skill in ~/.claude/skills would show next to the plugin's /modelhum:<skill>, and take
// its short name /<skill>.

import { existsSync, readdirSync, readFileSync, rmdirSync, rmSync } from "node:fs";
import { homedir, platform } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { MARKETPLACE, onPath, PLUGIN, runProgram } from "../commands.ts";
import { COMMAND_SKILLS, FLAVOR, SKILLS, skillFolder } from "../../client/src/flavor.ts";

export const claudeDir = () => process.env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude");
// The profile that CLAUDE_CONFIG_DIR selects has its own skills, so another profile's stay as they are.
export const claudeSkills = () => join(claudeDir(), "skills");
const pluginsDir = () => process.env.CLAUDE_CODE_PLUGIN_CACHE_DIR || join(claudeDir(), "plugins");

type Json = Record<string, unknown>;

function readObject(file: string): Json {
  try {
    return objectIn(JSON.parse(readFileSync(file, "utf8")));
  } catch {
    return {};
  }
}

const objectIn = (value: unknown): Json => (typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Json) : {});

// Claude Code writes a record here for each folder that it was used in, with the answer to its trust question.
const claudeProjectRecords = () => objectIn(readObject(join(process.env.CLAUDE_CONFIG_DIR || homedir(), ".claude.json")).projects);

export const claudeProjects = () => Object.keys(claudeProjectRecords());

/** Claude Code trusts a folder when it trusts that folder or one above it. */
export function claudeTrusts(folder: string): boolean {
  const projects = claudeProjectRecords();
  for (let at = folder; ; at = dirname(at)) {
    if (objectIn(projects[at]).hasTrustDialogAccepted === true) return true;
    if (at === dirname(at)) return false;
  }
}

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

export const claudeMarketplace = (name: string = MARKETPLACE): string | null => marketplaceSource(name);

export const CLAUDE_SYNCED = `${PLUGIN}@synced`;

// Synced plugins have no marketplace or install record. Claude reports them in the plugin list.
// https://code.claude.com/docs/en/plugins/cli-reference#plugin-list
export function syncedClaudePlugin(claude: string): string | null {
  if (!existsSync(claudeDir())) return null;
  const result = runProgram(claude, ["plugin", "list", "--json"], 5_000);
  if (!result.ok) return null;
  try {
    const list: unknown = JSON.parse(result.output);
    if (!Array.isArray(list)) return null;
    const found = list.map(objectIn).find((row) =>
      row.id === CLAUDE_SYNCED && row.scope === "synced" && row.enabled === true &&
      (row.errors === undefined || (Array.isArray(row.errors) && row.errors.length === 0)),
    );
    return syncedManifest(found?.installPath);
  } catch {
    return null;
  }
}

function syncedManifest(folder: unknown): string | null {
  if (typeof folder !== "string" || !isAbsolute(folder)) return null;
  const manifest = readObject(join(folder, ".claude-plugin", "plugin.json"));
  if (manifest.name !== PLUGIN || manifest.hooks !== "./hooks/claude.json" || !Object.hasOwn(objectIn(manifest.mcpServers), PLUGIN)) return null;
  if (!existsSync(join(folder, manifest.hooks)) || !existsSync(join(folder, "hooks", "claude.sh"))) return null;
  return COMMAND_SKILLS.every((name) => existsSync(join(folder, "skills", name, "SKILL.md"))) ? folder : null;
}

export function syncedClaudePaths(home: string) {
  const file = join(home, "claude-synced.json");
  return { file, paths: readObject(file), profile: resolve(claudeDir()) };
}

// Claude Code loads a plugin that the settings turn on only when it has it installed or knows the
// marketplace to get it from.
export function claudePlugin(): { key: string; enabled: boolean } | null {
  const turnedOn = objectIn(readObject(join(claudeDir(), "settings.json")).enabledPlugins);
  const installed = objectIn(readObject(join(pluginsDir(), "installed_plugins.json")).plugins);
  const keys = [...new Set([...Object.keys(turnedOn), ...Object.keys(installed)])].filter(
    (key) => key.startsWith(`${PLUGIN}@`) && key.length > PLUGIN.length + 1 && key !== CLAUDE_SYNCED,
  );
  const found = keys.map((key) => ({ key, enabled: turnedOn[key] === true && (key in installed || marketplaceSource(key.slice(PLUGIN.length + 1)) !== null) }));
  return found.find((plugin) => plugin.enabled) ?? found[0] ?? null;
}

export function claudeInstalledVersion(key: string): string {
  const installs = objectIn(readObject(join(pluginsDir(), "installed_plugins.json")).plugins)[key];
  const user = Array.isArray(installs) ? installs.map(objectIn).find((install) => install.scope === "user") : undefined;
  return typeof user?.version === "string" ? user.version : "";
}

export function claudePluginOn(home: string, probe = true): string | null {
  const plugin = claudePlugin();
  if (plugin?.enabled) return plugin.key;
  const claude = probe && onPath("claude");
  if (claude) return syncedClaudePlugin(claude) ? CLAUDE_SYNCED : null;

  // The app polls status. Check the last confirmed location without starting Claude Code on each poll.
  const { paths, profile } = syncedClaudePaths(home);
  if (!syncedManifest(paths[profile])) return null;
  const settings = readObject(join(claudeDir(), "settings.json"));
  if (settings.syncClaudeAiPlugins === false || objectIn(settings.enabledPlugins)[CLAUDE_SYNCED] === false) return null;
  return CLAUDE_SYNCED;
}

// open-channel is a skill of earlier versions, which a loose copy may still have.
const SKILL_NAMES = [...SKILLS.map(({ name }) => name), "open-channel"].map((name) => skillFolder(FLAVOR, name));

/** Installed skills, the shared instructions and the former combined skill. */
export function claudeSkillFiles(): string[] {
  const files = SKILL_NAMES.map((name) => ({ name, file: join(claudeSkills(), name, "SKILL.md") }));
  files.push({ name: FLAVOR.command, file: join(claudeSkills(), FLAVOR.command, "shared.md") });
  return files.flatMap(({ name, file }) => {
    let text: string;
    try {
      text = readFileSync(file, "utf8");
    } catch {
      return [];
    }
    return new RegExp(`^---\\r?\\n(?:.*\\r?\\n)*?name:\\s*["']?${name}["']?\\s*\\r?\\n`).test(text) ? [file] : [];
  });
}

export function tidyClaudeSkills(): string | null {
  const files = claudeSkillFiles();
  for (const file of files) {
    rmSync(file, { force: true });
    try {
      if (readdirSync(dirname(file)).length === 0) rmdirSync(dirname(file));
    } catch {
      // Another file stays in the folder, or the folder is gone.
    }
  }
  return files.length > 0 ? claudeSkills() : null;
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
