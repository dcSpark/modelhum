// Codex keeps its settings in $CODEX_HOME/config.toml. `codex plugin marketplace add` writes
// [marketplaces.<name>] with its source, and `codex plugin add` writes
// [plugins."<plugin>@<marketplace>"] with enabled = true.

import { spawnSync } from "node:child_process";
import { accessSync, constants, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { homedir, platform } from "node:os";
import { delimiter, join, resolve } from "node:path";

export const PLUGIN = "handoff";
export const MARKETPLACE = "handoff";
export const PLUGIN_KEY = `${PLUGIN}@${MARKETPLACE}`;

export const codexHome = () => process.env.CODEX_HOME || join(homedir(), ".codex");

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

/** The text before a comment, and how many more arrays it opens than it closes. Strings count for neither. */
function scan(text: string): { value: string; depth: number } {
  let quote = "";
  let depth = 0;
  for (let at = 0; at < text.length; at++) {
    const char = text[at]!;
    if (quote === '"' && char === "\\") at++;
    else if (quote !== "" && char === quote) quote = "";
    else if (quote !== "") continue;
    else if (char === '"' || char === "'") quote = char;
    else if (char === "#") return { value: text.slice(0, at).trim(), depth };
    else if (char === "[") depth++;
    else if (char === "]") depth--;
  }
  return { value: text.trim(), depth };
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

/** The items of an inline table's text between its braces, split at the commas that are not in a string, an array or a table. */
function inlineItems(text: string): string[] {
  const items: string[] = [];
  let quote = "";
  let depth = 0;
  let from = 0;
  for (let at = 0; at < text.length; at++) {
    const char = text[at]!;
    if (quote === '"' && char === "\\") at++;
    else if (quote !== "" && char === quote) quote = "";
    else if (quote !== "") continue;
    else if (char === '"' || char === "'") quote = char;
    else if (char === "[" || char === "{") depth++;
    else if (char === "]" || char === "}") depth--;
    else if (char === "," && depth === 0) {
      items.push(text.slice(from, at));
      from = at + 1;
    }
  }
  items.push(text.slice(from));
  return items.map((item) => item.trim()).filter((item) => item !== "");
}

const KEY = /^((?:[A-Za-z0-9_-]+|"(?:[^"\\]|\\.)*"|'[^']*')(?:\s*\.\s*(?:[A-Za-z0-9_-]+|"(?:[^"\\]|\\.)*"|'[^']*'))*)\s*=\s*(.*)$/s;

// TOML gives one table in three forms, and all three come out the same here: a [header] with its
// keys, dotted keys such as plugins."handoff@handoff".enabled = true, and an inline table such as
// "handoff@handoff" = { enabled = true } (https://toml.io/en/v1.0.0#table).
export function tomlTables(text: string): Map<string, Map<string, Value>> {
  const tables = new Map<string, Map<string, Value>>();
  const tableAt = (path: string[]) => {
    const name = JSON.stringify(path);
    if (!tables.has(name)) tables.set(name, new Map());
    return tables.get(name)!;
  };
  const put = (path: string[], line: string) => {
    const pair = KEY.exec(line);
    const parts = pair ? keyParts(pair[1]!) : null;
    if (!pair || !parts || parts.length === 0) return;
    const table = [...path, ...parts.slice(0, -1)];
    const value = pair[2]!.trim();
    if (value.startsWith("{") && value.endsWith("}")) {
      tableAt([...table, parts.at(-1)!]);
      for (const item of inlineItems(value.slice(1, -1))) put([...table, parts.at(-1)!], item);
    } else if (table.length > 0) {
      tableAt(table).set(parts.at(-1)!, valueOf(value));
    }
  };
  let current: string[] | null = [];
  let until: RegExp | null = null;
  let depth = 0;
  for (const raw of text.split(/\r?\n/)) {
    if (until) {
      if (until.test(raw)) until = null;
      continue;
    }
    if (depth > 0) {
      depth += scan(raw).depth;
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
      current = keyParts(header[1]!);
      if (current) tableAt(current);
      continue;
    }
    const pair = KEY.exec(line);
    if (!pair) continue;
    const value = pair[2]!.trim();
    for (const quotes of ['"""', "'''"]) {
      if (value.startsWith(quotes) && !value.slice(3).includes(quotes)) until = new RegExp(quotes.replaceAll('"', '\\"'));
    }
    if (until) continue;
    const scanned = scan(value);
    if (scanned.depth > 0) {
      depth = scanned.depth;
      continue;
    }
    if (current) put(current, `${pair[1]} = ${scanned.value}`);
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

