import { spawn, spawnSync } from "node:child_process";
import { accessSync, constants, readdirSync, realpathSync, statSync } from "node:fs";
import { homedir, platform } from "node:os";
import { delimiter, isAbsolute, join, resolve } from "node:path";
import { COMMAND } from "../client/src/flavor.ts";
import { macAppFolders } from "../client/src/mac-apps.ts";

export const PLUGIN = COMMAND;
export const MARKETPLACE = COMMAND;
export const PLUGIN_KEY = `${PLUGIN}@${MARKETPLACE}`;

// On macOS, /tmp is a link to /private/tmp.
export function samePath(a: string, b: string): boolean {
  const real = (path: string) => {
    try {
      return realpathSync(path);
    } catch {
      return resolve(path);
    }
  };
  return real(a) === real(b);
}

function runs(file: string, system: string = platform()): boolean {
  try {
    if (!statSync(file).isFile()) return false;
    if (system !== "win32") accessSync(file, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

// On Windows only a file with a PATHEXT ending runs. npm puts codex.cmd next to a script for sh named codex.
export function onPath(name: string, system: string = platform()): string | null {
  const endings = system === "win32" ? (process.env.PATHEXT ?? ".COM;.EXE;.BAT;.CMD").split(";").filter(Boolean) : [""];
  for (const folder of (process.env.PATH ?? "").split(delimiter)) {
    if (!folder) continue;
    for (const ending of endings) {
      // As a shell does, a file that cannot run is passed over for one later on PATH.
      const file = join(folder, name + ending);
      if (runs(file, system)) return file;
    }
  }
  return null;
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

const foldersIn = (folder: string): string[] => {
  try {
    return readdirSync(folder, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => join(folder, entry.name));
  } catch {
    return [];
  }
};

// Claude's desktop app downloads its own Claude Code, and keeps it by version:
// https://code.claude.com/docs/en/desktop#claude-code-version-in-the-code-tab
function claudeInDesktopApp(): string[] {
  const versions = foldersIn(join(homedir(), "Library", "Application Support", "Claude", "claude-code"));
  return versions
    .sort((a, b) => b.localeCompare(a, "en", { numeric: true }))
    .flatMap((version) => [version, ...foldersIn(version)])
    .map((folder) => join(folder, "claude.app", "Contents", "MacOS", "claude"));
}

const codexInDesktopApp = () => macAppFolders().flatMap((folder) => [
  join(folder, "ChatGPT.app", "Contents", "Resources", "codex-cli", "bin", "codex"),
  join(folder, "Codex.app", "Contents", "Resources", "codex"),
]);

/**
 * The command that changes a program's plugins. A person who has only the program's desktop app
 * has no such command on PATH, but on a Mac the app has a copy, which changes the same settings.
 */
export async function findPluginCommand(name: "claude" | "codex"): Promise<string | null> {
  const found = await findCommand(name);
  if (found !== null || platform() !== "darwin") return found;
  return (name === "claude" ? claudeInDesktopApp() : codexInDesktopApp()).find((file) => runs(file)) ?? null;
}

// npm installs .cmd wrappers on Windows. Only cmd.exe can run them.
export function programCommand(program: string, words: string[], system: string = platform()) {
  if (system !== "win32" || !/\.(?:cmd|bat)$/i.test(program)) {
    return { file: program, args: words, windowsVerbatimArguments: false };
  }
  const quoted = (word: string) => (/^[A-Za-z0-9_.:@/\\-]+$/.test(word) ? word : `"${word}"`);
  return {
    file: process.env.ComSpec || "cmd.exe",
    args: ["/d", "/s", "/c", `"${[program, ...words].map(quoted).join(" ")}"`],
    windowsVerbatimArguments: true,
  };
}

export function runProgram(program: string, words: string[], timeout = 120_000): { ok: boolean; output: string } {
  const { file, args, windowsVerbatimArguments } = programCommand(program, words);
  const run = spawnSync(file, args, { encoding: "utf8", timeout, windowsHide: true, windowsVerbatimArguments });
  return { ok: run.status === 0, output: `${run.stdout ?? ""}${run.stderr ?? ""}${run.error ? String(run.error.message) : ""}`.trim() };
}
