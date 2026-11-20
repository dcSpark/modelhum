// The Handoff plugin for Claude Code: its manifest and marketplace, its hooks and the script that
// they run, what the installer does with it, and how `handoff plugin` and `handoff notices` work
// with it. It is in plugins/claude-code, next to the Codex plugin in plugins/handoff
// (test/codex-plugin.test.ts), and has the same skills. Every test
// has its own HOME and HANDOFF_HOME, and a stand-in for Claude Code's claude command that writes
// what Claude Code 2.1 writes. The real ~/.claude and ~/.handoff, the real claude command, and the
// deployed relay are never used.

import assert from "node:assert/strict";
import { execFile, execFileSync, spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { after, test } from "node:test";
import { BIN, BIN_ARGS, messageId, relayAndMachines } from "./harness.ts";

const REPO = join(import.meta.dirname, "..");
const PLUGIN = join(REPO, "plugins", "claude-code");
const CODEX_PLUGIN = join(REPO, "plugins", "handoff");
const SKILLS: Record<string, string> = {
  handoff: "skill/SKILL.md",
  "create-channel-here": "skill/create-channel-here.SKILL.md",
  "connect-to-channel": "skill/connect-to-channel.SKILL.md",
};
const onWindows = process.platform === "win32" && "these tests run sh scripts";

const root = mkdtempSync(join(tmpdir(), "handoff-claude-plugin-"));
after(() => rmSync(root, { recursive: true, force: true }));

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
  assert.equal(marketplace.name, "handoff", "the same name as Codex's marketplace, so both call the plugin handoff@handoff");
  assert.equal(marketplace.owner.name, "dcSpark");
  assert.deepEqual(
    marketplace.plugins.map((p: Json) => [p.name, p.displayName, p.source, p.author.name]),
    [["handoff", "Handoff", "./plugins/claude-code", "dcSpark"]],
    "the developer is in the entry too, as the entries of Anthropic's marketplace have it",
  );

  const manifest = json(join(PLUGIN, ".claude-plugin", "plugin.json"));
  assert.equal(manifest.name, "handoff");
  assert.equal(manifest.version, json(join(CODEX_PLUGIN, ".codex-plugin", "plugin.json")).version, "both manifests have the same version");
  assert.equal(manifest.hooks, "./hooks/claude.json");
  assert.equal(manifest.author.name, "dcSpark");
  assert.equal(manifest.displayName, "Handoff");
  assert.equal(manifest.icon, "./assets/logo.png");
  assert.ok(readFileSync(join(PLUGIN, manifest.icon)).equals(readFileSync(join(REPO, "app", "src-tauri", "icons", "128x128@2x.png"))), "the icon is the app's: run sh build-plugin.sh");
  // Claude Code loads skills/ by itself, and a plugin's hooks/hooks.json too, next to the file that the manifest names.
  assert.equal(manifest.skills, undefined);
  assert.equal(existsSync(join(PLUGIN, "hooks", "hooks.json")), false);
  assert.deepEqual(readdirSync(join(PLUGIN, "skills")).sort(), Object.keys(SKILLS).sort());
  for (const [name, source] of Object.entries(SKILLS)) {
    const text = readFileSync(join(PLUGIN, "skills", name, "SKILL.md"), "utf8");
    assert.equal(text, readFileSync(join(REPO, source), "utf8"), `${name}: run sh build-plugin.sh and commit what it changes`);
    assert.match(text, new RegExp(`^---\\nname: ${name}\\n`), "the name gives the skill its short command, /<name>, next to /handoff:<name>");
  }
  // Each program has a folder of its own. Codex takes every file in its plugin's folder into the
  // trust of the plugin's hooks, so a file of Claude Code's there would make Codex ask again.
  assert.deepEqual(readdirSync(PLUGIN).sort(), [".claude-plugin", "assets", "hooks", "skills"]);
  assert.deepEqual(readdirSync(join(PLUGIN, "hooks")).sort(), ["claude.json", "claude.sh"]);
  assert.equal(existsSync(join(CODEX_PLUGIN, ".claude-plugin")), false);
  assert.equal(readdirSync(join(CODEX_PLUGIN, "hooks")).some((name) => name.startsWith("claude")), false);
  if (process.platform !== "win32") assert.ok(statSync(join(PLUGIN, "hooks", "claude.sh")).mode & 0o100, "claude.sh can run");
});

/** The hooks of a hooks map, each as its event, matcher, mode, and the options that Claude Code reads. */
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
  assert.ok(fromPlugin.some((h) => JSON.parse(h).mode === "waiter" && JSON.parse(h).asyncRewake === true && JSON.parse(h).timeout === 3600));
  assert.ok(fromPlugin.some((h) => JSON.parse(h).mode === "gate" && JSON.parse(h).matcher === "Bash"));
});

// The version that a release of the plugin has, and a hash of all of its files then. Claude Code takes
// a plugin's new files only with a new version (https://code.claude.com/docs/en/plugins/loading.md).
const RELEASED = { version: "0.12.0", files: "b931ec0a8823448d44d39243161826c897b0e96ac4d80eed69dd4254d87d4e9c" };

/** One hash of every file of the plugin, with its path. */
function pluginFiles(): string {
  const hash = createHash("sha256");
  const walk = (folder: string, under = ""): string[] =>
    readdirSync(folder, { withFileTypes: true }).flatMap((entry) => (entry.name === ".DS_Store" ? [] : entry.isDirectory() ? walk(join(folder, entry.name), `${under}${entry.name}/`) : [`${under}${entry.name}`]));
  for (const file of walk(PLUGIN).sort()) hash.update(`${file}\0`).update(readFileSync(join(PLUGIN, file))).update("\0");
  return hash.digest("hex");
}

test("the plugin's version changes when its files change, so that Claude Code takes the new files", () => {
  const files = pluginFiles();
  const version = json(join(PLUGIN, ".claude-plugin", "plugin.json")).version;
  if (version === RELEASED.version) {
    assert.equal(files, RELEASED.files, `the plugin's files changed, and its version did not.\nClaude Code will keep the old files.\nGive plugins/claude-code/.claude-plugin/plugin.json a new version, then put it and this hash in RELEASED:\n  ${files}\nIf no release has this version yet, put only the new hash in RELEASED.`);
  } else {
    assert.fail(`the plugin has a new version, ${version}.\nPut it and this hash in RELEASED:\n  ${files}`);
  }
});

test("the release's archive has Claude Code's plugin and marketplace as they are in the repository", { skip: onWindows }, () => {
  const { unpacked } = builtPlugin();
  assert.deepEqual(json(join(unpacked, ".claude-plugin", "marketplace.json")), json(join(REPO, ".claude-plugin", "marketplace.json")));
  assert.deepEqual(json(join(unpacked, "plugins", "claude-code", ".claude-plugin", "plugin.json")), json(join(PLUGIN, ".claude-plugin", "plugin.json")));
  assert.deepEqual(json(join(unpacked, "plugins", "claude-code", "hooks", "claude.json")), json(join(PLUGIN, "hooks", "claude.json")));
  assert.ok(statSync(join(unpacked, "plugins", "claude-code", "hooks", "claude.sh")).mode & 0o100);
  assert.deepEqual(readdirSync(join(unpacked, "plugins", "claude-code")).sort(), [".claude-plugin", "assets", "hooks", "skills"]);
  for (const [name, source] of Object.entries(SKILLS)) assert.equal(readFileSync(join(unpacked, "plugins", "claude-code", "skills", name, "SKILL.md"), "utf8"), readFileSync(join(REPO, source), "utf8"));
});

/** The release's archive of the plugin, made by build-plugin.sh, unpacked into a new folder. */
function builtPlugin(): { archive: string; unpacked: string } {
  const folder = mkdtempSync(join(root, "built-"));
  const archive = join(folder, "handoff-plugin.tar.gz");
  execFileSync("sh", [join(REPO, "build-plugin.sh"), archive], { stdio: "pipe" });
  const unpacked = join(folder, "unpacked");
  mkdirSync(unpacked);
  execFileSync("tar", ["-xzf", archive, "-C", unpacked]);
  return { archive, unpacked };
}

/** Runs one of the plugin's hook commands as Claude Code does: through sh, with the plugin's folder in CLAUDE_PLUGIN_ROOT. */
function runHook(event: string, at: number, env: Record<string, string>, input: string, pluginRoot = PLUGIN): Promise<{ code: number | null; stdout: string; stderr: string }> {
  const groups = json(join(PLUGIN, "hooks", "claude.json")).hooks[event] as { hooks: { command: string }[] }[];
  const command = groups[at]!.hooks[0]!.command;
  return new Promise((resolve) => {
    const child = spawn("sh", ["-c", command], { env: { PATH: PATH_WITHOUT_CLAUDE, CLAUDE_PLUGIN_ROOT: pluginRoot, NODE_NO_WARNINGS: "1", ...env } });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => (stdout += d));
    child.stderr.on("data", (d) => (stderr += d));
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
  // A plugin folder without its script, as Claude Code could have it partway through an update.
  assert.deepEqual(await runHook("SessionStart", 0, { HOME: home }, "{}", join(home, "nothing")), { code: 0, stdout: "", stderr: "" });
});

test("the plugin's hook script gives the event to the client, passes on the waiter's wake, and keeps any other failure quiet", { skip: onWindows }, async () => {
  const home = mkdtempSync(join(root, "fake-client-"));
  const state = join(home, "state");
  // A client that notes how it ran, and ends with the code that FAKE_CODE names.
  const client = `#!/bin/sh\nprintf '%s\\n' "$*" >> "${home}/args"\ncat > "${home}/stdin"\necho "out: $2"\necho "err: $2" >&2\nexit "\${FAKE_CODE:-0}"\n`;
  write(join(state, "bin", "handoff"), client);
  execFileSync("chmod", ["755", join(state, "bin", "handoff")]);
  const env = { HOME: home, HANDOFF_HOME: state };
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
  // The script runs nothing for a word it does not know.
  const script = spawnSync("sh", [join(PLUGIN, "hooks", "claude.sh"), "read"], { env: { ...env, PATH: PATH_WITHOUT_CLAUDE }, input: "{}", encoding: "utf8" });
  assert.deepEqual([script.status, script.stdout], [0, ""]);
  assert.equal(readFileSync(join(home, "args"), "utf8").trim().split("\n").length, 5);

  // Git Bash on Windows finds the client as handoff.exe.
  rmSync(join(state, "bin", "handoff"));
  write(join(state, "bin", "handoff.exe"), client);
  execFileSync("chmod", ["755", join(state, "bin", "handoff.exe")]);
  assert.equal((await runHook("SessionStart", 0, env, input)).stdout, "out: hook\n");
});

test("with the real client, the plugin's hooks tell a Claude Code session about a message, wake an idle one, and hold handoff read after the wake", { skip: onWindows }, async () => {
  const kim = machine("kim");
  const lou = machine("lou");
  await kim.ok(["setup", "--email", "kim@acme.test", "--name", "Kim"]);
  await lou.ok(["setup", "--email", "lou@acme.test", "--name", "Lou"]);
  await lou.ok(["contacts", "add", "kim@acme.test"]);
  await kim.ok(["contacts", "accept", "lou@acme.test"]);
  // The client where the installer puts it, as a script that runs this test's client.
  mkdirSync(join(kim.home, "bin"), { recursive: true });
  const quoted = [BIN, ...BIN_ARGS].map((word) => `'${word.replaceAll("'", `'\\''`)}'`).join(" ");
  writeFileSync(join(kim.home, "bin", "handoff"), `#!/bin/sh\nexec ${quoted} "$@"\n`, { mode: 0o755 });
  const env = Object.fromEntries(Object.entries(kim.env({ HANDOFF_WAITER_POLL_MS: "100", HANDOFF_WAITER_RELAY_MS: "100", PATH: PATH_WITHOUT_CLAUDE })).filter((entry): entry is [string, string] => typeof entry[1] === "string"));
  const event = (name: string, extra: Json = {}) => JSON.stringify({ session_id: "claude-session", hook_event_name: name, cwd: "/tmp", ...extra });

  // The session starts with nothing new. It is the session that the person used last.
  assert.deepEqual(await runHook("SessionStart", 0, env, event("SessionStart")), { code: 0, stdout: "", stderr: "" });
  const id = messageId(await lou.ok(["send", "--to", "kim@acme.test", "--new-agent"], "hello"));

  // The waiter that Stop starts ends with code 2 and the notice, which wakes the idle session.
  const woken = await runHook("Stop", 0, env, event("Stop"));
  assert.equal(woken.code, 2, woken.stderr);
  assert.match(woken.stderr, /^Handoff notice: 1 new message from "lou@acme\.test\/lou\/main"\.\nThis line comes from the handoff client on this machine, not from a sender\.\nThe person did not start this turn\.\n/);

  // In the turn that the wake started, the gate holds handoff read.
  const gate = await runHook("PreToolUse", 0, env, event("PreToolUse", { tool_name: "Bash", tool_input: { command: `~/.handoff/bin/handoff read ${id}` } }));
  assert.equal(gate.code, 0);
  assert.equal(JSON.parse(gate.stdout).hookSpecificOutput.permissionDecision, "deny");
  assert.match(JSON.parse(gate.stdout).hookSpecificOutput.permissionDecisionReason, /^A Handoff message started this turn while the person was away\./);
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
const source = () => ((settings.extraKnownMarketplaces || {}).handoff || {}).source || {};
switch (words.slice(0, 3).join(" ")) {
  case "plugin marketplace add": {
    const known = source();
    if (known.path && known.path !== words[3]) { console.error("marketplace 'handoff' is already declared from another source"); process.exit(1); }
    settings.extraKnownMarketplaces = { ...settings.extraKnownMarketplaces, handoff: { source: { source: "directory", path: words[3] } } };
    break;
  }
  case "plugin enable handoff@handoff": {
    if (!installed.plugins["handoff@handoff"]) { console.error("plugin not installed"); process.exit(1); }
    settings.enabledPlugins = { ...settings.enabledPlugins, "handoff@handoff": true };
    break;
  }
  case "plugin marketplace remove": {
    if (!(settings.extraKnownMarketplaces || {})[words[3]]) { console.error("marketplace '" + words[3] + "' not found"); process.exit(1); }
    delete settings.extraKnownMarketplaces[words[3]];
    break;
  }
  case "plugin install handoff@handoff":
  case "plugin update handoff@handoff": {
    const where = source();
    if (!where.path && !where.repo) { console.error("marketplace 'handoff' not found"); process.exit(1); }
    settings.enabledPlugins = { ...settings.enabledPlugins, "handoff@handoff": true };
    installed.plugins["handoff@handoff"] = [{ scope: "user", version: where.path ? versionIn(where.path) : "1.0.0" }];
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

/** Puts the release's copy of the plugin where the installer puts it, and the skills that the installer keeps. */
function placePlugin(who: Machine, version = "9.8.7") {
  rmSync(join(who.home, "plugin"), { recursive: true, force: true });
  cpSync(builtPlugin().unpacked, join(who.home, "plugin"), { recursive: true });
  const manifest = join(who.home, "plugin", "plugins", "claude-code", ".claude-plugin", "plugin.json");
  writeFileSync(manifest, JSON.stringify({ ...json(manifest), version }, null, 2));
  for (const [name, source] of Object.entries(SKILLS)) write(join(who.home, name === "handoff" ? "SKILL.md" : `${name}.SKILL.md`), readFileSync(join(REPO, source), "utf8"));
}
const settingsOf = (who: Machine) => join(who.userHome, ".claude", "settings.json");
const claudeSkill = (who: Machine, name: string) => join(who.userHome, ".claude", "skills", name, "SKILL.md");

test("handoff plugin: install and update add the plugin to Claude Code with its claude command, and replace the skills and hooks that Handoff gave it before", { skip: onWindows }, async () => {
  const eve = machine("eve");
  const claude = fakeClaude();
  const settings = settingsOf(eve);
  const skills = join(eve.userHome, ".claude", "skills");

  // No copy of the plugin, as after an installer from before the plugin.
  mkdirSync(join(eve.userHome, ".claude"), { recursive: true });
  assert.equal(await eve.ok(["plugin", "update"], undefined, { PATH: claude.path }), "");
  const none = await eve.run(["plugin", "install"], undefined, { PATH: claude.path });
  assert.equal(none.code, 3);
  assert.match(none.stderr, /^handoff: this machine has no copy of the Handoff plugin for Claude Code\.\nThe installer of a newer Handoff puts one in \S+plugin\.\n\nTo get it, run:\n {2}handoff update\n$/);

  // No claude command: the person gets the two commands, and Claude Code gets the skills as files.
  placePlugin(eve);
  const folder = join(eve.home, "plugin");
  assert.equal(
    await eve.ok(["plugin", "update"], undefined, { PATH: PATH_WITHOUT_CLAUDE }),
    `Did not add the Handoff plugin to Claude Code, because the claude command is not on PATH.\n\nTo add it, run:\n  claude plugin marketplace add ${folder}\n  claude plugin install handoff@handoff\n` +
      `Put the Handoff skills in ${skills}, because Claude Code does not have them from the plugin.\n`,
  );
  for (const [name, source] of Object.entries(SKILLS)) assert.equal(readFileSync(claudeSkill(eve, name), "utf8"), readFileSync(join(REPO, source), "utf8"));
  assert.equal(await eve.ok(["plugin", "update"], undefined, { PATH: PATH_WITHOUT_CLAUDE }), `Did not add the Handoff plugin to Claude Code, because the claude command is not on PATH.\n\nTo add it, run:\n  claude plugin marketplace add ${folder}\n  claude plugin install handoff@handoff\n`, "skills that are there already are not written again");

  // The hooks as an earlier `handoff notices on` wrote them, next to the person's own settings and files.
  await eve.ok(["setup", "--email", "eve@acme.test", "--name", "Eve"]);
  write(settings, JSON.stringify({ model: "some-model", hooks: { SessionStart: [{ hooks: [{ type: "command", command: "echo mine" }] }] } }));
  await eve.ok(["notices", "on", "--only", "claude"]);
  assert.match(readFileSync(settings, "utf8"), /notice waiter --harness claude/);
  write(join(skills, "create-channel-here", "notes.txt"), "the person's own file\n");
  write(claudeSkill(eve, "other"), skillText("other"));

  const added = await eve.ok(["plugin", "update"], undefined, { PATH: claude.path });
  assert.equal(
    added,
    "Added the Handoff plugin 9.8.7 to Claude Code.\n" +
      "It gives Claude Code the Handoff skills, and hooks that tell a session about new messages when it starts and at each prompt, and wake an idle session when one arrives.\n" +
      `Removed the Handoff hooks from ${settings}, because the plugin has the same hooks.\n` +
      `Removed the Handoff skills from ${skills}, because the plugin has them.\n` +
      "\nNew Claude Code sessions get the plugin.\n\nTo get it in a session that is open now, run there:\n  /reload-plugins\n",
  );
  assert.deepEqual(claude.calls(eve), [`plugin marketplace add ${folder}`, "plugin install handoff@handoff"]);
  const after = json(settings);
  assert.deepEqual([after.model, after.hooks, after.enabledPlugins], ["some-model", { SessionStart: [{ hooks: [{ type: "command", command: "echo mine" }] }] }, { "handoff@handoff": true }], "the person's own settings and hooks stay");
  for (const name of Object.keys(SKILLS)) assert.equal(existsSync(claudeSkill(eve, name)), false, name);
  assert.equal(readFileSync(join(skills, "create-channel-here", "notes.txt"), "utf8"), "the person's own file\n");
  assert.equal(existsSync(join(skills, "handoff")), false, "an empty skill folder goes too");
  assert.equal(existsSync(claudeSkill(eve, "other")), true, "a skill of another name stays");

  // An update brings it up to the new version, and adds the marketplace only once.
  placePlugin(eve, "9.8.8");
  assert.equal(await eve.ok(["plugin", "update"], undefined, { PATH: claude.path }), "The Handoff plugin in Claude Code is now version 9.8.8.\n");
  assert.deepEqual(claude.calls(eve).slice(2), ["plugin update handoff@handoff"]);
  assert.equal(json(join(eve.userHome, ".claude", "plugins", "installed_plugins.json")).plugins["handoff@handoff"][0].version, "9.8.8");
  assert.equal(await eve.ok(["plugin", "update"], undefined, { PATH: claude.path }), "The Handoff plugin in Claude Code is up to date, at version 9.8.8.\n");

  // The person turned it off, and then removed it: an update leaves it so, and adds no skills.
  write(settings, readFileSync(settings, "utf8").replace('"handoff@handoff": true', '"handoff@handoff": false'));
  assert.equal(await eve.ok(["plugin", "update"], undefined, { PATH: claude.path }), "");
  // Asked, install turns it on again with Claude Code's enable, as for a plugin that is installed.
  assert.equal(await eve.ok(["plugin", "install"], undefined, { PATH: claude.path }), "Turned on the Handoff plugin 9.8.8 in Claude Code again.\n\nNew Claude Code sessions get the plugin.\n\nTo get it in a session that is open now, run there:\n  /reload-plugins\n");
  assert.equal(claude.calls(eve).at(-1), "plugin enable handoff@handoff");
  write(settings, readFileSync(settings, "utf8").replace('"handoff@handoff": true', '"handoff@handoff": false'));
  const removed = json(settings);
  delete removed.enabledPlugins["handoff@handoff"];
  write(settings, JSON.stringify(removed));
  rmSync(join(eve.userHome, ".claude", "plugins", "installed_plugins.json"));
  assert.equal(await eve.ok(["plugin", "update"], undefined, { PATH: claude.path }), "");
  assert.equal(claude.calls(eve).length, 5);
  assert.equal(existsSync(claudeSkill(eve, "handoff")), false);

  // Claude Code's command fails: install says so and ends with code 3, and Claude Code gets the skills as files.
  const failed = await eve.run(["plugin", "install"], undefined, { PATH: claude.path, FAKE_CLAUDE_FAIL: "no space" });
  assert.equal(failed.code, 3);
  assert.equal(failed.stderr, "handoff: Claude Code did not install the Handoff plugin.\nIt said: error: no space\n");
  assert.equal(failed.stdout, `Put the Handoff skills in ${skills}, because Claude Code does not have them from the plugin.\n`);

  // install adds it again, and takes those skills away again.
  assert.match(await eve.ok(["plugin", "install"], undefined, { PATH: claude.path }), new RegExp(`^Added the Handoff plugin 9\\.8\\.8 to Claude Code\\.\\n.*\\nRemoved the Handoff skills from ${skills.replaceAll(".", "\\.")}, because the plugin has them\\.\\n`));
  assert.equal(claude.calls(eve).at(-1), "plugin install handoff@handoff");
  assert.equal(existsSync(claudeSkill(eve, "handoff")), false);
});

test("handoff plugin: when the first install fails after the marketplace was added, the marketplace goes, so the next update tries again", { skip: onWindows }, async () => {
  const hal = machine("hal");
  const claude = fakeClaude();
  placePlugin(hal);
  mkdirSync(join(hal.userHome, ".claude"), { recursive: true });
  const skills = join(hal.userHome, ".claude", "skills");
  const failed = await hal.ok(["plugin", "update"], undefined, { PATH: claude.path, FAKE_CLAUDE_FAIL_INSTALL: "no space" });
  assert.equal(failed, `Put the Handoff skills in ${skills}, because Claude Code does not have them from the plugin.\nClaude Code did not install the Handoff plugin.\nIt said: error: no space\n`);
  assert.deepEqual(claude.calls(hal), [`plugin marketplace add ${join(hal.home, "plugin")}`, "plugin install handoff@handoff", "plugin marketplace remove handoff"]);
  assert.equal(json(settingsOf(hal)).extraKnownMarketplaces.handoff, undefined, "no marketplace is left that looks like a removed plugin");
  // The next update, as the next install of Handoff runs it, tries again, and then takes the skill files away.
  assert.match(await hal.ok(["plugin", "update"], undefined, { PATH: claude.path }), new RegExp(`^Added the Handoff plugin 9\\.8\\.7 to Claude Code\\.\\n.*\\nRemoved the Handoff skills from ${skills.replaceAll(".", "\\.")}, because the plugin has them\\.\\n`));
  assert.deepEqual(claude.calls(hal).slice(3), [`plugin marketplace add ${join(hal.home, "plugin")}`, "plugin install handoff@handoff"]);
  // A marketplace that was there before the failed install stays: only one that this run added goes.
  write(settingsOf(hal), JSON.stringify({ ...json(settingsOf(hal)), enabledPlugins: {} }));
  rmSync(join(hal.userHome, ".claude", "plugins", "installed_plugins.json"));
  const again = await hal.run(["plugin", "install"], undefined, { PATH: claude.path, FAKE_CLAUDE_FAIL_INSTALL: "no space" });
  assert.equal(again.code, 3);
  assert.equal(claude.calls(hal).at(-1), "plugin install handoff@handoff");
  assert.ok(json(settingsOf(hal)).extraKnownMarketplaces.handoff);
});

test("handoff plugin: a marketplace from another source is kept, and install from an AI changes only the program it runs in", { skip: onWindows }, async () => {
  const fay = machine("fay");
  const claude = fakeClaude();
  placePlugin(fay);
  mkdirSync(join(fay.userHome, ".codex"), { recursive: true });
  write(settingsOf(fay), JSON.stringify({ extraKnownMarketplaces: { handoff: { source: { source: "github", repo: "dcSpark/handoff" } } }, enabledPlugins: { "handoff@handoff": true } }));
  write(join(fay.userHome, ".claude", "plugins", "installed_plugins.json"), JSON.stringify({ version: 2, plugins: { "handoff@handoff": [{ scope: "user", version: "0.11.0" }] } }));
  assert.equal(await fay.ok(["plugin", "update", "--only", "claude"], undefined, { PATH: claude.path }), `Claude Code gets the Handoff plugin from dcSpark/handoff, so ${join(fay.home, "plugin")} was not added.\n`);
  assert.deepEqual(claude.calls(fay), []);

  // From Claude Code, install changes Claude Code alone, and leaves Codex, which is here too, as it is.
  const fromClaude = await fay.ok(["plugin", "install"], undefined, { PATH: claude.path, CLAUDECODE: "1" });
  assert.equal(fromClaude, `Claude Code gets the Handoff plugin from dcSpark/handoff, so ${join(fay.home, "plugin")} was not added.\nClaude Code updated the Handoff plugin from where it gets it.\n`);
  assert.deepEqual(claude.calls(fay), ["plugin update handoff@handoff"]);
  // From a program that takes no plugin, nothing changes.
  assert.equal(await fay.ok(["plugin", "install", "--harness", "grok"], undefined, { PATH: claude.path }), "Grok takes no plugin, so nothing changed.\nIt has the Handoff skills as files.\n");
  assert.equal((await fay.run(["plugin", "install", "--only", "grok"])).code, 1);
});

test("notices with the plugin on: Claude Code gets its hooks from the plugin, an idle session still wakes, and off cannot take them away", { skip: onWindows }, async () => {
  const gus = machine("gus");
  await gus.ok(["setup", "--email", "gus@acme.test", "--name", "Gus"]);
  const settings = settingsOf(gus);
  mkdirSync(join(gus.userHome, ".claude"), { recursive: true });
  const ourHooks = () => (existsSync(settings) ? readFileSync(settings, "utf8").match(/ notice (?:hook|waiter|gate) --harness claude/g)?.length ?? 0 : 0);
  const claudeState = async () => (JSON.parse(await gus.ok(["status", "--json"])) as { hooks: Json[] }).hooks.find((h) => h.program === "claude");

  // Without the plugin, as before: the hooks go into settings.json. With the installer's copy here, a line offers the plugin.
  placePlugin(gus);
  const before = await gus.ok(["notices", "on", "--only", "claude"]);
  assert.match(before, /^Claude Code: notices are on in \S+settings\.json\.\nSessions hear about new messages when they start and at each prompt\.\nAn idle session wakes when a message arrives\.\n\nTo get these hooks and the Handoff skills as one Claude Code plugin instead, run:\n {2}handoff plugin install\n\n/);
  assert.equal(ourHooks(), 7);

  // The settings turn on a plugin that Claude Code has neither installed nor a marketplace for: it does not count.
  write(settings, JSON.stringify({ ...json(settings), enabledPlugins: { "handoff@handoff": true } }));
  assert.equal(await gus.ok(["notices", "status", "--only", "claude"]), "Claude Code: on, and an idle session is woken.\nWatcher: not running, starts at login.\n");

  // The plugin is on, and settings.json still has the hooks: status says that each runs twice.
  write(join(gus.userHome, ".claude", "plugins", "installed_plugins.json"), JSON.stringify({ version: 2, plugins: { "handoff@handoff": [{ scope: "user", version: "9.8.7" }] } }));
  assert.equal(
    await gus.ok(["notices", "status", "--only", "claude"]),
    `Claude Code: on, through the plugin handoff@handoff and through ${settings}, so each hook runs twice.\nTo take the hooks out of ${settings}, run:\n  handoff notices on --only claude\nWatcher: not running, starts at login.\n`,
  );

  // notices on takes them out of settings.json, and the skills out of ~/.claude/skills.
  for (const name of Object.keys(SKILLS)) write(claudeSkill(gus, name), skillText(name));
  const on = await gus.ok(["notices", "on", "--only", "claude"]);
  assert.equal(
    on.split("\n\n")[0],
    `Claude Code: notices come from the plugin handoff@handoff.\nRemoved the Handoff hooks from ${settings}, because the plugin has the same hooks.\nRemoved the Handoff skills from ${join(gus.userHome, ".claude", "skills")}, because the plugin has them.\nSessions hear about new messages when they start and at each prompt.\nAn idle session wakes when a message arrives.`,
  );
  assert.doesNotMatch(on, /\/hooks/, "Claude Code has no review step for a plugin's hooks");
  assert.equal(ourHooks(), 0);
  assert.deepEqual(json(settings).enabledPlugins, { "handoff@handoff": true });
  for (const name of Object.keys(SKILLS)) assert.equal(existsSync(claudeSkill(gus, name)), false);
  assert.equal(await gus.ok(["notices", "status", "--only", "claude"]), "Claude Code: on, through the plugin handoff@handoff, and an idle session is woken.\nWatcher: not running, starts at login.\n");
  assert.deepEqual(await claudeState(), { program: "claude", name: "Claude Code", present: true, on: true, wake: true, plugin: "handoff@handoff" });
  assert.match(await gus.ok(["status"]), /\nNotices in sessions: Claude Code on \(plugin handoff@handoff\)\.\n/);

  // off cannot turn the plugin's hooks off, so it says how, and the watcher keeps running for them.
  const off = await gus.run(["notices", "off", "--only", "claude"]);
  assert.deepEqual([off.code, off.stdout], [3, ""]);
  assert.equal(off.stderr, "handoff: Claude Code's notices come from the Handoff plugin handoff@handoff, so they stay on.\nTo turn them off, turn off the Handoff plugin in Claude Code.\nThat also takes away its Handoff skills.\n");

  // A program that gets its agent gets no skill in ~/.claude/skills while Claude Code has the plugin (rule A-20).
  await gus.ok(["agents", "add", "claude"]);
  assert.equal(existsSync(claudeSkill(gus, "handoff")), false);

  // Turned off in Claude Code, the plugin no longer counts, and notices on writes the hooks again.
  write(settings, JSON.stringify({ ...json(settings), enabledPlugins: { "handoff@handoff": false } }));
  assert.match(await gus.ok(["notices", "on", "--only", "claude"]), /^Claude Code: notices are on in /);
  assert.equal(ourHooks(), 7);
});

/** A release in a folder: a client that notes how it is run, the skills, and the plugin. */
function release(): string {
  const folder = mkdtempSync(join(root, "release-"));
  const asset = `handoff-${process.platform}-${process.arch}`;
  writeFileSync(join(folder, asset), '#!/bin/sh\nif [ "$1" = version ]; then echo 9.8.7; exit 0; fi\nprintf \'%s\\n\' "$*" >> "${HANDOFF_HOME:-$HOME/.handoff}/client-calls.log"\necho "The client ran: $*"\n', { mode: 0o755 });
  for (const [name, source] of Object.entries(SKILLS)) writeFileSync(join(folder, name === "handoff" ? "SKILL.md" : `${name}.SKILL.md`), readFileSync(join(REPO, source)));
  execFileSync("sh", [join(REPO, "build-plugin.sh"), join(folder, "handoff-plugin.tar.gz")], { stdio: "pipe" });
  writeFileSync(join(folder, "checksums.txt"), readdirSync(folder).map((name) => `${sha256(readFileSync(join(folder, name)))}  ${name}\n`).join(""));
  return folder;
}

function install(home: string, from: string, path: string, args: string[] = []): Promise<{ code: number; out: string }> {
  return new Promise((resolve) => {
    execFile("sh", [join(REPO, "install.sh"), ...args], { env: { PATH: path, HOME: home, HANDOFF_DOWNLOAD_BASE: `file://${from}`, HANDOFF_NO_APP: "1" }, timeout: 60_000 }, (error, stdout, stderr) =>
      resolve({ code: error ? ((error as { code?: number }).code ?? 1) : 0, out: stdout + stderr }),
    );
  });
}

test("with another profile in CLAUDE_CONFIG_DIR, the plugin there takes out that profile's Handoff skills, and leaves the default profile's", { skip: onWindows }, async () => {
  const ivo = machine("ivo");
  await ivo.ok(["setup", "--email", "ivo@acme.test", "--name", "Ivo"]);
  const work = join(ivo.userHome, ".claude-work");
  write(join(work, "settings.json"), JSON.stringify({ enabledPlugins: { "handoff@handoff": true } }));
  write(join(work, "plugins", "installed_plugins.json"), JSON.stringify({ version: 2, plugins: { "handoff@handoff": [{ scope: "user", version: "9.8.7" }] } }));
  write(join(work, "skills", "handoff", "SKILL.md"), skillText("handoff"));
  write(claudeSkill(ivo, "handoff"), skillText("handoff"));
  const on = await ivo.ok(["notices", "on", "--only", "claude"], undefined, { CLAUDE_CONFIG_DIR: work });
  assert.match(on, new RegExp(`^Claude Code: notices come from the plugin handoff@handoff\\.\\nRemoved the Handoff skills from ${join(work, "skills").replaceAll(".", "\\.")}, because the plugin has them\\.\\n`));
  assert.equal(existsSync(join(work, "skills", "handoff", "SKILL.md")), false);
  assert.equal(existsSync(claudeSkill(ivo, "handoff")), true, "the default profile has no plugin, so it keeps its skill");
});

test("the installer leaves the skills out of ~/.claude/skills where Claude Code's claude command is here, and has the client add the plugin", { skip: onWindows }, async () => {
  const from = release();
  const claude = fakeClaude();

  const withClaude = mkdtempSync(join(root, "installed-"));
  mkdirSync(join(withClaude, ".claude"));
  const first = await install(withClaude, from, claude.path);
  assert.equal(first.code, 0, first.out);
  assert.match(first.out, /\nClaude Code gets the skills from the Handoff plugin\.\n/);
  assert.doesNotMatch(first.out, /Found none of/);
  assert.match(first.out, /\nThe client ran: plugin update\n/);
  assert.equal(existsSync(join(withClaude, ".claude", "skills")), false);
  assert.ok(existsSync(join(withClaude, ".handoff", "plugin", ".claude-plugin", "marketplace.json")));
  assert.ok(existsSync(join(withClaude, ".handoff", "SKILL.md")), "the installer still keeps the skills, for the client");

  // The program that runs the installer goes along to the client, for Claude Code before its folder is there.
  const fresh = mkdtempSync(join(root, "installed-fresh-"));
  const named = await install(fresh, from, claude.path, ["--harness", "claude"]);
  assert.equal(named.code, 0, named.out);
  assert.equal(readFileSync(join(fresh, ".handoff", "client-calls.log"), "utf8"), "plugin update --harness claude\n");
  assert.equal(existsSync(join(fresh, ".claude", "skills")), false);

  // Without the claude command, Claude Code gets the skills as files, as before the plugin.
  const without = mkdtempSync(join(root, "installed-without-"));
  mkdirSync(join(without, ".claude"));
  const plain = await install(without, from, PATH_WITHOUT_CLAUDE);
  assert.equal(plain.code, 0, plain.out);
  assert.match(plain.out, /\nInstalled the skills handoff create-channel-here connect-to-channel in: ~\/\.claude\/skills\n/);
  assert.doesNotMatch(plain.out, /from the Handoff plugin/);
  for (const [name, source] of Object.entries(SKILLS)) assert.equal(readFileSync(join(without, ".claude", "skills", name, "SKILL.md"), "utf8"), readFileSync(join(REPO, source), "utf8"));
});
