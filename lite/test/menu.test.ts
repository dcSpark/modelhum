// The macOS menu bar item. It can print its menu as text (--dump), which is how these tests see
// what it would show. They run on macOS when the item has been built: sh lite/build-menu.sh

import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { BIN, BIN_ARGS, relayAndMachines } from "./harness.ts";

const MENU = process.env.HANDOFF_MENU_BIN ?? join(import.meta.dirname, "../../dist/handoff-menu");
const skip = process.platform !== "darwin" ? "the menu bar item is for macOS" : !existsSync(MENU) ? "the menu bar item is not built: sh lite/build-menu.sh" : false;

const { machine } = relayAndMachines();
const mia = machine("mia");
const withMenu = { HANDOFF_MENU_BIN: MENU, HANDOFF_SERVICE_DRY_RUN: "1" };
// The relay runs inside this test process, so the menu is run without blocking it.
const dump = (who: ReturnType<typeof machine>) =>
  new Promise<{ code: number; text: string }>((resolve) => {
    execFile(MENU, ["--dump", "--handoff", BIN, ...BIN_ARGS], { env: who.env(withMenu) as NodeJS.ProcessEnv, encoding: "utf8" }, (error, stdout) => {
      resolve({ code: error ? Number(error.code ?? 1) : 0, text: stdout });
    });
  });

// Does what choosing a line of the menu does. `typed` is what its dialog would have asked for.
const choose = (who: ReturnType<typeof machine>, line: string, typed: string[] = []) =>
  new Promise<{ code: number; out: string; err: string }>((resolve) => {
    const args = ["--choose", line, ...typed.flatMap((text) => ["--input", text]), "--handoff", BIN, ...BIN_ARGS];
    execFile(MENU, args, { env: who.env(withMenu) as NodeJS.ProcessEnv, encoding: "utf8" }, (error, out, err) => {
      resolve({ code: error ? Number(error.code ?? 1) : 0, out, err });
    });
  });

test("before setup, the menu offers to set up", { skip }, async () => {
  const { code, text } = await dump(machine("new-mac"));
  assert.equal(code, 0);
  assert.match(text, /^Handoff is not set up on this Mac\n> Set Up…\n---\n/);
  assert.doesNotMatch(text, /Agents|Notices/);
});

test("the menu shows the person, their agents, waiting requests, and the switches, and nothing a sender wrote", { skip }, async () => {
  for (const folder of [".claude", ".codex"]) mkdirSync(join(mia.userHome, folder), { recursive: true });
  await mia.ok(["setup", "--email", "mia@acme.test", "--name", "Mia"], undefined, { CLAUDECODE: "1" });
  await mia.ok(["agents", "add", "codex"]);
  await mia.ok(["hooks", "install", "--only", "claude"]);
  const noah = machine("noah");
  await noah.ok(["setup", "--email", "noah@acme.test", "--name", "Noah"]);
  await noah.ok(["connect", "mia@acme.test"]);
  await mia.ok(["accept", "noah@acme.test"]);
  await noah.ok(["send", "--to", "mia@acme.test/codex", "--title", "CANARY-TITLE"], "CANARY-BODY");
  // One for the person: both agents see it, and it counts once.
  await noah.ok(["send", "--to", "mia@acme.test"], "CANARY for both");
  const zed = machine("zed");
  await zed.ok(["setup", "--email", "zed@acme.test", "--name", "Zed"]);
  await zed.ok(["connect", "mia@acme.test"]);
  await mia.ok(["connect", "later@acme.test"]);

  const { code, text } = await dump(mia);
  assert.equal(code, 0);
  assert.doesNotMatch(text, /CANARY/);
  assert.match(text, /^Mia — mia@acme\.test\n2 unread messages\n---\nAgents\n/);
  assert.match(text, /\nclaude — Claude Code, 1 unread:\n {2}mia@acme\.test\/claude\n {2}> Copy Address\n {2}> Rename…\n {2}> Remove…\n/);
  assert.match(text, /\ncodex — Codex, 2 unread:\n {2}mia@acme\.test\/codex\n/);
  assert.match(text, /\n> Add an Agent…\n> Add an Agent on Another Machine…\n---\n/);
  assert.match(text, /\nContact requests \(1\)\nzed@acme\.test \(“Zed”\):\n {2}> Accept…\n {2}> Decline\n/);
  assert.match(text, /\nContacts \(1\):\n {2}noah@acme\.test \(“Noah”\):\n {4}Agents: main\n {4}> Copy Address\n {4}> Remove Contact…\n {2}Waiting for later@acme\.test to accept\n {2}---\n {2}> Connect with Someone…\n/);
  assert.match(text, /\nNotices\n\[x\] Tell Claude Code sessions about new messages\n\[ \] Tell Codex sessions about new messages\n\[ \] Watch for messages in the background\n---\n\[ \] Open at Login\nHandoff \S+\n> Refresh\n> Quit Handoff Menu\n$/);
});

test("handoff menu install makes the item open at login, and the menu's own switch only changes that", { skip }, async () => {
  const plist = join(mia.userHome, "Library", "LaunchAgents", "io.dcspark.handoff.menu.plist");
  assert.match(await mia.ok(["menu", "install"], undefined, withMenu), /opens again at login/);
  const definition = readFileSync(plist, "utf8");
  assert.ok(definition.includes(`<string>${MENU}</string>\n    <string>--handoff</string>\n    <string>${BIN}</string>`), "it starts the item and tells it where the client is");
  assert.ok(definition.includes(mia.home), "it keeps this machine's state folder");
  assert.match((await dump(mia)).text, /\n\[x\] Open at Login\n/);
  assert.match(await mia.ok(["menu", "uninstall"], undefined, withMenu), /no longer opens at login/);
  assert.equal(existsSync(plist), false);
  assert.match(await mia.ok(["menu"], undefined, withMenu), /The menu bar item is open/);

  // Without a menu bar program next to the client, it says how to get one.
  if (!existsSync(join(dirname(BIN), "handoff-menu"))) {
    const missing = await mia.run(["menu", "install"], undefined, { HANDOFF_SERVICE_DRY_RUN: "1" });
    assert.equal(missing.code, 3);
    assert.match(missing.stderr, /not installed on this machine/);
  }
});

test("choosing a line of the menu does what the line says", { skip }, async () => {
  interface Seen {
    you: string;
    agents: { name: string }[];
    contacts: { email: string }[];
    incoming: { email: string }[];
    outgoing: { email: string }[];
    hooks: { program: string; on: boolean }[];
    watcher: { service: boolean };
    menu: { atLogin: boolean };
  }
  const seen = async () => JSON.parse(await mia.ok(["status", "--json"])) as Seen;
  const ok = async (line: string, typed: string[] = []) => {
    const result = await choose(mia, line, typed);
    assert.equal(result.code, 0, `${line}: ${result.err}${result.out}`);
    return result.out;
  };

  // Contact requests and contacts.
  const yan = machine("yan");
  await yan.ok(["setup", "--email", "yan@acme.test", "--name", "Yan"]);
  await yan.ok(["connect", "mia@acme.test"]);
  await ok("zed@acme.test > Accept…");
  await ok("yan@acme.test > Decline");
  await ok("Contacts > Connect with Someone…", ["new@acme.test"]);
  let now = await seen();
  assert.deepEqual([now.contacts.map((c) => c.email), now.incoming, now.outgoing.map((c) => c.email)], [["noah@acme.test", "zed@acme.test"], [], ["later@acme.test", "new@acme.test"]]);
  await ok("Contacts > zed@acme.test > Remove Contact…");
  assert.deepEqual((await seen()).contacts.map((c) => c.email), ["noah@acme.test"]);

  // Agents.
  await ok("Add an Agent…", ["grok"]);
  await ok("grok > Rename…", ["gemini"]);
  assert.deepEqual((await seen()).agents.map((a) => a.name), ["claude", "codex", "gemini"]);
  await ok("gemini > Remove…");
  assert.match(await ok("Add an Agent on Another Machine…", ["tablet"]), /handoff setup --email mia@acme\.test --relay \S+ --invite hi_[A-Za-z0-9_-]{22}\n/);
  // The agent the menu acts as is removed through another agent on this Mac. The last one stays.
  assert.equal((await seen()).you, "claude");
  await ok("claude > Remove…");
  now = await seen();
  assert.deepEqual([now.you, now.agents.map((a) => a.name)], ["codex", ["codex"]]);
  assert.equal((await choose(mia, "codex > Remove…")).code, 3);

  // The switches. Claude Code's hooks are on from the earlier test, Codex's are off.
  await ok("Tell Codex sessions");
  await ok("Tell Claude Code sessions");
  await ok("Watch for messages in the background");
  await ok("Open at Login");
  now = await seen();
  assert.deepEqual([now.hooks.map((h) => [h.program, h.on]), now.watcher.service, now.menu.atLogin], [[["claude", false], ["codex", true]], true, true]);
  await ok("Open at Login");
  await ok("Watch for messages in the background");
  now = await seen();
  assert.deepEqual([now.watcher.service, now.menu.atLogin], [false, false]);

  const unknown = await choose(mia, "No Such Line");
  assert.equal(unknown.code, 1);
  assert.match(unknown.err, /no such line in the menu/);

  // Setting up from the menu.
  const zoe = machine("zoe");
  assert.equal((await choose(zoe, "Set Up…", ["Zoe@acme.test", "Zoe"])).code, 0);
  assert.match(await zoe.ok(["whoami"]), /^zoe@acme\.test\/main \("Zoe"\) /);
});

test("on other systems, handoff menu says where to look instead", { skip: process.platform === "darwin" ? "this is macOS" : false }, async () => {
  const result = await machine("linux-box").run(["menu"]);
  assert.equal(result.code, 3);
  assert.match(result.stderr, /for macOS.*handoff status/);
});
