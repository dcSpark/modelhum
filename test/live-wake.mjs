// A manual check, not run by `node --test`: a real, headless Claude Code session holds a Handoff
// channel and goes idle, and the other end writes to it twice. It prints how long the Handoff
// hooks take to wake the session each time.
//
// Handoff runs from this repository, with a temp HANDOFF_HOME, temp homes for setup, and a local
// relay. Claude Code loads only the Handoff hooks, with no MCP servers, and keeps no transcript.
// It uses your Claude Code login and runs a few short turns on Haiku. Nothing opens a window.
//
// Run, from the repository root:
//   node test/live-wake.mjs .            the waiter asks the relay, as when no watcher runs
//   node test/live-wake.mjs . watcher    with the watcher running
//   node test/live-wake.mjs . nohooks    no Handoff hooks, to check the setup itself
import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const repo = process.argv[2];
const withWatcher = process.argv.includes("watcher");
const noHooks = process.argv.includes("nohooks");
const firstTurnMs = Number(process.env.FIRST_TURN_MS ?? 180_000);
const root = mkdtempSync(join(tmpdir(), "handoff-live-"));
const port = 8796;
const t0 = Date.now();
const log = (what) => console.log(`${((Date.now() - t0) / 1000).toFixed(1).padStart(6)}s  ${what}`);

const relay = spawn(process.execPath, [join(repo, "relay/src/main.ts")], { env: { ...process.env, PORT: String(port), HANDOFF_DB: join(root, "relay.db") }, stdio: "ignore" });
const bin = join(root, "bin");
mkdirSync(bin);
writeFileSync(join(bin, "handoff"), `#!/bin/sh\nexec "${process.execPath}" "${join(repo, "client/src/handoff.ts")}" "$@"\n`, { mode: 0o755 });
const tempHome = join(root, "home");
mkdirSync(join(tempHome, ".claude"), { recursive: true });
const handoffEnv = {
  PATH: `${bin}:${process.env.PATH}`,
  HANDOFF_HOME: join(root, "hh"),
  HANDOFF_RELAY: `http://127.0.0.1:${port}`,
  HANDOFF_DEVICE: "live",
  HANDOFF_SERVICE_DRY_RUN: "1",
  HANDOFF_NO_DESKTOP: "1",
  HANDOFF_OPEN_FILE: join(root, "asked.log"),
  HANDOFF_NOTIFY_LOG: join(root, "notified.log"),
  NODE_NO_WARNINGS: "1",
};
// Setup runs with the temp home, so no skill or setting lands in the real one.
const client = (args, extra = {}, stdin) => {
  const r = spawnSync(join(bin, "handoff"), args, { env: { HOME: tempHome, ...handoffEnv, ...extra }, input: stdin, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`handoff ${args.join(" ")}: ${r.stderr}${r.stdout}`);
  return r.stdout;
};
const done = [];
process.on("exit", () => {
  for (const p of done) p.kill();
  relay.kill();
  rmSync(root, { recursive: true, force: true });
});
await new Promise((r) => setTimeout(r, 1000));

client(["setup", "--email", "live@acme.test", "--name", "Live"], { CLAUDECODE: "1" });
client(["agents", "add", "--harness", "codex"]);
client(["notices", "on", "--only", "claude"]);
const hooks = JSON.parse(readFileSync(join(tempHome, ".claude", "settings.json"), "utf8")).hooks;
writeFileSync(join(root, "hooks.json"), JSON.stringify(noHooks ? {} : { hooks }));
log(`hooks: ${Object.keys(hooks).join(", ")}`);
if (withWatcher) {
  const watcher = spawn(join(bin, "handoff"), ["watch"], { env: { HOME: tempHome, ...handoffEnv }, stdio: "ignore" });
  done.push(watcher);
  log("watcher started");
}

const work = join(root, "work");
mkdirSync(work);
const claude = spawn(
  "claude",
  ["-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose", "--model", "haiku", "--setting-sources", "project", "--settings", join(root, "hooks.json"), "--strict-mcp-config", "--no-session-persistence", "--allowedTools", "Bash"],
  // This session's own Claude Code and Codex variables stay out, so the new session has its own.
  { cwd: work, env: { ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(CLAUDECODE|CLAUDE_CODE_|CODEX_)/.test(k))), ...handoffEnv }, stdio: ["pipe", "pipe", "pipe"] },
);
done.push(claude);
let buffer = "";
const events = [];
let waiting = null;
claude.stdout.on("data", (d) => {
  buffer += d;
  let i;
  while ((i = buffer.indexOf("\n")) >= 0) {
    const line = buffer.slice(0, i);
    buffer = buffer.slice(i + 1);
    let e;
    try { e = JSON.parse(line); } catch { continue; }
    e.at = Date.now();
    events.push(e);
    log(`event ${e.type}${e.subtype ? "/" + e.subtype : ""}${e.hook_event_name ? " " + e.hook_event_name : ""}`);
    if (waiting && waiting.test(e)) { const w = waiting; waiting = null; w.resolve(e); }
  }
});
claude.stderr.on("data", (d) => process.stderr.write(`[claude stderr] ${d}`));
const next = (test, ms, what) => new Promise((resolve) => {
  const timer = setTimeout(() => { waiting = null; log(`TIMEOUT waiting for ${what}`); resolve(null); }, ms);
  waiting = { test, resolve: (e) => { clearTimeout(timer); resolve(e); } };
});
const say = (text) => claude.stdin.write(JSON.stringify({ type: "user", message: { role: "user", content: text } }) + "\n");
const text = (e) => JSON.stringify(e.message?.content ?? e.result ?? "");

say("Run exactly this shell command and nothing else: handoff create-channel-here\nThen reply with only the line it printed that starts with 'handoff connect-to-channel'.");
const first = await next((e) => e.type === "result", firstTurnMs, "the first turn");
const line = /handoff connect-to-channel (\S+) (thr_[0-9A-Z]{26})/.exec(events.map(text).join("\n"));
if (!first || !line) { log("no channel line"); process.exit(1); }
log(`claude holds channel ${line[2]}`);

client(["connect-to-channel", line[1], line[2]], { CODEX_THREAD_ID: "codex-live" });
log("codex connected");
// The connect message itself may wake claude. Let that turn end.
const connectWake = await next((e) => e.type === "result", 60_000, "a turn after connect");
log(connectWake ? "a turn ran after connect (woken)" : "no turn after connect");

for (const round of [1, 2]) {
  await new Promise((r) => setTimeout(r, 3000));
  const sent = Date.now();
  client(["send"], { CODEX_THREAD_ID: "codex-live" }, `Round ${round}: this is a test message. Say that you got round ${round}.`);
  log(`codex sent round ${round}`);
  const woke = await next((e) => e.type === "assistant" || (e.type === "system" && e.subtype !== "init"), 120_000, `the wake for round ${round}`);
  if (!woke) continue;
  log(`round ${round}: claude woke after ${((woke.at - sent) / 1000).toFixed(1)} s (${woke.type}${woke.subtype ? "/" + woke.subtype : ""})`);
  const ended = await next((e) => e.type === "result", 120_000, `the end of round ${round}`);
  if (ended) log(`round ${round}: turn ended; claude said: ${String(ended.result ?? "").replace(/\s+/g, " ").slice(0, 160)}`);
}
claude.stdin.end();
process.exit(0);
