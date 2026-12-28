import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { test, type TestContext } from "node:test";
import { codexThreads } from "../client/src/codex-threads.ts";
import { joinWith, messageId, relayAndMachines, sleep, threadId, until } from "./harness.ts";

const skip = process.platform === "win32" || !!process.env.MODELHUM_TEST_RELAY;
const { machine, relay } = relayAndMachines();
const botEnv = { MODELHUM_HARNESS: "grok-bot", MODELHUM_LAUNCH: "grok-bot:grok-bot" };

/** A stand-in for Codex: it logs each queued notice, and its server gives the names in `names.json`. */
const CODEX = `#!/usr/bin/env node
const { appendFileSync, readFileSync } = require("node:fs");
const { join } = require("node:path");
const [mode, ...args] = process.argv.slice(2);
if (mode === "queue") appendFileSync(join(process.env.HOME, "queued"), JSON.stringify(args) + "\\n");
else require("node:readline").createInterface({ input: process.stdin }).on("line", (line) => {
  const { id, method, params } = JSON.parse(line);
  const names = JSON.parse(readFileSync(join(process.env.CODEX_HOME, "names.json"), "utf8"));
  if (method === "initialize") console.log(JSON.stringify({ id, result: {} }));
  if (method === "thread/list") {
    const all = (params.includedThreadIds ?? Object.keys(names).filter((id) => id !== "breaks")).map((id) => ({ id, name: names[id] ?? null, cwd: process.env.HOME ?? process.cwd() }));
    const at = Number(params.cursor ?? 0);
    if (at > 0 && names.breaks) return console.log(JSON.stringify({ id, error: { code: -32000, message: "no" } }));
    console.log(JSON.stringify({ id, result: { data: all.slice(at, at + 2), nextCursor: at + 2 < all.length ? String(at + 2) : null } }));
  }
  if (method === "thread/queue/list") {
    const queue = join(process.env.HOME, "waiting");
    console.log(JSON.stringify({ id, result: { data: require("node:fs").existsSync(queue) ? [{ input: [{ type: "text", text: readFileSync(queue, "utf8") }] }] : [] } }));
  }
});
`;

function codexOn(t: TestContext, box: ReturnType<typeof machine>) {
  const bin = join(box.userHome, "codex-bin");
  const profile = join(box.userHome, ".codex");
  for (const folder of [bin, profile]) mkdirSync(folder, { recursive: true });
  writeFileSync(join(bin, "codex"), CODEX, { mode: 0o755 });
  const names: Record<string, string> = {};
  const env = { PATH: [bin, dirname(process.execPath), "/usr/bin", "/bin"].join(delimiter), MODELHUM_HEARD_GRACE_MS: "100", MODELHUM_WAITER_POLL_MS: "50", MODELHUM_WAITER_RELAY_MS: "100" };
  const queued = () => (existsSync(join(box.userHome, "queued")) ? readFileSync(join(box.userHome, "queued"), "utf8").trim().split("\n").map((line) => JSON.parse(line) as string[]) : []);
  /** A session that only Codex knows: no hook of Modelhum ran in it. */
  const idle = (name: string) => {
    const id = randomUUID();
    names[id] = name;
    writeFileSync(join(profile, "names.json"), JSON.stringify(names));
    return { id, env: { CODEX_THREAD_ID: id } };
  };
  /** A Codex session whose turn ended, so that its Stop hook runs. */
  const open = (name: string | undefined, folder: string, id: string = randomUUID()) => {
    if (name) names[id] = name;
    writeFileSync(join(profile, "names.json"), JSON.stringify(names));
    const input = (event: string) => JSON.stringify({ session_id: id, hook_event_name: event, cwd: folder, turn_id: "turn-1" });
    const hook = box.start(["notice", "waiter", "--harness", "codex"], input("Stop"), env);
    t.after(() => hook.stop());
    return { id, env: { CODEX_THREAD_ID: id }, close: () => hook.stop(), prompt: () => box.ok(["notice", "hook", "--harness", "codex"], input("UserPromptSubmit"), env) };
  };
  /** From now on, Codex gives only the first page of its list. */
  const breakList = () => {
    names.breaks = "yes";
    writeFileSync(join(profile, "names.json"), JSON.stringify(names));
  };
  return { open, idle, env, queued, breakList };
}

test("Claude Code finds an open Codex session of this computer by its name, connects to it, and a question starts its turn", { skip, timeout: 60_000 }, async (t) => {
  const box = machine("pair");
  const claude = { CLAUDECODE: "1", CLAUDE_CODE_SESSION_ID: randomUUID() };
  await box.ok(["setup", "--email", "pair@acme.test"], undefined, claude);
  await box.ok(["agents", "add"], undefined, { CODEX_THREAD_ID: randomUUID() });
  const codex = codexOn(t, box);
  const list = async () => JSON.parse(await box.ok(["sessions", "--json"], undefined, claude));
  assert.deepEqual(await list(), []);
  assert.match(await box.ok(["sessions"], undefined, claude), /^No open Claude Code or Codex session is available\.\n[\s\S]*An open Codex session shows here after its next turn ends\.\nTo find one before that, add --session with its name\.\n$/);
  const session = codex.open("Find the evidence", box.userHome);
  await until(async () => (await list()).length === 1, "the Codex session");
  const shown = { id: session.id, harness: "codex", program: "Codex", name: "Find the evidence", folder: box.userHome, status: "idle", persistent: true, wake: true };
  assert.deepEqual(await list(), [shown]);
  assert.match(await box.ok(["sessions"], undefined, claude), new RegExp(`^These AI sessions are open on this computer\\.\\n- ${session.id} {2}"Find the evidence" {2}Codex {2}Wake available\\.\\n$`));

  assert.equal((await box.run(["connect-session", session.id], undefined, { CODEX_THREAD_ID: randomUUID() })).code, 3, "a Codex session connects to Claude Code only");
  assert.equal((await box.run(["connect-session", randomUUID()], undefined, claude)).code, 3);
  const connected = await box.ok(["connect-session", session.id], undefined, claude);
  assert.match(connected, new RegExp(`^Connected to Codex session ${session.id} on channel thr_\\w+\\.\\nTrust is full\\.\\n`));
  const channel = threadId(connected);
  assert.equal(threadId(await box.ok(["connect-session", session.id], undefined, claude)), channel, "the same channel again");
  await sleep(300);
  assert.deepEqual(codex.queued(), [], "a connection alone starts no turn");

  const question = messageId(await box.ok(["ask", "--channel", channel], "What did you find?", claude));
  await box.ok(["watch", "--once"]);
  await until(() => codex.queued().length === 1, "the notice for Codex");
  const [thread, id, , notice] = codex.queued()[0]!;
  assert.deepEqual([thread, id], ["--thread", session.id]);
  assert.ok(notice!.includes(channel) && !notice!.includes("What did you find"));
  await session.prompt();
  assert.deepEqual(await list(), [{ ...shown, status: "busy" }], "a session that works stays in the list");
  assert.match(await box.ok(["read", question, "--save-trusted"], undefined, session.env), /trust: full/);
  const answer = messageId(await box.ok(["reply", question], "Two files", session.env));
  assert.match(await box.ok(["read", answer, "--save-trusted"], undefined, claude), /Two files/);

  await session.close();
  assert.deepEqual(await list(), [], "a closed session is not in the list");
  assert.equal((await box.run(["connect-session", session.id], undefined, claude)).code, 3);
});

for (const alone of [false, true]) {
  test(`another device finds an open Codex session by its name and connects to it, ${alone ? "on a computer with Codex only" : "among Claude Code sessions"}`, { skip, timeout: 90_000 }, async (t) => {
    const mini = machine(alone ? "solo" : "both");
    const bot = machine(alone ? "asks-solo" : "asks-both");
    const device = alone ? "solo" : "both";
    await mini.ok(["setup", "--email", `${device}@acme.test`, "--agent", alone ? "codex" : "claude", "--device", device]);
    if (!alone) await mini.ok(["agents", "add", "codex"]);
    await joinWith(mini, bot, { device: "bot", setup: ["--agent", "grok"], extra: botEnv });
    const codex = codexOn(t, mini);
    const folder = join(mini.userHome, "example");
    mkdirSync(folder);
    const wanted = codex.open("Find Transbank validation evidence", folder);
    const other = codex.open("Release notes", mini.userHome);
    const watcher = mini.start(["watch"], undefined, { PATH: "/usr/bin:/bin" });
    t.after(() => watcher.stop());
    await until(() => relay.sockets()! >= (alone ? 1 : 2), "the watcher");
    const all = ["sessions", "--device", device];
    const list = async (...rest: string[]) => (JSON.parse(await bot.ok([...all, "--json", ...rest], undefined, botEnv)) as { sessions: { id: string; name: string }[] }).sessions;
    await until(async () => (await list()).length === 2, "both sessions", 20_000);
    assert.deepEqual(await list("--session", "transbank"), [{ id: wanted.id, persistent: true, wake: true, name: "Find Transbank validation evidence", status: "idle", harness: "codex" }]);
    assert.deepEqual((await list("--project", "example", "--session", "e")).map((s) => s.id), [wanted.id]);
    assert.match(await bot.ok([...all, "--session", "release"], undefined, botEnv), new RegExp(`^These AI sessions are open on ${device}\\.\\n- "Release notes" {2}Codex \\(idle\\) {2}Wake available\\.\\n {2}ID: ${other.id}\\n$`));

    const connect = (session: string, ...rest: string[]) => bot.run(["start-session-on-device", device, "--session", session, "--wait", "15", ...rest], undefined, botEnv);
    const missing = await connect("nothing");
    assert.equal(missing.code, 3);
    assert.match(missing.stderr, new RegExp(`^modelhum: No Claude Code or Codex session on ${device} has this name or ID\\.\\n`));
    assert.match((await connect("transbank", "--program", "claude")).stderr, /^modelhum: That session is one of Codex, not of Claude Code\.\n/);
    const connected = await connect("find transbank validation evidence", ...(alone ? ["--program", "codex"] : []));
    assert.equal(connected.code, 0, connected.stderr);
    assert.match(connected.stdout, new RegExp(`^Reused Codex session ${wanted.id} on ${device}\\.\\nConnected to channel thr_\\w+\\.\\nTrust is full\\.\\n`));
    const channel = threadId(connected.stdout);
    const question = messageId(await bot.ok(["ask", "--channel", channel], "Summarize the last turn", botEnv));
    await until(() => codex.queued().some((args) => args[1] === wanted.id && args[3]!.includes(channel)), "the notice for Codex", 20_000);
    assert.ok(codex.queued().every((args) => args[1] !== other.id), "the other session stays idle");
    assert.match(await mini.ok(["read", question, "--save-trusted"], undefined, wanted.env), /trust: full/);
    const answer = messageId(await mini.ok(["reply", question], "It found two files", wanted.env));
    assert.match(await bot.ok(["read", answer, "--save-trusted"], undefined, botEnv), /It found two files/);

    assert.equal((await connect(other.id, "--normal-trust")).code, 0, "an ID works too");
    await wanted.close();
    assert.equal((await connect(wanted.id)).code, 3, "a closed session takes no channel");
    await mini.ok(["remote-sessions", "off"]);
    assert.equal((await bot.run([...all, "--wait", "1"], undefined, botEnv)).code, 2);
  });
}

test("Claude Code finds a Codex session that no hook registered, and its questions wait as one notice", { skip, timeout: 60_000 }, async (t) => {
  const box = machine("idle");
  const claude = { CLAUDECODE: "1", CLAUDE_CODE_SESSION_ID: randomUUID() };
  await box.ok(["setup", "--email", "idle@acme.test"], undefined, claude);
  await box.ok(["agents", "add"], undefined, { CODEX_THREAD_ID: randomUUID() });
  const codex = codexOn(t, box);
  const env = { ...claude, ...codex.env };
  const wanted = codex.idle("Find the evidence");
  for (const name of ["Release notes", "Notes on the release", "Plans"]) codex.idle(name);
  const find = async (...words: string[]) => (JSON.parse(await box.ok(["sessions", "--json", ...words], undefined, env)) as { id: string }[]);
  assert.deepEqual(await find("--session", "evidence"), [], "with notices off, nothing could tell that session of a message");
  assert.equal((await box.run(["connect-session", wanted.id], undefined, env)).code, 3);
  await box.ok(["notices", "on", "--only", "codex"], undefined, codex.env);

  assert.deepEqual(await find(), [], "a list with no name holds open sessions only");
  const shown = { id: wanted.id, harness: "codex", program: "Codex", name: "Find the evidence", folder: box.userHome, persistent: false, wake: false, maybeClosed: true };
  assert.deepEqual(await find("--session", "EVIDENCE"), [shown]);
  assert.deepEqual(await find("--session", wanted.id), [shown]);
  assert.equal((await find("--session", "release")).length, 2, "from both pages of the list");
  assert.deepEqual(await find("--session", "nothing"), []);
  assert.match(await box.ok(["sessions", "--session", "evidence"], undefined, env), new RegExp(`^These AI sessions on this computer match\\.\\n- ${wanted.id} {2}"Find the evidence" {2}Codex {2}Can be closed\\.\\nModelhum cannot see if this Codex session is open\\.\\n`));

  const connected = await box.ok(["connect-session", wanted.id], undefined, env);
  assert.match(connected, /\nTrust is full\.\nModelhum cannot see if this Codex session is open\.\nIf it is closed, it gets the messages when the person opens it in Codex\.\n/);
  const channel = threadId(connected);
  assert.equal(threadId(await box.ok(["connect-session", wanted.id], undefined, env)), channel, "the same channel again");
  const look = () => box.ok(["watch", "--once"], undefined, codex.env);
  await look();
  assert.deepEqual(codex.queued(), [], "a connection alone queues nothing");

  const question = messageId(await box.ok(["ask", "--channel", channel], "What did you find?", env));
  await look();
  await look();
  assert.equal(codex.queued().length, 1);
  const [thread, id, , notice] = codex.queued()[0]!;
  assert.deepEqual([thread, id], ["--thread", wanted.id]);
  assert.ok(notice!.includes(channel) && !notice!.includes("What did you find"));
  writeFileSync(join(box.userHome, "waiting"), notice!);
  await box.ok(["ask", "--channel", channel], "And where?", env);
  await look();
  assert.equal(codex.queued().length, 1, "the notice that waits is enough");
  rmSync(join(box.userHome, "waiting"));
  await box.ok(["ask", "--channel", channel], "And when?", env);
  await look();
  assert.equal(codex.queued().length, 2, "after Codex took the notice, the next message gets one");
  assert.match(await box.ok(["read", question, "--save-trusted"], undefined, wanted.env), /trust: full/);

  codex.breakList();
  const some = await box.run(["sessions", "--json", "--session", "evidence"], undefined, env);
  assert.deepEqual(JSON.parse(some.stdout), [shown]);
  assert.match(some.stderr, /^Codex did not give its full list of sessions, so a match can be missing\.\n/);
});

test("the search for Codex sessions runs the command that npm installs, also on Windows", { skip: !!process.env.MODELHUM_TEST_RELAY }, async () => {
  const folder = mkdtempSync(join(tmpdir(), "codex command "));
  try {
    writeFileSync(join(folder, "names.json"), JSON.stringify({ one: "One", two: "Two", three: "Three" }));
    writeFileSync(join(folder, "codex.cjs"), CODEX);
    const windows = process.platform === "win32";
    const command = join(folder, windows ? "codex.cmd" : "codex");
    writeFileSync(command, windows ? `@"${process.execPath}" "%~dp0codex.cjs" %*\r\n` : CODEX, { mode: 0o755 });
    const { threads, incomplete } = await codexThreads({ command, home: folder, path: [dirname(process.execPath), process.env.PATH].join(delimiter) });
    assert.deepEqual([threads.map((thread) => thread.name), incomplete], [["One", "Two", "Three"], false]);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

test("another device finds a Codex session that no hook registered, after the open ones, and its hook takes over", { skip, timeout: 90_000 }, async (t) => {
  const mini = machine("shut");
  const bot = machine("asks-shut");
  await mini.ok(["setup", "--email", "shut@acme.test", "--agent", "claude", "--device", "shut"]);
  await mini.ok(["agents", "add", "codex"]);
  await joinWith(mini, bot, { device: "bot", setup: ["--agent", "grok"], extra: botEnv });
  const codex = codexOn(t, mini);
  await mini.ok(["notices", "on", "--only", "codex"], undefined, codex.env);
  const wanted = codex.idle("Evidence");
  const older = codex.idle("Release plans");
  const open = codex.open("Evidence of the release", mini.userHome);
  const watcher = mini.start(["watch"], undefined, codex.env);
  t.after(() => watcher.stop());
  await until(() => relay.sockets()! >= 2, "the watcher");
  type Found = { id: string; maybeClosed?: true };
  const list = async (...rest: string[]) => (JSON.parse(await bot.ok(["sessions", "--device", "shut", "--json", ...rest], undefined, botEnv)) as { sessions: Found[] }).sessions;
  await until(async () => (await list()).length === 1, "the open session", 20_000);
  assert.deepEqual((await list("--session", "evidence")).map((s) => [s.id, s.maybeClosed]), [[wanted.id, true]], "the exact name");
  assert.deepEqual((await list("--session", "release")).map((s) => s.id), [open.id], "an open session first");
  assert.deepEqual((await list("--session", older.id)).map((s) => s.id), [older.id]);

  const connect = (session: string) => bot.run(["start-session-on-device", "shut", "--session", session, "--wait", "15"], undefined, botEnv);
  assert.match((await connect("nothing")).stderr, /has this name or ID\.\nCheck the name in Claude Code or Codex on that computer\.\n/);
  const connected = await connect("evidence");
  assert.equal(connected.code, 0, connected.stderr);
  assert.match(connected.stdout, new RegExp(`^Reused Codex session ${wanted.id} on shut\\.\\n[\\s\\S]*\\nIf it is closed, it gets the messages when the person opens it in Codex\\.\\n`));
  const channel = threadId(connected.stdout);
  const notices = () => codex.queued().filter((args) => args[1] === wanted.id).length;
  const question = messageId(await bot.ok(["ask", "--channel", channel], "Summarize the last turn", botEnv));
  await until(() => notices() === 1, "the notice from the watcher", 20_000);
  for (const text of ["And the one before?", "And the first?"]) await bot.ok(["ask", "--channel", channel], text, botEnv);
  await until(() => notices() > 1, "the notice for both questions", 20_000);
  await sleep(1500);
  assert.equal(notices(), 2, "two questions within the wake interval start one turn");
  assert.match(await mini.ok(["read", question, "--save-trusted"], undefined, wanted.env), /trust: full/);
  codex.open("Evidence", mini.userHome, wanted.id);
  await until(async () => (await list("--session", "evidence")).some((s) => s.id === wanted.id && !s.maybeClosed), "the hook of the session", 20_000);
  await bot.ok(["ask", "--channel", channel], "And now?", botEnv);
  await until(() => notices() === 3, "the notice from the hook", 20_000);
  await sleep(6000);
  assert.equal(notices(), 3, "one notice for each message");
  assert.ok(codex.queued().every((args) => args[1] !== older.id));

  codex.breakList();
  const unsure = await connect("release plans");
  assert.equal(unsure.code, 3, "another session with this name can be on the page that is missing");
  assert.match(unsure.stderr, new RegExp(`^modelhum: Codex did not give its full list of sessions, so another session can match this name\\.\\nChoose a session with --session and its ID\\.\\n- "Release plans"[^\\n]*\\n {2}ID: ${older.id}\\n`));
  assert.match((await connect("nothing")).stderr, /has this name or ID\.\nCodex did not give its full list of sessions, so a match can be missing\.\n/);
  assert.equal((await connect(older.id)).code, 0, "an ID is enough");
});
