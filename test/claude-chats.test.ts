import assert from "node:assert/strict";
import { execFile, execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { test } from "node:test";
import { promisify } from "node:util";
import { BIN, BIN_ARGS, openClaudeDesktop, relayAndMachines } from "./harness.ts";

const { machine } = relayAndMachines();
const STEPS = "https://github.com/dcSpark/modelhum/blob/main/plugins/claude-code/README.md#claude-web";
// The Claude desktop app takes extensions on these systems: https://claude.com/docs/connectors/building/mcpb
const EXTENSIONS = process.platform === "darwin" || process.platform === "win32";
const HINT = EXTENSIONS
  ? `\nClaude chats do not have Modelhum yet.\nTo add it to the Claude app on this computer, run:\n  modelhum claude-chats add\n\nTo use Claude only on the web, follow these steps:\n  ${STEPS}\n`
  : `\nClaude chats do not get Modelhum from this computer.\nTo use it there, add the plugin to your Claude account:\n  ${STEPS}\n`;

interface Seen {
  claudeChats: string | null;
  claudeExtension: string | null;
  agents: { name: string; program: string | null }[];
}
const statusOf = async (who: ReturnType<typeof machine>) => JSON.parse(await who.ok(["status", "--json"])) as Seen;
const chatsOf = async (who: ReturnType<typeof machine>) => (await statusOf(who)).claudeChats;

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

test("claude-chats add opens an extension that runs this computer's client for the chats, as the agent for Claude", { skip: !EXTENSIONS && "the Claude desktop app takes no extensions here" }, async () => {
  const eva = machine("chats-eva");
  openClaudeDesktop(eva);
  await eva.ok(["setup", "--email", "eva@chats.test", "--agent", "codex"]);
  assert.equal((await statusOf(eva)).claudeExtension, "missing");

  const added = await eva.ok(["claude-chats", "add"]);
  const file = join(eva.home, "Modelhum.mcpb");
  assert.match(added, /^Added the agent eva@chats\.test\/chats-eva\/claude\.\nOpened the Modelhum extension in Claude\.\n[\s\S]*\n- Select Install, and confirm\.\n/);
  assert.equal(readFileSync(eva.env({}).MODELHUM_OPEN_FILE!, "utf8"), `${file}\n`);

  const folder = join(eva.userHome, "installed");
  mkdirSync(folder);
  if (process.platform === "win32") execFileSync("tar", ["-xf", file, "-C", folder]);
  else execFileSync("unzip", ["-q", file, "-d", folder]);
  const manifest = JSON.parse(readFileSync(join(folder, "manifest.json"), "utf8"));
  assert.equal(manifest.manifest_version, "0.3");
  assert.equal(manifest.name, "modelhum");
  assert.ok(existsSync(join(folder, manifest.server.entry_point)));

  // Claude starts the program with the environment of the person's login, which has no MODELHUM_HOME.
  const { MODELHUM_HOME: _, ...login } = eva.env({});
  const { command, args, env } = manifest.server.mcp_config;
  const server = spawn(command, args, { env: { ...login, ...env } });
  try {
    const lines = createInterface({ input: server.stdout })[Symbol.asyncIterator]();
    const ask = async (id: number, method: string, params: object) => {
      server.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
      return JSON.parse((await lines.next()).value as string).result;
    };
    assert.equal((await ask(0, "initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "claude-ai", version: "1" } })).serverInfo.name, "modelhum");
    const { tools } = await ask(1, "tools/list", {});
    assert.deepEqual(manifest.tools.map((tool: { name: string }) => tool.name), tools.map((tool: { name: string }) => tool.name));
    const status = JSON.parse((await ask(2, "tools/call", { name: "status", arguments: {} })).content[0].text) as { you: string };
    assert.equal(status.you, "claude");
  } finally {
    server.kill();
  }

  const now = await statusOf(eva);
  assert.equal(now.claudeExtension, "added");
  assert.equal(now.claudeChats, null, "no other steps are left");
  assert.doesNotMatch(await eva.ok(["claude-chats", "add"]), /Added the agent/);
  assert.equal((await statusOf(eva)).agents.length, 2);
});

test("claude-chats says what is missing on a computer that cannot add it", async () => {
  const fay = machine("chats-fay");
  const noApp = await fay.run(["claude-chats", "add"]);
  assert.equal(noApp.code, 3);
  assert.match(noApp.stderr, /^modelhum: the Claude desktop app was not found on this computer\.\n/);

  openClaudeDesktop(fay);
  const early = await fay.run(["claude-chats", "add"]);
  assert.equal(early.code, 3);
  assert.match(early.stderr, EXTENSIONS ? /not set up on this machine[\s\S]*modelhum setup/ : /takes extensions only on macOS and Windows/);
  assert.ok(!existsSync(join(fay.home, "Modelhum.mcpb")));
  assert.equal((await fay.run(["claude-chats"])).code, 1);

  if (!EXTENSIONS) return;
  await fay.ok(["setup", "--email", "fay@chats.test"]);
  const remote = await fay.ok(["claude-chats", "add"], undefined, { SSH_CONNECTION: "10.0.0.1 1 10.0.0.2 22" });
  assert.match(remote, /It did not open[\s\S]*open this file:\n {2}.*Modelhum\.mcpb\n/);

  if (process.platform !== "darwin") return;
  // A Mac where no app takes the file: its open command ends with code 1.
  const bin = join(fay.userHome, "no-app-takes-it");
  mkdirSync(bin);
  writeFileSync(join(bin, "open"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
  const { MODELHUM_OPEN_FILE: _, ...env } = fay.env({ PATH: bin });
  const { stdout: made } = await promisify(execFile)(BIN, [...BIN_ARGS, "claude-chats", "add", "--json"], { env });
  assert.deepEqual(JSON.parse(made), { file: join(fay.home, "Modelhum.mcpb"), opened: false });
});

test("the link to the steps opens their heading in the plugin's README", () => {
  const readme = readFileSync(join(import.meta.dirname, "../plugins/claude-code/README.md"), "utf8");
  const headings = [...readme.matchAll(/^#+ (.+)$/gm)].map(([, heading]) => heading!.toLowerCase().replace(/[^a-z0-9 -]/g, "").replaceAll(" ", "-"));
  assert.ok(headings.includes(new URL(STEPS).hash.slice(1)), headings.join(", "));
});

test("the link that Modelhum 0.66.0 and 0.67.0 open still finds the steps in the plugin's README", () => {
  const readme = readFileSync(join(import.meta.dirname, "../plugins/claude-code/README.md"), "utf8");
  assert.match(readme, /<a id="claude-chats-and-cowork"><\/a>\n\n## Claude web\n/);
});
