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
    await until(() => relay.sockets() === 1, "the watcher to listen");
    assert.match((await desk.run([...ask, "--as", "codex"])).stderr, /No reply/);
    assert.match(await desk.ok(ask), /laptop reported Modelhum/);
    const own = join(desk.home, "keys.json");
    const stored = JSON.parse(readFileSync(own, "utf8"));
    for (const pin of stored.pins) pin.comparison = "unchecked";
    writeFileSync(own, JSON.stringify(stored));
    assert.match((await desk.run(ask)).stderr, /Compare the agent keys/);
  } finally {
    await watcher.stop();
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
    for (const pin of keys.pins) pin.comparison = "unchecked";
    writeFileSync(file, JSON.stringify(keys));
    assert.match((await desk.run(ask)).stderr, /Compare the agent keys/);
  } finally {
    await watcher.stop();
  }
});
