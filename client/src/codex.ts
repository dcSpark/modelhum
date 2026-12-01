// Codex keeps its settings in $CODEX_HOME/config.toml. `codex plugin marketplace add` writes
// [marketplaces.<name>] with its source, and `codex plugin add` writes
// [plugins."<plugin>@<marketplace>"] with enabled = true.

import { execFile, spawn, spawnSync } from "node:child_process";
import { accessSync, constants, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { homedir, platform } from "node:os";
import { delimiter, isAbsolute, join, resolve } from "node:path";

export const PLUGIN = "modelhum";
export const MARKETPLACE = "modelhum";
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

const KEY = String.raw`(?:[A-Za-z0-9_-]+|"(?:[^"\\]|\\.)*"|'[^']*')`;
const PAIR = new RegExp(String.raw`^(${KEY}(?:\s*\.\s*${KEY})*)\s*=\s*(.*)$`, "s");

function inlineEntries(text: string): string[] {
  const entries: string[] = [];
  let quote = "";
  let depth = 0;
  let from = 0;
  for (let at = 0; at < text.length; at++) {
    const char = text[at]!;
    if (quote === '"' && char === "\\") at++;
    else if (quote !== "" && char === quote) quote = "";
    else if (quote !== "") continue;
    else if (char === '"' || char === "'") quote = char;
    else if (char === "{" || char === "[") depth++;
    else if (char === "}" || char === "]") depth--;
    else if (char === "," && depth === 0) {
      entries.push(text.slice(from, at));
      from = at + 1;
    }
  }
  entries.push(text.slice(from));
  return entries.map((entry) => entry.trim()).filter((entry) => entry !== "");
}

export function tomlTables(text: string): Map<string, Map<string, Value>> {
  const tables = new Map<string, Map<string, Value>>();
  const table = (path: string[]) => {
    const name = JSON.stringify(path);
    if (!tables.has(name)) tables.set(name, new Map());
    return tables.get(name)!;
  };
  const put = (path: string[], keys: string[], value: string): void => {
    const owner = [...path, ...keys.slice(0, -1)];
    const last = keys.at(-1)!;
    if (value.startsWith("{") && value.endsWith("}")) {
      table([...owner, last]);
      for (const entry of inlineEntries(value.slice(1, -1))) {
        const inner = PAIR.exec(entry);
        const innerKeys = inner ? keyParts(inner[1]!) : null;
        if (inner && innerKeys) put([...owner, last], innerKeys, inner[2]!.trim());
      }
      return;
    }
    table(owner).set(last, valueOf(value));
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
      if (current) table(current);
      continue;
    }
    const pair = PAIR.exec(line);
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
    const keys = keyParts(pair[1]!);
    if (current && keys) put(current, keys, scanned.value);
  }
  return tables;
}

function codexConfig(folder = codexHome()): Map<string, Map<string, Value>> {
  try {
    return tomlTables(readFileSync(join(folder, "config.toml"), "utf8"));
  } catch {
    return new Map();
  }
}

export function codexPlugin(folder = codexHome()): { key: string; enabled: boolean } | null {
  const found: { key: string; enabled: boolean }[] = [];
  for (const [name, table] of codexConfig(folder)) {
    const parts = JSON.parse(name) as string[];
    // Codex writes enabled = true or false.
    const enabled = table.get("enabled");
    if (parts.length === 2 && parts[0] === "plugins" && parts[1]!.startsWith(`${PLUGIN}@`)) found.push({ key: parts[1]!, enabled: enabled === undefined || enabled === true });
  }
  return found.find((plugin) => plugin.enabled) ?? found[0] ?? null;
}

export const codexPluginOn = (folder = codexHome()): string | null => {
  const plugin = codexPlugin(folder);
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
export function onPath(name: string, system: string = platform(), folders = (process.env.PATH ?? "").split(delimiter)): string | null {
  const endings = system === "win32" ? (process.env.PATHEXT ?? ".COM;.EXE;.BAT;.CMD").split(";").filter(Boolean) : [""];
  for (const folder of folders) {
    if (!folder) continue;
    for (const ending of endings) {
      const file = join(folder, name + ending);
      try {
        if (!statSync(file).isFile()) continue;
        // As a shell does, a file that cannot run is passed over for one later on PATH.
        if (system !== "win32") accessSync(file, constants.X_OK);
        return file;
      } catch {}
    }
  }
  return null;
}

/** A login service can have a shorter PATH than a Codex session. Both can use the standalone installation. */
export function wakeCodexProgram(): string | null {
  const folders = (process.env.PATH ?? "").split(delimiter).filter(isAbsolute);
  folders.push(join(homedir(), ".local", "bin"));
  if (platform() === "win32") {
    if (process.env.LOCALAPPDATA) folders.push(join(process.env.LOCALAPPDATA, "Programs", "OpenAI", "Codex", "bin"));
    if (process.env.APPDATA) folders.push(join(process.env.APPDATA, "npm"));
  }
  if (platform() === "darwin") folders.push("/opt/homebrew/bin", "/usr/local/bin");
  const program = onPath("codex", platform(), folders);
  return platform() === "win32" && program && /%.*\.(?:bat|cmd)$/i.test(program) ? null : program;
}

const PATH_MARK = "__modelhum_path__";
const SHELL_WAIT_MS = Number(process.env.MODELHUM_SHELL_WAIT_MS ?? 10_000);

/** The PATH that the person's shell has, or null when the shell gives none in time. */
function shellPath(): Promise<string | null> {
  const shell = process.env.SHELL;
  if (platform() === "win32" || !shell) return Promise.resolve(null);
  return new Promise((done) => {
    // -i reads the file where most people set PATH, such as ~/.zshrc. An interactive shell takes
    // the terminal for itself, so this one gets a session of its own, which has no terminal.
    // DISABLE_AUTO_UPDATE keeps oh-my-zsh from updating itself before it answers.
    const child = spawn(shell, ["-ilc", `printf %s%s%s ${PATH_MARK} "$PATH" ${PATH_MARK}`], { detached: true, stdio: ["ignore", "pipe", "ignore"], env: { ...process.env, DISABLE_AUTO_UPDATE: "true" } });
    let printed = "";
    let ended = false;
    const end = (found: string | null) => {
      if (ended) return;
      ended = true;
      clearTimeout(waiting);
      // A startup file can leave a program running that holds the pipe open, so the shell's whole group ends here.
      try {
        if (child.pid !== undefined) process.kill(-child.pid, "SIGKILL");
      } catch {}
      child.stdout.destroy();
      done(found);
    };
    const waiting = setTimeout(() => end(null), SHELL_WAIT_MS);
    child.stdout.on("data", (chunk: Buffer) => {
      // A startup file can print before the command does, so the PATH is what the two marks hold.
      printed += chunk.toString("utf8");
      const [, found, after] = printed.split(PATH_MARK);
      if (after !== undefined) end(found ?? null);
    });
    child.on("error", () => end(null));
    child.on("close", () => end(null));
  });
}

let shellPathTaken: Promise<boolean> | undefined;

/**
 * Puts the folders that only the person's shell has on its PATH at the end of this process's
 * PATH, once, and says whether there was one. The programs that this process starts get them too.
 * A program that the desktop starts has only the system's folders: a Mac app that is opened from
 * the Dock has /usr/bin:/bin:/usr/sbin:/sbin, without Homebrew's folder and ~/.local/bin.
 */
function takeShellPath(): Promise<boolean> {
  shellPathTaken ??= shellPath().then((found) => {
    const here = (process.env.PATH ?? "").split(delimiter).filter(Boolean);
    const more = [...new Set((found ?? "").split(delimiter))].filter((folder) => isAbsolute(folder) && !here.includes(folder));
    if (more.length > 0) process.env.PATH = [...here, ...more].join(delimiter);
    return more.length > 0;
  });
  return shellPathTaken;
}

/** Where a program's command is: on PATH, or else in a folder that the person's shell has on its PATH. */
export async function findCommand(name: string): Promise<string | null> {
  return onPath(name) ?? ((await takeShellPath()) ? onPath(name) : null);
}

// Windows runs a .cmd, as npm installs, only through cmd.
function invocation(program: string, words: string[]) {
  if (platform() !== "win32" || !/\.(?:cmd|bat)$/i.test(program)) return { program, words, windowsVerbatimArguments: false };
  const quoted = (word: string) => (/^[A-Za-z0-9_.:@/\\-]+$/.test(word) ? word : `"${word}"`);
  return { program: process.env.ComSpec || "cmd.exe", words: ["/d", "/v:off", "/s", "/c", `"${[program, ...words].map(quoted).join(" ")}"`], windowsVerbatimArguments: true };
}

export function runCodex(program: string, words: string[]): { ok: boolean; output: string } {
  const call = invocation(program, words);
  const run = spawnSync(call.program, call.words, { encoding: "utf8", timeout: 120_000, windowsHide: true, windowsVerbatimArguments: call.windowsVerbatimArguments });
  return { ok: run.status === 0, output: `${run.stdout ?? ""}${run.stderr ?? ""}${run.error ? String(run.error.message) : ""}`.trim() };
}

export function codexForWake(program: string, folder: string, words: string[]): Promise<{ ok: boolean; output: string }> {
  const call = invocation(program, words);
  return new Promise((done) => {
    execFile(call.program, call.words, { env: { ...process.env, CODEX_HOME: folder }, timeout: 1500, windowsHide: true, windowsVerbatimArguments: call.windowsVerbatimArguments }, (error, stdout, stderr) => {
      done({ ok: error === null, output: stdout + stderr });
    });
  });
}
