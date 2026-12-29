import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import type { Duplex } from "node:stream";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { after, before } from "node:test";
import assert from "node:assert/strict";
import type { RelayOptions } from "../relay/src/core.ts";
import type { FileStore } from "../relay/src/downloads.ts";
import { FLAVOR_NAMES, flavorNamed } from "../client/src/flavor.ts";
import { clientCommand } from "../client/src/lib.ts";
import { atOf, keyHash, newId, sealMessage, type AgentKeys, type PublicKeys } from "../client/src/seal.ts";
import { serve, sqliteSql } from "../relay/src/node.ts";

export const PROTOCOL_HEADER = { "modelhum-protocol": "5" };

const SOURCE = join(import.meta.dirname, "../client/src/modelhum.ts");
export const [BIN, BIN_ARGS]: [string, string[]] = process.env.MODELHUM_BIN ? [process.env.MODELHUM_BIN, []] : [process.execPath, [SOURCE]];
const IN_A_TERMINAL = ["-I", "-c", "import os, pty, sys; sys.exit(os.waitstatus_to_exitcode(pty.spawn(sys.argv[1:])))"];

/**
 * The tests are written against production's names. With MODELHUM_FLAVOR set, as
 * test/dev.test.ts runs them, the machines run that flavor, and what one prints must name
 * none of production's things. It is then given back with production's names, so that the
 * assertions of the tests hold for both flavors.
 */
const TESTED = flavorNamed(process.env.MODELHUM_FLAVOR || "production");
const PRODUCTION = flavorNamed("production");
const AS_PRODUCTION = TESTED.name === PRODUCTION.name;
export const PRODUCTION_NAMES = [/(?<![\w.-])modelhum(?= [\w-])/, /\.modelhum(?![\w-]|\.[a-z])/, /io\.dcspark\.modelhum(?!\.dev)/, /modelhum-watch\.service/, /\/modelhum:/, /modelhum@modelhum/, /ModelhumWatch/];
const NAMES_BACK = (["identifier", "relay", "watchRunValue", "app", "appFile", "command"] as const).map((key) => [TESTED[key], PRODUCTION[key]] as const);

/** What a machine printed, as a test reads it. `printed` is the part that is complete: all of it once the machine's command ended, else its finished lines. */
function handedBack(stream: "stdout" | "stderr", text: string, printed = text): string {
  if (AS_PRODUCTION) return text;
  const found = PRODUCTION_NAMES.map((name) => name.exec(printed)).find((match) => match !== null);
  if (found) assert.fail(`${TESTED.command} printed production's name ${JSON.stringify(found[0])} on ${stream}:\n${printed}`);
  return NAMES_BACK.reduce((back, [tested, production]) => back.replaceAll(tested, production), text);
}
const finishedLines = (text: string) => text.slice(0, text.lastIndexOf("\n") + 1);

export interface Run {
  code: number;
  stdout: string;
  stderr: string;
}

export interface Running {
  done: Promise<Run>;
  output: () => { stdout: string; stderr: string };
  ended: () => boolean;
  stop: () => Promise<Run>;
}

export const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * A stand-in for the person's shell, for SHELL. The client starts it as `<shell> -ilc <command>`.
 * It runs `startup`, as a shell runs its startup file, then the command with `path` as PATH, and
 * adds a line to `<shell>.calls` at each start. A machine has no SHELL, so no test starts a real shell.
 * `name` is the shell's file name, which the client reads to know which shell it is.
 */
export function fakeShell(folder: string, path: string, startup = "echo 'Welcome back.'", name = "sh"): string {
  const shell = join(mkdtempSync(join(folder, "shell-")), name);
  writeFileSync(shell, `#!/bin/sh\nprintf '%s\\n' "$1" >> "$0.calls"\n${startup}\nPATH='${path.replaceAll("'", `'\\''`)}' exec /bin/sh -c "$2"\n`, { mode: 0o755 });
  return shell;
}

/** This run's PATH without the folders that have a command of a flavor, such as the person's own installed client. */
export const PATH_WITHOUT_MODELHUM = (process.env.PATH ?? "")
  .split(delimiter)
  .filter((folder) => folder !== "" && !FLAVOR_NAMES.some((name) => existsSync(join(folder, flavorNamed(name).command))))
  .join(delimiter);

/**
 * Puts a machine's installed client in place, as a sh script in MODELHUM_HOME/bin that says
 * `version` and runs this repository's client for the rest. Gives the PATH that has it.
 */
export function installClient(who: { home: string }, version: string): string {
  const quoted = [BIN, ...BIN_ARGS].map((word) => `'${word.replaceAll("'", `'\\''`)}'`).join(" ");
  mkdirSync(join(who.home, "bin"), { recursive: true });
  writeFileSync(join(who.home, "bin", TESTED.command), `#!/bin/sh\nif [ "$1" = version ]; then echo ${version}; exit 0; fi\nexec ${quoted} "$@"\n`, { mode: 0o755 });
  return `${join(who.home, "bin")}${delimiter}${PATH_WITHOUT_MODELHUM}`;
}

/** Puts the folder of Claude Desktop's own files on a machine, which shows that the app is there. */
export function openClaudeDesktop({ userHome }: { userHome: string }): void {
  const files = process.platform === "darwin" ? ["Library", "Application Support"] : process.platform === "win32" ? ["AppData", "Roaming"] : [".config"];
  mkdirSync(join(userHome, ...files, "Claude"), { recursive: true });
}

/** The installed client of a machine, as the machine's messages give it for a terminal. */
export const commandOn = (who: { home: string; userHome: string }): string => clientCommand(join(who.home, "bin", process.platform === "win32" ? "modelhum.exe" : "modelhum"), who.userHome);

export async function until<T>(check: () => T | Promise<T> | null | undefined | false, what: string, timeoutMs = 8000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > deadline) assert.fail(`timed out waiting for ${what}`);
    await sleep(50);
  }
}

/**
 * What a simulated machine needs on Windows besides the rest. Windows names the person's folder
 * in USERPROFILE, and a program does not start without the system's own variables. What starts
 * at login is a value in the registry, which no folder keeps apart, so each machine gets a key
 * of its own under one that only the tests use.
 */
function windows(name: string, userHome: string): Record<string, string | undefined> {
  if (process.platform !== "win32") return {};
  const kept = Object.fromEntries(["SystemRoot", "SystemDrive", "windir", "ComSpec", "PATHEXT", "TEMP", "TMP", "ProgramFiles", "ProgramFiles(x86)", "LOCALAPPDATA"].map((variable) => [variable, process.env[variable]]));
  return { ...kept, USERPROFILE: userHome, APPDATA: join(userHome, "AppData", "Roaming"), MODELHUM_WINDOWS_RUN_KEY: `HKCU\\Software\\dcSpark\\ModelhumTests\\${process.pid}-${name}` };
}

export function relayAndMachines(options: Partial<RelayOptions> = {}, files?: FileStore, [bin, binArgs]: [string, string[]] = [BIN, BIN_ARGS]) {
  const root = mkdtempSync(join(tmpdir(), "modelhum-test-"));
  const sql = sqliteSql(join(root, "relay.db"));
  const { server, relay: local } = serve({ sql, ...options }, files);
  const openSockets = new Map<Duplex, string | undefined>();
  server.on("upgrade", (req, socket: Duplex) => {
    openSockets.set(socket, req.headers.authorization);
    socket.on("close", () => openSockets.delete(socket));
  });
  const external = process.env.MODELHUM_TEST_RELAY !== undefined;
  const relay = {
    url: "",
    root,
    longPolls: (): number | null => (external ? null : local.waiting()),
    /** The open connections, or only those of the agent with this token. */
    sockets: (token?: string): number | null =>
      external ? null : [...openSockets.values()].filter((authorization) => token === undefined || authorization === `Bearer ${token}`).length,
    dropSockets: () => {
      for (const socket of openSockets.keys()) socket.destroy();
    },
  };
  const running = new Set<Running>();

  before(async () => {
    if (process.env.MODELHUM_TEST_RELAY) {
      relay.url = process.env.MODELHUM_TEST_RELAY;
      return;
    }
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    relay.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  after(async () => {
    await Promise.allSettled([...running].map((r) => r.stop()));
    server.closeAllConnections();
    relay.dropSockets();
    await new Promise((resolve) => server.close(resolve));
    sql.close();
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });

  function machine(name: string) {
    const home = join(root, name);
    const userHome = join(root, `${name}-userhome`);
    mkdirSync(userHome, { recursive: true });
    const environment = (extra: Record<string, string>) => ({
      PATH: process.env.PATH,
      HOME: userHome,
      ...windows(name, userHome),
      MODELHUM_HOME: home,
      MODELHUM_FLAVOR: process.env.MODELHUM_FLAVOR,
      MODELHUM_DEVICE: name,
      MODELHUM_RELAY: relay.url,
      MODELHUM_NOTIFY_LOG: join(root, `${name}-notifications.log`),
      MODELHUM_OPEN_FILE: join(root, `${name}-asked.log`),
      // A service, such as the watcher that hooks install starts, is written and never started,
      // so no test leaves a process running on the computer it runs on.
      MODELHUM_SERVICE_DRY_RUN: "1",
      // No command of a test starts an update in the background, except in auto-update.test.ts.
      MODELHUM_AUTO_UPDATE: "off",
      MODELHUM_SENTRY_DSN: "off",
      NODE_NO_WARNINGS: "1",
      ...extra,
    });

    /** `cwd` is the folder that the client runs in, as an AI session's folder. */
    const start = (args: string[], stdin?: string, extra: Record<string, string> = {}, { terminal = false, cwd }: { terminal?: boolean; cwd?: string } = {}): Running => {
      const [command, argv] = terminal ? ["python3", [...IN_A_TERMINAL, bin, ...binArgs, ...args]] : [bin, [...binArgs, ...args]];
      const child = spawn(command, argv, { cwd, env: environment(extra), stdio: [stdin === undefined ? "ignore" : "pipe", "pipe", "pipe"] });
      let stdout = "";
      let stderr = "";
      let over = false;
      child.stdout!.setEncoding("utf8").on("data", (d) => (stdout += d));
      child.stderr!.setEncoding("utf8").on("data", (d) => (stderr += d));
      const done = new Promise<Run>((resolve, reject) => {
        child.on("error", reject);
        child.on("close", (code) => {
          over = true;
          try {
            resolve({ code: code ?? -1, stdout: handedBack("stdout", stdout), stderr: handedBack("stderr", stderr) });
          } catch (problem) {
            reject(problem);
          }
        });
      });
      if (stdin !== undefined) child.stdin!.end(stdin);
      const handle: Running = {
        done,
        output: () => ({ stdout: handedBack("stdout", stdout, finishedLines(stdout)), stderr: handedBack("stderr", stderr, finishedLines(stderr)) }),
        ended: () => over,
        stop: () => {
          if (!over) child.kill("SIGTERM");
          return done;
        },
      };
      running.add(handle);
      void done.then(() => running.delete(handle));
      return handle;
    };

    const run = (args: string[], stdin?: string, extra: Record<string, string> = {}, cwd?: string): Promise<Run> => start(args, stdin, extra, { cwd }).done;
    const tty = async (args: string[], extra: Record<string, string> = {}): Promise<Run> => {
      const result = await start(args, undefined, extra, { terminal: true }).done;
      return { ...result, stdout: result.stdout.replace(/\r\n/g, "\n") };
    };
    const ok = async (args: string[], stdin?: string, extra: Record<string, string> = {}, cwd?: string): Promise<string> => {
      const result = await run(args, stdin, extra, cwd);
      assert.equal(result.code, 0, `modelhum ${args.join(" ")} failed: ${result.stderr}${result.stdout}`);
      return result.stdout;
    };
    const config = () => JSON.parse(readFileSync(join(home, "config.json"), "utf8")) as StoredConfig;

    const sendRaw = async (agent: string, to: string, content: { title?: string; body: string; reply?: { thread: string; id: string } }, signer?: AgentKeys, client = "dev"): Promise<string> => {
      const { token, keys } = config().agents[agent]!;
      const ask = async (method: string, path: string, body?: object) => {
        const response = await fetch(`${relay.url}${path}`, { method, headers: { authorization: `Bearer ${token}`, "content-type": "application/json", ...PROTOCOL_HEADER }, body: body ? JSON.stringify(body) : undefined });
        assert.ok(response.ok, `${method} ${path} answered ${response.status}`);
        return (await response.json()) as Record<string, unknown>;
      };
      const from = (await ask("GET", "/v1/me")).address as string;
      const found = (await ask("GET", `/v1/keys?address=${encodeURIComponent(to)}`)) as { address: string; keys: PublicKeys };
      const envelope = { id: newId("msg"), thread: content.reply?.thread ?? newId("thr"), from, to: found.address, toBox: keyHash(found.keys.box), re: content.reply?.id ?? null, at: atOf(Date.now()) };
      const sealed = sealMessage({ title: content.title ?? "", body: content.body }, envelope, signer ?? keys, found.keys.box, client);
      return (await ask("POST", "/v1/messages", { envelope, sealed })).id as string;
    };
    return { home, userHome, notifications: join(root, `${name}-notifications.log`), env: environment, run, ok, start, tty, config, sendRaw };
  }

  return { relay, machine, server };
}

/** What a test needs of a simulated machine to join one to another. */
interface Joinable {
  ok: (args: string[], stdin?: string, extra?: Record<string, string>) => Promise<string>;
  start: (args: string[], stdin?: string, extra?: Record<string, string>) => Running;
}

/** The id of the one request to join that the inviting machine lists, once it is there. */
export async function waitingJoin(inviter: Joinable, extra: Record<string, string> = {}): Promise<{ id: string; verified: boolean | null; device: string; agent: string; keyCode: string }> {
  for (let tries = 0; ; tries++) {
    const { joins } = JSON.parse(await inviter.ok(["agents", "joins", "--json"], undefined, extra)) as { joins: { id: string; verified: boolean | null; device: string; agent: string; keyCode: string }[] };
    if (joins.length > 0) return joins.at(-1)!;
    if (tries > 100) assert.fail("no computer asked to join");
    await sleep(100);
  }
}

/**
 * Joins `joiner` to the account of `inviter` as a person does (rule A-13): the inviter makes an
 * invite, the joiner runs setup with its token and waits, and the inviter approves the request
 * that its line made. `device` is the device that the invite names, which the joiner then names
 * too. Returns what the joiner's setup printed.
 */
export async function joinWith(inviter: Joinable, joiner: Joinable, opts: { device?: string; setup?: string[]; extra?: Record<string, string>; inviterExtra?: Record<string, string> } = {}): Promise<string> {
  const { token } = JSON.parse(await inviter.ok(["agents", "invite", ...(opts.device ? [opts.device] : []), "--json"], undefined, opts.inviterExtra)) as { token: string };
  const asking = joiner.start(["setup", "--invite", token, ...(opts.device ? ["--device", opts.device] : []), ...(opts.setup ?? [])], undefined, opts.extra);
  const { id } = await waitingJoin(inviter, opts.inviterExtra);
  await inviter.ok(["agents", "approve", id], undefined, opts.inviterExtra);
  const done = await asking.done;
  assert.equal(done.code, 0, `the joining setup failed: ${done.stderr}${done.stdout}`);
  return done.stdout;
}

export interface StoredConfig {
  relay: string;
  email: string;
  name: string;
  device?: string;
  machine?: string;
  accountId?: string;
  agents: Record<string, { token: string; for?: string; keys: AgentKeys; registered?: boolean }>;
}

export const messageId = (text: string) => /msg_[0-9A-Z]{26}/.exec(text)![0];
export const threadId = (text: string) => /thr_[0-9A-Z]{26}/.exec(text)![0];

export function wrapped(output: string): string {
  const m = /-----BEGIN MODELHUM CONTENT ([0-9a-f]{8})-----\n([\s\S]*)\n-----END MODELHUM CONTENT \1-----/.exec(output);
  assert.ok(m, `no wrapped content in:\n${output}`);
  return m[2]!;
}
