// What starts at login on this machine: the watcher, and the Modelhum app. Each system has its
// own way to say so, and none of them needs more rights than the person has.
//
//   macOS    a launchd agent, in ~/Library/LaunchAgents
//   Linux    the watcher is a systemd user service, in ~/.config/systemd/user. The app is an
//            entry in ~/.config/autostart, which the desktop starts when the person logs in.
//            Both are under $XDG_CONFIG_HOME instead when it is set, where systemd and the
//            desktop look then
//   Windows  a value under the person's Run key in the registry
//
// With MODELHUM_SERVICE_DRY_RUN set, a definition is written or removed and nothing is started
// or stopped. The Modelhum app changes "open at login" that way, and so do the tests.

import { spawn, spawnSync } from "node:child_process";
import { closeSync, existsSync, mkdirSync, openSync, rmSync } from "node:fs";
import { homedir, platform, userInfo } from "node:os";
import { dirname, join } from "node:path";
import { Exit, EXIT, unmarked, writeAtomic } from "./lib.ts";
import { COMMAND } from "./flavor.ts";

/** Something that starts at login. */
export interface AtLogin {
  /** Where its definition is, for a person to look at. */
  where: string;
  installed(): boolean;
  /**
   * Writes the definition and starts it now, in place of one that runs. `name` is what it is
   * called, such as "The watcher". It returns a note when it is installed and does not start
   * until the next login, and null when it started.
   */
  install(name: string): Promise<string | null>;
  /** Stops it where the system can, and removes the definition. Returns whether there was one. */
  uninstall(): boolean;
}

const WATCH_LABEL = "io.dcspark.modelhum.watch";
const WATCH_UNIT = "modelhum-watch.service";
const APP_LABEL = "io.dcspark.modelhum.menu";
const APP_ENTRY = "io.dcspark.modelhum.desktop";

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const dry = () => Boolean(process.env.MODELHUM_SERVICE_DRY_RUN);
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
  const env = process.env.MODELHUM_HOME ? `  <key>EnvironmentVariables</key>\n  <dict>\n    <key>MODELHUM_HOME</key>\n    <string>${xml(process.env.MODELHUM_HOME)}</string>\n  </dict>\n` : "";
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

/** Why launchd did not start a service: what launchctl said, and whether this shell is outside the Mac's login session, as over SSH. */
interface LaunchdRefusal {
  said: string;
  outsideLogin: boolean;
}

/**
 * Starts a launchd service from its definition, in place of one that is loaded, and returns why
 * not when it could not. launchd takes a moment to let go of a service that is stopping and
 * refuses to load it until then, so this keeps trying for a few seconds. A shell outside the
 * login session gets 125 at once, which no retry changes.
 */
async function launchdStart(label: string, file: string): Promise<LaunchdRefusal | null> {
  if (dry()) return null;
  run("launchctl", ["bootout", `gui/${uid()}/${label}`]);
  let said = "";
  for (let attempt = 0; attempt < 40; attempt++) {
    const tried = spawnSync("launchctl", ["bootstrap", `gui/${uid()}`, file], { encoding: "utf8", stdio: ["ignore", "ignore", "pipe"] });
    if (tried.status === 0) return null;
    said = tried.stderr?.trim() || `launchctl ended with ${tried.status ?? tried.signal}`;
    if (tried.status === 125) break;
    await sleep(250);
  }
  const session = spawnSync("launchctl", ["managername"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).stdout?.trim();
  return { said, outsideLogin: session !== undefined && session !== "" && session !== "Aqua" };
}

/**
 * What to say when launchd did not start the service in file. Outside the login session the
 * definition stays, and launchd starts it at the next login, so that is a note and not an error.
 */
function notStarted(name: string, file: string, refusal: LaunchdRefusal): string {
  const start = `  launchctl bootstrap gui/${uid()} ${file}`;
  if (!refusal.outsideLogin) throw new Exit(EXIT.refused, `launchctl could not start ${name[0]!.toLowerCase()}${name.slice(1)}.\nlaunchctl said: ${refusal.said}\n\nTo try again, run:\n${start}`);
  return [
    `${name} is installed, but it did not start.`,
    "This shell is outside the Mac's login session, for example over SSH.",
    "It starts the next time you log in on this Mac.",
    "",
    "To start it now, run this in Terminal on the Mac's own screen:",
    start,
    "",
    "The command does not work over SSH.",
  ].join("\n");
}

/**
 * `apart` is for a service that needs no screen. launchd loads a login service only for a person
 * who is logged in on the Mac's own screen, so over SSH on a Mac with nobody at its screen it
 * loads nothing. The service then runs as a process of its own, and launchd has its definition
 * for the next login.
 */
function launchd(label: string, definition: () => string, apart?: { start(): void; stop(): void }): AtLogin {
  const file = join(homedir(), "Library", "LaunchAgents", `${label}.plist`);
  return {
    where: file,
    installed: () => existsSync(file),
    async install(name) {
      mkdirSync(dirname(file), { recursive: true });
      writeAtomic(file, definition(), 0o644);
      const refusal = await launchdStart(label, file);
      if (refusal?.outsideLogin && apart) {
        apart.stop();
        apart.start();
        return null;
      }
      return refusal ? notStarted(name, file, refusal) : null;
    },
    uninstall() {
      run("launchctl", ["bootout", `gui/${uid()}/${label}`]);
      if (!dry()) apart?.stop();
      const existed = existsSync(file);
      rmSync(file, { force: true });
      return existed;
    },
  };
}

// ---- Linux ---------------------------------------------------------------------------------

/** The person's settings folder: $XDG_CONFIG_HOME, else ~/.config. systemd and the desktop look for user units and autostart entries in it. */
const configHome = () => process.env.XDG_CONFIG_HOME || join(homedir(), ".config");

function systemdUnit(command: string[]): string {
  const quote = (part: string) => `"${part.replaceAll("\\", "\\\\").replaceAll('"', '\\"')}"`;
  const env = process.env.MODELHUM_HOME ? `Environment=${quote(`MODELHUM_HOME=${process.env.MODELHUM_HOME}`)}\n` : "";
  return `[Unit]
Description=Modelhum watcher: learns about new messages and shows a notification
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
  const file = join(configHome(), "systemd", "user", unit);
  return {
    where: file,
    installed: () => existsSync(file),
    async install() {
      mkdirSync(dirname(file), { recursive: true });
      writeAtomic(file, definition(), 0o644);
      run("systemctl", ["--user", "daemon-reload"]);
      // restart also starts a service that is not running, and replaces one that runs an older client.
      if (run("systemctl", ["--user", "enable", unit]) !== 0 || run("systemctl", ["--user", "restart", unit]) !== 0) {
        throw new Exit(EXIT.refused, `wrote ${file}, but systemctl could not start it.\n\nTry:\n  systemctl --user enable --now ${unit}`);
      }
      return null;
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
  const file = join(configHome(), "autostart", entry);
  const home = process.env.MODELHUM_HOME ? `env ${desktopQuote(`MODELHUM_HOME=${process.env.MODELHUM_HOME}`)} ` : "";
  return {
    where: file,
    installed: () => existsSync(file),
    async install() {
      mkdirSync(dirname(file), { recursive: true });
      writeAtomic(file, `[Desktop Entry]\nType=Application\nName=${name}\nExec=${home}${command.map(desktopQuote).join(" ")}\nTerminal=false\nX-GNOME-Autostart-enabled=true\n`, 0o644);
      startApart(command);
      return null;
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
const runKey = () => process.env.MODELHUM_WINDOWS_RUN_KEY || "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run";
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
      if (!registry(["add", runKey(), "/v", name, "/t", "REG_SZ", "/d", line, "/f"])) throw new Exit(EXIT.refused, `could not write ${runKey()}\\${name} in the registry.\nSo nothing starts at login.`);
      if (!dry()) stop();
      now();
      return null;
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
  const apart = () => {
    if (dry()) return;
    mkdirSync(dirname(log), { recursive: true });
    const output = openSync(log, "a");
    startApart(watch, output);
    closeSync(output);
  };
  if (platform() === "darwin") {
    const more = `  <key>KeepAlive</key>\n  <dict>\n    <key>SuccessfulExit</key>\n    <false/>\n  </dict>\n  <key>ThrottleInterval</key>\n  <integer>30</integer>\n  <key>StandardOutPath</key>\n  <string>${xml(log)}</string>\n  <key>StandardErrorPath</key>\n  <string>${xml(log)}</string>\n`;
    return launchd(WATCH_LABEL, () => launchdPlist(WATCH_LABEL, watch, more), { start: apart, stop });
  }
  if (platform() === "linux") return systemd(WATCH_UNIT, () => systemdUnit(watch));
  if (platform() === "win32") {
    // The watcher is a console program. conhost --headless runs it without a console window, and
    // cmd sends what it prints to the log. cmd /s /c takes the line between the outer quotes as it is.
    const home = process.env.MODELHUM_HOME ? `set "MODELHUM_HOME=${process.env.MODELHUM_HOME}" && ` : "";
    const line = `conhost.exe --headless cmd.exe /d /s /c "${home}${watch.map(windowsQuote).join(" ")} >> ${windowsQuote(log)} 2>&1"`;
    return runValue("ModelhumWatch", line, apart, stop);
  }
  throw new Exit(EXIT.refused, `the background watcher works only on macOS, Linux and Windows.\nOn other systems, keep ${COMMAND} watch open in a terminal.`);
}

/** The Modelhum app, opened at login in the tray only. `program` is the app's program on this machine. */
export function appAtLogin(program: string): AtLogin {
  const background = [program, "--background"];
  if (platform() === "darwin") return launchd(APP_LABEL, () => launchdPlist(APP_LABEL, background, "  <key>ProcessType</key>\n  <string>Interactive</string>\n"));
  if (platform() === "win32") return runValue("Modelhum", windowsAppLine(background, process.env.MODELHUM_HOME), () => startApart(background));
  return autostart(APP_ENTRY, "Modelhum", background);
}

/**
 * The Run key's line for the app. A MODELHUM_HOME that this shell has, and the person's own
 * environment may not, goes with it, as launchd's and the desktop's entries carry it: cmd sets it,
 * conhost --headless keeps cmd's window from showing, and start hands the app on, so cmd ends at once.
 */
export function windowsAppLine(command: string[], home: string | undefined): string {
  const app = command.map(windowsQuote).join(" ");
  return home ? `conhost.exe --headless cmd.exe /d /s /c "set "MODELHUM_HOME=${home}" && start "" ${app}"` : app;
}

/** Starts the Modelhum app with its window, apart from this command. */
export const openApp = (program: string): void => startApart([program]);
