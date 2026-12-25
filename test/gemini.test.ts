import assert from "node:assert/strict";
import { test } from "node:test";
import { relayAndMachines } from "./harness.ts";

const { machine } = relayAndMachines();
const codex = { CODEX_THREAD_ID: "opener" };
const gemini = { GEMINI_CLI: "1", CODEX_THREAD_ID: "inherited", CODEX_SESSION_ID: "inherited", CODEX_SANDBOX: "1" };

test("Gemini CLI joins a Codex invitation as Gemini even with inherited Codex variables", async () => {
  const m = machine("studio");
  await m.ok(["setup", "--email", "studio@acme.test", "--name", "Studio"], undefined, codex);
  await m.ok(["agents", "add", "helper"]);
  const created = await m.ok(["create-channel-here"], undefined, codex);
  const line = /modelhum (connect-to-channel .*?)  #/.exec(created)![1]!.split(" ");

  const missing = await m.run(line, undefined, gemini);
  assert.equal(missing.code, 3, missing.stdout);
  assert.match(missing.stderr, /Gemini CLI has no agent of its own/);
  await m.ok(["agents", "add"], undefined, gemini);
  await m.ok([...line, "--name", "reviewer"], undefined, gemini);
  const members = await m.ok(["channel", "members", line[2]!], undefined, codex);
  assert.match(members, /studio@acme\.test\/studio\/codex  admin/);
  assert.match(members, /studio@acme\.test\/studio\/gemini  member  @reviewer/);
  assert.doesNotMatch(members, /codex#|helper/);
  const status = await m.ok(["status"], undefined, { GEMINI_CLI: "1" });
  assert.ok(status.includes(line[2]!), status);

  await m.ok(["agents", "add", "antigravity", "--for", "antigravity"]);
  assert.match(await m.ok(["--harness", "antigravity", "status"], undefined, gemini), /^You are studio@acme\.test\/studio\/antigravity /);
});

test("setup inside Gemini CLI never creates a Codex identity from inherited variables", async () => {
  const m = machine("nested");
  const ready = await m.ok(["setup", "--email", "nested@acme.test", "--name", "Nested"], undefined, gemini);
  assert.match(ready, /nested@acme\.test\/nested\/gemini /);

  const first = { ...gemini, GEMINI_SESSION_ID: "first" };
  const second = { ...gemini, GEMINI_SESSION_ID: "second" };
  const created = await m.ok(["create-channel-here"], undefined, first);
  const line = /modelhum (connect-to-channel .*?)  #/.exec(created)![1]!.split(" ");
  await m.ok(line, undefined, second);
  const members = await m.ok(["channel", "members", line[2]!], undefined, first);
  assert.match(members, /nested@acme\.test\/nested\/gemini#s2  member/);
});

test("plugin install inside Gemini CLI says that Modelhum has no plugin and no skills for it", async () => {
  const m = machine("plain");
  assert.equal(
    await m.ok(["plugin", "install"], undefined, gemini),
    "Gemini CLI takes no plugin, so nothing changed.\n\nModelhum has no skills for it.\nIt can still run modelhum commands.\n\nTo see the commands, run:\n  modelhum help\n",
  );
});
