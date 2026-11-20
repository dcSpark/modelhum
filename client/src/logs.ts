// `handoff logs` gathers what to look at when Handoff on this machine goes wrong: versions, how
// the machine is set up, the Handoff app's processes, and the logs that the client and the app
// keep in ~/.handoff/logs. An AI runs it as much as a person does, so it runs inside agent
// programs too.
//
// Nothing in it is a message, a title, a token or a key. config.json holds the tokens and the
// private keys, so it is only looked for, never read. Of a process's environment only the names
// are shown, since a variable such as HANDOFF_APP_PERSON_TOKEN holds a token.

import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { arch, homedir, platform, release } from "node:os";
import { basename, dirname, join } from "node:path";
import { appProgram, configPath, Exit, EXIT, flag, home, logsFolder, only, out, VERSION, type Args } from "./lib.ts";
import { hooksState, selfCommand, watcherState } from "./notices.ts";

/** The variables of AI programs, as the app removes them from its own environment (is_agent_variable in app/src-tauri/src/client.rs). */
const AGENT_VARIABLE = /^(?:CLAUDECODE$|CLAUDE_CODE_|CODEX_|OPENCLAW_)/;
const TAIL = 60;

const read = (file: string): string | null => {
  try {
    return readFileSync(file, "utf8");
  } catch {
    return null;
  }
};

const run = (command: string, args: string[]): string => spawnSync(command, args, { encoding: "utf8" }).stdout ?? "";

/**
 * The app on this machine, and its version where a file says it. Nothing here starts the app: a
 * bundle on macOS carries its version in a file, and elsewhere app-state.json below has the
 * version of the app that last ran.
 */
function appVersion(): string {
  const program = appProgram();
  if (!program) return "not installed";
  if (platform() !== "darwin") return `at ${program} (app-state.json has the version of the app that last ran)`;
  const app = dirname(dirname(dirname(program)));
  const plist = read(join(app, "Contents", "Info.plist")) ?? "";
  const key = (name: string) => new RegExp(`<key>${name}</key>\\s*<string>([^<]*)</string>`).exec(plist)?.[1];
  // HandoffVersion is what the app from before 0.8 wrote. The bundle's own version has only numbers.
  return `${key("HandoffVersion") ?? key("CFBundleShortVersionString") ?? "unknown"} at ${app}`;
}

function system(): string {
  const mac = platform() === "darwin" ? run("sw_vers", ["-productVersion"]).trim() : "";
  return `${platform()} ${release()} ${arch()}${mac ? ` (macOS ${mac})` : ""}`;
}

/** The names of the variables in a process's environment that matter here: an AI program's, and Handoff's own. */
function variablesOf(names: string[]): string[] {
  const agent = names.filter((name) => AGENT_VARIABLE.test(name));
  const ours = names.filter((name) => name.startsWith("HANDOFF_"));
  return [
    `  agent variables: ${agent.join(", ") || "none"}${agent.length > 0 ? ". An app that carries them is taken for an AI, and its client commands refuse what is only for a person." : ""}`,
    `  HANDOFF_ variables: ${ours.join(", ") || "none"}`,
  ];
}

/**
 * Each running Handoff app, with when it started and the names of the variables in its
 * environment that matter here. Windows does not show another process's environment, so there
 * only the processes are listed.
 */
function appProcesses(): string[] {
  const found: string[] = [];
  if (platform() === "win32") {
    for (const line of run("tasklist", ["/FI", "IMAGENAME eq Handoff.exe", "/FO", "CSV", "/NH"]).split("\n")) {
      const m = /^"Handoff\.exe","(\d+)"/.exec(line.trim());
      if (m) found.push(`pid ${m[1]}, Handoff.exe`);
    }
    return found.length > 0 ? found : ["none running"];
  }
  // macOS names a process by its program's whole path. Linux names it by the program's file
  // alone, which is Handoff inside an AppImage too.
  const isApp = (program: string) => (platform() === "darwin" ? program.endsWith("/Handoff.app/Contents/MacOS/Handoff") : program === "Handoff");
  for (const line of run("ps", ["-axww", "-o", "pid=,lstart=,comm="]).split("\n")) {
    const m = /^\s*(\d+)\s+(\S+ \S+ +\d+ [\d:]+ \d+)\s+(.*)$/.exec(line);
    if (!m || !isApp(m[3]!)) continue;
    const [, pid, started, program] = m;
    let names: string[];
    if (platform() === "darwin") {
      // ps -E puts the environment after the command. Only the names are kept.
      names = [...run("ps", ["-wwE", "-p", pid!, "-o", "command="]).matchAll(/(?:^|\s)([A-Za-z_][A-Za-z0-9_]*)=/g)].map((n) => n[1]!);
    } else {
      names = (read(`/proc/${pid}/environ`) ?? "").split("\0").map((pair) => pair.split("=")[0]!).filter(Boolean);
    }
    found.push(`pid ${pid}, started ${started}, ${program}`, ...variablesOf([...new Set(names)].sort()));
  }
  return found.length > 0 ? found : ["none running"];
}

function tail(file: string): string[] {
  const name = basename(file);
  const text = read(file);
  if (text === null) return [`## ${name}`, "none"];
  const lines = text.replace(/\n$/, "").split("\n");
  return [`## ${name} (last ${Math.min(TAIL, lines.length)} of ${lines.length} lines)`, ...lines.slice(-TAIL)];
}

function report(): string {
  const watcher = watcherState();
  const hooks = hooksState().map((h) => `${h.name}: ${!h.present ? "not on this machine" : h.on ? `on${h.plugin ? `, through the plugin ${h.plugin}` : ""}${h.wake ? ", wakes idle sessions" : ""}` : "off"}`);
  return [
    `Handoff logs, ${new Date().toISOString()}`,
    "Nothing here is a message, a title, a token or a key.",
    "",
    "## This machine",
    `client: ${VERSION}, run as ${selfCommand().join(" ")}`,
    `app: ${appVersion()}`,
    `system: ${system()}`,
    `HANDOFF_HOME: ${home()}`,
    `set up: ${existsSync(configPath()) ? "yes, config.json is there (it is not read)" : "no, there is no config.json"}`,
    `hooks: ${hooks.join("; ")}`,
    `watcher: ${watcher.running ? "running" : "not running"}, ${watcher.service ? "installed as a background service" : "not installed as a background service"}`,
    "",
    "## Handoff app processes",
    ...appProcesses(),
    "",
    "## app-state.json (what the app last knew)",
    read(join(logsFolder(), "app-state.json"))?.trim() ?? "none",
    "",
    ...tail(join(logsFolder(), "app.log")),
    "",
    ...tail(join(logsFolder(), "client.log")),
    "",
    ...tail(join(home(), "watch.log")),
    "",
  ].join("\n");
}

/** Where --export puts the report without a file: Downloads, or the logs folder on a machine that has none. */
function exportFile(): string {
  const now = new Date();
  const two = (n: number) => String(n).padStart(2, "0");
  const stamp = `${now.getFullYear()}${two(now.getMonth() + 1)}${two(now.getDate())}-${two(now.getHours())}${two(now.getMinutes())}${two(now.getSeconds())}`;
  const downloads = join(homedir(), "Downloads");
  const folder = existsSync(downloads) ? downloads : logsFolder();
  mkdirSync(folder, { recursive: true });
  return join(folder, `handoff-logs-${stamp}.txt`);
}

export async function logs(args: Args): Promise<void> {
  only(args, ["export"]);
  const exported = flag(args, "export");
  const [named, ...extra] = args.positional;
  if (extra.length > 0 || (named !== undefined && exported !== "true")) throw new Exit(EXIT.usage, "usage: handoff logs [--export [<file>]]");
  if (exported === undefined) return out(report());
  const file = exported === "true" ? (named ?? exportFile()) : exported;
  writeFileSync(file, report(), { mode: 0o600 });
  out(file);
}
