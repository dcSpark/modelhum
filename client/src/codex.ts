// Codex keeps its settings in $CODEX_HOME/config.toml. `codex plugin marketplace add` writes
// [marketplaces.<name>] with its source, and `codex plugin add` writes
// [plugins."<plugin>@<marketplace>"] with enabled = true. Codex lists a plugin's skills as
// <plugin>:<skill>, and the skills in ~/.agents/skills again under their own names.

import { spawnSync } from "node:child_process";
import { accessSync, constants, readdirSync, readFileSync, realpathSync, rmdirSync, rmSync, statSync } from "node:fs";
import { homedir, platform } from "node:os";
import { delimiter, join, resolve } from "node:path";

export const PLUGIN = "handoff";
export const MARKETPLACE = "handoff";
export const PLUGIN_KEY = `${PLUGIN}@${MARKETPLACE}`;
export const SKILL_NAMES = ["handoff", "create-channel-here", "connect-to-channel"];
export const SHARED_SKILL_PROGRAMS = ["grok", "muse", "openclaw"];

export const codexHome = () => process.env.CODEX_HOME || join(homedir(), ".codex");
export const sharedSkills = () => join(homedir(), ".agents", "skills");

type Value = string | boolean;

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

/** How many arrays a line opens, less how many it closes. A bracket in a string or a comment does not count. */
function bracketDepth(line: string): number {
  let depth = 0;
  let quote = "";
  for (let at = 0; at < line.length; at++) {
    const char = line[at]!;
    if (quote) {
      if (quote === '"' && char === "\\") at++;
      else if (char === quote) quote = "";
    } else if (char === '"' || char === "'") quote = char;
    else if (char === "#") break;
    else if (char === "[") depth++;
    else if (char === "]") depth--;
  }
  return depth;
}

export function tomlTables(text: string): Map<string, Map<string, Value>> {
  const tables = new Map<string, Map<string, Value>>();
  let current: Map<string, Value> | null = null;
  let until: RegExp | null = null;
  let depth = 0;
  for (const raw of text.split(/\r?\n/)) {
    if (until) {
      if (until.test(raw)) until = null;
      continue;
    }
    if (depth > 0) {
      depth += bracketDepth(raw);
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
      depth = bracketDepth(value);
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

export function codexPlugin(): { key: string; enabled: boolean } | null {
  const found: { key: string; enabled: boolean }[] = [];
  for (const [name, table] of codexConfig()) {
    const parts = JSON.parse(name) as string[];
    // Codex writes enabled = true or false.
    const enabled = table.get("enabled");
    if (parts.length === 2 && parts[0] === "plugins" && parts[1]!.startsWith(`${PLUGIN}@`)) found.push({ key: parts[1]!, enabled: enabled === undefined || enabled === true });
  }
  return found.find((plugin) => plugin.enabled) ?? found[0] ?? null;
}

export const codexPluginOn = (): string | null => {
  const plugin = codexPlugin();
  return plugin?.enabled ? plugin.key : null;
};

// Codex runs a plugin from its copy in $CODEX_HOME/plugins/cache/<marketplace>/<plugin>/<version>.
export function cachedVersions(key: string): string[] {
  const [plugin, marketplace] = key.split("@");
  try {
    return readdirSync(join(codexHome(), "plugins", "cache", marketplace!, plugin!));
  } catch {
    return [];
  }
}

export function codexMarketplace(): string | null {
  const table = codexConfig().get(JSON.stringify(["marketplaces", MARKETPLACE]));
  if (!table) return null;
  const source = table.get("source");
  return typeof source === "string" ? source : "";
}

// On macOS, /tmp is a link to /private/tmp.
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

// On Windows only a file with a PATHEXT ending runs. npm puts codex.cmd next to a script for sh named codex.
export function onPath(name: string, system: string = platform()): string | null {
  const endings = system === "win32" ? (process.env.PATHEXT ?? ".COM;.EXE;.BAT;.CMD").split(";").filter(Boolean) : [""];
  for (const folder of (process.env.PATH ?? "").split(delimiter)) {
    if (!folder) continue;
    for (const ending of endings) {
      const file = join(folder, name + ending);
      try {
        if (!statSync(file).isFile()) continue;
        // As a shell does, a file that cannot run is passed over for one later on PATH.
        if (system !== "win32") accessSync(file, constants.X_OK);
        return file;
      } catch {
        // Not in this folder.
      }
    }
  }
  return null;
}

// Windows runs a .cmd, as npm installs, only through cmd.
export function runCodex(program: string, words: string[]): { ok: boolean; output: string } {
  const batch = platform() === "win32" && /\.(?:cmd|bat)$/i.test(program);
  const quoted = (word: string) => (/^[A-Za-z0-9_.:@/\\-]+$/.test(word) ? word : `"${word}"`);
  const run = batch
    ? spawnSync(process.env.ComSpec || "cmd.exe", ["/d", "/s", "/c", `"${[program, ...words].map(quoted).join(" ")}"`], { encoding: "utf8", timeout: 120_000, windowsHide: true, windowsVerbatimArguments: true })
    : spawnSync(program, words, { encoding: "utf8", timeout: 120_000, windowsHide: true });
  return { ok: run.status === 0, output: `${run.stdout ?? ""}${run.stderr ?? ""}${run.error ? String(run.error.message) : ""}`.trim() };
}

/** Claude Code's plugin uses it for ~/.claude/skills too. */
export function dropSharedSkills(skills = sharedSkills()): boolean {
  let dropped = false;
  for (const name of SKILL_NAMES) {
    const folder = join(skills, name);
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
