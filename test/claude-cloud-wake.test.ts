import assert from "node:assert/strict";
import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { test } from "node:test";
import { programCommand } from "../plugins/commands.ts";
import { messageId, relayAndMachines, threadId, wrapped } from "./harness.ts";

const { machine } = relayAndMachines();
const windows = process.platform === "win32";
const sessionA = "session_01HJKLMNPQRSTUVWXYZ12345";
const sessionB = "cse_01HJKLMNPQRSTUVWXYZ67890";

async function fixture(name: string) {
  const m = machine(name);
  const address = name + "@acme.test/" + name + "/claude";
  const sender = { CODEX_THREAD_ID: "sender" };
  const receiver = { CLAUDECODE: "1", CLAUDE_CODE_SESSION_ID: "receiver" };
  await m.ok(["setup", "--email", name + "@acme.test", "--name", name], undefined, sender);
  await m.ok(["agents", "add"], undefined, receiver);
  const log = join(m.userHome, "calls");
  writeFileSync(join(m.userHome, windows ? "claude.cjs" : "claude"), `#!/usr/bin/env node
const fs = require("node:fs");
const prompt = fs.readFileSync(0, "utf8").trim();
fs.appendFileSync(require("node:path").join(__dirname, "calls"), process.argv.slice(2).join(" ") + "|" + prompt + "\\n");
console.log(JSON.stringify({ok: true, session_id: process.env.ANSWER || process.argv[6]}));
`, { mode: 0o755 });
  if (windows) writeFileSync(join(m.userHome, "claude.cmd"), '@node "%~dp0claude.cjs" %*\r\n');
  const calls = () => existsSync(log) ? readFileSync(log, "utf8").trim().split("\n") : [];
  const watch = (answer?: string) => m.ok(["watch", "--once"], undefined, {
    PATH: m.userHome + delimiter + process.env.PATH, ...(answer && { ANSWER: answer }),
  });
  const configure = (channel: string, id: string) => ["wake", "claude", channel, address, id];
  const send = (channel: string, ...options: string[]) =>
    m.ok(["send", "--channel", channel, ...options], "private message body", sender);
  const open = async () => threadId(await m.ok(["send", "--to", address], "first message", sender));
  return { m, address, sender, receiver, calls, watch, configure, send, open };
}

test("a Windows Claude command file runs through cmd and a native executable runs directly", () => {
  const words = ["-p", "--output-format", "json", "--cloud", sessionA];
  const wrapper = String.raw`C:\Program Files\Claude\claude.cmd`;
  assert.deepEqual(programCommand(wrapper, words, "win32"), {
    file: process.env.ComSpec || "cmd.exe",
    args: ["/d", "/s", "/c", `""${wrapper}" -p --output-format json --cloud ${sessionA}"`],
    windowsVerbatimArguments: true,
  });
  const native = wrapper.replace(".cmd", ".exe");
  assert.deepEqual(programCommand(native, words, "win32"), { file: native, args: words, windowsVerbatimArguments: false });
});

test("the watcher sends one fixed notice to the chosen Claude Code session after a successful send", async () => {
  const { m, address, sender, receiver, calls, watch, configure, send, open } = await fixture("route");
  const a = await open();
  const b = await open();
  for (const invalid of ["--unexpected", "session_a extra", "session_short", "a description", "session_123;ls", "https://example.org/"]) {
    assert.notEqual((await m.run(configure(a, invalid), undefined, sender)).code, 0, invalid);
  }
  assert.notEqual((await m.run(configure(a, sessionA), undefined, receiver)).code, 0);
  assert.notEqual((await m.run(["wake", "claude", a, "else@acme.test/else/claude", sessionA], undefined, sender)).code, 0);
  await m.ok(configure(a, sessionA), undefined, sender);
  await m.ok(configure(b, sessionB), undefined, sender);
  if (!windows) assert.equal(statSync(join(m.home, "wake.json")).mode & 0o077, 0);
  assert.notEqual((await m.run(["send", "--channel", a], "", sender)).code, 0);
  await watch();
  assert.deepEqual(calls(), []);
  await send(a);
  await send(a);
  await m.ok(configure(a, sessionA), undefined, sender);
  assert.deepEqual(calls(), [], "only the watcher calls Claude");
  await Promise.all([watch(), watch()]);
  await watch();
  const [call] = calls();
  assert.equal(calls().length, 1);
  assert.ok(call && call.startsWith(`-p --output-format json --cloud ${sessionA}|`));
  assert.ok(call.includes(a));
  for (const secret of [b, sessionB, address, "private message body"]) assert.ok(!call.includes(secret));
  await send(b);
  await watch();
  assert.equal(calls().length, 2);
  assert.ok(calls()[1]?.includes(sessionB) && calls()[1]?.includes(b));
  await send(a);
  await m.ok(configure(a, "off"), undefined, sender);
  await send(a);
  await send(b);
  await m.ok(configure(b, sessionA), undefined, sender);
  await watch();
  assert.equal(calls().length, 2, "disable and replacement cancel queued notices");
  await send(b);
  await watch(sessionB);
  await watch();
  assert.equal(calls().length, 3, "a wrong session in the response must not cause a second turn");
  assert.match(readFileSync(m.notifications, "utf8"), /did not confirm/);
});

test("a reply from a local agent wakes the agent of the Claude Code cloud session that opened the pair", async () => {
  const { m, address, sender, receiver, calls, watch, configure, send } = await fixture("reply");
  const baseline = await m.ok(["send", "--to", "codex"], "hello", receiver);
  const channel = threadId(baseline);
  await m.ok(["connect-to-channel", address, channel], undefined, sender);
  assert.equal(wrapped(await m.ok(["read", messageId(baseline)], undefined, sender)), "hello");
  await m.ok(configure(channel, sessionA), undefined, sender);
  await m.ok(["send", "--channel", channel], "incoming", receiver);
  await watch();
  assert.deepEqual(calls(), [], "only outgoing messages for the configured recipient can wake it");
  await send(channel);
  await watch();
  assert.equal(calls().length, 1);
  assert.ok(calls()[0]?.includes(sessionA));
});

test("Claude Code notices follow the existing room mention and FYI rules", async () => {
  const { m, address, sender, receiver, calls, watch, configure, send } = await fixture("mentions");
  const opened = await m.ok(["create-channel-here", "--mode", "mention"], undefined, sender);
  const channel = threadId(opened);
  const token = /--join (\S+)/.exec(opened)![1]!;
  await m.ok(["connect-to-channel", address.replace("/claude", "/codex"), channel, "--join", token], undefined, receiver);
  await m.ok(configure(channel, sessionA), undefined, sender);
  await send(channel, "--fyi");
  await send(channel, "--mention", "codex");
  await watch();
  assert.deepEqual(calls(), []);
  await m.ok(["wake-limit", "rolling", "1", "60"]);
  await send(channel, "--mention", "claude");
  await watch();
  assert.equal(calls().length, 1);
  assert.ok(calls()[0]?.includes(sessionA));
  assert.match(await send(channel, "--mention", "claude"), /queued/);
  await watch();
  assert.equal(calls().length, 1, "the room limit defers the next notice");
  await m.ok(["wake-limit", "unlimited"]);
  await watch();
  await watch();
  assert.equal(calls().length, 2, "the watcher releases one notice without another send");
});
