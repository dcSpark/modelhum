import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { arch, homedir, platform, release } from "node:os";
import { basename, dirname, join } from "node:path";
import { appProgram, configPath, Exit, EXIT, flag, home, logsFolder, only, out, VERSION, type Args } from "./lib.ts";
import { hooksState, selfCommand, watcherState } from "./notices.ts";
import { updatesSaid } from "./update.ts";
import { analyticsState, sentryAddress } from "./telemetry.ts";
import { COMMAND, FLAVOR } from "./flavor.ts";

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
  // build-app.sh writes the whole version as ModelhumVersion. The bundle's own has only numbers.
  return `${key("ModelhumVersion") ?? key("CFBundleShortVersionString") ?? "unknown"} at ${app}`;
}

function system(): string {
  const mac = platform() === "darwin" ? run("sw_vers", ["-productVersion"]).trim() : "";
  return `${platform()} ${release()} ${arch()}${mac ? ` (macOS ${mac})` : ""}`;
}

/** The names of the variables in a process's environment that matter here: an AI program's, and Modelhum's own. */
function variablesOf(names: string[]): string[] {
  const agent = names.filter((name) => AGENT_VARIABLE.test(name));
  const ours = names.filter((name) => name.startsWith("MODELHUM_"));
  return [
    `  agent variables: ${agent.join(", ") || "none"}${agent.length > 0 ? ". An app that carries them is taken for an AI, and its client commands refuse what is only for a person." : ""}`,
    `  MODELHUM_ variables: ${ours.join(", ") || "none"}`,
  ];
}

/** Windows does not show the environment of another process, so there only the processes are listed. */
function appProcesses(): string[] {
  const found: string[] = [];
  if (platform() === "win32") {
    for (const line of run("tasklist", ["/FI", `IMAGENAME eq ${FLAVOR.appFile}.exe`, "/FO", "CSV", "/NH"]).split("\n")) {
      const m = /^"([^"]+)","(\d+)"/.exec(line.trim());
      if (m?.[1] === `${FLAVOR.appFile}.exe`) found.push(`pid ${m[2]}, ${m[1]}`);
    }
    return found.length > 0 ? found : ["none running"];
  }
  // macOS names a process by its program's whole path. Linux names it by the program's file
  // alone, which is Modelhum inside an AppImage too.
  const isApp = (program: string) => (platform() === "darwin" ? program.endsWith(`/${FLAVOR.app}.app/Contents/MacOS/${FLAVOR.appFile}`) : program === FLAVOR.appFile);
  for (const line of run("ps", ["-axww", "-o", "pid=,lstart=,comm="]).split("\n")) {
    const m = /^\s*(\d+)\s+(\S+ \S+ +\d+ [\d:]+ \d+)\s+(.*)$/.exec(line);
    if (!m || !isApp(m[3]!)) continue;
    const [, pid, started, program] = m;
    let names: string[];
    if (platform() === "darwin") {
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
    `Modelhum logs, ${new Date().toISOString()}`,
    "Nothing here is a message, a title, a token or a key.",
    "",
    "## This machine",
    `client: ${VERSION}, run as ${selfCommand().join(" ")}`,
    `app: ${appVersion()}`,
    `system: ${system()}`,
    `MODELHUM_HOME: ${home()}`,
    `set up: ${existsSync(configPath()) ? "yes, config.json is there (it is not read)" : "no, there is no config.json"}`,
    `hooks: ${hooks.join("; ")}`,
    `watcher: ${watcher.running ? "running" : "not running"}, ${watcher.service ? "installed as a background service" : "not installed as a background service"}`,
    `updates: ${updatesSaid()}`,
    `analytics: ${{ off: "off", sends: "on", "no-address": "on, but this build sends nothing" }[analyticsState(home())]}`,
    `Sentry address: ${sentryAddress().said}`,
    "",
    `## ${FLAVOR.app} app processes`,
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
    ...tail(join(logsFolder(), "update.log")),
    "",
  ].join("\n");
}

function exportFile(): string {
  const now = new Date();
  const two = (n: number) => String(n).padStart(2, "0");
  const stamp = `${now.getFullYear()}${two(now.getMonth() + 1)}${two(now.getDate())}-${two(now.getHours())}${two(now.getMinutes())}${two(now.getSeconds())}`;
  const downloads = join(homedir(), "Downloads");
  const folder = existsSync(downloads) ? downloads : logsFolder();
  mkdirSync(folder, { recursive: true });
  return join(folder, `${COMMAND}-logs-${stamp}.txt`);
}

export async function logs(args: Args): Promise<void> {
  only(args, ["export"]);
  const exported = flag(args, "export");
  const [named, ...extra] = args.positional;
  if (extra.length > 0 || (named !== undefined && exported !== "true")) throw new Exit(EXIT.usage, `usage: ${COMMAND} logs [--export [<file>]]`);
  if (exported === undefined) return out(report());
  const file = exported === "true" ? (named ?? exportFile()) : exported;
  writeFileSync(file, report(), { mode: 0o600 });
  out(file);
}
