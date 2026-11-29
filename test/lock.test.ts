import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { BIN, BIN_ARGS } from "./harness.ts";

const skip = process.platform === "win32" ? "chmod does not keep a user from writing in a folder on Windows" : process.getuid?.() === 0 ? "root may write in any folder" : false;

test("a Modelhum folder that this user may not write in is named as the problem, and is not taken for another command", { skip }, () => {
  const root = mkdtempSync(join(tmpdir(), "modelhum-lock-"));
  const home = join(root, "modelhum");
  mkdirSync(join(root, "user"));
  mkdirSync(home);
  // A setup that did not finish, so that send first takes the lock of config.json to finish it. Nothing reaches the relay.
  writeFileSync(join(home, "config.json"), JSON.stringify({ relay: "http://127.0.0.1:9", email: "ana@example.com", name: "Ana", agents: { claude: { token: "t" } } }));
  chmodSync(home, 0o500);
  try {
    const started = Date.now();
    const ran = spawnSync(BIN, [...BIN_ARGS, "send", "--to", "omar@example.com/dev/claude"], {
      input: "hi",
      encoding: "utf8",
      env: { PATH: process.env.PATH, HOME: join(root, "user"), MODELHUM_HOME: home, NODE_NO_WARNINGS: "1" },
    });
    assert.equal(ran.status, 3, ran.stderr);
    assert.match(ran.stderr, /could not make the file .*config\.lock \(EACCES\)\.\nThis user may not be allowed to write in /);
    assert.doesNotMatch(ran.stderr, /another modelhum command/);
    assert.ok(Date.now() - started < 15_000, "the client waited as it does for another command");
  } finally {
    chmodSync(home, 0o700);
    rmSync(root, { recursive: true, force: true });
  }
});
