import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { openClaudeDesktop, relayAndMachines } from "./harness.ts";

const { machine } = relayAndMachines();
const STEPS = "https://github.com/dcSpark/modelhum/blob/main/plugins/claude-code/README.md#claude-chats-and-cowork";
const HINT = `\nClaude chats do not get Modelhum from this computer.\nTo use it there, add the plugin to your Claude account:\n  ${STEPS}\n`;
const chatsOf = async (who: ReturnType<typeof machine>) => (JSON.parse(await who.ok(["status", "--json"])) as { claudeChats: string | null }).claudeChats;

test("setup on a computer with the Claude desktop app says once that chats need the plugin in the Claude account", async () => {
  const ana = machine("chats-ana");
  openClaudeDesktop(ana);
  assert.equal(await chatsOf(ana), STEPS, "the app shows the steps on its setup screen");
  const setup = ["setup", "--email", "ana@chats.test"];
  const first = await ana.ok(setup);
  assert.ok(first.startsWith("Ready. You are ana@chats.test/chats-ana/main"), first);
  assert.ok(first.endsWith(HINT), first);
  const again = await ana.ok(setup);
  assert.ok(again.startsWith("Already set up."), again);
  assert.ok(!again.includes("Claude chats"), again);
});

test("setup says nothing of chats without the Claude desktop app, or when the Claude account has the plugin", async () => {
  const ben = machine("chats-ben");
  assert.ok(!(await ben.ok(["setup", "--email", "ben@chats.test"])).includes("Claude chats"));
  assert.equal(await chatsOf(ben), null);

  const cai = machine("chats-cai");
  openClaudeDesktop(cai);
  const plugin = join(cai.userHome, "synced-plugin");
  mkdirSync(plugin);
  mkdirSync(cai.home, { recursive: true });
  writeFileSync(join(cai.home, "claude-synced.json"), JSON.stringify({ [resolve(cai.userHome, ".claude")]: plugin }));
  assert.ok(!(await cai.ok(["setup", "--email", "cai@chats.test"])).includes("Claude chats"));
  assert.equal(await chatsOf(cai), null);
  assert.ok(!existsSync(join(cai.home, "claude-chats-told")));
});

test("the link to the steps opens their heading in the plugin's README", () => {
  const readme = readFileSync(join(import.meta.dirname, "../plugins/claude-code/README.md"), "utf8");
  const headings = [...readme.matchAll(/^#+ (.+)$/gm)].map(([, heading]) => heading!.toLowerCase().replace(/[^a-z0-9 -]/g, "").replaceAll(" ", "-"));
  assert.ok(headings.includes(new URL(STEPS).hash.slice(1)), headings.join(", "));
});
