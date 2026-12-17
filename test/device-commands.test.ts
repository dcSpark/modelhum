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
