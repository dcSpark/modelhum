// The app's tests run again as Modelhum Dev. They take the names that they expect from
// client/src/flavor.ts, so their assertions hold for both flavors. They run the client from the
// source, as Dev, and start no built app, which has one flavor only.

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

const FILES = readdirSync(import.meta.dirname)
  .filter((file) => /^app.*\.test\.ts$/.test(file))
  .map((file) => `test/${file}`);

test("the app's tests pass as Modelhum Dev", async () => {
  const { NODE_TEST_CONTEXT: _runner, MODELHUM_APP_TESTS: _app, MODELHUM_APP: _built, MODELHUM_BIN: _client, ...env } = process.env;
  const child = spawn(process.execPath, ["--test", "--test-reporter=dot", ...FILES], { cwd: join(import.meta.dirname, ".."), env: { ...env, MODELHUM_FLAVOR: "dev" } });
  let output = "";
  child.stdout.setEncoding("utf8").on("data", (d) => (output += d));
  child.stderr.setEncoding("utf8").on("data", (d) => (output += d));
  const code = await new Promise<number | null>((resolve) => child.on("close", resolve));
  assert.equal(code, 0, output);
});
