import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { relayAndMachines } from "./harness.ts";

const { machine } = relayAndMachines();

test("the CLI and app share the wake limit on this computer", async () => {
  const m = machine("limits");
  const status = async () => JSON.parse(await m.ok(["status", "--json"])).wakeLimit;
  assert.deepEqual(await status(), { mode: "rolling", burst: 20, seconds: 10 });
  await m.ok(["wake-limit", "rolling"]);
  assert.deepEqual(await status(), { mode: "rolling", burst: 20, seconds: 10 });
  await m.ok(["wake-limit", "rolling", "3600", "1"]);
  assert.deepEqual(await status(), { mode: "rolling", burst: 3600, seconds: 1 });
  await m.ok(["wake-limit", "unlimited"], undefined, { MODELHUM_HARNESS: "none" });
  assert.match(await m.ok(["wake-limit"]), /unlimited/);
  assert.deepEqual(await status(), { mode: "unlimited" });
  await m.ok(["wake-limit", "channel"]);
  assert.deepEqual(await status(), { mode: "channel" });
  writeFileSync(join(m.home, "wake-limit.json"), '{"mode":"rolling","burst":1,"seconds":0}');
  assert.deepEqual(await status(), { mode: "rolling", burst: 20, seconds: 10 });
});

test("invalid arguments and AI sessions cannot change the wake limit", async () => {
  const m = machine("invalid");
  await m.ok(["wake-limit", "rolling"]);
  for (const args of [["unlimited", "1"], ["wrong"], ["rolling", "2"], ["rolling", "0", "1"], ["rolling", "1", "3601"], ["rolling", "1.5", "1"]]) {
    assert.equal((await m.run(["wake-limit", ...args])).code, 1, args.join(" "));
  }
  const session = { CODEX_THREAD_ID: "agent" };
  assert.equal((await m.run(["wake-limit", "unlimited"], undefined, session)).code, 3);
  assert.match(await m.ok(["wake-limit"], undefined, session), /20 automatic wakes.*\n.*10 seconds/);
});
