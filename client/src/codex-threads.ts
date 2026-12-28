import { execFileSync, spawn } from "node:child_process";
import { homedir } from "node:os";
import { basename } from "node:path";
import { createInterface } from "node:readline";
import { cleanName } from "./sessions.ts";

const NAMES_MS = 4000;
/** The most thread ids that one `thread/list` takes. */
const MOST_IDS = 100;

/** How an open Codex session runs Codex. Its `PATH` can have the Node.js that Codex needs, where the watcher's has not. */
export interface CodexSetup { command: string; home: string; path?: string }

/**
 * The names that Codex has for these threads. It asks a Codex server of its own, which loads no
 * thread: https://learn.chatgpt.com/docs/app-server
 */
export function codexNames({ command, home, path }: CodexSetup, ids: string[]): Promise<Map<string, string>> {
  const names = new Map<string, string>();
  return new Promise((resolve) => {
    const server = spawn(command, ["app-server"], { cwd: homedir(), env: { ...process.env, CODEX_HOME: home, PATH: path }, stdio: ["pipe", "pipe", "ignore"], windowsHide: true });
    const done = () => {
      clearTimeout(timer);
      server.kill();
      resolve(names);
    };
    const timer = setTimeout(done, NAMES_MS);
    server.on("error", done);
    server.on("exit", done);
    server.stdin.on("error", done);
    const send = (message: object) => server.stdin.write(`${JSON.stringify(message)}\n`);
    createInterface({ input: server.stdout }).on("line", (line) => {
      let reply;
      try { reply = JSON.parse(line); } catch { return; }
      if (reply?.id === 1) {
        send({ method: "initialized" });
        send({ id: 2, method: "thread/list", params: { includedThreadIds: ids.slice(0, MOST_IDS), limit: MOST_IDS, modelProviders: [], sourceKinds: ["cli", "vscode", "exec", "appServer", "unknown"], useStateDbOnly: true } });
      } else if (reply?.id === 2) {
        for (const thread of Array.isArray(reply.result?.data) ? reply.result.data : []) {
          const name = cleanName(thread?.name);
          if (name !== null && ids.includes(thread.id)) names.set(thread.id, name);
        }
        done();
      }
    });
    send({ id: 1, method: "initialize", params: { clientInfo: { name: "modelhum", title: "Modelhum", version: "1" } } });
  });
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
