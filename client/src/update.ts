import { execFile, spawn, spawnSync } from "node:child_process";
import { closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { platform, tmpdir } from "node:os";
import { join } from "node:path";
import { alive, api, appProgram, BUILT_IN_RELAY, checkRelayUrl, clientCommand, Exit, EXIT, flag, home, installedClient, loadStored, logFailure, logsFolder, only, out, unmarked, VERSION, withLock, writeAtomic, type Args } from "./lib.ts";
import { selfCommand, watcherState } from "./notices.ts";
import { repairCodexPlugin } from "../../plugins/chatgpt/desktop/install.ts";
import { firstLine } from "../../plugins/install.ts";
import { findPrograms } from "./plugin.ts";
import { COMMAND, FLAVOR } from "./flavor.ts";

const TAG = /^v(\d+)\.(\d+)\.(\d+)(-[0-9A-Za-z.]+)?$/;
const INSTALL_MINUTES = 15;
const LOOK_EVERY_MS = 6 * 60 * 60 * 1000;
const MIN_LOOK_INTERVAL_MS = 60_000;
const USAGE = `usage: ${COMMAND} update [--check] [--json]\n       ${COMMAND} update --auto on|off`;

export function isNewer(latest: string, current: string): boolean {
  const there = TAG.exec(latest);
  const here = TAG.exec(current.startsWith("v") ? current : `v${current}`);
  if (!there) return false;
  if (!here) return true;
  for (const part of [1, 2, 3]) {
    const difference = Number(there[part]) - Number(here[part]);
    if (difference !== 0) return difference > 0;
  }
  if (there[4] === undefined || here[4] === undefined) return there[4] === undefined && here[4] !== undefined;
  return laterPrerelease(there[4].slice(1), here[4].slice(1));
}

/** Semantic Versioning's order of two prerelease parts, such as dev.10 after dev.9: https://semver.org/#spec-item-11 */
function laterPrerelease(there: string, here: string): boolean {
  const a = there.split("."), b = here.split(".");
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const x = a[i], y = b[i];
    if (x === undefined || y === undefined) return y === undefined;
    if (x === y) continue;
    const xNumber = /^\d+$/.test(x), yNumber = /^\d+$/.test(y);
    if (xNumber && yNumber) return Number(x) > Number(y);
    if (xNumber || yNumber) return yNumber;
    return x > y;
  }
  return false;
}

async function text(url: string, what: string): Promise<string> {
  let response: Response;
  try {
    response = await fetch(url, { headers: { "user-agent": `modelhum/${VERSION}` }, signal: AbortSignal.timeout(20_000) });
  } catch (e) {
    throw new Exit(EXIT.network, `could not reach ${url} (${e instanceof Error ? e.message : "network error"})`);
  }
  if (!response.ok) throw new Exit(EXIT.network, `the relay did not give ${what} (status ${response.status} from ${url})`);
  return response.text();
}

/** Written by the installer before publishing any component, cleared after the client is in place. */
export function interrupted(): { tag: string; app: boolean } | null {
  const file = join(home(), "update-pending");
  let note: string;
  try {
    note = readFileSync(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
  const [tag, mode] = note.trim().split(" ");
  if (!tag || !TAG.test(tag) || (mode !== "app" && mode !== "cli")) throw new Exit(EXIT.refused, `cannot read the interrupted update in ${file}`);
  return { tag, app: mode === "app" };
}

interface Found {
  relay: string;
  current: string;
  latest: string;
  available: boolean;
}

export class NoReleases extends Exit {
  constructor(relay: string) {
    super(EXIT.refused, `the relay at ${relay} does not hold Modelhum's releases.\n\nTo update, run the install command again.`);
  }
}

async function look(pending: ReturnType<typeof interrupted>, current: string): Promise<Found> {
  // Only Modelhum Dev's own relay holds its builds, so it updates from there on any relay.
  const own = checkRelayUrl(process.env.MODELHUM_RELAY ?? BUILT_IN_RELAY);
  const relay = FLAVOR.name === "production" ? (loadStored()?.relay ?? own) : own;
  const config = await api<{ downloads?: string | null }>(relay, "GET", "/v1/config");
  if (typeof config.downloads !== "string" || config.downloads === "") throw new NoReleases(relay);
  let tag = (await text(`${relay}/download/latest`, "the latest release")).trim();
  if (!TAG.test(tag)) throw new Exit(EXIT.network, `the relay at ${relay} named a latest release that does not look like one`);
  if (pending && isNewer(pending.tag, tag)) tag = pending.tag;
  const latest = tag.slice(1);
  return { relay, current, latest, available: isNewer(tag, current) || (pending?.tag === tag && latest === current) };
}

export type ClientVersion = { state: "missing" } | { state: "runs"; version: string } | { state: "fails"; said: string };

/** What the modelhum client at this path says its version is. `said` is the first line it printed when it gave none. */
export function clientVersion(bin: string): Promise<ClientVersion> {
  return new Promise((resolve) => {
    execFile(bin, ["version"], { encoding: "utf8", timeout: 5000, windowsHide: true }, (error, stdout, stderr) => {
      if (error?.code === "ENOENT") return resolve({ state: "missing" });
      if (!error && stdout.trim() !== "") return resolve({ state: "runs", version: stdout.trim() });
      resolve({ state: "fails", said: error?.killed ? "nothing in 5 seconds" : firstLine(`${stderr}\n${stdout}\n${error?.message ?? ""}`) });
    });
  });
}

async function installedVersion(): Promise<string | null> {
  const asked = await clientVersion(installedClient());
  if (asked.state === "fails") throw new Exit(EXIT.refused, `could not read the version of the installed client at ${installedClient()}.\nIt said: ${asked.said}`);
  return asked.state === "runs" ? asked.version : null;
}

export async function update(args: Args): Promise<void> {
  only(args, ["check", "json", "auto", "background"]);
  if (args.positional.length > 0) throw new Exit(EXIT.usage, USAGE);
  const auto = flag(args, "auto");
  if (auto !== undefined) return turnAuto(auto);
  if (flag(args, "background") === "true") return updateInBackground();
  const { found, pending, start } = await lookNow(await installedVersion());
  const { current, latest, available } = found;

  const check = flag(args, "check") === "true";
  if (check || !available) {
    if (flag(args, "json") === "true") return out(JSON.stringify({ current, latest, available }));
    if (available && latest === current) return out(`The Modelhum ${latest} update did not finish.\n\nTo finish it, run:\n  ${clientCommand()} update`);
    if (available) {
      out(`Modelhum ${latest} is available, and this machine has ${current}.\n\nTo update, run:\n  ${clientCommand()} update`);
      if (!automaticUpdates()) out(`\nAutomatic updates are off.\nTo update Modelhum and its plugins automatically, run:\n  ${clientCommand()} update --auto on`);
      return;
    }
    out(current === latest ? `This machine has Modelhum ${current}, which is the latest release.` : `This machine has Modelhum ${current}.\nThe latest release is ${latest}, so there is nothing to update.`);
    if (!check && current === latest) await repairCodexPlugin();
    return;
  }
  out(await install(found, pending, start));
}

/** `start` is the version of the installed client, or null without one. */
export async function lookNow(start: string | null): Promise<{ found: Found; pending: ReturnType<typeof interrupted>; start: string | null }> {
  const pending = interrupted();
  const active = start && isNewer(start.startsWith("v") ? start : `v${start}`, VERSION) ? start : VERSION;
  return { found: await look(pending, active), pending, start };
}

/**
 * Installs the release that was found, then adds the new plugin to each program and restarts
 * the watcher. The watcher restarts last: on Linux, systemd ends every process of the watcher's
 * unit when it restarts it, and that includes an update that the watcher started. `placed` runs
 * once the new client is in place.
 */
async function install(found: Found, pending: ReturnType<typeof interrupted>, start: string | null, placed: () => Promise<void> = async () => {}): Promise<string> {
  const { relay, current, latest } = found;
  await findPrograms();
  // Windows has no sh. Its installer is the same steps in PowerShell.
  const windows = platform() === "win32";
  const name = windows ? "install.ps1" : "install.sh";
  const script = await text(`${relay}/${name}`, "the installer");
  const folder = mkdtempSync(join(tmpdir(), "modelhum-update-"));
  try {
    const file = join(folder, name);
    writeFileSync(file, script, { mode: 0o700 });
    const hasApp = (!process.env.MODELHUM_NO_APP || process.env.MODELHUM_NO_APP === "0") && (pending?.app ?? appProgram() !== null);
    // MODELHUM_UPDATING says that this is an update, for install.ps1: Windows keeps no variable
    // whose value is empty, as MODELHUM_UPDATE_FROM is when no client was installed.
    const env = { ...process.env, MODELHUM_FLAVOR: FLAVOR.name, MODELHUM_VERSION: `v${latest}`, MODELHUM_UPDATE_FROM: start ?? "", MODELHUM_UPDATING: "1", MODELHUM_PLUGIN_LATER: "1", MODELHUM_HOME: home(), MODELHUM_NO_APP: hasApp ? "0" : "1" };
    const [command, args] = windows ? ["powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", file]] : ["sh", [file]];
    const ran = spawnSync(command!, args as string[], { env, encoding: "utf8", timeout: INSTALL_MINUTES * 60_000, windowsHide: true });
    if (ran.status !== 0) {
      const said = `${ran.stderr ?? ""}${ran.stdout ?? ""}`.trim();
      throw new Exit(EXIT.network, `the installer did not finish.${said ? `\n${said}` : ""}\n\nTo finish installing ${latest}, run:\n  ${clientCommand()} update`);
    }
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
  await placed();

  const installed = installedClient();
  let plugin = "";
  if (existsSync(installed) && existsSync(join(home(), "plugin", ".agents", "plugins", "marketplace.json"))) {
    const said = spawnSync(installed, ["plugin", "update"], { encoding: "utf8", timeout: 5 * 60_000 }).stdout?.trim() ?? "";
    if (said) plugin = `\n\n${said}`;
  }
  let watcher = "";
  if (watcherState().service && existsSync(installed)) {
    const restarted = spawnSync(installed, ["watch", "install"], { encoding: "utf8", timeout: 60_000 });
    watcher = restarted.status === 0 ? "\nRestarted the background watcher." : `\nThe background watcher still runs the old version.\n\nTo restart it, run:\n  ${COMMAND} watch install`;
  }
  return `Updated Modelhum from ${current} to ${latest}.${watcher}${plugin}`;
}

/** What this computer keeps in auto-update.json about updating itself. */
interface AutoUpdate {
  /** The person turned automatic updates on. A file from before has `off` and no `on`, and means off. */
  on: boolean;
  /** When the last look for a new release started, in milliseconds. */
  lookedAt: number;
  /** The process of modelhum update --background, while it runs. */
  running: number | null;
  /** An update that ran in the background, until a session start tells the AI of it. */
  updated: { from: string; to: string } | null;
}

const autoFile = () => join(home(), "auto-update.json");

function readAuto(): AutoUpdate {
  let raw: Record<string, unknown> = {};
  try {
    raw = JSON.parse(readFileSync(autoFile(), "utf8")) as Record<string, unknown>;
  } catch {
    // No file yet, or one that cannot be read: automatic updates are off, and no look ran.
  }
  const updated = raw.updated as { from?: unknown; to?: unknown } | null | undefined;
  return {
    on: raw.on === true,
    lookedAt: typeof raw.lookedAt === "number" ? raw.lookedAt : 0,
    running: typeof raw.running === "number" && Number.isInteger(raw.running) ? raw.running : null,
    updated: typeof updated?.from === "string" && typeof updated.to === "string" ? { from: updated.from, to: updated.to } : null,
  };
}

function changeAuto<T>(change: (state: AutoUpdate) => T): Promise<T> {
  return withLock(
    join(home(), "auto-update.lock"),
    () => {
      const state = readAuto();
      const result = change(state);
      writeAtomic(autoFile(), JSON.stringify(state));
      return result;
    },
    true,
  );
}

/** A build from source, or one for a test, never replaces the installed release by itself. */
/** A release of production, or a build of main for Modelhum Dev, such as 0.44.0-dev.57. */
export const isRelease = /^\d+\.\d+\.\d+(-dev\.\d+)?$/.test(VERSION);
const autoOff = () => !isRelease || process.env.MODELHUM_AUTO_UPDATE === "off";
const updating = (state: AutoUpdate) => state.running !== null && Date.now() - state.lookedAt < INSTALL_MINUTES * 60_000 && alive(state.running);

/**
 * Starts modelhum update --background when a look for a new release is due: 6 hours after the
 * last look, or a minute after it when the relay refused this client. Returns whether an update
 * runs now. A session start and the watcher call it, and so does each command that the relay
 * refuses as too old.
 */
export async function updateItself(why: "due" | "refused"): Promise<boolean> {
  const result = await requestUpdate(why);
  return result === "started" || result === "running";
}

export async function requestUpdate(why: "due" | "refused" | "requested") {
  if (autoOff()) return "disabled";
  const wait = why === "due" ? LOOK_EVERY_MS : MIN_LOOK_INTERVAL_MS;
  const due = (state: AutoUpdate) => Date.now() - state.lookedAt >= wait;
  try {
    const seen = readAuto();
    if (!seen.on) return "disabled";
    if (!due(seen)) return updating(seen) ? "running" : "recent";
    return await changeAuto((state) => {
      if (!state.on) return "disabled";
      if (updating(state)) return "running";
      if (!due(state)) return "recent";
      state.lookedAt = Date.now();
      state.running = startInBackground();
      if (state.running === null) return "failed";
      return "started";
    });
  } catch (e) {
    logFailure("update itself", 0, e);
    return "failed";
  }
}

function startInBackground(): number | null {
  const log = join(logsFolder(), "update.log");
  mkdirSync(logsFolder(), { recursive: true, mode: 0o700 });
  if (existsSync(log) && statSync(log).size > 1_000_000) renameSync(log, `${log}.1`);
  const output = openSync(log, "a", 0o600);
  try {
    const [program, ...script] = selfCommand();
    // A client run as a script keeps its runtime's options, such as the version that a test gives it.
    const runtime = script.length > 0 ? process.execArgv : [];
    // The update acts for the person, not for the AI program whose hook started it.
    const child = spawn(program!, [...runtime, ...script, "update", "--background"], { detached: true, stdio: ["ignore", output, output], env: unmarked(), windowsHide: true });
    child.on("error", (e) => logFailure("update itself", 0, e));
    child.unref();
    return child.pid ?? null;
  } finally {
    closeSync(output);
  }
}

/** modelhum update --background, which updateItself starts. What it prints goes to logs/update.log. */
async function updateInBackground(): Promise<void> {
  out(`${new Date().toISOString()} Modelhum ${VERSION} looks for a new release.`);
  try {
    const { found, pending, start } = await lookNow(await installedVersion());
    if (!found.available) {
      out(`This computer has Modelhum ${found.current}, and the latest release is ${found.latest}.`);
      if (found.current === found.latest && !autoOff() && readAuto().on) await repairCodexPlugin();
      return;
    }
    const told = async () => {
      await changeAuto((state) => {
        state.updated = { from: found.current, to: found.latest };
      });
    };
    out(await install(found, pending, start, told));
  } finally {
    await changeAuto((state) => {
      if (state.running === process.pid) state.running = null;
    });
  }
}

async function turnAuto(value: string): Promise<void> {
  if (value !== "on" && value !== "off") throw new Exit(EXIT.usage, USAGE);
  await changeAuto((state) => {
    state.on = value === "on";
  });
  out(
    value === "off"
      ? `Automatic updates are off on this computer.\n\nTo update, run:\n  ${clientCommand()} update`
      : "Automatic updates are on.\nThis computer looks for a new release when an AI session starts, at most every 6 hours, and at once when the relay refuses it.",
  );
}

/** The line that a session start gives the AI once, after an update in the background. */
export async function updateNews(): Promise<string | null> {
  if (readAuto().updated === null) return null;
  return changeAuto((state) => {
    const updated = state.updated;
    state.updated = null;
    return updated ? `Modelhum on this computer was updated from ${updated.from} to ${updated.to}.` : null;
  });
}

export const automaticUpdates = (): boolean => readAuto().on;

/** How this computer updates, for modelhum logs. */
export function updatesSaid(): string {
  if (!isRelease) return "not by itself, because this client is not a release";
  if (process.env.MODELHUM_AUTO_UPDATE === "off") return "off, because MODELHUM_AUTO_UPDATE is off";
  const state = readAuto();
  if (!state.on) return "off";
  return state.lookedAt === 0 ? "automatic, no look yet" : `automatic, last look at ${new Date(state.lookedAt).toISOString()}`;
}
