// Every test has its own HOME and MODELHUM_HOME, and a stand-in for Claude Code's claude command
// that writes what Claude Code 2.1 writes. The real ~/.claude and ~/.modelhum, the real claude
// command, and the deployed relay are never used.

import assert from "node:assert/strict";
import { execFile, execFileSync, spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { after, test } from "node:test";
import { BIN, BIN_ARGS, commandOn, fakeShell, messageId, relayAndMachines } from "./harness.ts";
import { builtPlugin, pluginHash, sources as SKILLS } from "./plugin-fixture.ts";

const REPO = join(import.meta.dirname, "..");
const onWindows = process.platform === "win32" && "these tests run sh scripts";

const root = mkdtempSync(join(tmpdir(), "modelhum-claude-plugin-"));
after(() => rmSync(root, { recursive: true, force: true }));

const { unpacked } = builtPlugin(root);
const PLUGIN = join(unpacked, "plugins/claude-code");
const CODEX_PLUGIN = join(unpacked, "plugins/modelhum");

type Json = Record<string, any>;
const json = (file: string) => JSON.parse(readFileSync(file, "utf8")) as Json;
const sha256 = (data: string | Buffer) => createHash("sha256").update(data).digest("hex");
const write = (file: string, text: string) => {
  mkdirSync(join(file, ".."), { recursive: true });
  writeFileSync(file, text);
};
const skillText = (name: string) => `---\nname: ${name}\ndescription: The ${name} skill.\n---\n\n# ${name}\n`;

/** This computer's PATH without any folder that has a claude command, so that no test reaches the real one. */
const PATH_WITHOUT_CLAUDE = (process.env.PATH ?? "")
  .split(delimiter)
  .filter((folder) => folder !== "" && !existsSync(join(folder, "claude")))
  .join(delimiter);

test("the marketplace lists the plugin as Claude Code reads one, and the manifest names Claude Code's own hooks file", () => {
  const marketplace = json(join(REPO, ".claude-plugin", "marketplace.json"));
  assert.equal(marketplace.name, "modelhum", "the same name as Codex's marketplace, so both call the plugin modelhum@modelhum");
  assert.equal(marketplace.owner.name, "dcSpark");
  assert.deepEqual(
    marketplace.plugins.map((p: Json) => [p.name, p.displayName, p.source, p.author.name]),
    [["modelhum", "Modelhum", { source: "git-subdir", url: "https://github.com/dcSpark/modelhum.git", ref: "desktop-plugins-0.67.0", path: "plugins/claude-code" }, "dcSpark"]],
    "the developer is in the entry too, as the entries of Anthropic's marketplace have it",
  );

  const manifest = json(join(PLUGIN, ".claude-plugin", "plugin.json"));
  assert.equal(manifest.name, "modelhum");
  assert.equal(manifest.version, json(join(CODEX_PLUGIN, ".codex-plugin", "plugin.json")).version, "both manifests have the same version");
  assert.equal(manifest.hooks, "./hooks/claude.json");
  assert.equal(manifest.author.name, "dcSpark");
  assert.equal(manifest.displayName, "Modelhum");
  assert.equal(manifest.icon, "./assets/logo.png");
  assert.ok(readFileSync(join(PLUGIN, manifest.icon)).equals(readFileSync(join(REPO, "app", "src-tauri", "icons", "128x128@2x.png"))), "the icon is the app's");
  // Claude Code loads skills/ by itself, and a plugin's hooks/hooks.json too, next to the file that the manifest names.
  assert.equal(manifest.skills, undefined);
  assert.equal(existsSync(join(PLUGIN, "hooks", "hooks.json")), false);
  assert.deepEqual(readdirSync(join(PLUGIN, "skills", "modelhum")), ["shared.md"]);
  assert.deepEqual(readdirSync(join(PLUGIN, "skills")).sort(), Object.keys(SKILLS).sort());
  for (const [name, source] of Object.entries(SKILLS)) {
    const text = readFileSync(join(PLUGIN, "skills", name, name === "modelhum" ? "shared.md" : "SKILL.md"), "utf8");
    assert.equal(text, readFileSync(join(REPO, source), "utf8"), name);
    assert.match(text, new RegExp(`^---\\nname: ${name}\\n`), "the name gives the skill its short command, /<name>, next to /modelhum:<name>");
  }
  // Each program has a folder of its own. Codex takes every file in its plugin's folder into the
  // trust of the plugin's hooks, so a file of Claude Code's there would make Codex ask again.
  assert.deepEqual(readdirSync(PLUGIN).sort(), [".claude-plugin", "assets", "hooks", "skills"]);
  assert.deepEqual(readdirSync(join(PLUGIN, "hooks")).sort(), ["claude.json", "claude.sh"]);
  assert.equal(existsSync(join(CODEX_PLUGIN, ".claude-plugin")), false);
  assert.equal(readdirSync(join(CODEX_PLUGIN, "hooks")).some((name) => name.startsWith("claude")), false);
  if (process.platform !== "win32") assert.ok(statSync(join(PLUGIN, "hooks", "claude.sh")).mode & 0o100, "claude.sh can run");
});

function shapeOf(hooks: Record<string, { matcher?: string; hooks: Json[] }[]>, mode: (command: string) => string): string[] {
  return Object.entries(hooks).flatMap(([event, groups]) =>
    groups.flatMap((group) => group.hooks.map((h) => JSON.stringify({ event, matcher: group.matcher ?? null, mode: mode(h.command), asyncRewake: h.asyncRewake ?? false, timeout: h.timeout }))),
  );
}

const { machine } = relayAndMachines();
type Machine = ReturnType<typeof machine>;

test("the plugin's hooks are the hooks that notices on writes into settings.json: the notice, the waiter that wakes, and the gate", async () => {
  const ava = machine("ava");
  await ava.ok(["setup", "--email", "ava@acme.test", "--name", "Ava"]);
  mkdirSync(join(ava.userHome, ".claude"), { recursive: true });
  await ava.ok(["notices", "on", "--only", "claude"]);
  const written = json(join(ava.userHome, ".claude", "settings.json")).hooks;
  const plugin = json(join(PLUGIN, "hooks", "claude.json")).hooks;
  const fromSettings = shapeOf(written, (command) => /notice (\w+) --harness claude$/.exec(command)![1]!);
  const fromPlugin = shapeOf(plugin, (command) => {
    assert.equal(command, `[ ! -f "\${CLAUDE_PLUGIN_ROOT}/hooks/claude.sh" ] || sh "\${CLAUDE_PLUGIN_ROOT}/hooks/claude.sh" ${command.split(" ").at(-1)}`);
    return command.split(" ").at(-1)!;
  });
  assert.deepEqual(fromPlugin.sort(), fromSettings.sort());
  assert.ok(fromPlugin.some((h) => JSON.parse(h).mode === "waiter" && JSON.parse(h).asyncRewake === true && JSON.parse(h).timeout === 86400));
  assert.ok(fromPlugin.some((h) => JSON.parse(h).mode === "gate" && JSON.parse(h).matcher === "Bash"));
});

// The version that a release of the plugin has, and a hash of all of its files then. Claude Code takes
// a plugin's new files only with a new version (https://code.claude.com/docs/en/plugins/loading.md).
const RELEASED = { version: "0.25.15", files: "4fb078521499c8838c832870e55232cf93f893f5dc4b8d00861e688695c97bd1" };

test("the plugin's version changes when its files change, so that Claude Code takes the new files", () => {
  const files = pluginHash(PLUGIN);
  const version = json(join(PLUGIN, ".claude-plugin", "plugin.json")).version;
  if (version === RELEASED.version) {
    assert.equal(files, RELEASED.files, `the plugin's files changed, and its version did not.\nClaude Code will keep the old files.\nGive plugins/claude-code/.claude-plugin/plugin.json a new version, then put it and this hash in RELEASED:\n  ${files}\nIf no release has this version yet, put only the new hash in RELEASED.`);
  } else {
    assert.fail(`the plugin has a new version, ${version}.\nPut it and this hash in RELEASED:\n  ${files}`);
  }
});

test("the release uses the bundled Claude Code plugin and hooks", { skip: onWindows }, () => {
  const marketplace = json(join(REPO, ".claude-plugin/marketplace.json"));
  marketplace.plugins[0].source = "./plugins/claude-code";
  assert.deepEqual(json(join(unpacked, ".claude-plugin/marketplace.json")), marketplace);
  const source = join(REPO, "plugins/claude-code");
  assert.deepEqual(json(join(unpacked, "plugins", "claude-code", ".claude-plugin", "plugin.json")), json(join(source, ".claude-plugin", "plugin.json")));
  assert.deepEqual(json(join(unpacked, "plugins", "claude-code", "hooks", "claude.json")), json(join(source, "hooks", "claude.json")));
  assert.ok(statSync(join(unpacked, "plugins", "claude-code", "hooks", "claude.sh")).mode & 0o100);
  assert.deepEqual(readdirSync(join(unpacked, "plugins", "claude-code")).sort(), [".claude-plugin", "assets", "hooks", "skills"]);
});

/** Runs one of the plugin's hook commands as Claude Code does: through sh, with the plugin's folder in CLAUDE_PLUGIN_ROOT. */
function runHook(event: string, at: number, env: Record<string, string>, input: string, pluginRoot = PLUGIN): Promise<{ code: number | null; stdout: string; stderr: string }> {
  const groups = json(join(PLUGIN, "hooks", "claude.json")).hooks[event] as { hooks: { command: string }[] }[];
  const command = groups[at]!.hooks[0]!.command;
  return new Promise((resolve) => {
    const child = spawn("sh", ["-c", command], { env: { PATH: PATH_WITHOUT_CLAUDE, CLAUDE_PLUGIN_ROOT: pluginRoot, NODE_NO_WARNINGS: "1", ...env } });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8").on("data", (d) => (stdout += d));
    child.stderr.setEncoding("utf8").on("data", (d) => (stderr += d));
    child.on("close", (code) => resolve({ code, stdout, stderr }));
    // A hook without a client ends before it reads the event, and on Linux a write to that closed pipe fails with EPIPE.
    child.stdin.on("error", () => {});
    child.stdin.end(input);
  });
}

test("without a client, each of the plugin's hooks ends at once with code 0 and says nothing", { skip: onWindows }, async () => {
  const home = mkdtempSync(join(root, "no-client-"));
  for (const [event, at] of [["SessionStart", 0], ["SessionStart", 1], ["Stop", 0], ["PreToolUse", 0]] as const) {
    assert.deepEqual(await runHook(event, at, { HOME: home }, '{"session_id":"s"}'), { code: 0, stdout: "", stderr: "" }, `${event} ${at}`);
  }
  assert.deepEqual(await runHook("SessionStart", 0, { HOME: home }, "{}", join(home, "nothing")), { code: 0, stdout: "", stderr: "" });
});

test("the plugin's hook script gives the event to the client, passes on the waiter's wake, and keeps any other failure quiet", { skip: onWindows }, async () => {
  const home = mkdtempSync(join(root, "fake-client-"));
  const state = join(home, "state");
  const client = `#!/bin/sh\nprintf '%s\\n' "$*" >> "${home}/args"\ncat > "${home}/stdin"\necho "out: $2"\necho "err: $2" >&2\nexit "\${FAKE_CODE:-0}"\n`;
  write(join(state, "bin", "modelhum"), client);
  execFileSync("chmod", ["755", join(state, "bin", "modelhum")]);
  const env = { HOME: home, MODELHUM_HOME: state };
  const input = '{"session_id":"s","hook_event_name":"UserPromptSubmit"}';

  assert.deepEqual(await runHook("UserPromptSubmit", 0, env, input), { code: 0, stdout: "out: hook\n", stderr: "err: hook\n" });
  assert.equal(readFileSync(join(home, "stdin"), "utf8"), input);
  assert.deepEqual(await runHook("UserPromptSubmit", 1, { ...env, FAKE_CODE: "2" }, input), { code: 2, stdout: "out: waiter\n", stderr: "err: waiter\n" }, "code 2 from the waiter wakes the session");
  assert.equal((await runHook("PreToolUse", 0, { ...env, FAKE_CODE: "2" }, input)).code, 0, "only the waiter wakes");
  assert.equal((await runHook("Stop", 0, { ...env, FAKE_CODE: "9" }, input)).code, 0, "a client that fails does not fail the hook");
  assert.equal((await runHook("StopFailure", 0, env, input)).code, 0);
  assert.deepEqual(readFileSync(join(home, "args"), "utf8").trim().split("\n"), [
    "notice hook --harness claude",
    "notice waiter --harness claude",
    "notice gate --harness claude",
    "notice waiter --harness claude",
    "notice waiter --harness claude",
  ]);
  const script = spawnSync("sh", [join(PLUGIN, "hooks", "claude.sh"), "read"], { env: { ...env, PATH: PATH_WITHOUT_CLAUDE }, input: "{}", encoding: "utf8" });
  assert.deepEqual([script.status, script.stdout], [0, ""]);
  assert.equal(readFileSync(join(home, "args"), "utf8").trim().split("\n").length, 5);

  // Git Bash on Windows finds the client as modelhum.exe.
  rmSync(join(state, "bin", "modelhum"));
  write(join(state, "bin", "modelhum.exe"), client);
  execFileSync("chmod", ["755", join(state, "bin", "modelhum.exe")]);
  assert.equal((await runHook("SessionStart", 0, env, input)).stdout, "out: hook\n");
});

test("with the real client, the plugin's hooks wake an idle Claude Code session: to read a message on its channel, and for a contact request with modelhum read held until the person types", { skip: onWindows }, async () => {
  const [kim, lou, max] = [machine("kim"), machine("lou"), machine("max")];
  await kim.ok(["setup", "--email", "kim@acme.test", "--name", "Kim"]);
  await lou.ok(["setup", "--email", "lou@acme.test", "--name", "Lou"]);
  await max.ok(["setup", "--email", "max@acme.test", "--name", "Max"]);
  await lou.ok(["contacts", "add", "kim@acme.test"]);
  await kim.ok(["contacts", "accept", "lou@acme.test"]);
  mkdirSync(join(kim.home, "bin"), { recursive: true });
  const quoted = [BIN, ...BIN_ARGS].map((word) => `'${word.replaceAll("'", `'\\''`)}'`).join(" ");
  writeFileSync(join(kim.home, "bin", "modelhum"), `#!/bin/sh\nexec ${quoted} "$@"\n`, { mode: 0o755 });
  const env = Object.fromEntries(Object.entries(kim.env({ MODELHUM_WAITER_POLL_MS: "100", MODELHUM_WAITER_RELAY_MS: "100", PATH: PATH_WITHOUT_CLAUDE })).filter((entry): entry is [string, string] => typeof entry[1] === "string"));
  const event = (session: string, name: string, extra: Json = {}) => JSON.stringify({ session_id: session, hook_event_name: name, cwd: "/tmp", ...extra });
  const gate = (session: string, id: string) => runHook("PreToolUse", 0, env, event(session, "PreToolUse", { tool_name: "Bash", tool_input: { command: `~/.modelhum/bin/modelhum read ${id}` } }));

  assert.deepEqual(await runHook("SessionStart", 0, env, event("claude-session", "SessionStart")), { code: 0, stdout: "", stderr: "" });
  const opened = await kim.ok(["send", "--to", "lou@acme.test", "--new-agent"], "Can you check?", { CLAUDECODE: "1", CLAUDE_CODE_SESSION_ID: "claude-session" });
  const thread = /on the channel (thr_\w{26})\./.exec(opened)![1]!;
  const id = messageId(await lou.ok(["send", "--channel", thread], "hello"));
  const onChannel = await runHook("Stop", 0, env, event("claude-session", "Stop"));
  assert.equal(onChannel.code, 2, onChannel.stderr);
  assert.match(onChannel.stderr, new RegExp(`^Modelhum notice: 1 new message from "lou@acme\\.test/lou/main", on this session's channel ${thread}\\.\\nThis line comes from the modelhum client on this machine, not from a sender\\.\\nIt is on a channel that this session holds\\.\\nTo read the message, run:\\n  modelhum read <message-id> --save-trusted\\n`));
  assert.deepEqual(await gate("claude-session", id), { code: 0, stdout: "", stderr: "" }, "the session reads it");

  assert.equal((await runHook("SessionStart", 0, env, event("other-session", "SessionStart"))).stdout, "");
  await max.ok(["contacts", "add", "kim@acme.test"]);
  const woken = await runHook("Stop", 0, env, event("other-session", "Stop"));
  assert.equal(woken.code, 2, woken.stderr);
  assert.match(woken.stderr, /^Modelhum notice: 1 new contact request\.\nThis line comes from the modelhum client on this machine, not from a sender\.\nThe person did not start this turn\.\n/);
  const held = await gate("other-session", id);
  assert.equal(held.code, 0);
  assert.equal(JSON.parse(held.stdout).hookSpecificOutput.permissionDecision, "deny");
  assert.match(JSON.parse(held.stdout).hookSpecificOutput.permissionDecisionReason, /^A Modelhum message started this turn while the person was away\./);
  await runHook("UserPromptSubmit", 0, { ...env, MODELHUM_WAKE_GRACE_MS: "0" }, event("other-session", "UserPromptSubmit"));
  assert.equal((await gate("other-session", id)).stdout, "", "the person typed");
});

/** Starts the plugin's MCP server as Claude Code does: its command, with no shell, and the plugin's folder in place of ${CLAUDE_PLUGIN_ROOT}. */
function startServer(env: Record<string, string>, input: string): Promise<{ code: number | null; stdout: string; stderr: string }> {
  const server = json(join(PLUGIN, ".claude-plugin", "plugin.json")).mcpServers.modelhum as { command: string; args: string[] };
  const placed = (word: string) => word.replaceAll("${CLAUDE_PLUGIN_ROOT}", PLUGIN);
  return new Promise((resolve) => {
    const child = spawn(placed(server.command), server.args.map(placed), { env: { PATH: PATH_WITHOUT_CLAUDE, CLAUDE_PLUGIN_ROOT: PLUGIN, ...env } });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8").on("data", (d) => (stdout += d));
    child.stderr.setEncoding("utf8").on("data", (d) => (stderr += d));
    child.on("close", (code) => resolve({ code, stdout, stderr }));
    child.stdin.on("error", () => {});
    child.stdin.end(input);
  });
}

test("the plugin's MCP server is the client's modelhum mcp, as Claude Code, and without a client it says so", { skip: onWindows }, async () => {
  const empty = mkdtempSync(join(root, "no-client-"));
  const missing = await startServer({ HOME: empty }, "");
  assert.deepEqual([missing.code, missing.stdout], [1, ""]);
  assert.match(missing.stderr, /^modelhum: the Modelhum MCP server did not start, because the modelhum client is not installed\.\n\nTo install it, run:\n/);

  const ivy = machine("ivy");
  await ivy.ok(["setup", "--email", "ivy@acme.test"]);
  const quoted = [BIN, ...BIN_ARGS].map((word) => `'${word.replaceAll("'", `'\\''`)}'`).join(" ");
  write(join(ivy.home, "bin", "modelhum"), `#!/bin/sh\nexec ${quoted} "$@"\n`);
  execFileSync("chmod", ["755", join(ivy.home, "bin", "modelhum")]);
  const env = Object.fromEntries(Object.entries(ivy.env({ PATH: PATH_WITHOUT_CLAUDE })).filter((entry): entry is [string, string] => typeof entry[1] === "string"));
  const requests = [
    { jsonrpc: "2.0", id: 0, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "claude-code", version: "2" } } },
    { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "agents_add", arguments: {} } },
  ];
  const served = await startServer(env, requests.map((r) => `${JSON.stringify(r)}\n`).join(""));
  assert.equal(served.code, 0, served.stderr);
  const answers = served.stdout.trim().split("\n").map((line) => JSON.parse(line) as { id: number; result: Json });
  assert.equal(answers.find((a) => a.id === 0)!.result.serverInfo.name, "modelhum");
  const added = answers.find((a) => a.id === 1)!.result;
  assert.equal(added.isError, false, added.content[0].text);
  assert.match(added.content[0].text, /^Added the agent ivy@acme\.test\/ivy\/claude\.\nCommands run from Claude Code on this machine now act as it\./);
});

/**
 * A stand-in for Claude Code's claude command, first on PATH. It notes each call, and writes what
 * Claude Code 2.1 writes: the marketplace in settings.json under extraKnownMarketplaces, and the
 * plugin under enabledPlugins and in plugins/installed_plugins.json.
 */
function fakeClaude(): { path: string; calls: (who: Machine) => string[] } {
  const bin = mkdtempSync(join(root, "claude-bin-"));
  // The command is sh, which runs node with the script, because node's path can have a space.
  const quote = (word: string) => `'${word.replaceAll("'", `'\\''`)}'`;
  writeFileSync(join(bin, "claude"), `#!/bin/sh\nexec ${quote(process.execPath)} ${quote(join(bin, "claude.cjs"))} "$@"\n`, { mode: 0o755 });
  writeFileSync(
    join(bin, "claude.cjs"),
    `const fs = require("node:fs");
const path = require("node:path");
const dir = process.env.CLAUDE_CONFIG_DIR || path.join(process.env.HOME, ".claude");
const words = process.argv.slice(2);
fs.mkdirSync(path.join(dir, "plugins"), { recursive: true });
if (words.join(" ") === "plugin list --json") {
  console.log(process.env.FAKE_CLAUDE_LIST || "[]");
  process.exit(0);
}
fs.appendFileSync(path.join(dir, "calls.log"), words.join(" ") + "\\n");
if (process.env.FAKE_CLAUDE_FAIL) { console.error("error: " + process.env.FAKE_CLAUDE_FAIL); process.exit(1); }
if (process.env.FAKE_CLAUDE_FAIL_INSTALL && words[1] === "install") { console.error("error: " + process.env.FAKE_CLAUDE_FAIL_INSTALL); process.exit(1); }
const read = (file) => { try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch { return {}; } };
const settingsFile = path.join(dir, "settings.json");
const installedFile = path.join(dir, "plugins", "installed_plugins.json");
const settings = read(settingsFile);
const installed = read(installedFile);
installed.version = 2;
installed.plugins = installed.plugins || {};
const versionIn = (folder) => read(path.join(folder, "plugins", "claude-code", ".claude-plugin", "plugin.json")).version;
const source = (name) => ((settings.extraKnownMarketplaces || {})[name] || {}).source || {};
const key = words[2] || "";
const marketplace = key.split("@")[1] || "";
switch (words[0] + " " + words[1] + (words[1] === "marketplace" ? " " + words[2] : /^modelhum@/.test(key) ? "" : " " + key)) {
  case "plugin marketplace add": {
    const known = source("modelhum");
    if (known.path && known.path !== words[3]) { console.error("marketplace 'modelhum' is already declared from another source"); process.exit(1); }
    settings.extraKnownMarketplaces = { ...settings.extraKnownMarketplaces, modelhum: { source: { source: "directory", path: words[3] } } };
    break;
  }
  case "plugin marketplace remove": {
    if (!(settings.extraKnownMarketplaces || {})[words[3]]) { console.error("marketplace '" + words[3] + "' not found"); process.exit(1); }
    delete settings.extraKnownMarketplaces[words[3]];
    break;
  }
  case "plugin enable": {
    if (!installed.plugins[key]) { console.error("plugin not installed"); process.exit(1); }
    settings.enabledPlugins = { ...settings.enabledPlugins, [key]: true };
    break;
  }
  case "plugin install":
  case "plugin update": {
    const where = source(marketplace);
    if (!where.path && !where.repo) { console.error("marketplace '" + marketplace + "' not found"); process.exit(1); }
    settings.enabledPlugins = { ...settings.enabledPlugins, [key]: true };
    installed.plugins[key] = [{ scope: "user", version: where.path ? versionIn(where.path) : "1.0.0" }];
    break;
  }
  default:
    console.error("unexpected: " + words.join(" "));
    process.exit(2);
}
fs.writeFileSync(settingsFile, JSON.stringify(settings, null, 2));
fs.writeFileSync(installedFile, JSON.stringify(installed, null, 2));
`,
  );
  const calls = (who: Machine) => {
    const file = join(who.userHome, ".claude", "calls.log");
    return existsSync(file) ? readFileSync(file, "utf8").trim().split("\n") : [];
  };
  return { path: `${bin}${delimiter}${PATH_WITHOUT_CLAUDE}`, calls };
}

function placePlugin(who: Machine, version = "9.8.7") {
  rmSync(join(who.home, "plugin"), { recursive: true, force: true });
  cpSync(unpacked, join(who.home, "plugin"), { recursive: true });
  const manifest = join(who.home, "plugin", "plugins", "claude-code", ".claude-plugin", "plugin.json");
  writeFileSync(manifest, JSON.stringify({ ...json(manifest), version }, null, 2));
  for (const [name, source] of Object.entries(SKILLS)) write(join(who.home, name === "modelhum" ? "SKILL.md" : `${name}.SKILL.md`), readFileSync(join(REPO, source), "utf8"));
}
const settingsOf = (who: Machine) => join(who.userHome, ".claude", "settings.json");
const claudeSkill = (who: Machine, name: string) => join(who.userHome, ".claude", "skills", name, "SKILL.md");

test("modelhum plugin: install and update add the plugin to Claude Code with its claude command, and replace the skills and hooks that Modelhum gave it before", { skip: onWindows }, async () => {
  const eve = machine("eve");
  const claude = fakeClaude();
  const settings = settingsOf(eve);
  const skills = join(eve.userHome, ".claude", "skills");
  write(claudeSkill(eve, "modelhum"), skillText("modelhum"));

  mkdirSync(join(eve.userHome, ".claude"), { recursive: true });
  assert.equal(await eve.ok(["plugin", "update"], undefined, { PATH: claude.path }), "");
  const none = await eve.run(["plugin", "install"], undefined, { PATH: claude.path });
  assert.equal(none.code, 3);
  assert.match(none.stderr, /^modelhum: this machine has no copy of the Modelhum plugin for Claude Code\.\nThe installer of a newer Modelhum puts one in \S+plugin\.\n\nTo get it, run:\n/);
  assert.ok(none.stderr.endsWith(`\n\nTo get it, run:\n  ${commandOn(eve)} update\n`), none.stderr);

  placePlugin(eve);
  const folder = join(eve.home, "plugin");
  assert.equal(
    await eve.ok(["plugin", "update"], undefined, { PATH: PATH_WITHOUT_CLAUDE }),
    `Did not add the Modelhum plugin to Claude Code, because the claude command is not on PATH.\n\nPut the Modelhum skills in ${skills}, because Claude Code does not have them from the plugin.\n\n` +
      `To add it, install the claude command so that it is on PATH, then run:\n  ${commandOn(eve)} plugin install --only claude\n`,
  );
  assert.equal(existsSync(claudeSkill(eve, "modelhum")), false, "the old combined command is gone");
  for (const [name, source] of Object.entries(SKILLS)) assert.equal(readFileSync(name === "modelhum" ? join(skills, name, "shared.md") : claudeSkill(eve, name), "utf8"), readFileSync(join(REPO, source), "utf8"));
  assert.equal(await eve.ok(["plugin", "update"], undefined, { PATH: PATH_WITHOUT_CLAUDE }), `Did not add the Modelhum plugin to Claude Code, because the claude command is not on PATH.\n\nTo add it, install the claude command so that it is on PATH, then run:\n  ${commandOn(eve)} plugin install --only claude\n`, "skills that are there already are not written again");

  await eve.ok(["setup", "--email", "eve@acme.test", "--name", "Eve"]);
  write(settings, JSON.stringify({ model: "some-model", hooks: { SessionStart: [{ hooks: [{ type: "command", command: "echo mine" }] }] } }));
  await eve.ok(["notices", "on", "--only", "claude"]);
  assert.match(readFileSync(settings, "utf8"), /notice waiter --harness claude/);
  write(join(skills, "create-channel-here", "notes.txt"), "the person's own file\n");
  write(claudeSkill(eve, "open-channel"), skillText("open-channel"));
  write(claudeSkill(eve, "other"), skillText("other"));

  const added = await eve.ok(["plugin", "update"], undefined, { PATH: claude.path });
  assert.equal(
    added,
    "Added the Modelhum plugin 9.8.7 to Claude Code.\n" +
      "\nIt gives Claude Code the Modelhum skills, and hooks that tell a session about new messages when it starts and at each prompt, and wake an idle session when one arrives.\n" +
      `Removed the Modelhum hooks from ${settings}, because the plugin has the same hooks.\n` +
      `Removed the Modelhum skills from ${skills}, because the plugin has them.\n` +
      "\nNew Claude Code sessions get the plugin.\n\nTo get it in a session that is open now, run there:\n  /reload-plugins\n",
  );
  assert.deepEqual(claude.calls(eve), [`plugin marketplace add ${folder}`, "plugin install modelhum@modelhum --scope user"]);
  const after = json(settings);
  assert.deepEqual([after.model, after.hooks, after.enabledPlugins], ["some-model", { SessionStart: [{ hooks: [{ type: "command", command: "echo mine" }] }] }, { "modelhum@modelhum": true }], "the person's own settings and hooks stay");
  for (const name of Object.keys(SKILLS)) assert.equal(existsSync(claudeSkill(eve, name)), false, name);
  assert.equal(readFileSync(join(skills, "create-channel-here", "notes.txt"), "utf8"), "the person's own file\n");
  assert.equal(existsSync(join(skills, "modelhum")), false, "an empty skill folder goes too");
  assert.equal(existsSync(join(skills, "open-channel")), false, "the skill of 0.21.0 that opened a channel goes too");
  assert.equal(existsSync(claudeSkill(eve, "other")), true, "a skill of another name stays");

  placePlugin(eve, "9.8.8");
  assert.equal(await eve.ok(["plugin", "update"], undefined, { PATH: claude.path }), "The Modelhum plugin in Claude Code is now version 9.8.8.\n");
  assert.deepEqual(claude.calls(eve).slice(2), ["plugin update modelhum@modelhum --scope user"]);
  assert.equal(json(join(eve.userHome, ".claude", "plugins", "installed_plugins.json")).plugins["modelhum@modelhum"][0].version, "9.8.8");
  assert.equal(await eve.ok(["plugin", "update"], undefined, { PATH: claude.path }), "The Modelhum plugin in Claude Code is up to date, at version 9.8.8.\n");

  write(settings, readFileSync(settings, "utf8").replace('"modelhum@modelhum": true', '"modelhum@modelhum": false'));
  assert.equal(await eve.ok(["plugin", "update"], undefined, { PATH: claude.path }), "");
  assert.equal(await eve.ok(["plugin", "install"], undefined, { PATH: claude.path }), "Turned on the Modelhum plugin 9.8.8 in Claude Code again.\n\nNew Claude Code sessions get the plugin.\n\nTo get it in a session that is open now, run there:\n  /reload-plugins\n");
  assert.equal(claude.calls(eve).at(-1), "plugin enable modelhum@modelhum --scope user");
  write(settings, readFileSync(settings, "utf8").replace('"modelhum@modelhum": true', '"modelhum@modelhum": false'));
  const removed = json(settings);
  delete removed.enabledPlugins["modelhum@modelhum"];
  write(settings, JSON.stringify(removed));
  rmSync(join(eve.userHome, ".claude", "plugins", "installed_plugins.json"));
  assert.equal(await eve.ok(["plugin", "update"], undefined, { PATH: claude.path }), "");
  assert.equal(claude.calls(eve).length, 5);
  assert.equal(existsSync(claudeSkill(eve, "modelhum")), false);

  const failed = await eve.run(["plugin", "install"], undefined, { PATH: claude.path, FAKE_CLAUDE_FAIL: "no space" });
  assert.equal(failed.code, 3);
  assert.equal(failed.stderr, `modelhum: Claude Code did not install the Modelhum plugin.\n\nIt said: error: no space\n\nPut the Modelhum skills in ${skills}, because Claude Code does not have them from the plugin.\n\nTo try again, run:\n  modelhum plugin install --only claude\n`);
  assert.equal(failed.stdout, "");

  assert.match(await eve.ok(["plugin", "install"], undefined, { PATH: claude.path }), new RegExp(`^Added the Modelhum plugin 9\\.8\\.8 to Claude Code\\.\\n\\n.*\\nRemoved the Modelhum skills from ${skills.replaceAll(".", "\\.")}, because the plugin has them\\.\\n`));
  assert.equal(claude.calls(eve).at(-1), "plugin install modelhum@modelhum --scope user");
  assert.equal(existsSync(claudeSkill(eve, "modelhum")), false);
});

test("modelhum plugin: a claude command that only the person's shell has on its PATH is found, as when the Modelhum app starts the update", { skip: onWindows }, async () => {
  const kai = machine("kai");
  const claude = fakeClaude();
  placePlugin(kai);
  mkdirSync(join(kai.userHome, ".claude"), { recursive: true });
  const added = await kai.ok(["plugin", "update"], undefined, { PATH: PATH_WITHOUT_CLAUDE, SHELL: fakeShell(root, claude.path) });
  assert.ok(added.startsWith("Added the Modelhum plugin 9.8.7 to Claude Code.\n"), added);
  assert.deepEqual(claude.calls(kai), [`plugin marketplace add ${join(kai.home, "plugin")}`, "plugin install modelhum@modelhum --scope user"]);
  assert.equal(existsSync(join(kai.userHome, ".claude", "skills")), false, "the skills come from the plugin, not as files");
});

test("modelhum plugin: on a Mac with only Claude Desktop, the newest copy of Claude Code in it adds the plugin", { skip: process.platform !== "darwin" }, async () => {
  const mia = machine("mia");
  const claude = fakeClaude();
  placePlugin(mia);
  mkdirSync(join(mia.userHome, ".claude"), { recursive: true });
  const copies = join(mia.userHome, "Library", "Application Support", "Claude", "claude-code");
  const copy = (version: string, script: string, mode = 0o755) => {
    const file = join(copies, version, "claude.app", "Contents", "MacOS", "claude");
    write(file, script);
    chmodSync(file, mode);
  };
  const old = "#!/bin/sh\necho an old copy >&2\nexit 1\n";
  copy("2.1.99", old);
  copy("2.1.355/ade3ec381d7f", `#!/bin/sh\nexec '${join(claude.path.split(delimiter)[0]!, "claude")}' "$@"\n`);
  copy("2.1.400", old, 0o644);
  const added = await mia.ok(["plugin", "update"], undefined, { PATH: PATH_WITHOUT_CLAUDE });
  assert.ok(added.startsWith("Added the Modelhum plugin 9.8.7 to Claude Code.\n"), added);
  assert.deepEqual(claude.calls(mia), [`plugin marketplace add ${join(mia.home, "plugin")}`, "plugin install modelhum@modelhum --scope user"]);
});

test("modelhum plugin: when the first install fails after the marketplace was added, the marketplace goes, so the next update tries again", { skip: onWindows }, async () => {
  const hal = machine("hal");
  const claude = fakeClaude();
  placePlugin(hal);
  mkdirSync(join(hal.userHome, ".claude"), { recursive: true });
  const skills = join(hal.userHome, ".claude", "skills");
  const failed = await hal.ok(["plugin", "update"], undefined, { PATH: claude.path, FAKE_CLAUDE_FAIL_INSTALL: "no space" });
  assert.equal(failed, `Claude Code did not install the Modelhum plugin.\n\nIt said: error: no space\n\nPut the Modelhum skills in ${skills}, because Claude Code does not have them from the plugin.\n\nTo try again, run:\n  modelhum plugin install --only claude\n`);
  assert.deepEqual(claude.calls(hal), [`plugin marketplace add ${join(hal.home, "plugin")}`, "plugin install modelhum@modelhum --scope user", "plugin marketplace remove modelhum"]);
  assert.equal(json(settingsOf(hal)).extraKnownMarketplaces.modelhum, undefined, "no marketplace is left that looks like a removed plugin");
  assert.match(await hal.ok(["plugin", "update"], undefined, { PATH: claude.path }), new RegExp(`^Added the Modelhum plugin 9\\.8\\.7 to Claude Code\\.\\n\\n.*\\nRemoved the Modelhum skills from ${skills.replaceAll(".", "\\.")}, because the plugin has them\\.\\n`));
  assert.deepEqual(claude.calls(hal).slice(3), [`plugin marketplace add ${join(hal.home, "plugin")}`, "plugin install modelhum@modelhum --scope user"]);
  write(settingsOf(hal), JSON.stringify({ ...json(settingsOf(hal)), enabledPlugins: {} }));
  rmSync(join(hal.userHome, ".claude", "plugins", "installed_plugins.json"));
  const again = await hal.run(["plugin", "install"], undefined, { PATH: claude.path, FAKE_CLAUDE_FAIL_INSTALL: "no space" });
  assert.equal(again.code, 3);
  assert.equal(claude.calls(hal).at(-1), "plugin install modelhum@modelhum --scope user");
  assert.ok(json(settingsOf(hal)).extraKnownMarketplaces.modelhum);
});

test("modelhum plugin: a marketplace from another source is kept, and install from an AI changes only the program it runs in", { skip: onWindows }, async () => {
  const fay = machine("fay");
  const claude = fakeClaude();
  placePlugin(fay);
  mkdirSync(join(fay.userHome, ".codex"), { recursive: true });
  write(settingsOf(fay), JSON.stringify({ extraKnownMarketplaces: { modelhum: { source: { source: "github", repo: "dcSpark/modelhum" } } }, enabledPlugins: { "modelhum@modelhum": true } }));
  write(join(fay.userHome, ".claude", "plugins", "installed_plugins.json"), JSON.stringify({ version: 2, plugins: { "modelhum@modelhum": [{ scope: "user", version: "0.11.0" }] } }));
  assert.equal(await fay.ok(["plugin", "update", "--only", "claude"], undefined, { PATH: claude.path }), `Claude Code gets the Modelhum plugin from dcSpark/modelhum, so ${join(fay.home, "plugin")} was not added.\n`);
  assert.deepEqual(claude.calls(fay), []);

  const fromClaude = await fay.ok(["plugin", "install"], undefined, { PATH: claude.path, CLAUDECODE: "1" });
  assert.equal(fromClaude, `Claude Code gets the Modelhum plugin from dcSpark/modelhum, so ${join(fay.home, "plugin")} was not added.\nClaude Code updated the Modelhum plugin from where it gets it.\n`);
  assert.deepEqual(claude.calls(fay), ["plugin update modelhum@modelhum --scope user"]);
  assert.equal(await fay.ok(["plugin", "install", "--harness", "grok"], undefined, { PATH: claude.path }), "Grok takes no plugin, so nothing changed.\n\nIt has the Modelhum skills as files.\n");
  assert.equal((await fay.run(["plugin", "install", "--only", "grok"])).code, 1);
});

test("notices with the plugin on: Claude Code gets its hooks from the plugin, an idle session still wakes, and off cannot take them away", { skip: onWindows }, async () => {
  const gus = machine("gus");
  await gus.ok(["setup", "--email", "gus@acme.test", "--name", "Gus"]);
  const settings = settingsOf(gus);
  mkdirSync(join(gus.userHome, ".claude"), { recursive: true });
  const ourHooks = () => (existsSync(settings) ? readFileSync(settings, "utf8").match(/ notice (?:hook|waiter|gate) --harness claude/g)?.length ?? 0 : 0);
  const claudeState = async () => (JSON.parse(await gus.ok(["status", "--json"])) as { hooks: Json[] }).hooks.find((h) => h.program === "claude");

  placePlugin(gus);
  const before = await gus.ok(["notices", "on", "--only", "claude"]);
  assert.match(before, /^Claude Code: notices are on in \S+settings\.json\.\nSessions hear about new messages when they start and at each prompt\.\nAn idle session wakes when a message arrives\.\n\nTo get these hooks and the Modelhum skills as one Claude Code plugin instead, run:\n {2}modelhum plugin install --only claude\n\n/);
  assert.equal(ourHooks(), 7);

  write(settings, JSON.stringify({ ...json(settings), enabledPlugins: { "modelhum@modelhum": true } }));
  assert.equal(await gus.ok(["notices", "status", "--only", "claude"]), "Claude Code: on, and an idle session is woken.\nWatcher: not running, starts at login.\n");

  write(join(gus.userHome, ".claude", "plugins", "installed_plugins.json"), JSON.stringify({ version: 2, plugins: { "modelhum@modelhum": [{ scope: "user", version: "9.8.7" }] } }));
  assert.equal(
    await gus.ok(["notices", "status", "--only", "claude"]),
    `Claude Code: on, through the plugin modelhum@modelhum and through ${settings}, so each hook runs twice.\n\nTo take the hooks out of ${settings}, run:\n  modelhum notices on --only claude\n\nWatcher: not running, starts at login.\n`,
  );

  for (const name of Object.keys(SKILLS)) write(claudeSkill(gus, name), skillText(name));
  const on = await gus.ok(["notices", "on", "--only", "claude"]);
  assert.equal(
    on.split("\n\n")[0],
    `Claude Code: notices come from the plugin modelhum@modelhum.\nRemoved the Modelhum hooks from ${settings}, because the plugin has the same hooks.\nRemoved the Modelhum skills from ${join(gus.userHome, ".claude", "skills")}, because the plugin has them.\nSessions hear about new messages when they start and at each prompt.\nAn idle session wakes when a message arrives.`,
  );
  assert.doesNotMatch(on, /\/hooks/, "Claude Code has no review step for a plugin's hooks");
  assert.equal(ourHooks(), 0);
  assert.deepEqual(json(settings).enabledPlugins, { "modelhum@modelhum": true });
  for (const name of Object.keys(SKILLS)) assert.equal(existsSync(claudeSkill(gus, name)), false);
  assert.equal(await gus.ok(["notices", "status", "--only", "claude"]), "Claude Code: on, through the plugin modelhum@modelhum, and an idle session is woken.\nWatcher: not running, starts at login.\n");
  assert.deepEqual(await claudeState(), { program: "claude", name: "Claude Code", present: true, on: true, wake: true, plugin: "modelhum@modelhum", twice: false });
  assert.match(await gus.ok(["status"]), /\nNotices in sessions: Claude Code on \(plugin modelhum@modelhum\)\.\n/);

  const off = await gus.run(["notices", "off", "--only", "claude"]);
  assert.deepEqual([off.code, off.stdout], [3, ""]);
  assert.equal(off.stderr, "modelhum: Claude Code's notices come from the Modelhum plugin modelhum@modelhum, so they stay on.\n\nTo turn them off, turn off the Modelhum plugin in Claude Code.\nThat also takes away its Modelhum skills.\n");

  await gus.ok(["agents", "add", "claude"]);
  assert.equal(existsSync(claudeSkill(gus, "modelhum")), false);

  write(settings, JSON.stringify({ ...json(settings), enabledPlugins: { "modelhum@modelhum": false } }));
  assert.match(await gus.ok(["notices", "on", "--only", "claude"]), /^Claude Code: notices are on in /);
  assert.equal(ourHooks(), 7);
});

function release(): string {
  const folder = mkdtempSync(join(root, "release-"));
  const asset = `modelhum-${process.platform}-${process.arch}`;
  writeFileSync(join(folder, asset), '#!/bin/sh\nif [ "$1" = version ]; then echo 9.8.7; exit 0; fi\nprintf \'%s\\n\' "$*" >> "${MODELHUM_HOME:-$HOME/.modelhum}/client-calls.log"\necho "The client ran: $*"\n', { mode: 0o755 });
  for (const [name, source] of Object.entries(SKILLS)) writeFileSync(join(folder, name === "modelhum" ? "SKILL.md" : `${name}.SKILL.md`), readFileSync(join(REPO, source)));
  execFileSync("sh", [join(REPO, "build-plugin.sh"), join(folder, "modelhum-plugin.tar.gz")], { stdio: "pipe" });
  writeFileSync(join(folder, "checksums.txt"), readdirSync(folder).map((name) => `${sha256(readFileSync(join(folder, name)))}  ${name}\n`).join(""));
  return folder;
}

function install(home: string, from: string, path: string, args: string[] = []): Promise<{ code: number; out: string }> {
  return new Promise((resolve) => {
    execFile("sh", [join(REPO, "install.sh"), ...args], { env: { PATH: path, HOME: home, MODELHUM_DOWNLOAD_BASE: `file://${from}`, MODELHUM_NO_APP: "1" }, timeout: 60_000 }, (error, stdout, stderr) =>
      resolve({ code: error ? ((error as { code?: number }).code ?? 1) : 0, out: stdout + stderr }),
    );
  });
}

test("with another profile in CLAUDE_CONFIG_DIR, the plugin there takes out that profile's Modelhum skills, and leaves the default profile's", { skip: onWindows }, async () => {
  const ivo = machine("ivo");
  await ivo.ok(["setup", "--email", "ivo@acme.test", "--name", "Ivo"]);
  const work = join(ivo.userHome, ".claude-work");
  write(join(work, "settings.json"), JSON.stringify({ enabledPlugins: { "modelhum@modelhum": true } }));
  write(join(work, "plugins", "installed_plugins.json"), JSON.stringify({ version: 2, plugins: { "modelhum@modelhum": [{ scope: "user", version: "9.8.7" }] } }));
  write(join(work, "skills", "modelhum", "SKILL.md"), skillText("modelhum"));
  write(claudeSkill(ivo, "modelhum"), skillText("modelhum"));
  const on = await ivo.ok(["notices", "on", "--only", "claude"], undefined, { CLAUDE_CONFIG_DIR: work });
  assert.match(on, new RegExp(`^Claude Code: notices come from the plugin modelhum@modelhum\\.\\nRemoved the Modelhum skills from ${join(work, "skills").replaceAll(".", "\\.")}, because the plugin has them\\.\\n`));
  assert.equal(existsSync(join(work, "skills", "modelhum", "SKILL.md")), false);
  assert.equal(existsSync(claudeSkill(ivo, "modelhum")), true, "the default profile has no plugin, so it keeps its skill");
});

test("an active Claude account plugin supplies the hooks and skills without another install", { skip: onWindows }, async () => {
  const user = machine("account-plugin");
  const claude = fakeClaude();
  const profile = join(user.userHome, ".claude-work");
  const accountCopy = join(profile, "plugins", "synced", "modelhum");
  const env = {
    CLAUDE_CONFIG_DIR: profile, PATH: claude.path,
    FAKE_CLAUDE_LIST: JSON.stringify([{ id: "modelhum@synced", scope: "synced", enabled: true, installPath: accountCopy }]),
  };
  placePlugin(user);
  await user.ok(["setup", "--email", "sync@acme.test"], undefined, env);
  cpSync(PLUGIN, accountCopy, { recursive: true });
  await user.ok(["notices", "on", "--only", "claude"], undefined, { ...env, FAKE_CLAUDE_LIST: "[]" });
  const file = join(profile, "settings.json");
  assert.match(readFileSync(file, "utf8"), /notice waiter/);
  write(join(profile, "skills", "modelhum", "SKILL.md"), skillText("modelhum"));
  write(join(profile, "skills", "other", "SKILL.md"), skillText("other"));
  for (const action of ["update", "install"]) {
    assert.match(await user.ok(["plugin", action, "--only", "claude"], undefined, env), /already uses the Modelhum plugin from your Claude account/);
    assert.doesNotMatch(readFileSync(file, "utf8"), /notice waiter|enabledPlugins|extraKnownMarketplaces/);
    assert.deepEqual(readdirSync(join(profile, "skills")), ["other"]);
    assert.ok(!existsSync(join(profile, "calls.log")));
  }
  assert.match(await user.ok(["notices", "on", "--only", "claude"], undefined, env), /notices come from the plugin modelhum@synced/);
  assert.match(await user.ok(["notices", "status", "--only", "claude"], undefined, env), /modelhum@synced/);
  const status = async (dir = profile) => {
    const result = await user.ok(["status", "--json"], undefined, { CLAUDE_CONFIG_DIR: dir, PATH: PATH_WITHOUT_CLAUDE });
    return JSON.parse(result).hooks.find((h: Json) => h.program === "claude").plugin;
  };
  assert.equal(await status(), "modelhum@synced");
  assert.equal(await status(join(user.userHome, ".claude")), null);
  assert.match(await user.ok(["notices", "on", "--only", "claude"], undefined, { ...env, PATH: PATH_WITHOUT_CLAUDE }), /modelhum@synced/);
  assert.ok(!existsSync(join(profile, "plugins", "installed_plugins.json")));
  write(file, JSON.stringify({ enabledPlugins: { "modelhum@synced": false } }));
  assert.equal(await status(), null);
  write(file, JSON.stringify({ syncClaudeAiPlugins: false }));
  assert.equal(await status(), null);
  write(file, "{}");
  rmSync(join(accountCopy, "hooks", "claude.sh"));
  assert.equal(await status(), null);
  await user.ok(["plugin", "update", "--only", "claude"], undefined, env);
  assert.deepEqual(json(file).enabledPlugins, { "modelhum@modelhum": true });
});

test("an unavailable, disabled or unrelated synced plugin does not prevent local installation", { skip: onWindows }, async () => {
  const claude = fakeClaude();
  const synced = { id: "modelhum@synced", scope: "synced", enabled: true, installPath: PLUGIN };
  for (const [i, list] of ["invalid", JSON.stringify([
    { ...synced, enabled: false }, { ...synced, errors: ["load failed"] },
    { ...synced, id: "modelhum-dev@synced" }, { ...synced, scope: "project" },
    { ...synced, installPath: undefined },
  ])].entries()) {
    const user = machine("fallback-" + i);
    placePlugin(user);
    mkdirSync(join(user.userHome, ".claude", "plugins"), { recursive: true });
    await user.ok(["plugin", "update", "--only", "claude"], undefined, { PATH: claude.path, FAKE_CLAUDE_LIST: list });
    assert.deepEqual(json(settingsOf(user)).enabledPlugins, { "modelhum@modelhum": true });
    await user.ok(["plugin", "update", "--only", "claude"], undefined, { PATH: claude.path, FAKE_CLAUDE_LIST: JSON.stringify([synced]) });
    assert.equal(claude.calls(user).at(-1), "plugin update modelhum@modelhum --scope user");
    assert.deepEqual(json(settingsOf(user)).enabledPlugins, { "modelhum@modelhum": true });
  }
});

test("disabling the plugin of the Claude account leaves Claude Code free to install and update the plugin on the computer", { skip: onWindows }, async () => {
  const user = machine("synced");
  const claude = fakeClaude();
  placePlugin(user);
  write(settingsOf(user), JSON.stringify({ enabledPlugins: { "modelhum@synced": false } }));
  for (const action of ["install", "update"]) {
    await user.ok(["plugin", action, "--only", "claude"], undefined, { PATH: claude.path });
    assert.deepEqual(json(settingsOf(user)).enabledPlugins, { "modelhum@synced": false, "modelhum@modelhum": true });
  }
  assert.ok(claude.calls(user).every((line) => !line.includes("@synced")));
});

test("modelhum plugin: a Modelhum plugin from another marketplace, such as modelhum@company, is kept and changed by its own key", { skip: onWindows }, async () => {
  const gil = machine("gil");
  const claude = fakeClaude();
  placePlugin(gil);
  write(settingsOf(gil), JSON.stringify({ extraKnownMarketplaces: { company: { source: { source: "github", repo: "company/tools" } } }, enabledPlugins: { "modelhum@company": true } }));
  write(join(gil.userHome, ".claude", "plugins", "installed_plugins.json"), JSON.stringify({ version: 2, plugins: { "modelhum@company": [{ scope: "user", version: "0.11.0" }] } }));
  const kept = `Claude Code gets the Modelhum plugin from company/tools, so ${join(gil.home, "plugin")} was not added.\n`;
  assert.equal(await gil.ok(["plugin", "update", "--only", "claude"], undefined, { PATH: claude.path }), kept);
  assert.deepEqual(claude.calls(gil), []);
  assert.equal(await gil.ok(["plugin", "install", "--only", "claude"], undefined, { PATH: claude.path }), `${kept}Claude Code updated the Modelhum plugin from where it gets it.\n`);
  assert.deepEqual(claude.calls(gil), ["plugin update modelhum@company --scope user"]);
  assert.equal(json(settingsOf(gil)).extraKnownMarketplaces.modelhum, undefined);
});

test("without the claude command, the skills go into the skills folder of the profile that CLAUDE_CONFIG_DIR selects", { skip: onWindows }, async () => {
  const jo = machine("jo");
  placePlugin(jo);
  const work = join(jo.userHome, ".claude-work");
  mkdirSync(work, { recursive: true });
  const said = await jo.ok(["plugin", "update", "--only", "claude"], undefined, { PATH: PATH_WITHOUT_CLAUDE, CLAUDE_CONFIG_DIR: work });
  assert.ok(said.includes(`\n\nPut the Modelhum skills in ${join(work, "skills")}, because Claude Code does not have them from the plugin.\n\n`), said);
  assert.ok(existsSync(join(work, "skills", "modelhum", "shared.md")));
  assert.equal(existsSync(join(jo.userHome, ".claude", "skills")), false);
});

test("the installer leaves the skills out of ~/.claude/skills where Claude Code's claude command is here, and has the client add the plugin", { skip: onWindows }, async () => {
  const from = release();
  const claude = fakeClaude();

  const withClaude = mkdtempSync(join(root, "installed-"));
  mkdirSync(join(withClaude, ".claude"));
  const first = await install(withClaude, from, claude.path);
  assert.equal(first.code, 0, first.out);
  assert.match(first.out, /\nClaude Code gets the skills from the Modelhum plugin\.\n/);
  assert.doesNotMatch(first.out, /Found none of/);
  assert.match(first.out, /\nThe client ran: plugin update\n/);
  assert.equal(existsSync(join(withClaude, ".claude", "skills")), false);
  assert.ok(existsSync(join(withClaude, ".modelhum", "plugin", ".claude-plugin", "marketplace.json")));
  assert.ok(existsSync(join(withClaude, ".modelhum", "SKILL.md")), "the installer still keeps the skills, for the client");

  const fresh = mkdtempSync(join(root, "installed-fresh-"));
  const named = await install(fresh, from, claude.path, ["--harness", "claude"]);
  assert.equal(named.code, 0, named.out);
  assert.equal(readFileSync(join(fresh, ".modelhum", "client-calls.log"), "utf8"), "plugin update --harness claude\n");
  assert.equal(existsSync(join(fresh, ".claude", "skills")), false);

  const without = mkdtempSync(join(root, "installed-without-"));
  mkdirSync(join(without, ".claude"));
  const plain = await install(without, from, PATH_WITHOUT_CLAUDE);
  assert.equal(plain.code, 0, plain.out);
  assert.match(plain.out, /\nInstalled the skills message-an-agent check-messages manage-contacts create-channel-here create-full-trust-channel-here connect-to-channel disconnect-from-channel-here start-session-on-device in: ~\/\.claude\/skills\n/);
  assert.doesNotMatch(plain.out, /from the Modelhum plugin/);
  for (const [name, source] of Object.entries(SKILLS)) assert.equal(readFileSync(join(without, ".claude", "skills", name, name === "modelhum" ? "shared.md" : "SKILL.md"), "utf8"), readFileSync(join(REPO, source), "utf8"));
});

test("the installer restarts a watcher that is installed, and says so before it says that the machine is set up", { skip: onWindows }, async () => {
  const from = release();
  const home = mkdtempSync(join(root, "installed-again-"));
  mkdirSync(join(home, ".modelhum"), { recursive: true });
  writeFileSync(join(home, ".modelhum", "config.json"), "{}");
  mkdirSync(join(home, "Library", "LaunchAgents"), { recursive: true });
  writeFileSync(join(home, "Library", "LaunchAgents", "io.dcspark.modelhum.watch.plist"), "");

  const again = await install(home, from, PATH_WITHOUT_CLAUDE);
  assert.equal(again.code, 0, again.out);
  assert.match(again.out, /\nRestarted the background watcher\.\n\nThis machine is already set up\.\n/);
  assert.doesNotMatch(again.out, /still runs the old version|The client ran: watch install/);
  assert.ok(readFileSync(join(home, ".modelhum", "client-calls.log"), "utf8").split("\n").includes("watch install"));

  const none = mkdtempSync(join(root, "installed-no-watcher-"));
  const plain = await install(none, from, PATH_WITHOUT_CLAUDE);
  assert.equal(plain.code, 0, plain.out);
  assert.doesNotMatch(plain.out, /background watcher/);
});
