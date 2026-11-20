// Shared by the end-to-end tests: a relay on a local port, and simulated machines that run the
// real client as a separate process.
//
// Set HANDOFF_BIN to test a compiled binary instead of the source. Set HANDOFF_TEST_RELAY to the
// address of a relay that is already running, to test that one instead of starting the Node relay.

import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before } from "node:test";
import assert from "node:assert/strict";
import type { RelayOptions } from "../relay/src/core.ts";
import type { FileStore } from "../relay/src/downloads.ts";
import { atOf, newId, sealMessage, type AgentKeys, type PublicKeys } from "../client/src/seal.ts";
import { serve, sqliteSql } from "../relay/src/node.ts";

/** The header that this version of the client sends with every request, for a test that asks the relay itself. */
export const PROTOCOL_HEADER = { "handoff-protocol": "4" };

const SOURCE = join(import.meta.dirname, "../client/src/handoff.ts");
export const [BIN, BIN_ARGS]: [string, string[]] = process.env.HANDOFF_BIN ? [process.env.HANDOFF_BIN, []] : [process.execPath, [SOURCE]];
const IN_A_TERMINAL = ["-I", "-c", "import os, pty, sys; sys.exit(os.waitstatus_to_exitcode(pty.spawn(sys.argv[1:])))"];

export interface Run {
  code: number;
  stdout: string;
  stderr: string;
}

export interface Running {
  /** Resolves when the process ends. */
  done: Promise<Run>;
  output: () => { stdout: string; stderr: string };
  ended: () => boolean;
  stop: () => Promise<Run>;
}

export const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Waits until check() returns something truthy, and fails after the timeout. */
export async function until<T>(check: () => T | null | undefined | false, what: string, timeoutMs = 8000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = check();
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
  return { ...kept, USERPROFILE: userHome, APPDATA: join(userHome, "AppData", "Roaming"), HANDOFF_WINDOWS_RUN_KEY: `HKCU\\Software\\dcSpark\\HandoffTests\\${process.pid}-${name}` };
}

/** Starts a relay for this test file and returns a factory of simulated machines. With files, the relay holds releases. */
export function relayAndMachines(options: Partial<RelayOptions> = {}, files?: FileStore, [bin, binArgs]: [string, string[]] = [BIN, BIN_ARGS]) {
  const root = mkdtempSync(join(tmpdir(), "handoff-test-"));
  const sql = sqliteSql(join(root, "relay.db"));
  const { server, relay: local } = serve({ sql, ...options }, files);
  // waiting() is the number of long-polls the local relay holds open, or null for another relay.
  const relay = { url: "", root, waiting: (): number | null => (process.env.HANDOFF_TEST_RELAY ? null : local.waiting()) };
  const running = new Set<Running>();

  before(async () => {
    if (process.env.HANDOFF_TEST_RELAY) {
      relay.url = process.env.HANDOFF_TEST_RELAY;
      return;
    }
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    relay.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  after(async () => {
    await Promise.all([...running].map((r) => r.stop()));
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    sql.close();
    rmSync(root, { recursive: true, force: true });
  });

  // One simulated machine: its own state folder and its own home directory, the same relay.
  // Its name is its device name too, so that no test depends on what this computer is called.
  function machine(name: string) {
    const home = join(root, name);
    const userHome = join(root, `${name}-userhome`);
    mkdirSync(userHome, { recursive: true });
    const environment = (extra: Record<string, string>) => ({
      PATH: process.env.PATH,
      HOME: userHome,
      ...windows(name, userHome),
      HANDOFF_HOME: home,
      HANDOFF_DEVICE: name,
      HANDOFF_RELAY: relay.url,
      // Notifications go to a file, so a test run shows nothing on the desktop.
      HANDOFF_NOTIFY_LOG: join(root, `${name}-notifications.log`),
      // The page that setup opens in a browser goes to a file too, so no test opens a browser.
      HANDOFF_OPEN_FILE: join(root, `${name}-asked.log`),
      // A service, such as the watcher that hooks install starts, is written and never started,
      // so no test leaves a process running on the computer it runs on.
      HANDOFF_SERVICE_DRY_RUN: "1",
      NODE_NO_WARNINGS: "1",
      ...extra,
    });

    const start = (args: string[], stdin?: string, extra: Record<string, string> = {}, terminal = false): Running => {
      const [command, argv] = terminal ? ["python3", [...IN_A_TERMINAL, bin, ...binArgs, ...args]] : [bin, [...binArgs, ...args]];
      const child = spawn(command, argv, { env: environment(extra), stdio: [stdin === undefined ? "ignore" : "pipe", "pipe", "pipe"] });
      let stdout = "";
      let stderr = "";
      let over = false;
      child.stdout!.on("data", (d) => (stdout += d));
      child.stderr!.on("data", (d) => (stderr += d));
      const done = new Promise<Run>((resolve, reject) => {
        child.on("error", reject);
        child.on("close", (code) => {
          over = true;
          resolve({ code: code ?? -1, stdout, stderr });
        });
      });
      if (stdin !== undefined) child.stdin!.end(stdin);
      const handle: Running = {
        done,
        output: () => ({ stdout, stderr }),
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

    const run = (args: string[], stdin?: string, extra: Record<string, string> = {}): Promise<Run> => start(args, stdin, extra).done;
    /** The terminal carries both streams, so all of it is in stdout, with line ends as a program writes them. */
    const tty = async (args: string[], extra: Record<string, string> = {}): Promise<Run> => {
      const result = await start(args, undefined, extra, true).done;
      return { ...result, stdout: result.stdout.replace(/\r\n/g, "\n") };
    };
    const ok = async (args: string[], stdin?: string, extra: Record<string, string> = {}): Promise<string> => {
      const result = await run(args, stdin, extra);
      assert.equal(result.code, 0, `handoff ${args.join(" ")} failed: ${result.stderr}${result.stdout}`);
      return result.stdout;
    };
    /** What config.json holds on this machine. Only tests read it: an agent never does. */
    const config = () => JSON.parse(readFileSync(join(home, "config.json"), "utf8")) as StoredConfig;

    /**
     * Sends as a client that skips its own checks would: the message goes straight to the relay,
     * sealed for the agent that the address reaches. It is signed with the agent's own keys, or
     * with `signer`, which makes a message whose signature does not hold.
     */
    const sendRaw = async (agent: string, to: string, content: { title?: string; body: string }, signer?: AgentKeys, client = "dev"): Promise<string> => {
      const { token, keys } = config().agents[agent]!;
      const ask = async (method: string, path: string, body?: object) => {
        const response = await fetch(`${relay.url}${path}`, { method, headers: { authorization: `Bearer ${token}`, "content-type": "application/json", ...PROTOCOL_HEADER }, body: body ? JSON.stringify(body) : undefined });
        assert.ok(response.ok, `${method} ${path} answered ${response.status}`);
        return (await response.json()) as Record<string, unknown>;
      };
      const from = (await ask("GET", "/v1/me")).address as string;
      const found = (await ask("GET", `/v1/keys?address=${encodeURIComponent(to)}`)) as { address: string; keys: PublicKeys };
      const envelope = { id: newId("msg"), thread: newId("thr"), from, to: found.address, toBox: found.keys.box, re: null, at: atOf(Date.now()) };
      const sealed = sealMessage({ title: content.title ?? "", body: content.body }, envelope, signer ?? keys, client);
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

/** config.json as the client writes it. */
export interface StoredConfig {
  relay: string;
  email: string;
  name: string;
  device?: string;
  machine?: string;
  agents: Record<string, { token: string; for?: string; keys: AgentKeys; registered?: boolean }>;
}

export const messageId = (text: string) => /msg_[0-9A-Z]{26}/.exec(text)![0];
export const threadId = (text: string) => /thr_[0-9A-Z]{26}/.exec(text)![0];

/** The text between the BEGIN and END markers of a `handoff read`. */
export function wrapped(output: string): string {
  const m = /-----BEGIN HANDOFF CONTENT ([0-9a-f]{8})-----\n([\s\S]*)\n-----END HANDOFF CONTENT \1-----/.exec(output);
  assert.ok(m, `no wrapped content in:\n${output}`);
  return m[2]!;
}
