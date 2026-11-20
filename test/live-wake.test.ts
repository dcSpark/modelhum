// A real, headless Claude Code session holds a Handoff channel and goes idle. The other end
// writes to it twice. Each message must wake the session within seconds, with no watcher (as
// over SSH, where launchd does not start one) and with one.
//
// It runs Claude Code, which needs a login and spends a few short turns on Haiku, so it runs only
// with HANDOFF_LIVE_CLAUDE=1, on a computer where Claude Code is logged in. CI has no login, so
// there the hook commands are tested without Claude Code, in test/channels.test.ts. Handoff runs
// from this repository, with temp homes and a local relay. Claude Code loads only the Handoff
// hooks, with no MCP servers, and keeps no transcript.

import assert from "node:assert/strict";
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { BIN, BIN_ARGS, relayAndMachines, sleep } from "./harness.ts";

const live = process.env.HANDOFF_LIVE_CLAUDE === "1";
const skip = !live && "it runs Claude Code: set HANDOFF_LIVE_CLAUDE=1";
const { relay, machine } = relayAndMachines();
/** A message must wake the session in this time, counted from the send to its first answer. */
const WAKE_MS = 20_000;

interface Event {
  type: string;
  subtype?: string;
  result?: string;
  message?: { content?: unknown };
  at: number;
}

/** A Claude Code session in stream-json mode, which stays open between turns like an idle session. */
function session(name: string, extra: Record<string, string>) {
  const m = machine(name);
  const bin = join(m.userHome, "bin");
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, "handoff"), `#!/bin/sh\nexec ${[BIN, ...BIN_ARGS].map((p) => `"${p}"`).join(" ")} "$@"\n`, { mode: 0o755 });
  const work = join(m.userHome, "work");
  mkdirSync(work, { recursive: true });
  // With an API key or a token, Claude Code needs nothing from the real home. Without one, as on a
  // developer's Mac, it uses the login there. Handoff's own state stays in the temp home either way.
  const key = process.env.ANTHROPIC_API_KEY || process.env.CLAUDE_CODE_OAUTH_TOKEN;
  const outside = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(CLAUDECODE|CLAUDE_CODE_(?!OAUTH_TOKEN)|CODEX_|HANDOFF_)/.test(k))) as Record<string, string>;
  const start = (hooks: object) => {
    writeFileSync(join(m.userHome, "hooks.json"), JSON.stringify({ hooks }));
    const env = { ...outside, ...m.env({ HANDOFF_NO_DESKTOP: "1", ...extra }), HOME: key ? m.userHome : process.env.HOME!, PATH: `${bin}:${process.env.PATH}` };
    const args = ["-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose", "--model", "haiku"];
    args.push("--setting-sources", "project", "--settings", join(m.userHome, "hooks.json"), "--strict-mcp-config", "--no-session-persistence", "--allowedTools", "Bash");
    const child = spawn("claude", args, { cwd: work, env, stdio: ["pipe", "pipe", "pipe"] }) as ChildProcessWithoutNullStreams;
    const events: Event[] = [];
    let buffer = "";
    let waiting: { test: (e: Event) => boolean; resolve: (e: Event) => void } | null = null;
    child.stdout.on("data", (d: Buffer) => {
      buffer += d.toString();
      for (let i = buffer.indexOf("\n"); i >= 0; i = buffer.indexOf("\n")) {
        const line = buffer.slice(0, i);
        buffer = buffer.slice(i + 1);
        try {
          const e = { ...(JSON.parse(line) as Omit<Event, "at">), at: Date.now() };
          events.push(e);
          if (waiting?.test(e)) {
            const w = waiting;
            waiting = null;
            w.resolve(e);
          }
        } catch {
          // Not a line of JSON.
        }
      }
    });
    let said = "";
    child.stderr.on("data", (d: Buffer) => (said += d.toString()));
    /** The next event that passes test, or null when none came in ms. */
    const next = (test: (e: Event) => boolean, ms: number) =>
      new Promise<Event | null>((resolve) => {
        const timer = setTimeout(() => {
          waiting = null;
          resolve(null);
        }, ms);
        waiting = { test, resolve: (e) => (clearTimeout(timer), resolve(e)) };
      });
    const say = (text: string) => child.stdin.write(JSON.stringify({ type: "user", message: { role: "user", content: text } }) + "\n");
    const text = () => events.map((e) => JSON.stringify(e.message?.content ?? e.result ?? "")).join("\n");
    return { next, say, text, stderr: () => said, stop: () => child.kill() };
  };
  return { m, start };
}

async function converse(name: string, withWatcher: boolean): Promise<void> {
  const { m, start } = session(name, {});
  await m.ok(["setup", "--email", `${name}@acme.test`, "--name", "Live"], undefined, { CLAUDECODE: "1" });
  await m.ok(["agents", "add", "--harness", "codex"]);
  mkdirSync(join(m.userHome, ".claude"), { recursive: true });
  await m.ok(["notices", "on", "--only", "claude"]);
  const hooks = (JSON.parse(readFileSync(join(m.userHome, ".claude", "settings.json"), "utf8")) as { hooks: object }).hooks;
  const watcher = withWatcher ? m.start(["watch"]) : null;
  const claude = start(hooks);
  try {
    claude.say("Run exactly this shell command and nothing else: handoff create-channel-here\nThen reply with only the line it printed that starts with 'handoff connect-to-channel'.");
    assert.ok(await claude.next((e) => e.type === "result", 120_000), `the first turn did not end. Claude Code said: ${claude.stderr()}`);
    const line = /handoff connect-to-channel (\S+) (thr_[0-9A-Z]{26})/.exec(claude.text());
    assert.ok(line, "the session printed the line to connect");
    const codex = { CODEX_THREAD_ID: `${name}-codex` };
    await m.ok(["connect-to-channel", line[1]!, line[2]!], undefined, codex);
    // Connecting writes to the channel, which wakes the session too. That turn ends first.
    assert.ok(await claude.next((e) => e.type === "result", 60_000), "connecting woke the session, and its turn ended");
    for (const round of [1, 2]) {
      await sleep(3000);
      const sent = Date.now();
      await m.ok(["send"], `Round ${round}: this is a test message. Say that you got round ${round}.`, codex);
      const woke = await claude.next((e) => e.type === "assistant", WAKE_MS);
      assert.ok(woke, `round ${round}: the message did not wake the session in ${WAKE_MS / 1000} s`);
      console.log(`${name} round ${round}: woke ${woke.at - sent} ms after the send`);
      assert.ok(await claude.next((e) => e.type === "result", 120_000), `round ${round}: the turn ended`);
    }
  } finally {
    claude.stop();
    await watcher?.stop();
  }
}

test("a real Claude Code session wakes within seconds for each message on its channel, with no watcher", { skip }, async () => {
  assert.ok(relay.url);
  await converse("live-alone", false);
});

test("a real Claude Code session wakes within seconds for each message on its channel, with a watcher", { skip }, async () => {
  await converse("live-watched", true);
});
