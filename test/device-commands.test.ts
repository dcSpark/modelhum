import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { joinWith, relayAndMachines, until } from "./harness.ts";

const { machine, relay } = relayAndMachines();

test("the app can find a verified agent, and never infers a reply from registration", { skip: !!process.env.MODELHUM_TEST_RELAY }, async () => {
  const desk = machine("studio");
  const book = machine("laptop");
  await desk.ok(["setup", "--agent", "codex", "--email", "owner@acme.test"]);
  await desk.ok(["agents", "add", "claude"]);
  await joinWith(desk, book, { device: "laptop", setup: ["--agent", "claude"] });
  const command = ["devices", "command", "laptop"];
  const ask = [...command, "version", "--wait", "1"];
  assert.match((await desk.run(ask)).stderr, /No reply from laptop/);
  assert.equal((await desk.run(ask, undefined, { CODEX_THREAD_ID: "agent" })).code, 3);
  for (const args of [["unknown"], ["toString"], ["update", "extra"], ["version", "--wait", "0"], ["update", "--url", "invalid"]]) {
    assert.equal((await desk.run([...command, ...args])).code, 1);
  }
  assert.match((await desk.run(["devices", "command", "studio", "version"])).stderr, /Choose another computer/);
  const pins = join(book.home, "keys.json");
  const record = JSON.parse(readFileSync(pins, "utf8"));
  for (const pin of record.pins) if (pin.address?.endsWith("/codex")) pin.comparison = "unchecked";
  writeFileSync(pins, JSON.stringify(record));
  const watcher = book.start(["watch"]);
  try {
    await until(async () => (await desk.run(ask)).code === 0, "the watcher to answer", 20_000);
    const refused = await desk.run([...command, "version", "--as", "codex"]);
    assert.equal(refused.code, 3);
    assert.match(refused.stderr, /^modelhum: laptop has not approved this computer, studio\.\n[\s\S]*\n {2}modelhum devices approve studio\n/);
    assert.match(await desk.ok(ask), /laptop reported Modelhum/);
    const own = join(desk.home, "keys.json");
    const stored = JSON.parse(readFileSync(own, "utf8"));
    for (const pin of stored.pins) pin.comparison = "unchecked";
    writeFileSync(own, JSON.stringify(stored));
    assert.match(await desk.ok(ask), /laptop reported Modelhum/, "keys at first use are enough to ask");
    for (const pin of stored.pins) pin.comparison = "mismatched";
    writeFileSync(own, JSON.stringify(stored));
    assert.match((await desk.run(ask)).stderr, /The person reported a different key code for owner@acme\.test\/laptop\/claude\./);
  } finally {
    await watcher.stop();
  }
});

test("a device in the cloud has no watcher, so the client says how to update it", { skip: !!process.env.MODELHUM_TEST_RELAY }, async () => {
  const desk = machine("cloud-desk");
  await desk.ok(["setup", "--agent", "codex", "--email", "cloudy@acme.test"]);
  for (const [device, name, agent] of [["grok-bot", "Grok Bot", "grok"], ["claude-web-2", "Claude web", "claude"]] as const) {
    const cloud = machine(device);
    await joinWith(desk, cloud, { device, setup: ["--agent", agent] });
    const asked = await desk.run(["devices", "command", device, "version", "--wait", "1"]);
    assert.equal(asked.code, 2);
    assert.equal(asked.stderr, `modelhum: No reply from ${device}.\n${name} runs in the cloud and has no watcher, so it does not answer device commands.\n\nTo update Modelhum there, ask ${name} in its chat.\n`);
  }
});

test("a verified route follows renames of both computers without accepting new keys", { skip: !!process.env.MODELHUM_TEST_RELAY }, async () => {
  const desk = machine("rename-desk");
  const book = machine("rename-book");
  await desk.ok(["setup", "--email", "renamed@acme.test", "--agent", "codex"]);
  await joinWith(desk, book, { device: "rename-book", setup: ["--agent", "claude"] });
  await desk.ok(["devices", "rename", "new-desk"]);
  await book.ok(["devices", "rename", "new-book"]);
  const watcher = book.start(["watch"]);
  try {
    await until(() => relay.sockets() === 1, "the renamed watcher");
    const ask = ["devices", "command", "new-book", "version"];
    assert.match(await desk.ok(ask), /new-book reported Modelhum/);
    assert.match(await desk.ok(["devices", "command", "new-book", "update"]), /Automatic updates are off/);
    const check = JSON.parse(await desk.ok(["start-session-on-device", "--check", "--program", "claude", "--json"], undefined, { CODEX_THREAD_ID: "here" }));
    assert.equal(check.devices.find((d: { device: string }) => d.device === "new-book").online, true);
    const file = join(desk.home, "keys.json");
    const keys = JSON.parse(readFileSync(file, "utf8"));
    for (const pin of keys.pins) pin.comparison = "mismatched";
    writeFileSync(file, JSON.stringify(keys));
    assert.match((await desk.run(ask)).stderr, /The person reported a different key code/);
  } finally {
    await watcher.stop();
  }
});
