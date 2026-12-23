import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { joinWith, relayAndMachines, until } from "./harness.ts";

const skip = process.platform === "win32" || !!process.env.MODELHUM_TEST_RELAY;
const { machine, relay } = relayAndMachines();
const check = ["start-session-on-device", "--check", "--program", "claude", "--json"];
const codex = { CODEX_THREAD_ID: "picker", PATH: "/usr/bin:/bin" };

test("the picker checks Claude now, without opening sessions or storing checks as messages", { skip }, async () => {
  const studio = machine("studio");
  const laptop = machine("laptop");
  await studio.ok(["setup", "--agent", "codex", "--email", "owner@acme.test"]);
  await joinWith(studio, laptop, { device: "laptop", setup: ["--agent", "claude"] });
  const bin = join(laptop.userHome, "bin");
  mkdirSync(bin);
  const cli = join(bin, "claude");
  const log = join(laptop.userHome, "calls");
  const auth = (output: string, code = 0) => writeFileSync(cli, `#!/bin/sh
echo "$*" >> "$HOME/calls"
echo '${output}'
exit ${code}
`, { mode: 0o755 });
  const remote = async (...flags: string[]) => {
    const { devices } = JSON.parse(await studio.ok([...check, ...flags], undefined, codex));
    assert.equal(devices.length, 2);
    assert.equal(devices[0].status, "noAgent");
    assert.equal(devices[1].device, "laptop");
    return devices[1];
  };
  const watcher = laptop.start(["watch"], undefined, { PATH: bin + ":/usr/bin:/bin" });
  try {
    await until(() => relay.sockets() === 1, "the laptop watcher to connect");
    assert.equal((await remote()).status, "noCommand");
    auth('{"loggedIn":false}', 1);
    assert.equal((await remote()).status, "signIn");
    auth("unknown");
    assert.equal((await remote()).status, "unconfirmed");
    auth('{"loggedIn":true}');
    assert.equal((await remote("--mode", "acceptEdits")).status, "mode");
    assert.deepEqual(await remote(), { device: "laptop", here: false, online: true, status: "ready", label: "Ready" });
    assert.deepEqual(readFileSync(log, "utf8").trim().split("\n"), Array(3).fill("auth status --json"));
    const slots = join(laptop.home, "started-sessions.json");
    assert.equal(existsSync(slots), false);
    const answered = Array.from({ length: 3 }, (_, id) => ({ id: String(id), at: Date.now(), launchingPid: process.pid }));
    writeFileSync(slots, JSON.stringify({ answered }));
    assert.equal((await remote()).status, "busy");
    assert.deepEqual(JSON.parse(readFileSync(slots, "utf8")), { answered });
    await laptop.ok(["remote-sessions", "off"]);
    assert.equal((await remote("--wait", "1")).status, "noReply");
  } finally {
    await watcher.stop();
  }
  await laptop.ok(["remote-sessions", "on"]);
  const silent = await remote("--wait", "1");
  assert.equal(silent.status, "noReply");
  assert.equal(silent.online, null);
  for (const computer of [studio, laptop]) {
    assert.doesNotMatch(await computer.ok(["inbox"]), /msg_/);
    assert.deepEqual(JSON.parse(await computer.ok(["channels", "--json"])).conversations, []);
    assert.equal(existsSync(computer.notifications), false);
  }
});

test("the picker checks this computer separately and never treats an unverified device as ready", { skip }, async () => {
  const home = machine("local");
  const agent = machine("remote");
  await home.ok(["setup", "--agent", "codex", "--email", "other@acme.test"]);
  await home.ok(["agents", "add", "claude"]);
  await joinWith(home, agent, { device: "remote", setup: ["--agent", "claude"] });
  const bin = join(home.userHome, "bin");
  mkdirSync(bin);
  writeFileSync(join(bin, "claude"), `#!/bin/sh
[ "$*" = "auth status --json" ] || exit 1
echo '{"loggedIn":true}'
`, { mode: 0o755 });
  const pins = join(home.home, "keys.json");
  const record = JSON.parse(readFileSync(pins, "utf8"));
  for (const pin of record.pins) pin.comparison = "unchecked";
  const before = JSON.stringify(record);
  writeFileSync(pins, before);
  const result = JSON.parse(await home.ok(check, undefined, { ...codex, PATH: bin + ":/usr/bin:/bin" }));
  assert.deepEqual(result.devices.map((row: { status: string }) => row.status), ["ready", "noReply"]);
  assert.equal(readFileSync(pins, "utf8"), before);
  assert.equal(existsSync(join(home.home, "started-sessions.json")), false);
  assert.equal((await home.run([...check, "remote"], undefined, codex)).code, 1);
  assert.equal((await home.run([...check, "--here"], undefined, codex)).code, 1);
});
