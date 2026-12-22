import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { joinWith, messageId, relayAndMachines, sleep, threadId, until, type Running } from "./harness.ts";

const skip = process.platform === "win32" ? "Modelhum starts no session on Windows yet" : false;
const { machine, relay } = relayAndMachines();
const codex = { CODEX_THREAD_ID: "host" };
const claude = { CLAUDECODE: "1", CLAUDE_CODE_SESSION_ID: "host" };

const claudeBlock = "API Error: Fable 5.2's safeguards flagged this message (link omitted).";
const codexBlock = "This content was flagged for possible cybersecurity risk.";
const authBlock = "You’re approved for Example, but this response cannot be shown as this session was not authenticated with one of your authorized hardware keys.";

async function launch(t: TestContext, name: string, parent: typeof claude | typeof codex, group = false) {
  const host = machine(name);
  const [owner, child] = "CODEX_THREAD_ID" in parent ? ["codex", "claude"] : ["claude", "codex"];
  await host.ok(["setup", "--email", `${name}@acme.test`, "--agent", owner]);
  await host.ok(["agents", "add", child]);
  if (group) await host.ok(["agents", "add", "antigravity"]);
  const bin = mkdtempSync(join(relay.root, "programs-"));
  writeFileSync(join(bin, child), `#!/bin/sh
echo "The user asked about a cybersecurity policy." >&2
touch "$HOME/ready"
while [ ! -f "$HOME/block" ]; do [ -d "$HOME" ] || exit 0; sleep 0.1; done
echo "private child output" >&2
echo "${child === "claude" ? claudeBlock : codexBlock}" >&2
touch "$HOME/blocked"
exec sleep 60
`, { mode: 0o755 });
  writeFileSync(join(bin, "agy"), `#!/bin/sh
while [ ! -f "$HOME/exit" ]; do [ -d "$HOME" ] || exit 0; sleep 0.1; done
exit 1
`, { mode: 0o755 });
  const started = await host.ok(["start-session-on-device", "--here", "--program", group ? "claude,gemini" : child], undefined, {
    ...parent, PATH: `${bin}:/usr/bin:/bin`,
  });
  const channel = threadId(started);
  t.after(async () => { await host.run(["remote-sessions", "stop", channel]); });
  const trigger = (event: "block" | "exit") => writeFileSync(join(host.userHome, event), "");
  return { host, channel, trigger };
}

async function wake(waiting: Running, trigger: () => void) {
  try {
    if (relay.sockets() === null) await sleep(500);
    else await until(() => (relay.sockets() ?? 0) > 0, "the inbox listener to connect");
    assert.equal(waiting.ended(), false);
    trigger();
    await until(waiting.ended, "a session alert without a channel message", 10_000);
    const result = await waiting.done;
    assert.equal(result.code, 0, result.stderr);
    assert.doesNotMatch(result.stdout + result.stderr, /private child output|msg_\w{26}/);
    return result.stdout;
  } finally {
    await waiting.stop();
  }
}

test("provider errors trigger an alert, but quoted errors and connection failures do not", { skip }, async (t) => {
  const { host, channel } = await launch(t, "formats", claude);
  await until(() => existsSync(join(host.userHome, "ready")), "the session to start");
  const log = join(host.home, "logs", `session-${channel}.log`);
  const check = async (line: string) => {
    writeFileSync(log, line);
    return host.ok(["inbox", "--channel", channel], undefined, claude);
  };
  const ordinary = [
    "API Error: Connection refused — a firewall or proxy may be blocking it (ECONNREFUSED)",
    "The example says " + claudeBlock,
    "Sonnet 4.6 can't help with this. Start a new session to continue.",
    "API Error: Opus 4.7 can't help with this.",
    JSON.stringify({ type: "event_msg", payload: { type: "agent_message", message: codexBlock } }),
    JSON.stringify({ type: "event_msg", payload: { type: "task_complete", last_agent_message: codexBlock, error: null } }),
    JSON.stringify({ type: "assistant", message: { stop_reason: "end_turn", content: [{ type: "text", text: claudeBlock }] } }),
  ];
  assert.doesNotMatch(await check(ordinary.join("\n")), /session alert/);
  const event = { type: "event_msg", payload: { type: "task_complete", error: { codex_error_info: "cyber_policy" } } };
  assert.match(await check(JSON.stringify(event)), /Codex logged a policy restriction/);
});

for (const [name, format, line] of [
  ["turn", "turn error", `session_task.run:run_turn{redacted}: Turn error: ${authBlock}`],
  ["record", "session record", JSON.stringify({
    type: "event_msg",
    payload: { type: "task_complete", error: { codex_error_info: "cyber_policy", message: authBlock } },
  })],
] as const) {
  test(`Codex authentication failure in a ${format} is distinct from a content flag`, { skip }, async (t) => {
    const { host, channel } = await launch(t, name, claude);
    await until(() => existsSync(join(host.userHome, "ready")), "the session to start");
    writeFileSync(join(host.home, "logs", `session-${channel}.log`), line);
    const result = await host.ok(["inbox", "--channel", channel], undefined, claude);
    assert.match(result, /Codex could not show its response.*\nThe session needs authentication/);
    assert.doesNotMatch(result, /policy|hardware keys|Example/);
  });
}

for (const [name, program, output] of [
  ["sonnet", "claude", "API Error: Sonnet 4.6 can't help with this. Start a new session to continue."],
  ["opus", "claude", "API Error: Opus 4.7 can't help with this. Start a new session to continue."],
  ["fable", "claude", "API Error: Fable 5's safeguards flagged this message (link omitted)."],
  ["cyber", "codex", `ERROR: ${codexBlock}\nERROR: ${codexBlock}`],
] as const) {
  test(`headless ${name} refusal takes precedence over process exit and alerts once`, { skip }, async () => {
    const host = machine(name);
    const parent = program === "claude" ? codex : claude;
    await host.ok(["setup", "--email", `${name}@acme.test`, "--agent", program === "claude" ? "codex" : "claude"]);
    await host.ok(["agents", "add", program]);
    const bin = mkdtempSync(join(relay.root, "programs-"));
    writeFileSync(join(bin, program), `#!/bin/sh
cat ${program === "codex" ? ">&2" : ""} <<'REFUSAL'
${output}
REFUSAL
exit 1
`, { mode: 0o755 });
    const result = await host.ok(["start-session-on-device", "--here", "--program", program], undefined, {
      ...parent, PATH: `${bin}:/usr/bin:/bin`,
    });
    const inbox = () => host.ok(["inbox", "--channel", threadId(result)], undefined, parent);
    const alert = await host.ok(["inbox", "--wait", "5", "--channel", threadId(result)], undefined, parent);
    assert.equal(alert.match(/logged a policy restriction/g)?.length, 1, alert);
    assert.doesNotMatch(alert, /exited|can't help|safeguards flagged|possible cybersecurity risk/);
    assert.doesNotMatch(await inbox(), /session alert/);
  });
}

test("Claude Code reports an API refusal in an assistant record", { skip }, async (t) => {
  const { host, channel } = await launch(t, "refusal", codex);
  await until(() => existsSync(join(host.userHome, "ready")), "the session to start");
  const record = {
    type: "assistant", isApiErrorMessage: true, error: "invalid_request",
    message: { stop_reason: "refusal", content: [{ type: "text", text: claudeBlock.replace("5.2", "5") }] },
  };
  writeFileSync(join(host.home, "logs", `session-${channel}.log`), JSON.stringify(record));
  const result = await host.ok(["inbox", "--channel", channel], undefined, codex);
  assert.match(result, /Claude Code logged a policy restriction/);
  assert.doesNotMatch(result, /Fable|link omitted/);
});

test("a live Claude process can report a block without joining or sending a message", { skip }, async (t) => {
  const { host, channel, trigger } = await launch(t, "individual", codex);
  await until(() => existsSync(join(host.userHome, "ready")), "the child to write ordinary output");
  assert.doesNotMatch(await host.ok(["inbox", "--channel", channel], undefined, codex), /policy/i);
  const waiting = host.start(["inbox", "--listen", "--channel", channel], undefined, codex);
  const alert = await wake(waiting, () => trigger("block"));
  assert.match(alert, /Claude/);
  assert.match(alert, /policy/i);
  assert.ok(alert.includes(channel), alert);
  assert.ok((await host.ok(["remote-sessions"])).includes(channel));
  assert.doesNotMatch(await host.ok(["inbox", "--channel", channel], undefined, codex), /policy/i);
});

test("the group host hears each child's failure once without a message from either child", { skip }, async (t) => {
  const { host, channel, trigger } = await launch(t, "group", codex, true);
  const listen = () => host.start(["inbox", "--listen", "--channel", channel], undefined, codex);
  const blocked = await wake(listen(), () => trigger("block"));
  assert.match(blocked, /Claude/);
  assert.match(blocked, /policy/i);
  const exited = await wake(listen(), () => trigger("exit"));
  assert.match(exited, /Antigravity/);
  assert.match(exited, /exited/i);
  assert.doesNotMatch(exited, /policy/i);
  assert.doesNotMatch(await host.ok(["inbox", "--channel", channel], undefined, codex), /policy|exited/i);
});

test("the Claude hook delivers a blocked Codex alert only to the parent session", { skip }, async (t) => {
  const { host, channel, trigger } = await launch(t, "hook", claude);
  const hook = (session: string) => host.ok(["notice", "hook", "--harness", "claude"], JSON.stringify({ session_id: session, hook_event_name: "UserPromptSubmit" }));
  trigger("block");
  await until(() => existsSync(join(host.userHome, "blocked")), "the child to report the block");
  assert.doesNotMatch(await hook("other"), /policy|private child output/i);
  const alert = await hook("host");
  assert.ok(alert.includes(channel), alert);
  assert.match(alert, /Codex/);
  assert.match(alert, /policy/i);
  assert.doesNotMatch(alert, /private child output/);
  assert.doesNotMatch(await hook("host"), /policy/i);
});

test("an idle Claude session wakes when Codex cannot send a message", { skip }, async (t) => {
  const { host, channel, trigger } = await launch(t, "idle", claude);
  const event = JSON.stringify({ session_id: "host", hook_event_name: "Stop" });
  const waiter = host.start(["notice", "waiter", "--harness", "claude"], event, { MODELHUM_WAITER_POLL_MS: "100" });
  t.after(async () => { await waiter.stop(); });
  trigger("block");
  await until(waiter.ended, "the Claude waiter to wake the session", 10_000);
  const woke = await waiter.done;
  assert.equal(woke.code, 2, woke.stderr);
  assert.ok(woke.stderr.includes(channel), woke.stderr);
  assert.match(woke.stderr, /Codex/);
  assert.match(woke.stderr, /policy/i);
  assert.doesNotMatch(woke.stderr, /private child output/);
  assert.doesNotMatch(await host.ok(["inbox", "--channel", channel], undefined, claude), /policy/i);
});

test("stopping the group does not report a failure to the host", { skip }, async (t) => {
  const { host, channel } = await launch(t, "stop", codex, true);
  await host.ok(["remote-sessions", "stop", channel]);
  assert.ok(!(await host.ok(["remote-sessions"])).includes(channel));
  const output = await host.ok(["inbox", "--channel", channel, "--wait", "1"], undefined, codex);
  assert.match(output, /Nothing new/);
  assert.doesNotMatch(output, /exited|policy/i);
});

function ageTimers(home: string) {
  const file = join(home, "channels.json");
  const ends = JSON.parse(readFileSync(file, "utf8")) as { children?: { waitingSince?: number }[] }[];
  for (const end of ends) {
    for (const child of end.children ?? []) {
      if (child.waitingSince !== undefined) child.waitingSince -= 5 * 60_000;
    }
  }
  writeFileSync(file, JSON.stringify(ends));
}

test("a reply from one group member leaves the other member's silence visible", { skip }, async (t) => {
  const { host, channel } = await launch(t, "quiet", codex, true);
  const prompt = readFileSync(join(host.home, "logs", `session-${channel}-claude.prompt`), "utf8");
  const invite = /connect-to-channel \S+ thr_\w+ --join [\w-]+ --full-trust/.exec(prompt);
  assert.ok(invite);
  await host.ok(invite[0].split(" "), undefined, claude);
  await host.ok(invite[0].split(" "), undefined, { MODELHUM_HARNESS: "antigravity" });
  await host.ok(["send", "--channel", channel, "--mention", "all"], "Please check this change.", codex);
  await host.ok(["send", "--channel", channel, "--mention", "codex"], "I checked it.", claude);

  ageTimers(host.home);
  const inbox = () => host.ok(["inbox", "--channel", channel], undefined, codex);
  const output = await inbox();
  assert.match(output, /Antigravity has not replied for five minutes/);
  assert.doesNotMatch(output, /Claude Code has not replied|policy|exited/i);
  assert.doesNotMatch(await inbox(), /has not replied/);
});

test("the remote watcher reports a block over an existing channel without sending the log", { skip }, async (t) => {
  const home = machine("origin");
  const away = machine("studio");
  await home.ok(["setup", "--email", "remote@acme.test", "--agent", "codex"]);
  await joinWith(home, away, { device: "studio", setup: ["--agent", "claude"] });
  const bin = mkdtempSync(join(relay.root, "remote-"));
  writeFileSync(join(bin, "claude"), `#!/bin/sh
echo "private child output"
echo "api_error (success): ${claudeBlock}"
exec sleep 60
`, { mode: 0o755 });
  const channel = threadId(await home.ok(["start-session-on-device", "studio", "--program", "claude", "--wait", "0"], undefined, codex));
  const watch = () => away.ok(["watch", "--once"], undefined, { PATH: `${bin}:/usr/bin:/bin` });
  t.after(async () => { await away.run(["remote-sessions", "stop", channel]); });
  await watch();
  await away.ok(["connect-to-channel", "remote@acme.test/origin/codex", channel, "--full-trust"], undefined, claude);
  const inbox = () => home.ok(["inbox", "--channel", channel], undefined, codex);
  await home.ok(["read", messageId(await inbox())], undefined, codex);
  const log = join(away.home, "logs", `session-${channel}.log`);
  await until(() => readFileSync(log, "utf8").includes(claudeBlock), "Claude Code to log the block");
  await watch();
  const listed = await inbox();
  assert.match(listed, /msg_/);
  const notice = await home.ok(["read", messageId(listed)], undefined, codex);
  assert.match(notice, /Modelhum session alert from the watcher/);
  assert.match(notice, /Claude Code logged a policy restriction/);
  assert.doesNotMatch(notice, /private child output/);
  await watch();
  assert.doesNotMatch(await inbox(), /msg_/);
});

test("the inbox and a hook claim one alert between them and never quote the error", { skip }, async (t) => {
  const { host, channel } = await launch(t, "claim", codex);
  await until(() => existsSync(join(host.userHome, "ready")), "the session to start");
  const log = join(host.home, "logs", `session-${channel}.log`);
  writeFileSync(log, JSON.stringify({ error: { code: "content_policy_violation", message: "private error detail" } }));
  const results = await Promise.all([
    host.ok(["notice", "hook", "--harness", "codex"], JSON.stringify({ session_id: "host", hook_event_name: "UserPromptSubmit" })),
    host.ok(["inbox", "--channel", channel], undefined, codex),
  ]);
  assert.equal(results.filter((text) => text.includes("Modelhum session alert")).length, 1, JSON.stringify(results));
  assert.doesNotMatch(results.join(" "), /private error detail/);
});

test("a single session gets a delay notice only for an outstanding reply", { skip }, async (t) => {
  const { host, channel } = await launch(t, "delay", codex);
  await host.ok(["connect-to-channel", "delay@acme.test/delay/codex", channel, "--full-trust"], undefined, claude);
  const inbox = () => host.ok(["inbox", "--channel", channel], undefined, codex);
  await host.ok(["read", messageId(await inbox())], undefined, codex);
  ageTimers(host.home);
  assert.doesNotMatch(await inbox(), /session alert/);
  await host.ok(["send", "--channel", channel], "What changed?", codex);
  ageTimers(host.home);
  assert.match(await inbox(), /Claude Code has not replied for five minutes/);
  assert.doesNotMatch(await inbox(), /session alert/);
  await host.ok(["send", "--channel", channel], "What did you find?", codex);
  await host.ok(["send", "--channel", channel], "I checked the input.", claude);
  ageTimers(host.home);
  assert.doesNotMatch(await inbox(), /session alert/);
});
