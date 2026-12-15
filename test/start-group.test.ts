import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { messageId, relayAndMachines, threadId, until, wrapped } from "./harness.ts";

const skip = process.platform === "win32" ? "Modelhum starts no session on Windows yet" : false;
const { machine, relay } = relayAndMachines();
const group = ["start-session-on-device", "--here", "--program", "claude,gemini"];

async function groupHost(name: string) {
  const host = machine(name);
  await host.ok(["setup", "--email", `${name}@acme.test`, "--agent", "codex"]);
  await host.ok(["agents", "add", "claude"]);
  const bin = mkdtempSync(join(relay.root, "programs-"));
  writeFileSync(join(bin, "claude"), '#!/bin/sh\necho "claude: $MODELHUM_HARNESS"\ncat\n', { mode: 0o755 });
  writeFileSync(join(bin, "agy"), `#!/bin/sh
echo "agy: $MODELHUM_HARNESS"
while [ "$#" -gt 0 ] && [ "$1" != "-p" ]; do shift; done
printf "%s\\n" "$2"
`, { mode: 0o755 });
  const codex = { CODEX_THREAD_ID: "host", PATH: `${bin}:/usr/bin:/bin` };
  const logs = join(host.home, "logs");
  const sessionLogs = () => existsSync(logs) ? readdirSync(logs).filter((f) => /^session-.*\.log$/.test(f)).map((f) => join(logs, f)) : [];
  return { host, codex, sessionLogs, bin };
}

test("Codex starts Claude and Gemini in one channel, and both receive the same message", { skip }, async () => {
  const { host, codex, sessionLogs } = await groupHost("trio");
  await host.ok(["agents", "add", "antigravity"]);
  const started = await host.ok(group, undefined, codex);
  const channel = threadId(started);
  const logs = sessionLogs();
  assert.equal(logs.length, 2);
  for (const path of logs) assert.ok(started.includes(path), started);
  const prompts = await until(() => {
    const output = logs.map((path) => readFileSync(path, "utf8"));
    return output.every((log) => log.includes("--full-trust")) && output.sort();
  }, "separate logs with the prompts for Antigravity and Claude");
  assert.match(prompts[0]!, /^agy: antigravity\n/);
  assert.match(prompts[1]!, /^claude: claude\n/);
  const invites = prompts.map((prompt) => {
    const line = /connect-to-channel \S+ (thr_\w+) --join [\w-]+ --full-trust/.exec(prompt);
    assert.ok(line, prompt);
    assert.equal(line[1], channel);
    return line[0].split(" ");
  });
  assert.deepEqual(invites[0], invites[1]);
  const initial = JSON.parse(await host.ok(["channel", "members", channel, "--json"], undefined, codex));
  assert.equal(initial.mode, "mention");
  assert.equal(initial.fullTrust, true);
  assert.equal(initial.members.length, 1);
  const guests: Record<string, string>[] = [{ MODELHUM_HARNESS: "antigravity" }, { CLAUDECODE: "1", CLAUDE_CODE_SESSION_ID: "guest" }];
  await Promise.all(guests.map((guest, i) => host.ok(invites[i]!, undefined, guest)));

  const { members } = JSON.parse(await host.ok(["channel", "members", channel, "--json"], undefined, codex)) as { members: { address: string }[] };
  assert.deepEqual(members.map((m) => m.address).sort(), ["trio@acme.test/trio/antigravity", "trio@acme.test/trio/claude", "trio@acme.test/trio/codex"]);
  const body = "Please check the parser.";
  const id = messageId(await host.ok(["send", "--channel", channel, "--mention", "all"], body, codex));
  for (const guest of guests) {
    assert.ok((await host.ok(["inbox", "--channel", channel], undefined, guest)).includes(id));
    const message = await host.ok(["read", id], undefined, guest);
    assert.equal(wrapped(message), body);
    assert.match(message, /trust: full/);
  }
  const reply = messageId(await host.ok(["send", "--channel", channel, "--mention", "trio@acme.test/trio/codex"], "I checked it.", guests[0]));
  assert.ok((await host.ok(["inbox", "--channel", channel], undefined, codex)).includes(reply));
  assert.equal(wrapped(await host.ok(["read", reply], undefined, codex)), "I checked it.");
});

test("a missing Antigravity agent prevents a partial group launch", { skip }, async () => {
  const { host, codex, sessionLogs } = await groupHost("incomplete");
  const result = await host.run(group, undefined, codex);
  assert.equal(result.code, 3);
  assert.match(result.stderr, /modelhum agents add antigravity/);
  assert.deepEqual(sessionLogs(), []);
  assert.deepEqual(JSON.parse(await host.ok(["channels", "--json"])).channels, []);
});

test("repeated --program starts two sessions and one stop ends both", { skip }, async () => {
  const { host, codex, bin } = await groupHost("paired");
  await host.ok(["agents", "add", "antigravity"]);
  for (const name of ["claude", "agy"]) writeFileSync(join(bin, name), "#!/bin/sh\nexec sleep 60\n");
  const result = await host.ok(["start-session-on-device", "--here", "--program", "claude", "--program", "antigravity"], undefined, codex);
  const channel = threadId(result);
  const stop = ["remote-sessions", "stop", channel];
  try {
    const running = await host.ok(["remote-sessions"]);
    assert.ok(running.includes(`${channel}  Claude Code`), running);
    assert.ok(running.includes(`${channel}  Antigravity`), running);
    await host.ok(stop);
    assert.ok(!(await host.ok(["remote-sessions"])).includes(channel));
  } finally {
    await host.run(stop);
  }
});

test("group launches reject duplicate aliases, permission overrides and remote devices", { skip }, async () => {
  const { host, codex, sessionLogs } = await groupHost("invalid");
  await host.ok(["agents", "add", "antigravity"]);
  for (const [args, expected] of [
    [["start-session-on-device", "--here", "--program", "gemini,antigravity"], /same program/],
    [[...group, "--mode", "auto"], /without --mode/],
    [["start-session-on-device", "away", "--program", "claude,gemini"], /--here/],
  ] as const) {
    const result = await host.run([...args], undefined, codex);
    assert.equal(result.code, 1, result.stderr);
    assert.match(result.stderr, expected);
  }
  assert.deepEqual(sessionLogs(), []);
  assert.deepEqual(JSON.parse(await host.ok(["channels", "--json"])).channels, []);
});

test("if the second program cannot start, Modelhum stops the first and closes the group", { skip }, async () => {
  const { host, codex, bin, sessionLogs } = await groupHost("partial");
  await host.ok(["agents", "add", "antigravity"]);
  writeFileSync(join(bin, "claude"), "#!/bin/sh\nexec sleep 30\n");
  writeFileSync(join(bin, "agy"), "#!/missing-modelhum-test-interpreter\n");
  const result = await host.run(group, undefined, codex);
  assert.equal(result.code, 3, result.stderr);
  assert.match(result.stderr, /Modelhum closed the channel/);
  const channel = threadId(sessionLogs().join(" "));
  assert.ok(!(await host.ok(["remote-sessions"])).includes(channel));
  const send = await host.run(["send", "--channel", channel], "Is anyone here?", codex);
  assert.match(send.stderr, /closed/);
});
