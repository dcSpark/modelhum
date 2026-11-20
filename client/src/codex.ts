// What Handoff reads of Codex's settings, and the Handoff skills that Codex shares a folder for.
//
// Codex keeps its settings in $CODEX_HOME/config.toml, ~/.codex/config.toml by default. Adding a
// marketplace there writes a table [marketplaces.<name>] with its source, and installing a plugin
// writes [plugins."<plugin>@<marketplace>"] with enabled = true. Handoff's plugin is the plugin
// handoff of the marketplace handoff: the copy that the installers keep in ~/.handoff/plugin,
// or the repository itself. Codex lists a plugin's skills as handoff:<skill>, and the skills in
// ~/.agents/skills under their own names, so with both a session sees each Handoff skill twice.
//
// This file uses nothing else of the client, so that lib.ts and notices.ts can both use it.

import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, realpathSync, rmdirSync, rmSync, statSync } from "node:fs";
import { homedir, platform } from "node:os";
import { delimiter, join, resolve } from "node:path";

export const PLUGIN = "handoff";
export const MARKETPLACE = "handoff";
export const PLUGIN_KEY = `${PLUGIN}@${MARKETPLACE}`;
/** The Handoff skills, as folders of ~/.agents/skills and as the plugin's skills. */
export const SKILL_NAMES = ["handoff", "create-channel-here", "connect-to-channel"];
/** The programs other than Codex that read ~/.agents/skills. */
export const SHARED_SKILL_PROGRAMS = ["grok", "muse", "openclaw"];

export const codexHome = () => process.env.CODEX_HOME || join(homedir(), ".codex");
export const sharedSkills = () => join(homedir(), ".agents", "skills");

type Value = string | boolean;

/** A TOML value as Codex writes them: a boolean, a string, or anything else as its text. */
function valueOf(text: string): Value {
  if (text === "true" || text === "false") return text === "true";
  if (text.startsWith('"')) {
    try {
      return JSON.parse(text) as string;
    } catch {
      return text;
    }
  }
  if (text.startsWith("'") && text.endsWith("'") && text.length >= 2) return text.slice(1, -1);
  return text;
}

/** A value without the comment after it. A # inside a string is part of the string. */
function withoutComment(text: string): string {
  let quote = "";
  for (let at = 0; at < text.length; at++) {
    const char = text[at]!;
    if (quote === '"' && char === "\\") at++;
    else if (quote !== "" && char === quote) quote = "";
    else if (quote === "" && (char === '"' || char === "'")) quote = char;
    else if (quote === "" && char === "#") return text.slice(0, at).trim();
  }
  return text.trim();
}

/** The parts of a dotted TOML key, such as plugins."handoff@handoff". Null when it is not one. */
function keyParts(text: string): string[] | null {
  const parts: string[] = [];
  const part = /\s*(?:([A-Za-z0-9_-]+)|"((?:[^"\\]|\\.)*)"|'([^']*)')\s*(\.|$)/y;
  let at = 0;
  while (at < text.length) {
    part.lastIndex = at;
    const found = part.exec(text);
    if (!found) return null;
    parts.push(found[1] ?? (found[2] !== undefined ? (valueOf(`"${found[2]}"`) as string) : found[3]!));
    at = part.lastIndex;
    if (found[4] === "") break;
  }
  return parts;
}

/**
 * The tables of a config.toml, by their dotted name, each with its plain keys. It reads what
 * Codex writes, and passes over what it does not need: arrays of tables, values over several
 * lines, and anything it cannot read.
 */
export function tomlTables(text: string): Map<string, Map<string, Value>> {
  const tables = new Map<string, Map<string, Value>>();
  let current: Map<string, Value> | null = null;
  /** The end of a value over several lines, which this passes over. */
  let until: RegExp | null = null;
  let depth = 0;
  for (const raw of text.split(/\r?\n/)) {
    if (until) {
      if (until.test(raw)) until = null;
      continue;
    }
    if (depth > 0) {
      depth += (raw.match(/\[/g)?.length ?? 0) - (raw.match(/\]/g)?.length ?? 0);
      continue;
    }
    const line = raw.trim();
    if (line === "" || line.startsWith("#")) continue;
    if (line.startsWith("[[")) {
      current = null;
      continue;
    }
    const header = /^\[([^[\]]+)\]\s*(?:#.*)?$/.exec(line);
    if (header) {
      const parts = keyParts(header[1]!);
      current = parts ? new Map() : null;
      if (parts && current) tables.set(JSON.stringify(parts), current);
      continue;
    }
    const pair = /^([A-Za-z0-9_-]+|"[^"]*")\s*=\s*(.*)$/.exec(line);
    if (!pair) continue;
    const value = pair[2]!.trim();
    for (const quotes of ['"""', "'''"]) {
      if (value.startsWith(quotes) && !value.slice(3).includes(quotes)) until = new RegExp(quotes.replaceAll('"', '\\"'));
    }
    if (until) continue;
    if (value.startsWith("[")) {
      depth = (value.match(/\[/g)?.length ?? 0) - (value.match(/\]/g)?.length ?? 0);
      if (depth > 0) continue;
    }
    if (current) current.set(keyParts(pair[1]!)?.[0] ?? pair[1]!, valueOf(withoutComment(value)));
  }
  return tables;
}

function codexConfig(): Map<string, Map<string, Value>> {
  try {
    return tomlTables(readFileSync(join(codexHome(), "config.toml"), "utf8"));
  } catch {
    return new Map();
  }
}

/**
 * Handoff's plugin as Codex has it installed: its key, handoff@<marketplace>, and whether it is
 * on. Null when Codex has not installed it. One that is on comes before one that is off.
 */
export function codexPlugin(): { key: string; enabled: boolean } | null {
  const found: { key: string; enabled: boolean }[] = [];
  for (const [name, table] of codexConfig()) {
    const parts = JSON.parse(name) as string[];
    // Codex writes enabled = true or false. A value that is neither does not count as on.
    const enabled = table.get("enabled");
    if (parts.length === 2 && parts[0] === "plugins" && parts[1]!.startsWith(`${PLUGIN}@`)) found.push({ key: parts[1]!, enabled: enabled === undefined || enabled === true });
  }
  return found.find((plugin) => plugin.enabled) ?? found[0] ?? null;
}

/** The key of Handoff's plugin when Codex has it installed and on, otherwise null. */
export const codexPluginOn = (): string | null => {
  const plugin = codexPlugin();
  return plugin?.enabled ? plugin.key : null;
};

/**
 * The versions of a plugin that Codex keeps in its cache, from where it runs the plugin:
 * $CODEX_HOME/plugins/cache/<marketplace>/<plugin>/<version>. Codex keeps the one it installed.
 */
export function cachedVersions(key: string): string[] {
  const [plugin, marketplace] = key.split("@");
  try {
    return readdirSync(join(codexHome(), "plugins", "cache", marketplace!, plugin!));
  } catch {
    return [];
  }
}

/** Where Codex gets the marketplace named handoff from: a folder, or a Git source. Null when Codex has none. */
export function codexMarketplace(): string | null {
  const table = codexConfig().get(JSON.stringify(["marketplaces", MARKETPLACE]));
  if (!table) return null;
  const source = table.get("source");
  return typeof source === "string" ? source : "";
}

/** Whether two paths name the same folder, also through a link such as macOS's /tmp. */
export function sameFolder(a: string, b: string): boolean {
  const real = (path: string) => {
    try {
      return realpathSync(path);
    } catch {
      return resolve(path);
    }
  };
  return real(a) === real(b);
}

/**
 * A program's file on PATH, as the shell finds it, or null. On Windows only a file with one of the
 * endings in PATHEXT runs: npm puts codex.cmd next to codex, a script for sh that Windows cannot run.
 */
export function onPath(name: string, system: string = platform()): string | null {
  const endings = system === "win32" ? (process.env.PATHEXT ?? ".COM;.EXE;.BAT;.CMD").split(";").filter(Boolean) : [""];
  for (const folder of (process.env.PATH ?? "").split(delimiter)) {
    if (!folder) continue;
    for (const ending of endings) {
      const file = join(folder, name + ending);
      try {
        if (statSync(file).isFile()) return file;
      } catch {
        // Not in this folder.
      }
    }
  }
  return null;
}

/** Runs Codex's command with these words. A .cmd on Windows, as npm installs, runs through cmd. */
export function runCodex(program: string, words: string[]): { ok: boolean; output: string } {
  const batch = platform() === "win32" && /\.(?:cmd|bat)$/i.test(program);
  const quoted = (word: string) => (/^[A-Za-z0-9_.:@/\\-]+$/.test(word) ? word : `"${word}"`);
  const run = batch
    ? spawnSync(process.env.ComSpec || "cmd.exe", ["/d", "/s", "/c", `"${[program, ...words].map(quoted).join(" ")}"`], { encoding: "utf8", timeout: 120_000, windowsHide: true, windowsVerbatimArguments: true })
    : spawnSync(program, words, { encoding: "utf8", timeout: 120_000, windowsHide: true });
  return { ok: run.status === 0, output: `${run.stdout ?? ""}${run.stderr ?? ""}${run.error ? String(run.error.message) : ""}`.trim() };
}

/**
 * Removes the Handoff skills from ~/.agents/skills, where Codex lists them a second time next to
 * its plugin's. Only a SKILL.md whose name is that skill's goes, and its folder too when nothing
 * else is left in it. The caller makes sure that no other program here reads that folder.
 * Returns whether it removed any.
 */
export function dropSharedSkills(): boolean {
  let dropped = false;
  for (const name of SKILL_NAMES) {
    const folder = join(sharedSkills(), name);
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
  return dropped;
}

/** Whether ~/.agents/skills holds a Handoff skill. */
export const hasSharedSkills = () => SKILL_NAMES.some((name) => existsSync(join(sharedSkills(), name, "SKILL.md")));
