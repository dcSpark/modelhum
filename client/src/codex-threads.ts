import { execFileSync, spawn } from "node:child_process";
import { homedir } from "node:os";
import { basename, resolve } from "node:path";
import { createInterface } from "node:readline";
import { codexHome } from "../../plugins/chatgpt/desktop/profile.ts";
import { findPluginCommand, programCommand } from "../../plugins/commands.ts";
import { cleanName } from "./sessions.ts";

const ANSWER_MS = 4000;
/** The most threads, and the most thread ids, that one `thread/list` takes. */
const MOST_IN_PAGE = 100;
const MOST_PAGES = 20;
/** Without the threads of `codex exec` and of subagents, which no person has open. */
const PERSONAL = ["cli", "vscode", "appServer", "unknown"];

/** How to run Codex: for an open session, as that session does. Its `PATH` can have the Node.js that Codex needs, where the watcher's has not. */
export interface CodexSetup { command: string; home: string; path?: string }

type Call = (method: string, params: object) => Promise<any>;

/**
 * Asks a Codex server of its own, which loads no thread: https://learn.chatgpt.com/docs/app-server
 * Gives `otherwise` when Codex does not answer in time.
 */
function askCodex<T>({ command, home, path }: CodexSetup, otherwise: () => T, work: (call: Call) => Promise<T>): Promise<T> {
  return new Promise((resolve) => {
    const { file, args, windowsVerbatimArguments } = programCommand(command, ["app-server"]);
    const server = spawn(file, args, { cwd: homedir(), env: { ...process.env, CODEX_HOME: home, PATH: path }, stdio: ["pipe", "pipe", "ignore"], windowsHide: true, windowsVerbatimArguments });
    const end = (result: T) => {
      clearTimeout(timer);
      // On Windows, kill can end only the cmd.exe around Codex. Codex itself ends with its input.
      server.stdin.end();
      server.kill();
      resolve(result);
    };
    const fail = () => end(otherwise());
    const timer = setTimeout(fail, ANSWER_MS);
    server.on("error", fail);
    server.on("exit", fail);
    server.stdin.on("error", fail);
    const send = (message: object) => server.stdin.write(`${JSON.stringify(message)}\n`);
    const waiting = new Map<number, PromiseWithResolvers<any>>();
    createInterface({ input: server.stdout }).on("line", (line) => {
      let reply;
      try { reply = JSON.parse(line); } catch { return; }
      const request = waiting.get(reply?.id);
      if (!request) return;
      waiting.delete(reply.id);
      if (reply.error) request.reject(new Error("Codex refused the request."));
      else request.resolve(reply.result);
    });
    let last = 0;
    const call: Call = (method, params) => {
      const id = ++last;
      const request = Promise.withResolvers<any>();
      waiting.set(id, request);
      send({ id, method, params });
      return request.promise;
    };
    void (async () => {
      await call("initialize", { clientInfo: { name: "modelhum", title: "Modelhum", version: "1" }, capabilities: { experimentalApi: true } });
      send({ method: "initialized" });
      return work(call);
    })().then(end, fail);
  });
}

const listOf = (result: any): any[] => (Array.isArray(result?.data) ? result.data : []);

/** The names that Codex has for these threads. */
export function codexNames(setup: CodexSetup, ids: string[]): Promise<Map<string, string>> {
  return askCodex(setup, () => new Map(), async (call) => {
    const threads = listOf(await call("thread/list", { includedThreadIds: ids.slice(0, MOST_IN_PAGE), limit: MOST_IN_PAGE, modelProviders: [], sourceKinds: [...PERSONAL, "exec"], useStateDbOnly: true }));
    return new Map(threads.flatMap((thread): [string, string][] => {
      const name = cleanName(thread?.name);
      return name !== null && ids.includes(thread.id) ? [[thread.id, name]] : [];
    }));
  });
}

export interface CodexThread { id: string; name: string | null; folder: string }

/** The sessions that a person has in Codex, open or not, newest first: the one with this ID, or all of them. `incomplete` says that Codex can have more. */
export function codexThreads(setup: CodexSetup, id?: string): Promise<{ threads: CodexThread[]; incomplete: boolean }> {
  const threads: CodexThread[] = [];
  return askCodex(setup, () => ({ threads, incomplete: true }), async (call) => {
    let cursor: string | undefined;
    for (let page = 0; page < MOST_PAGES; page++) {
      const result = await call("thread/list", { includedThreadIds: id === undefined ? undefined : [id], cursor, limit: MOST_IN_PAGE, modelProviders: [], sourceKinds: PERSONAL, useStateDbOnly: true });
      for (const thread of listOf(result)) {
        if (typeof thread?.id === "string" && typeof thread.cwd === "string" && (id === undefined || thread.id === id)) threads.push({ id: thread.id, name: cleanName(thread.name), folder: thread.cwd });
      }
      if (typeof result?.nextCursor !== "string") return { threads, incomplete: false };
      cursor = result.nextCursor;
    }
    return { threads, incomplete: true };
  });
}

/** Whether a text with all of these words still waits in the queue of a thread. */
export function waitsInCodexQueue(setup: CodexSetup, id: string, words: string[]): Promise<boolean> {
  return askCodex(setup, () => false, async (call) =>
    listOf(await call("thread/queue/list", { threadId: id })).some((item) => {
      const text = JSON.stringify(item?.input ?? "");
      return words.every((word) => text.includes(word));
    }));
}

/** The Codex of this computer, or undefined when it has none. On a Mac, that can be the copy in the ChatGPT app. */
export async function codexHere(): Promise<CodexSetup | undefined> {
  const command = await findPluginCommand("codex");
  return command === null ? undefined : { command, home: resolve(codexHome()), path: process.env.PATH };
}

/** The Codex process that runs this hook, or undefined when `ps` does not show it. Codex starts a hook through shells. */
export function codexProcess(): number | undefined {
  try {
    for (let pid = process.ppid, steps = 0; pid > 1 && steps < 6; steps++) {
      const [, parent, name] = /^\s*(\d+)\s+(.+?)\s*$/.exec(execFileSync("ps", ["-o", "ppid=,comm=", "-p", String(pid)], { encoding: "utf8", timeout: 1000, stdio: ["ignore", "pipe", "ignore"] }))!;
      if (/^codex/i.test(basename(name!))) return pid;
      pid = Number(parent);
    }
  } catch {}
  return undefined;
}
