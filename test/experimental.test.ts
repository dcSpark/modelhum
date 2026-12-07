// Tests of the client run again, with the computers that they simulate as Modelhum Experimental.
// test/harness.ts fails a run that prints one of production's names, and gives what a run printed
// back with production's names, so that each file's assertions hold for both flavors. In CI,
// MODELHUM_BIN can name a built experimental client.
//
// A file that reads or writes production's files itself, such as
// ~/Library/LaunchAgents/io.dcspark.modelhum.watch.plist, or that gives the client production's
// commands as input, is not here: test/experimental-client.test.ts and test/both-flavors.test.ts
// cover what an experimental client writes.

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { join } from "node:path";
import { test } from "node:test";

const FILES = [
  "account-header",
  "analytics",
  "client",
  "inbox-watch",
  "mcp",
  "notice-config-timeout",
  "rooms",
  "rooms-security",
  "session-delivery",
  "signin",
  "start-fresh",
  "terms",
].map((name) => `test/${name}.test.ts`);

test("the client's tests pass with the computers as Modelhum Experimental", async () => {
  const { NODE_TEST_CONTEXT: _runner, ...env } = process.env;
  const child = spawn(process.execPath, ["--test", "--test-reporter=dot", ...FILES], { cwd: join(import.meta.dirname, ".."), env: { ...env, MODELHUM_FLAVOR: "experimental" } });
  let output = "";
  child.stdout.setEncoding("utf8").on("data", (d) => (output += d));
  child.stderr.setEncoding("utf8").on("data", (d) => (output += d));
  const code = await new Promise<number | null>((resolve) => child.on("close", resolve));
  assert.equal(code, 0, output);
});
