// What starts at login on this machine: the watcher, and the Handoff app. Each system has its
// own way to say so, and none of them needs more rights than the person has.
//
//   macOS    a launchd agent, in ~/Library/LaunchAgents
//   Linux    the watcher is a systemd user service, in ~/.config/systemd/user. The app is an
//            entry in ~/.config/autostart, which the desktop starts when the person logs in
//   Windows  a value under the person's Run key in the registry
//
// With HANDOFF_SERVICE_DRY_RUN set, a definition is written or removed and nothing is started
// or stopped. The Handoff app changes "open at login" that way, and so do the tests.

import { spawn, spawnSync } from "node:child_process";
import { closeSync, existsSync, mkdirSync, openSync, rmSync } from "node:fs";
import { homedir, platform, userInfo } from "node:os";
import { dirname, join } from "node:path";
import { Exit, EXIT, unmarked, writeAtomic } from "./lib.ts";

/** Something that starts at login. */
export interface AtLogin {
  /** Where its definition is, for a person to look at. */
  where: string;
  installed(): boolean;
  /** Writes the definition and starts it now, in place of one that runs. */
  install(): Promise<void>;
  /** Stops it where the system can, and removes the definition. Returns whether there was one. */
  uninstall(): boolean;
}

const WATCH_LABEL = "io.dcspark.handoff.watch";
const WATCH_UNIT = "handoff-watch.service";
const APP_LABEL = "io.dcspark.handoff.menu";
const APP_ENTRY = "io.dcspark.handoff.desktop";

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const dry = () => Boolean(process.env.HANDOFF_SERVICE_DRY_RUN);
const uid = () => process.getuid?.() ?? userInfo().uid;

/** Runs a command of the system's that starts or stops something. A dry run starts and stops nothing. */
function run(command: string, args: string[]): number {
  if (dry()) return 0;
  return spawnSync(command, args, { stdio: "ignore" }).status ?? 1;
}

/** Starts a program that goes on after this command ends, without an agent program's marks. */
function startApart(command: string[], output: number | "ignore" = "ignore"): void {
  if (dry()) return;
  try {
    const child = spawn(command[0]!, command.slice(1), { stdio: ["ignore", output, output], detached: true, windowsHide: true, env: unmarked() });
    child.on("error", () => {});
    child.unref();
  } catch {
    // It starts at the next login.
  }
}

// ---- macOS ---------------------------------------------------------------------------------

const xml = (s: string) => s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

/** A launchd agent's definition. `more` are the keys that differ between the watcher and the app. */
function launchdPlist(label: string, command: string[], more: string): string {
  const env = process.env.HANDOFF_HOME ? `  <key>EnvironmentVariables</key>\n  <dict>\n    <key>HANDOFF_HOME</key>\n    <string>${xml(process.env.HANDOFF_HOME)}</string>\n  </dict>\n` : "";
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${label}</string>
  <key>ProgramArguments</key>
  <array>
${command.map((part) => `    <string>${xml(part)}</string>`).join("\n")}
  </array>
  <key>RunAtLoad</key>
  <true/>
${more}${env}</dict>
</plist>
`;
}

/**
 * Starts a launchd service from its definition, in place of one that is loaded. launchd takes a
 * moment to let go of a service that is stopping and refuses to load it until then, so this
 * keeps trying for a few seconds.
 */
async function launchdStart(label: string, file: string): Promise<boolean> {
  run("launchctl", ["bootout", `gui/${uid()}/${label}`]);
  for (let attempt = 0; attempt < 40; attempt++) {
    if (run("launchctl", ["bootstrap", `gui/${uid()}`, file]) === 0) return true;
    await sleep(250);
  }
  return false;
}

function launchd(label: string, definition: () => string): AtLogin {
  const file = join(homedir(), "Library", "LaunchAgents", `${label}.plist`);
  return {
    where: file,
    installed: () => existsSync(file),
    async install() {
      mkdirSync(dirname(file), { recursive: true });
      writeAtomic(file, definition(), 0o644);
      if (!(await launchdStart(label, file))) throw new Exit(EXIT.refused, `wrote ${file}, but launchctl could not start it. Try: launchctl bootstrap gui/${uid()} ${file}`);
    },
    uninstall() {
      run("launchctl", ["bootout", `gui/${uid()}/${label}`]);
      const existed = existsSync(file);
      rmSync(file, { force: true });
      return existed;
    },
  };
}

// ---- Linux ---------------------------------------------------------------------------------

function systemdUnit(command: string[]): string {
  const quote = (part: string) => `"${part.replaceAll("\\", "\\\\").replaceAll('"', '\\"')}"`;
  const env = process.env.HANDOFF_HOME ? `Environment=${quote(`HANDOFF_HOME=${process.env.HANDOFF_HOME}`)}\n` : "";
  return `[Unit]
Description=Handoff watcher: learns about new messages and shows a notification
After=network-online.target

[Service]
ExecStart=${command.map(quote).join(" ")}
${env}Restart=on-failure
RestartSec=30

[Install]
WantedBy=default.target
`;
}

function systemd(unit: string, definition: () => string): AtLogin {
  const file = join(homedir(), ".config", "systemd", "user", unit);
  return {
    where: file,
    installed: () => existsSync(file),
    async install() {
      mkdirSync(dirname(file), { recursive: true });
      writeAtomic(file, definition(), 0o644);
      run("systemctl", ["--user", "daemon-reload"]);
      // restart also starts a service that is not running, and replaces one that runs an older client.
      if (run("systemctl", ["--user", "enable", unit]) !== 0 || run("systemctl", ["--user", "restart", unit]) !== 0) {
        throw new Exit(EXIT.refused, `wrote ${file}, but systemctl could not start it. Try: systemctl --user enable --now ${unit}`);
      }
    },
    uninstall() {
      run("systemctl", ["--user", "disable", "--now", unit]);
      const existed = existsSync(file);
      rmSync(file, { force: true });
      return existed;
    },
  };
}

/**
 * A value in a desktop entry's Exec line, quoted as the Desktop Entry Specification says: a
 * backslash before each character that a shell would read, itself written twice because the
 * line is first read as a string, and a percent sign written twice.
 */
const desktopQuote = (part: string) => `"${part.replace(/[\\"`$]/g, (c) => (c === "\\" ? "\\\\\\\\" : `\\\\${c}`)).replaceAll("%", "%%")}"`;

/** An entry that the desktop starts when the person logs in. It is not stopped by removing it. */
function autostart(entry: string, name: string, command: string[]): AtLogin {
  const file = join(process.env.XDG_CONFIG_HOME || join(homedir(), ".config"), "autostart", entry);
  const home = process.env.HANDOFF_HOME ? `env ${desktopQuote(`HANDOFF_HOME=${process.env.HANDOFF_HOME}`)} ` : "";
  return {
    where: file,
    installed: () => existsSync(file),
    async install() {
      mkdirSync(dirname(file), { recursive: true });
      writeAtomic(file, `[Desktop Entry]\nType=Application\nName=${name}\nExec=${home}${command.map(desktopQuote).join(" ")}\nTerminal=false\nX-GNOME-Autostart-enabled=true\n`, 0o644);
      startApart(command);
    },
    uninstall() {
      const existed = existsSync(file);
      rmSync(file, { force: true });
      return existed;
    },
  };
}

// ---- Windows -------------------------------------------------------------------------------

/** The person's own programs that Windows starts at login. A test names another key, so that it leaves this one alone. */
const runKey = () => process.env.HANDOFF_WINDOWS_RUN_KEY || "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run";
const registry = (args: string[]) => spawnSync("reg", args, { stdio: "ignore", windowsHide: true }).status === 0;
/** A part of a command line as Windows reads one. A file's path holds no quote, so quoting it is enough. */
const windowsQuote = (part: string) => (/^[A-Za-z0-9_.:\\/-]+$/.test(part) ? part : `"${part}"`);

/**
 * A value under the Run key. `line` is the command line that Windows runs at login, and `now`
 * starts the same thing at once. `stop` ends the one that runs, for something that has no window
 * to close.
 */
function runValue(name: string, line: string, now: () => void, stop: () => void = () => {}): AtLogin {
  return {
    where: `${runKey()}\\${name}`,
    installed: () => registry(["query", runKey(), "/v", name]),
    async install() {
      if (!registry(["add", runKey(), "/v", name, "/t", "REG_SZ", "/d", line, "/f"])) throw new Exit(EXIT.refused, `could not write ${runKey()}\\${name} in the registry, so nothing starts at login`);
      if (!dry()) stop();
      now();
    },
    uninstall() {
      if (!dry()) stop();
      return registry(["delete", runKey(), "/v", name, "/f"]);
    },
  };
}

// ---- the two things that start at login ------------------------------------------------------

/**
 * The watcher as a background service. `command` runs this client, `log` is where what it prints
 * goes, and `stop` ends a watcher that runs, where the system does not do that itself.
 */
export function watcherAtLogin(command: string[], log: string, stop: () => void): AtLogin {
  const watch = [...command, "watch"];
  if (platform() === "darwin") {
    const more = `  <key>KeepAlive</key>\n  <dict>\n    <key>SuccessfulExit</key>\n    <false/>\n  </dict>\n  <key>ThrottleInterval</key>\n  <integer>30</integer>\n  <key>StandardOutPath</key>\n  <string>${xml(log)}</string>\n  <key>StandardErrorPath</key>\n  <string>${xml(log)}</string>\n`;
    return launchd(WATCH_LABEL, () => launchdPlist(WATCH_LABEL, watch, more));
  }
  if (platform() === "linux") return systemd(WATCH_UNIT, () => systemdUnit(watch));
  if (platform() === "win32") {
    // The watcher is a console program. conhost --headless runs it without a console window, and
    // cmd sends what it prints to the log. cmd /s /c takes the line between the outer quotes as it is.
    const home = process.env.HANDOFF_HOME ? `set "HANDOFF_HOME=${process.env.HANDOFF_HOME}" && ` : "";
    const line = `conhost.exe --headless cmd.exe /d /s /c "${home}${watch.map(windowsQuote).join(" ")} >> ${windowsQuote(log)} 2>&1"`;
    const now = () => {
      if (dry()) return;
      mkdirSync(dirname(log), { recursive: true });
      const output = openSync(log, "a");
      startApart(watch, output);
      closeSync(output);
    };
    return runValue("HandoffWatch", line, now, stop);
  }
  throw new Exit(EXIT.refused, "running the watcher as a service works on macOS, Linux and Windows. Elsewhere, keep handoff watch running in a terminal.");
}

/** The Handoff app, opened at login in the tray only. `program` is the app's program on this machine. */
export function appAtLogin(program: string): AtLogin {
  const background = [program, "--background"];
  if (platform() === "darwin") return launchd(APP_LABEL, () => launchdPlist(APP_LABEL, background, "  <key>ProcessType</key>\n  <string>Interactive</string>\n"));
  if (platform() === "win32") return runValue("Handoff", windowsAppLine(background, process.env.HANDOFF_HOME), () => startApart(background));
  return autostart(APP_ENTRY, "Handoff", background);
}

/**
 * The Run key's line for the app. A HANDOFF_HOME that this shell has, and the person's own
 * environment may not, goes with it, as launchd's and the desktop's entries carry it: cmd sets it,
 * conhost --headless keeps cmd's window from showing, and start hands the app on, so cmd ends at once.
 */
export function windowsAppLine(command: string[], home: string | undefined): string {
  const app = command.map(windowsQuote).join(" ");
  return home ? `conhost.exe --headless cmd.exe /d /s /c "set "HANDOFF_HOME=${home}" && start "" ${app}"` : app;
}

/** Starts the Handoff app with its window, apart from this command. */
export const openApp = (program: string): void => startApart([program]);
