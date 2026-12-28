import assert from "node:assert/strict";
import { execFile, execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { tomlTables } from "../plugins/chatgpt/desktop/profile.ts";
import { onPath } from "../plugins/commands.ts";
import { memoryStore } from "../relay/src/downloads.ts";
import { BIN, BIN_ARGS, commandOn, fakeShell, messageId, relayAndMachines, until } from "./harness.ts";
import { testRelease } from "./release.ts";
import { builtPlugin, pluginHash, sources as SKILLS } from "./plugin-fixture.ts";

const REPO = join(import.meta.dirname, "..");
const ICONS: Record<string, string> = {
  "assets/logo.png": "app/src-tauri/icons/128x128@2x.png",
  "assets/composer-icon.png": "app/src-tauri/icons/64x64.png",
};
const onWindows = process.platform === "win32" && "these tests run sh scripts";

const root = mkdtempSync(join(tmpdir(), "modelhum-codex-plugin-"));
after(() => rmSync(root, { recursive: true, force: true }));

const json = (file: string) => JSON.parse(readFileSync(file, "utf8")) as Record<string, any>;
const sha256 = (data: string | Buffer) => createHash("sha256").update(data).digest("hex");

const { archive, unpacked } = builtPlugin(root);
const PLUGIN = join(unpacked, "plugins/modelhum");
const VERSION = (JSON.parse(readFileSync(join(PLUGIN, ".codex-plugin", "plugin.json"), "utf8")) as { version: string }).version;

// Codex asks the person to trust the plugin's hooks again after any change to the plugin's files, also to its version.
const RELEASED = { version: "0.25.19", files: "097560bdf5e34b4a458130783e2d57a2e69964df7b0786b69c738dcee7d7cdf6" };

test("the plugin's skills and icons are copies of their one source, as build-plugin.sh makes them", () => {
  for (const [name, source] of Object.entries(SKILLS)) {
    assert.equal(readFileSync(join(PLUGIN, "skills", name, name === "modelhum" ? "shared.md" : "SKILL.md"), "utf8"), readFileSync(join(REPO, source), "utf8"), name);
  }
  for (const [copy, source] of Object.entries(ICONS)) {
    assert.ok(readFileSync(join(PLUGIN, copy)).equals(readFileSync(join(REPO, source))), copy);
  }
  assert.deepEqual(readdirSync(join(PLUGIN, "skills", "modelhum")), ["shared.md"]);
  assert.deepEqual(readdirSync(join(PLUGIN, "skills")).sort(), Object.keys(SKILLS).sort(), "the plugin has the Modelhum skills and no others");
});

test("the marketplace lists the plugin as Codex reads a marketplace, and the manifest has what Codex asks for", () => {
  const marketplace = json(join(REPO, ".agents", "plugins", "marketplace.json"));
  assert.equal(marketplace.name, "modelhum");
  assert.equal(marketplace.interface.displayName, "Modelhum");
  assert.deepEqual(marketplace.plugins, [
    { name: "modelhum", source: { source: "git-subdir", url: "https://github.com/dcSpark/modelhum.git", ref: "desktop-plugins", path: "./plugins/modelhum" }, policy: { installation: "AVAILABLE", authentication: "ON_INSTALL" }, category: "Productivity" },
  ]);

  const manifest = json(join(PLUGIN, ".codex-plugin", "plugin.json"));
  assert.equal(manifest.name, "modelhum");
  assert.match(manifest.version, /^\d+\.\d+\.\d+$/);
  assert.equal(manifest.skills, "./skills/");
  // Codex's hooks have a file of their own, which the manifest names. A plugin's hooks/hooks.json
  // is what Claude Code loads by itself, so there is none.
  assert.equal(manifest.hooks, "./hooks/codex.json");
  assert.equal(existsSync(join(PLUGIN, "hooks", "hooks.json")), false);
  assert.equal(manifest.author.name, "dcSpark");
  assert.ok(manifest.description.length > 0 && manifest.description.length <= 4000);
  const face = manifest.interface;
  assert.equal(face.displayName, "Modelhum");
  assert.ok(face.shortDescription.length <= 30, "Codex takes at most 30 characters");
  assert.ok(face.longDescription.length <= 4000);
  assert.equal(face.developerName, "dcSpark");
  assert.equal(typeof face.category, "string");
  assert.ok(Array.isArray(face.capabilities));
  assert.ok(face.defaultPrompt.length >= 1 && face.defaultPrompt.length <= 3, "Codex shows at most three prompts");
  for (const prompt of face.defaultPrompt) assert.ok(prompt.length <= 128, prompt);
  assert.match(face.brandColor, /^#[0-9A-F]{6}$/i);
  for (const image of [face.logo, face.composerIcon]) {
    assert.match(image, /^\.\/assets\/[a-z-]+\.png$/);
    assert.ok(existsSync(join(PLUGIN, image)), image);
  }
});

test("the plugin's hooks run its script at the start of a session and at each prompt, within five seconds", () => {
  const hooks = json(join(PLUGIN, "hooks", "codex.json")).hooks as Record<string, { matcher?: string; hooks: Record<string, unknown>[] }[]>;
  assert.deepEqual(Object.keys(hooks), ["SessionStart", "UserPromptSubmit", "PostToolUse", "Stop"]);
  for (const groups of [hooks.SessionStart!, hooks.UserPromptSubmit!]) {
    assert.equal(groups.length, 1);
    assert.deepEqual(groups[0]!.hooks, [
      {
        type: "command",
        command: '[ ! -f "${PLUGIN_ROOT}/hooks/notice.sh" ] || sh "${PLUGIN_ROOT}/hooks/notice.sh"',
        commandWindows: 'if exist "${PLUGIN_ROOT}/hooks/notice.cmd" ("${PLUGIN_ROOT}/hooks/notice.cmd" & exit /b)',
        timeout: 5,
      },
    ]);
  }
  const tool = hooks.PostToolUse![0]!.hooks[0]!;
  assert.equal(tool.async, undefined);
  assert.equal(tool.timeout, 5);
  assert.match(String(tool.command), /notice\.sh" turn$/);
  assert.match(String(tool.commandWindows), /notice\.cmd" turn /);
  assert.match(readFileSync(join(PLUGIN, "hooks", "notice.cmd"), "utf8"), /"%client%" notice turn --harness codex/);
  const stop = hooks.Stop![0]!.hooks[0]!;
  assert.equal(stop.async, true);
  assert.equal(stop.timeout, 86400);
  assert.match(String(stop.command), /notice\.sh" waiter$/);
  assert.match(String(stop.commandWindows), /notice\.cmd" waiter /);
  assert.match(readFileSync(join(PLUGIN, "hooks", "notice.cmd"), "utf8"), /"%client%" notice waiter --harness codex/);
  if (process.platform !== "win32") assert.ok(statSync(join(PLUGIN, "hooks", "notice.sh")).mode & 0o100, "notice.sh can run");
});

test("the plugin's version changes when its files change, so that Codex's new review of the hooks comes with a new version", () => {
  const files = pluginHash(PLUGIN);
  if (VERSION === RELEASED.version) {
    assert.equal(files, RELEASED.files, `the plugin's files changed, and its version did not.\nCodex will ask people to trust its hooks again.\nGive plugins/chatgpt/desktop/.codex-plugin/plugin.json a new version, then put it and this hash in RELEASED:\n  ${files}\nIf no release has this version yet, put only the new hash in RELEASED.`);
  } else {
    assert.fail(`the plugin has a new version, ${VERSION}.\nPut it and this hash in RELEASED:\n  ${files}`);
  }
});

test("the release points to the installed copy of the desktop plugin", () => {
  const marketplace = json(join(REPO, ".agents", "plugins", "marketplace.json"));
  marketplace.plugins[0].source = { source: "local", path: "./plugins/modelhum" };
  assert.deepEqual(json(join(unpacked, ".agents", "plugins", "marketplace.json")), marketplace);
  const source = join(REPO, "plugins/chatgpt/desktop");
  assert.deepEqual(json(join(PLUGIN, ".codex-plugin/plugin.json")), json(join(source, ".codex-plugin/plugin.json")));
  assert.deepEqual(json(join(PLUGIN, ".mcp.json")), json(join(source, ".mcp.json")));
  assert.ok(statSync(join(unpacked, "plugins", "modelhum", "hooks", "mcp.sh")).mode & 0o100);
  assert.deepEqual(readdirSync(join(unpacked, "plugins", "modelhum")).sort(), [".codex-plugin", ".mcp.json", "assets", "hooks", "skills"]);
  assert.deepEqual(readdirSync(join(unpacked, "plugins")).sort(), ["claude-code", "modelhum"]);
  assert.deepEqual(readdirSync(unpacked).sort(), [".agents", ".claude-plugin", "plugins"]);
  assert.equal(readdirSync(unpacked).some((name) => name.startsWith("._")), false, "no files of macOS's own");

  const refused = (() => {
    try {
      execFileSync("sh", [join(REPO, "build-plugin.sh"), "v1.0", join(root, "x.tar.gz")], { stdio: "pipe" });
      return null;
    } catch (e) {
      return String((e as { stderr: Buffer }).stderr);
    }
  })();
  assert.match(refused ?? "", /^usage: sh build-plugin\.sh <archive> \| --release <folder>\n$/);
});


function runHook(env: Record<string, string>, input: string, event = "UserPromptSubmit"): Promise<{ code: number | null; stdout: string; stderr: string }> {
  const hooks = json(join(PLUGIN, "hooks", "codex.json")).hooks;
  const command = hooks[event][0].hooks[0].command as string;
  return new Promise((resolve) => {
    const child = spawn("sh", ["-c", command], { env: { PATH: process.env.PATH, PLUGIN_ROOT: PLUGIN, NODE_NO_WARNINGS: "1", ...env } });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8").on("data", (d) => (stdout += d));
    child.stderr.setEncoding("utf8").on("data", (d) => (stderr += d));
    child.on("close", (code) => resolve({ code, stdout, stderr }));
    // Without a client, the hook ends before it reads the event, as it should. The pipe is then
    // closed, and writing to it fails with EPIPE on Linux.
    child.stdin.on("error", () => {});
    child.stdin.end(input);
  });
}

test("without a client, the plugin's hook ends at once with code 0 and says nothing", { skip: onWindows }, async () => {
  const home = mkdtempSync(join(root, "no-client-"));
  const run = await runHook({ HOME: home }, '{"session_id":"s"}');
  assert.deepEqual(run, { code: 0, stdout: "", stderr: "" });
  const hooks = json(join(PLUGIN, "hooks", "codex.json")).hooks;
  const command = hooks.SessionStart[0].hooks[0].command as string;
  assert.equal(execFileSync("sh", ["-c", command], { env: { PATH: process.env.PATH, PLUGIN_ROOT: join(home, "nothing") }, encoding: "utf8" }), "");
});

test("the plugin's hook gives the event to the client in MODELHUM_HOME, as Codex's own hook does", { skip: onWindows }, async () => {
  const home = mkdtempSync(join(root, "fake-client-"));
  mkdirSync(join(home, "state", "bin"), { recursive: true });
  writeFileSync(join(home, "state", "bin", "modelhum"), `#!/bin/sh\nprintf '%s\\n' "$*" > "${home}/args"\ncat > "${home}/stdin"\necho "a notice"\nexit 9\n`, { mode: 0o755 });
  const run = await runHook({ HOME: home, MODELHUM_HOME: join(home, "state") }, '{"session_id":"s","hook_event_name":"UserPromptSubmit"}');
  assert.deepEqual(run, { code: 0, stdout: "a notice\n", stderr: "" }, "a client that fails does not fail the hook");
  assert.equal(readFileSync(join(home, "args"), "utf8"), "notice hook --harness codex\n");
  assert.equal(readFileSync(join(home, "stdin"), "utf8"), '{"session_id":"s","hook_event_name":"UserPromptSubmit"}');
  const tool = '{"session_id":"s","hook_event_name":"PostToolUse","turn_id":"t"}';
  await runHook({ HOME: home, MODELHUM_HOME: join(home, "state") }, tool, "PostToolUse");
  assert.equal(readFileSync(join(home, "args"), "utf8"), "notice turn --harness codex\n");
  assert.equal(readFileSync(join(home, "stdin"), "utf8"), tool);
  const stop = '{"session_id":"s","hook_event_name":"Stop"}';
  await runHook({ HOME: home, MODELHUM_HOME: join(home, "state") }, stop, "Stop");
  assert.equal(readFileSync(join(home, "args"), "utf8"), "notice waiter --harness codex\n");
  assert.equal(readFileSync(join(home, "stdin"), "utf8"), stop);
});


const { machine } = relayAndMachines();
type Machine = ReturnType<typeof machine>;

function fakeCodex(): { path: string; calls: (who: Machine) => string[] } {
  const bin = mkdtempSync(join(root, "codex-bin-"));
  writeFileSync(
    join(bin, "codex"),
    `#!/bin/sh
dir="\${CODEX_HOME:-$HOME/.codex}"
mkdir -p "$dir"
printf '%s\\n' "$*" >> "$dir/calls.log"
printf '%s\\n' "$PATH" > "$dir/path.log"
if [ -n "\${FAKE_CODEX_FAIL:-}" ]; then echo "error: $FAKE_CODEX_FAIL" >&2; exit 1; fi
if [ -n "\${FAKE_CODEX_FAIL_ADD:-}" ] && [ "$1 $2" = "plugin add" ]; then echo "error: $FAKE_CODEX_FAIL_ADD" >&2; exit 1; fi
config="$dir/config.toml"
touch "$config"
case "$1 $2 $3" in
  "plugin marketplace add")
    if grep -q '^\\[marketplaces.modelhum\\]' "$config"; then
      grep -qF "source = \\"$4\\"" "$config" && exit 0
      echo "Error: marketplace 'modelhum' is already added from a different source" >&2
      exit 1
    fi
    printf '\\n[marketplaces.modelhum]\\nlast_updated = "2026-11-20T12:00:00Z"\\nsource_type = "local"\\nsource = "%s"\\n' "$4" >> "$config" ;;
  "plugin add modelhum@modelhum")
    # Codex copies the plugin into its cache, under the version in its manifest, in place of the one it had.
    source=$(sed -n 's/^source = "\\(.*\\)"$/\\1/p' "$config" | head -n 1)
    case "$source" in https://*) source="$FAKE_CODEX_REPOSITORY" ;; esac
    version=$(sed -n 's/^  "version": "\\([^"]*\\)",$/\\1/p' "$source/plugins/modelhum/.codex-plugin/plugin.json" 2>/dev/null)
    rm -rf "$dir/plugins/cache/modelhum/modelhum"
    mkdir -p "$dir/plugins/cache/modelhum/modelhum/\${version:-unknown}"
    if grep -q '^\\[plugins."modelhum@modelhum"\\]' "$config"; then
      sed 's/^enabled = false$/enabled = true/' "$config" > "$config.new" && mv "$config.new" "$config"
    else
      printf '\\n[plugins."modelhum@modelhum"]\\nenabled = true\\n' >> "$config"
    fi ;;
  *) echo "unexpected: $*" >&2; exit 2 ;;
esac
`,
    { mode: 0o755 },
  );
  const calls = (who: Machine) => {
    const file = join(who.userHome, ".codex", "calls.log");
    return existsSync(file) ? readFileSync(file, "utf8").trim().split("\n") : [];
  };
  return { path: `${bin}:/usr/bin:/bin`, calls };
}

const NO_CODEX = "/usr/bin:/bin";

/**
 * Starts the plugin's MCP server as Codex does: the server in the file that the manifest names, in
 * its folder under the plugin, with only Codex's own variables and the ones that the server lists.
 */
function startServer(env: Record<string, string>, input: string): Promise<{ code: number | null; stdout: string; stderr: string }> {
  const file = json(join(PLUGIN, ".codex-plugin", "plugin.json")).mcpServers as string;
  const server = json(join(PLUGIN, file)).mcpServers.modelhum as { cwd: string; command: string; args: string[]; env_vars: string[] };
  const passed = Object.fromEntries(["HOME", "PATH", ...server.env_vars].flatMap((name) => (env[name] === undefined ? [] : [[name, env[name]]])));
  return new Promise((resolve) => {
    const child = spawn(server.command, server.args, { cwd: join(PLUGIN, server.cwd), env: passed });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8").on("data", (d) => (stdout += d));
    child.stderr.setEncoding("utf8").on("data", (d) => (stderr += d));
    child.on("close", (code) => resolve({ code, stdout, stderr }));
    child.stdin.on("error", () => {});
    child.stdin.end(input);
  });
}

test("the plugin's MCP server is the client's modelhum mcp, as Codex, and without a client it says so", { skip: onWindows }, async () => {
  const empty = mkdtempSync(join(root, "no-client-"));
  const missing = await startServer({ HOME: empty, PATH: NO_CODEX }, "");
  assert.deepEqual([missing.code, missing.stdout], [1, ""]);
  assert.match(missing.stderr, /^modelhum: the Modelhum MCP server did not start, because the modelhum client is not installed\.\n\nTo install it, run:\n/);

  const cora = machine("cora");
  await cora.ok(["setup", "--email", "cora@acme.test"]);
  const quoted = [BIN, ...BIN_ARGS].map((word) => `'${word.replaceAll("'", `'\\''`)}'`).join(" ");
  write(join(cora.home, "bin", "modelhum"), `#!/bin/sh\nexport MODELHUM_SENTRY_DSN=off MODELHUM_AUTO_UPDATE=off MODELHUM_SERVICE_DRY_RUN=1 NODE_NO_WARNINGS=1\nexec ${quoted} "$@"\n`);
  chmodSync(join(cora.home, "bin", "modelhum"), 0o755);
  const requests = [
    { jsonrpc: "2.0", id: 0, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "codex", version: "1" } } },
    { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "agents_add", arguments: {} } },
  ];
  const served = await startServer({ HOME: cora.userHome, PATH: NO_CODEX, MODELHUM_HOME: cora.home }, requests.map((r) => `${JSON.stringify(r)}\n`).join(""));
  assert.equal(served.code, 0, served.stderr);
  const answers = served.stdout.trim().split("\n").map((line) => JSON.parse(line) as { id: number; result: Record<string, any> });
  assert.equal(answers.find((a) => a.id === 0)!.result.serverInfo.name, "modelhum");
  const added = answers.find((a) => a.id === 1)!.result;
  assert.equal(added.isError, false, added.content[0].text);
  assert.match(added.content[0].text, /^Added the agent cora@acme\.test\/cora\/codex\.\nCommands run from Codex on this machine now act as it\./);
});

const config = (who: Machine) => join(who.userHome, ".codex", "config.toml");
const write = (file: string, text: string) => {
  mkdirSync(join(file, ".."), { recursive: true });
  writeFileSync(file, text);
};
function placePlugin(who: Machine, version?: string) {
  const placed = join(who.home, "plugin");
  rmSync(placed, { recursive: true, force: true });
  cpSync(unpacked, placed, { recursive: true });
  const manifest = join(placed, "plugins", "modelhum", ".codex-plugin", "plugin.json");
  if (version) writeFileSync(manifest, readFileSync(manifest, "utf8").replace(`"version": "${VERSION}"`, `"version": "${version}"`));
}
const sharedSkill = (who: Machine, name: string) => join(who.userHome, ".agents", "skills", name, "SKILL.md");
const modelhumSkill = (name: string) => `---\nname: ${name}\ndescription: The ${name} skill.\n---\n\n# ${name}\n`;

test("onPath passes over a file that cannot run, as a shell does, and finds the one after it", { skip: onWindows }, () => {
  const first = mkdtempSync(join(root, "path-a-"));
  const second = mkdtempSync(join(root, "path-b-"));
  writeFileSync(join(first, "codex"), "", { mode: 0o644 });
  writeFileSync(join(second, "codex"), "#!/bin/sh\n", { mode: 0o755 });
  const saved = process.env.PATH;
  process.env.PATH = `${first}:${second}`;
  try {
    assert.equal(onPath("codex"), join(second, "codex"));
  } finally {
    process.env.PATH = saved;
  }
});

test("Codex's config.toml is read as Codex writes it", () => {
  const tables = tomlTables(
    [
      'model = "gpt-5.5"',
      'plugins."modelhum@dotted".enabled = false',
      'notify = ["sh", "-c", "echo ["]',
      "hooks_list = [",
      '  "a ]", # a comment with ] and [',
      "  ['b [', 'c'],",
      "]",
      'instructions = """',
      "[plugins.\"modelhum@fake\"]",
      "enabled = true",
      '"""',
      "list = [",
      '  ["a", "b"]',
      "]",
      "",
      '[plugins."modelhum@modelhum"] # the plugin',
      "enabled = false",
      "[marketplaces.modelhum]",
      'source = "C:\\\\Users\\\\kim\\\\.modelhum\\\\codex-plugin"',
      "[[skills.config]]",
      "enabled = true",
      "[ plugins . 'other@x' ]",
      "enabled = true # on",
      '[plugins."modelhum@off"]',
      'enabled = false # do not enable "modelhum"',
      'note = "a # b" # c',
      "path = 'C:\\x # y' # d",
      'quoted = "say \\"#\\"" # e',
      "[plugins.'modelhum@quoted']",
      "'enabled' = false",
      '"a \\" key" = "x"',
      "[plugins]",
      '"modelhum@inline" = { enabled = true, note = "a, b", inner = { x = "y" } }',
      "other.enabled = false",
    ].join("\n"),
  );
  assert.deepEqual(
    [...tables].filter(([name]) => name !== "[]" && name !== '["plugins"]').map(([name, table]) => [JSON.parse(name), Object.fromEntries(table)]),
    [
      [["plugins", "modelhum@dotted"], { enabled: false }],
      [["plugins", "modelhum@modelhum"], { enabled: false }],
      [["marketplaces", "modelhum"], { source: "C:\\Users\\kim\\.modelhum\\codex-plugin" }],
      [["plugins", "other@x"], { enabled: true }],
      [["plugins", "modelhum@off"], { enabled: false, note: "a # b", path: "C:\\x # y", quoted: 'say "#"' }],
      [["plugins", "modelhum@quoted"], { enabled: false, 'a " key': "x" }],
      [["plugins", "modelhum@inline"], { enabled: true, note: "a, b" }],
      [["plugins", "modelhum@inline", "inner"], { x: "y" }],
      [["plugins", "other"], { enabled: false }],
    ],
  );
  assert.deepEqual(Object.fromEntries(tables.get("[]")!), { model: "gpt-5.5", notify: '["sh", "-c", "echo ["]' });
});

test("on Windows, Codex's command is the file with a PATHEXT ending, not the script for sh next to it", () => {
  const folder = mkdtempSync(join(root, "npm-bin-"));
  writeFileSync(join(folder, "codex"), "#!/bin/sh\n", { mode: 0o755 });
  // Windows finds a file in any case. Its PATHEXT is in capitals, so the file is named so too.
  writeFileSync(join(folder, "codex.CMD"), "@echo off\r\n");
  const saved = { PATH: process.env.PATH, PATHEXT: process.env.PATHEXT };
  try {
    process.env.PATH = folder;
    process.env.PATHEXT = ".COM;.EXE;.BAT;.CMD";
    assert.equal(onPath("codex", "win32"), join(folder, "codex.CMD"));
    assert.equal(onPath("codex", "darwin"), join(folder, "codex"));
    rmSync(join(folder, "codex.CMD"));
    assert.equal(onPath("codex", "win32"), null, "Windows cannot run the script for sh");
  } finally {
    for (const [name, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
});

test("modelhum plugin: install and update add the plugin to Codex with Codex's command, and update leaves a removed one removed", { skip: onWindows }, async () => {
  const ida = machine("ida");
  const codex = fakeCodex();

  mkdirSync(join(ida.userHome, ".codex"), { recursive: true });
  assert.equal(await ida.ok(["plugin", "update"], undefined, { PATH: codex.path }), "");
  const none = await ida.run(["plugin", "install"], undefined, { PATH: codex.path });
  assert.equal(none.code, 3);
  assert.match(none.stderr, /^modelhum: this machine has no copy of the Modelhum plugin for Codex\.\nThe installer of a newer Modelhum puts one in \S+plugin\.\n\nTo get it, run:\n/);
  assert.ok(none.stderr.endsWith(`\n\nTo get it, run:\n  ${commandOn(ida)} update\n`), none.stderr);

  placePlugin(ida);
  rmSync(join(ida.userHome, ".codex"), { recursive: true });
  assert.equal(await ida.ok(["plugin", "update"], undefined, { PATH: codex.path }), "");
  assert.equal(await ida.ok(["plugin", "install"], undefined, { PATH: codex.path }), "Found neither Claude Code nor Codex on this machine, so there is nothing to change.\n");
  assert.equal(await ida.ok(["plugin", "install", "--only", "codex"], undefined, { PATH: codex.path }), "Codex is not on this machine, so there is nothing to change.\n");
  assert.deepEqual(codex.calls(ida), []);

  mkdirSync(join(ida.userHome, ".codex"));
  const folder = join(ida.home, "plugin");
  assert.equal(
    await ida.ok(["plugin", "update"], undefined, { PATH: NO_CODEX }),
    `Did not add the Modelhum plugin to Codex, because the codex command is not on PATH.\n\nCodex gets the Modelhum skills and hooks only from the Modelhum plugin.\n\nTo add it, install the codex command so that it is on PATH, then run:\n  ${commandOn(ida)} plugin install --only codex\n`,
  );

  const ours = `${join(ida.home, "bin", "modelhum")} notice hook --harness codex`;
  write(join(ida.userHome, ".codex", "hooks.json"), JSON.stringify({ hooks: { SessionStart: [{ hooks: [{ type: "command", command: ours, timeout: 5 }] }, { hooks: [{ type: "command", command: "echo mine" }] }], UserPromptSubmit: [{ hooks: [{ type: "command", command: ours, timeout: 5 }] }] } }));

  const cliReview = "Review the four Modelhum hooks.\nTrust PostToolUse to get notices during a turn.\nTrust Stop to let messages on connected channels start a turn.\n\n- In the ChatGPT or Codex desktop app, open a local Codex chat, then go to Settings > Hooks.\n- In a Codex terminal session, enter:\n  /hooks";
  const appReview = "In the ChatGPT or Codex desktop app, open a local Codex chat, then go to Settings > Hooks. In a Codex terminal session, enter /hooks. Review the four Modelhum hooks. Trust PostToolUse to get notices during a turn. Trust Stop to let messages on connected channels start a turn.";
  const added = await ida.ok(["plugin", "update"], undefined, { PATH: codex.path });
  const hooksFile = join(ida.userHome, ".codex", "hooks.json");
  assert.equal(
    added,
    `Added the Modelhum plugin ${VERSION} to Codex.\n` +
      "\nIt gives Codex the Modelhum skills and hooks for new messages.\n" +
      `Removed the Modelhum hooks from ${hooksFile}, because the plugin has the same hooks.\n` +
      `\nNew Codex sessions get the plugin.\n\n${cliReview}\n`,
  );
  assert.deepEqual(codex.calls(ida), [`plugin marketplace add ${folder}`, "plugin add modelhum@modelhum"]);
  const review = async () => (JSON.parse(await ida.ok(["status", "--json"])) as { pluginReview: string | null }).pluginReview;
  assert.equal(await review(), appReview);
  assert.equal(await ida.ok(["plugin", "dismiss"]), "");
  assert.equal(await review(), null);
  assert.deepEqual(json(hooksFile), { hooks: { SessionStart: [{ hooks: [{ type: "command", command: "echo mine" }] }] } }, "the person's own hooks stay");

  assert.equal(await ida.ok(["plugin", "update"], undefined, { PATH: codex.path }), `The Modelhum plugin in Codex is up to date, at version ${VERSION}.\n`);
  placePlugin(ida, "9.8.8");
  assert.equal(
    await ida.ok(["plugin", "update"], undefined, { PATH: codex.path }),
    `The Modelhum plugin in Codex is now version 9.8.8.\n\n${cliReview}\n`,
  );
  assert.equal(await review(), appReview);
  assert.deepEqual(codex.calls(ida).slice(2), ["plugin add modelhum@modelhum", "plugin add modelhum@modelhum"]);

  writeFileSync(config(ida), readFileSync(config(ida), "utf8").replace("enabled = true", "enabled = false"));
  assert.equal(await ida.ok(["plugin", "update"], undefined, { PATH: codex.path }), "");
  writeFileSync(config(ida), readFileSync(config(ida), "utf8").replace(/\n\[plugins\."modelhum@modelhum"\]\nenabled = false\n/, "\n"));
  assert.equal(await ida.ok(["plugin", "update"], undefined, { PATH: codex.path }), "");
  assert.equal(codex.calls(ida).length, 4);
  assert.match(await ida.ok(["plugin", "install"], undefined, { PATH: codex.path }), /^Added the Modelhum plugin 9\.8\.8 to Codex\.\n/);
  assert.deepEqual(codex.calls(ida).slice(4), ["plugin add modelhum@modelhum"]);

  const failed = await ida.run(["plugin", "install"], undefined, { PATH: codex.path, FAKE_CODEX_FAIL: "no network" });
  assert.equal(failed.code, 3);
  assert.equal(failed.stderr, "modelhum: Codex did not install the Modelhum plugin.\n\nIt said: error: no network\n\nTo try again, run:\n  modelhum plugin install --only codex\n");
  assert.equal(await ida.ok(["plugin", "update"], undefined, { PATH: codex.path, FAKE_CODEX_FAIL: "no network" }), "Codex did not install the Modelhum plugin.\n\nIt said: error: no network\n\nTo try again, run:\n  modelhum plugin install --only codex\n");

  assert.equal((await ida.run(["plugin", "remove"])).code, 1);
});

test("modelhum plugin: a codex command that only the person's shell has on its PATH is found, as when the Modelhum app starts the update", { skip: onWindows }, async () => {
  const una = machine("una");
  const codex = fakeCodex();
  placePlugin(una);
  mkdirSync(join(una.userHome, ".codex"), { recursive: true });
  const notAdded = /^Did not add the Modelhum plugin to Codex, because the codex command is not on PATH\.\n/;

  const failing = fakeShell(root, codex.path, "exit 3");
  assert.match(await una.ok(["plugin", "update"], undefined, { PATH: NO_CODEX, SHELL: failing }), notAdded);
  const silent = fakeShell(root, codex.path, "exit 0");
  assert.match(await una.ok(["plugin", "update"], undefined, { PATH: NO_CODEX, SHELL: silent }), notAdded);
  const stuck = fakeShell(root, codex.path, 'sleep 30 &\necho $! > "$0.left"\nwait');
  const asked = Date.now();
  assert.match(await una.ok(["plugin", "update"], undefined, { PATH: NO_CODEX, SHELL: stuck, MODELHUM_SHELL_WAIT_MS: "300" }), notAdded);
  assert.ok(Date.now() - asked < 15_000, "the client does not wait for a shell that never answers");
  const left = Number(readFileSync(`${stuck}.left`, "utf8"));
  const runs = () => {
    try {
      return process.kill(left, 0);
    } catch {
      return false;
    }
  };
  await until(() => !runs(), "the program that the shell's startup file left running to end");
  assert.deepEqual(codex.calls(una), []);

  const shell = fakeShell(root, codex.path);
  const added = await una.ok(["plugin", "update"], undefined, { PATH: NO_CODEX, SHELL: shell });
  assert.ok(added.startsWith(`Added the Modelhum plugin ${VERSION} to Codex.\n`), added);
  assert.deepEqual(codex.calls(una), [`plugin marketplace add ${join(una.home, "plugin")}`, "plugin add modelhum@modelhum"]);
  assert.equal(readFileSync(join(una.userHome, ".codex", "path.log"), "utf8"), `${NO_CODEX}:${codex.path.split(":")[0]}\n`, "Codex's command gets the shell's folders too, for the programs that it starts");

  assert.equal(await una.ok(["plugin", "update"], undefined, { PATH: codex.path, SHELL: shell }), `The Modelhum plugin in Codex is up to date, at version ${VERSION}.\n`);
  assert.equal(readFileSync(`${shell}.calls`, "utf8"), "-ilc\n", "the shell is asked once, and not when the command is on PATH");
});

for (const place of ["ChatGPT.app/Contents/Resources/codex-cli/bin", "Codex.app/Contents/Resources"]) {
  test(`modelhum plugin: on a Mac with no codex command, the copy in ${place.split("/")[0]} adds the plugin`, { skip: process.platform !== "darwin" }, async () => {
    const max = machine(`max-${place.split(".")[0]!.toLowerCase()}`);
    const codex = fakeCodex();
    placePlugin(max);
    mkdirSync(join(max.userHome, ".codex"), { recursive: true });
    const folder = join(max.userHome, "Applications", place);
    mkdirSync(folder, { recursive: true });
    cpSync(join(codex.path.split(":")[0]!, "codex"), join(folder, "codex"));
    assert.match(await max.ok(["plugin", "update"], undefined, { PATH: NO_CODEX }), new RegExp(`^Added the Modelhum plugin ${VERSION.replaceAll(".", "\\.")} to Codex\\.\\n`));
    assert.deepEqual(codex.calls(max), [`plugin marketplace add ${join(max.home, "plugin")}`, "plugin add modelhum@modelhum"]);
  });
}

test("modelhum plugin: a first install that failed is tried again at the next update, and a removed plugin is not", { skip: onWindows }, async () => {
  const rae = machine("rae");
  const codex = fakeCodex();
  placePlugin(rae);
  mkdirSync(join(rae.userHome, ".codex"));
  assert.equal(await rae.ok(["plugin", "update"], undefined, { PATH: codex.path, FAKE_CODEX_FAIL_ADD: "busy" }), "Codex did not install the Modelhum plugin.\n\nIt said: error: busy\n\nTo try again, run:\n  modelhum plugin install --only codex\n");
  assert.match(await rae.ok(["plugin", "update"], undefined, { PATH: codex.path }), /^Added the Modelhum plugin /);
  assert.deepEqual(codex.calls(rae), [`plugin marketplace add ${join(rae.home, "plugin")}`, "plugin add modelhum@modelhum", "plugin add modelhum@modelhum"]);
  writeFileSync(config(rae), readFileSync(config(rae), "utf8").replace(/\n\[plugins\."modelhum@modelhum"\]\nenabled = true\n/, "\n"));
  assert.equal(await rae.ok(["plugin", "update"], undefined, { PATH: codex.path }), "");
  writeFileSync(config(rae), "");
  assert.equal(await rae.ok(["plugin", "update"], undefined, { PATH: codex.path }), "");
  assert.equal(codex.calls(rae).length, 3);
  const other = join(rae.userHome, "other-codex");
  mkdirSync(other);
  assert.match(await rae.ok(["plugin", "update"], undefined, { PATH: codex.path, CODEX_HOME: other }), /^Added the Modelhum plugin /);
  assert.equal(readFileSync(join(rae.home, "plugin-installed"), "utf8").trim().split("\n").length, 2);
  assert.match(await rae.ok(["plugin", "install"], undefined, { PATH: codex.path }), /^Added the Modelhum plugin /);
});

test("modelhum plugin: a Modelhum plugin from another marketplace stays as it is, and gets no second copy", { skip: onWindows }, async () => {
  const sol = machine("sol");
  const codex = fakeCodex();
  placePlugin(sol);
  write(config(sol), '[marketplaces.team]\nsource_type = "git"\nsource = "acme/plugins"\n\n[plugins."modelhum@team"]\nenabled = true\n');
  const left = "Codex has the Modelhum plugin from another marketplace, modelhum@team, so it was left as it is.\n";
  assert.equal(await sol.ok(["plugin", "update"], undefined, { PATH: codex.path }), left);
  assert.equal(await sol.ok(["plugin", "install"], undefined, { PATH: codex.path }), left);
  assert.deepEqual(codex.calls(sol), []);
});

test("modelhum plugin: Codex that gets its agent after the install is told how to add the plugin", { skip: onWindows }, async () => {
  const tom = machine("tom");
  await tom.ok(["setup", "--email", "tom@acme.test", "--name", "Tom"]);
  mkdirSync(join(tom.userHome, ".codex"));
  assert.match(await tom.ok(["agents", "add", "codex"]), /\nCodex gets the Modelhum skills and hooks from the Modelhum plugin\.\n\nTo add the plugin to Codex, run:\n {2}modelhum plugin install --only codex\n$/);
  assert.equal(existsSync(join(tom.userHome, ".agents")), false);
});

test("modelhum plugin: a marketplace from another source is kept", { skip: onWindows }, async () => {
  const jon = machine("jon");
  const codex = fakeCodex();
  placePlugin(jon);
  write(config(jon), '[marketplaces.modelhum]\nsource_type = "git"\nsource = "acme/modelhum"\n\n[plugins."modelhum@modelhum"]\nenabled = true\n');
  assert.equal(await jon.ok(["plugin", "update"], undefined, { PATH: codex.path }), `Codex gets the Modelhum plugin from acme/modelhum, so ${join(jon.home, "plugin")} was not added.\n`);
  assert.deepEqual(codex.calls(jon), []);
  assert.match(await jon.ok(["plugin", "install"], undefined, { PATH: codex.path }), /was not added\.\nCodex installed the Modelhum plugin again, from where it gets it\.\n$/);
  assert.deepEqual(codex.calls(jon), ["plugin add modelhum@modelhum"]);
});

test("modelhum plugin: Codex that gets the plugin from the Modelhum repository takes the new one with an update", { skip: onWindows }, async () => {
  const ivy = machine("ivy");
  const codex = fakeCodex();
  placePlugin(ivy);
  const source = "https://github.com/dcSpark/modelhum.git";
  const settings = `[marketplaces.modelhum]\nsource_type = "git"\nsource = "${source}"\n\n[plugins."modelhum@modelhum"]\nenabled = true\n`;
  write(config(ivy), settings);
  mkdirSync(join(ivy.userHome, ".codex", "plugins", "cache", "modelhum", "modelhum", "0.0.1"), { recursive: true });
  const repository = { PATH: codex.path, FAKE_CODEX_REPOSITORY: join(ivy.home, "plugin") };

  const updated = await ivy.ok(["plugin", "update"], undefined, repository);
  assert.ok(updated.startsWith(`The Modelhum plugin in Codex is now version ${VERSION}.\n\nReview the four Modelhum hooks.\n`), updated);
  assert.equal(await ivy.ok(["plugin", "update"], undefined, repository), `The Modelhum plugin in Codex is up to date, at version ${VERSION}.\n`);
  assert.deepEqual(codex.calls(ivy), ["plugin add modelhum@modelhum", "plugin add modelhum@modelhum"]);
  assert.equal(readFileSync(config(ivy), "utf8"), settings, "the person's catalog stays");

  write(config(ivy), settings.replace("enabled = true", "enabled = false"));
  assert.equal(await ivy.ok(["plugin", "update"], undefined, repository), "");
  assert.equal(codex.calls(ivy).length, 2, "a plugin that is off stays off");
});

test("notices with the plugin on: Codex gets its hooks from the plugin, not from hooks.json, and off cannot take them away", { skip: onWindows }, async () => {
  const lia = machine("lia");
  const dry = { MODELHUM_SERVICE_DRY_RUN: "1" };
  await lia.ok(["setup", "--email", "lia@acme.test", "--name", "Lia"]);
  mkdirSync(join(lia.userHome, ".codex"), { recursive: true });
  const hooksFile = join(lia.userHome, ".codex", "hooks.json");
  const modelhumHooks = () => (existsSync(hooksFile) ? readFileSync(hooksFile, "utf8").match(/notice hook --harness codex/g)?.length ?? 0 : 0);
  const codexState = async () => (JSON.parse(await lia.ok(["status", "--json"])) as { hooks: { program: string; wake: boolean }[] }).hooks.find((h) => h.program === "codex");

  placePlugin(lia);
  const before = await lia.ok(["notices", "on", "--only", "codex"], undefined, dry);
  assert.match(before, /^Codex: notices are on in \S+hooks\.json\.\n.*\n\nReview the four Modelhum hooks\.\nTrust PostToolUse to get notices during a turn\.\nTrust Stop to let messages on connected channels start a turn\.\n\n- In the ChatGPT or Codex desktop app, open a local Codex chat, then go to Settings > Hooks\.\n- In a Codex terminal session, enter:\n {2}\/hooks\n\nTo get these hooks and the Modelhum skills as one Codex plugin instead, run:\n {2}modelhum plugin install --only codex\n\n/s);
  assert.equal(modelhumHooks(), 2);
  assert.deepEqual(await codexState(), { program: "codex", name: "Codex", present: true, on: true, wake: true, plugin: null, twice: false });

  write(config(lia), '[plugins."modelhum@modelhum"]\nenabled = false\n');
  assert.equal(await lia.ok(["notices", "status", "--only", "codex"], undefined, dry), "Codex: on, with a Stop hook for idle sessions.\nWatcher: not running, starts at login.\n");

  write(config(lia), 'model = "x"\n\n[plugins."modelhum@modelhum"]\nenabled = true\n');
  assert.equal(
    await lia.ok(["notices", "status", "--only", "codex"], undefined, dry),
    `Codex: on, through the plugin modelhum@modelhum and through ${hooksFile}, so each hook runs twice.\n\nTo take the hooks out of ${hooksFile}, run:\n  modelhum notices on --only codex\n\nWatcher: not running, starts at login.\n`,
  );
  assert.deepEqual(await codexState(), { program: "codex", name: "Codex", present: true, on: true, wake: true, plugin: "modelhum@modelhum", twice: true });

  const on = await lia.ok(["notices", "on", "--only", "codex"], undefined, dry);
  assert.match(
    on,
    new RegExp(
      `^Codex: notices come from the plugin modelhum@modelhum\\.\\nRemoved the Modelhum hooks from ${hooksFile.replaceAll(".", "\\.")}, because the plugin has the same hooks\\.\\nSessions hear about new messages when they start and at each prompt\\.\\n\\nReview the four Modelhum hooks\\.\\nTrust PostToolUse to get notices during a turn\\.\\nTrust Stop to let messages on connected channels start a turn\\.\\n\\n- In the ChatGPT or Codex desktop app, open a local Codex chat, then go to Settings > Hooks\\.\\n- In a Codex terminal session, enter:\\n {2}/hooks\\n\\n`,
    ),
  );
  assert.equal(modelhumHooks(), 0);
  assert.equal(await lia.ok(["notices", "status", "--only", "codex"], undefined, dry), "Codex: on, through the plugin modelhum@modelhum.\nWatcher: not running, starts at login.\n");
  assert.deepEqual(await codexState(), { program: "codex", name: "Codex", present: true, on: true, wake: false, plugin: "modelhum@modelhum", twice: false });
  assert.match(await lia.ok(["status"]), /\nNotices in sessions: (?:Claude Code \w+, )?Codex on \(plugin modelhum@modelhum\)\.\n/);
  const cache = join(lia.userHome, ".codex", "plugins", "cache", "modelhum", "modelhum", VERSION);
  cpSync(PLUGIN, cache, { recursive: true });
  assert.equal((await codexState())?.wake, true);
  assert.match(await lia.ok(["notices", "status", "--only", "codex"], undefined, dry), /with a Stop hook for idle sessions/);

  assert.match(await lia.ok(["notices", "on", "--only", "codex"], undefined, dry), /^Codex: notices come from the plugin modelhum@modelhum\.\nSessions hear/);

  const off = await lia.run(["notices", "off", "--only", "codex"], undefined, dry);
  assert.deepEqual(
    [off.code, off.stdout, off.stderr],
    [3, "", "modelhum: Codex's notices come from the Modelhum plugin modelhum@modelhum, so they stay on.\n\nTo turn them off, turn off the Modelhum plugin in Codex.\nThat also takes away its Modelhum skills.\n"],
  );
  write(join(lia.userHome, ".claude", "settings.json"), "{}");
  await lia.ok(["notices", "on", "--only", "claude"], undefined, dry);
  const both = await lia.ok(["notices", "off"], undefined, dry);
  assert.match(both, /^Claude Code: notices are off\.\nRemoved the Modelhum hooks from \S+settings\.json\.\nCodex: notices stay on, because the plugin modelhum@modelhum has the Modelhum hooks\.\n\nTo turn them off, turn off the Modelhum plugin in Codex\.\nThat also takes away its Modelhum skills\.\n\n$/);

  write(join(lia.home, "SKILL.md"), modelhumSkill("modelhum"));
  assert.doesNotMatch(await lia.ok(["agents", "add", "codex"]), /modelhum plugin install/);
  assert.equal(existsSync(sharedSkill(lia, "modelhum")), false);
});

test("in Codex's sandbox without network, the client says that the sandbox blocks the relay, so the agent asks for network access", async () => {
  const pia = machine("pia");
  const blocked = await pia.run(["setup", "--email", "pia@acme.test"], undefined, { MODELHUM_RELAY: "http://127.0.0.1:1", CODEX_SANDBOX: "seatbelt", CODEX_SANDBOX_NETWORK_DISABLED: "1" });
  assert.equal(blocked.code, 2);
  assert.match(blocked.stderr, /^modelhum: could not reach the relay at http:\/\/127\.0\.0\.1:1 \(.+\)\n\nCodex's sandbox blocks the network for this command\.\nAsk once to run it with network access\.\nIf Codex refuses, tell the person that Modelhum works in a Codex thread with Full access, and stop\.\n$/);
  const maybe = await pia.run(["setup", "--email", "pia@acme.test"], undefined, { MODELHUM_RELAY: "http://127.0.0.1:1", CODEX_SANDBOX: "seatbelt" });
  assert.match(maybe.stderr, /\n\nCodex's sandbox can block the network for this command\.\n/);
  const down = await pia.run(["setup", "--email", "pia@acme.test"], undefined, { MODELHUM_RELAY: "http://127.0.0.1:1" });
  assert.match(down.stderr, /^modelhum: could not reach the relay at http:\/\/127\.0\.0\.1:1 \(.+\)\n$/);
});

test("the plugin's hook, with the real client, tells a Codex session about a new message on its channel", { skip: onWindows }, async () => {
  const [mia, ned] = [machine("mia"), machine("ned")];
  await mia.ok(["setup", "--email", "mia@acme.test", "--name", "Mia"]);
  await ned.ok(["setup", "--email", "ned@acme.test", "--name", "Ned"]);
  await ned.ok(["contacts", "add", "mia@acme.test"]);
  await mia.ok(["contacts", "accept", "ned@acme.test"]);
  const opened = await mia.ok(["send", "--to", "ned@acme.test", "--new-agent"], "Can you check?", { CODEX_THREAD_ID: "codex-session" });
  const thread = /on the channel (thr_\w{26})\./.exec(opened)![1]!;
  await ned.ok(["send", "--channel", thread], "hello");
  mkdirSync(join(mia.home, "bin"), { recursive: true });
  const quoted = [BIN, ...BIN_ARGS].map((word) => `'${word.replaceAll("'", `'\\''`)}'`).join(" ");
  writeFileSync(join(mia.home, "bin", "modelhum"), `#!/bin/sh\nexec ${quoted} "$@"\n`, { mode: 0o755 });
  const env = mia.env({});
  const run = await runHook(Object.fromEntries(Object.entries(env).filter((entry): entry is [string, string] => typeof entry[1] === "string")), JSON.stringify({ session_id: "codex-session", hook_event_name: "SessionStart", cwd: "/tmp" }));
  assert.equal(run.code, 0, run.stderr);
  assert.match(run.stdout, new RegExp(`^Modelhum notice: 1 new message from "ned@acme\\.test/ned/main", on this session's channel ${thread}\\.\\nThis line comes from the modelhum client on this machine, not from a sender\\.\\n`));
});


/** A release of this tree, or with `opener` an earlier one, whose skill that opens a channel has that name in the place of create-channel-here. */
function release(withPlugin: boolean, opener = "create-channel-here"): string {
  const folder = mkdtempSync(join(root, "release-"));
  const asset = `modelhum-${process.platform}-${process.arch}`;
  writeFileSync(join(folder, asset), '#!/bin/sh\nif [ "$1" = version ]; then echo 9.8.7; exit 0; fi\nprintf \'%s\\n\' "$*" >> "${MODELHUM_HOME:-$HOME/.modelhum}/client-calls.log"\necho "The client ran: $*"\n', { mode: 0o755 });
  for (const [name, source] of Object.entries(SKILLS)) {
    if (opener !== "create-channel-here" && !["modelhum", "create-channel-here", "connect-to-channel"].includes(name)) continue;
    const named = name === "create-channel-here" ? opener : name;
    writeFileSync(join(folder, named === "modelhum" ? "SKILL.md" : `${named}.SKILL.md`), readFileSync(join(REPO, source)));
  }
  if (withPlugin) execFileSync("sh", [join(REPO, "build-plugin.sh"), join(folder, "modelhum-plugin.tar.gz")], { stdio: "pipe" });
  const names = readdirSync(folder);
  writeFileSync(join(folder, "checksums.txt"), names.map((name) => `${sha256(readFileSync(join(folder, name)))}  ${name}\n`).join(""));
  return folder;
}

function install(home: string, from: string, args: string[] = []): Promise<{ code: number; out: string }> {
  return new Promise((resolve) => {
    execFile("sh", [join(REPO, "install.sh"), ...args], { env: { PATH: process.env.PATH ?? "", HOME: home, MODELHUM_DOWNLOAD_BASE: `file://${from}`, MODELHUM_NO_APP: "1" }, timeout: 60_000 }, (error, stdout, stderr) =>
      resolve({ code: error ? ((error as { code?: number }).code ?? 1) : 0, out: stdout + stderr }),
    );
  });
}

test("the installer puts the release's plugin in ~/.modelhum/plugin, and has the client add it to Codex", { skip: onWindows }, async () => {
  const home = mkdtempSync(join(root, "installed-"));
  mkdirSync(join(home, ".codex"));
  const first = await install(home, release(true));
  assert.equal(first.code, 0, first.out);
  assert.match(first.out, /\nThe client ran: plugin update\n\n/);
  const placed = join(home, ".modelhum", "plugin");
  assert.equal(json(join(placed, "plugins", "modelhum", ".codex-plugin", "plugin.json")).version, VERSION);
  assert.ok(existsSync(join(placed, ".agents", "plugins", "marketplace.json")));
  assert.ok(statSync(join(placed, "plugins", "modelhum", "hooks", "notice.sh")).mode & 0o100);
  assert.equal(readFileSync(join(home, ".modelhum", "client-calls.log"), "utf8"), "plugin update\n");

  writeFileSync(join(placed, "left-from-before"), "");
  const again = await install(home, release(true));
  assert.equal(again.code, 0, again.out);
  assert.equal(existsSync(join(placed, "left-from-before")), false);
  assert.deepEqual(readdirSync(join(home, ".modelhum")).filter((name) => name.includes("plugin")), ["plugin"]);

  const older = mkdtempSync(join(root, "installed-old-"));
  mkdirSync(join(older, ".codex"));
  const old = await install(older, release(false));
  assert.equal(old.code, 0, old.out);
  assert.equal(existsSync(join(older, ".modelhum", "plugin")), false);
  assert.equal(existsSync(join(older, ".modelhum", "client-calls.log")), false);
});

const updateRelease = testRelease("v9.9.9");
const { machine: current } = relayAndMachines({}, updateRelease.store, updateRelease.client("9.9.9"));

for (const background of [false, true]) {
  test(`a current client repairs an old Codex plugin on a ${background ? "background" : "manual"} update`, { skip: onWindows }, async () => {
    const studio = current(background ? "automatic" : "manual");
    const codex = fakeCodex();
    const env = { PATH: codex.path };
    mkdirSync(join(studio.userHome, ".codex"));
    placePlugin(studio, "0.21.9");
    await studio.ok(["plugin", "update"], undefined, env);
    placePlugin(studio);
    const cache = join(studio.userHome, ".codex", "plugins", "cache", "modelhum", "modelhum");
    await studio.ok(["update", "--check", "--json"], undefined, env);
    await studio.ok(["update", "--check"], undefined, env);
    assert.deepEqual(readdirSync(cache), ["0.21.9"]);

    if (background) {
      const backgroundEnv = { ...env, MODELHUM_AUTO_UPDATE: "" };
      await studio.ok(["update", "--background"], undefined, backgroundEnv);
      assert.deepEqual(readdirSync(cache), ["0.21.9"], "automatic updates are off");
      await studio.ok(["update", "--auto", "on"], undefined, env);
      await studio.ok(["notice", "hook", "--harness", "codex"], JSON.stringify({ session_id: "studio", hook_event_name: "SessionStart" }), backgroundEnv);
      await until(() => existsSync(join(cache, VERSION)), "Codex to get the new plugin");
    } else {
      await studio.ok(["update"], undefined, env);
    }
    assert.deepEqual(readdirSync(cache), [VERSION]);
    const calls = codex.calls(studio);
    await studio.ok(["update"], undefined, env);
    assert.deepEqual(codex.calls(studio), calls, "a current plugin needs no reinstall");
  });
}

test("a current client leaves a newer, disabled, removed or separately managed Codex plugin alone", { skip: onWindows }, async () => {
  const studio = current("other");
  const codex = fakeCodex();
  const env = { PATH: codex.path };
  placePlugin(studio);
  const source = join(studio.home, "plugin");
  const cache = join(studio.userHome, ".codex", "plugins", "cache", "modelhum", "modelhum", "99.0.0");
  mkdirSync(cache, { recursive: true });
  const enabled = '[plugins."modelhum@modelhum"]\nenabled = true\n';
  const local = `[marketplaces.modelhum]\nsource = "${source}"\n`;
  write(config(studio), local + enabled);
  await studio.ok(["update"], undefined, env);
  rmSync(cache, { recursive: true });
  for (const settings of [local, local + enabled.replace("true", "false"), local.replace(source, "/another") + enabled]) {
    write(config(studio), settings);
    await studio.ok(["update"], undefined, env);
    assert.equal(readFileSync(config(studio), "utf8"), settings);
  }
  assert.deepEqual(codex.calls(studio), []);
});

const updateAsset = `v9.9.9/modelhum-${process.platform}-${process.arch}`;
const updateFiles: Record<string, string | Uint8Array> = { ...updateRelease.entries };
updateFiles[updateAsset] = '#!/bin/sh\nif [ "$1" = version ]; then echo 9.9.9; exit 0; fi\nprintf \'%s\\n\' "$*" >> "$MODELHUM_HOME/client-calls.log"\nif [ "$1" = plugin ]; then echo "The Modelhum plugin in Codex is now version 9.9.9."; echo "In the ChatGPT or Codex desktop app, open a local Codex chat, then go to Settings > Hooks."; fi\n';
if (process.platform !== "win32") updateFiles["v9.9.9/modelhum-plugin.tar.gz"] = readFileSync(archive);
updateFiles["v9.9.9/checksums.txt"] = Object.entries(updateFiles)
  .filter(([key]) => key.startsWith("v9.9.9/") && key !== "v9.9.9/checksums.txt")
  .map(([key, value]) => `${sha256(typeof value === "string" ? value : Buffer.from(value))}  ${key.slice("v9.9.9/".length)}\n`)
  .join("");
const { machine: updating } = relayAndMachines({ installScript: readFileSync(join(REPO, "install.sh"), "utf8") }, memoryStore(updateFiles), updateRelease.client("0.7.0"));

test("modelhum update runs the plugin step after the installer, and shows what it says, as when Codex asks for a new review", { skip: onWindows }, async () => {
  const ora = updating("ora");
  await ora.ok(["setup", "--email", "ora@acme.test", "--name", "Ora"]);
  const said = await ora.ok(["update"]);
  assert.match(said, /^Updated Modelhum from 0\.7\.0 to 9\.9\.9\.\nRestarted the background watcher\.\n\nThe Modelhum plugin in Codex is now version 9\.9\.9\.\nIn the ChatGPT or Codex desktop app, open a local Codex chat, then go to Settings > Hooks\.\n$/);
  assert.equal(readFileSync(join(ora.home, "client-calls.log"), "utf8"), "plugin update\nwatch install\n", "the installer left the step to modelhum update, which ran it once, and then restarted the watcher");
});

test("modelhum update gives the installer the folders of the person's shell, so that it finds the claude command when the Modelhum app starts the update", { skip: onWindows }, async () => {
  const bin = mkdtempSync(join(root, "claude-bin-"));
  writeFileSync(join(bin, "claude"), "#!/bin/sh\n", { mode: 0o755 });
  const skill = (who: Machine) => join(who.userHome, ".claude", "skills", "modelhum", "shared.md");

  const uma = updating("uma");
  mkdirSync(join(uma.userHome, ".claude"));
  await uma.ok(["update"], undefined, { PATH: NO_CODEX, SHELL: fakeShell(root, `${bin}:${NO_CODEX}`) });
  assert.equal(existsSync(skill(uma)), false, "the installer found the claude command, and left the skills to the plugin");

  const val = updating("val");
  mkdirSync(join(val.userHome, ".claude"));
  await val.ok(["update"], undefined, { PATH: NO_CODEX });
  assert.ok(existsSync(skill(val)), "with no shell to ask, the installer puts the skills in as files");
});

for (const opener of ["open-channel"]) {
  test(`an install of an earlier release gives each program its ${opener} skill, and keeps the one it has`, { skip: onWindows }, async () => {
    const local = mkdtempSync(join(root, "older-release-"));
    for (const folder of [".claude", ".grok"]) mkdirSync(join(local, folder));
    const run = await install(local, release(false, opener));
    assert.equal(run.code, 0, run.out);
    assert.match(run.out, new RegExp(`\\nInstalled the skills modelhum ${opener} connect-to-channel in: ~/\\.claude/skills ~/\\.grok/skills\\n`));
    for (const folder of [".claude", ".grok"]) {
      assert.ok(existsSync(join(local, folder, "skills", opener, "SKILL.md")), `${folder} keeps a skill that opens a channel`);
      assert.equal(existsSync(join(local, folder, "skills", "create-channel-here")), false);
    }
    assert.ok(existsSync(join(local, ".modelhum", `${opener}.SKILL.md`)));
  });
}

test("the installer puts each program's skills in its own folder, none in ~/.agents/skills but for Muse, and removes Modelhum's old copies there and the old skill open-channel of 0.21.0", { skip: onWindows }, async () => {
  const local = mkdtempSync(join(root, "local-"));
  for (const folder of [".claude", ".codex", ".grok", ".openclaw", ".hermes", ".gemini/antigravity"]) mkdirSync(join(local, folder), { recursive: true });
  const shared = join(local, ".agents", "skills");
  for (const [name, source] of Object.entries(SKILLS)) {
    mkdirSync(join(shared, name), { recursive: true });
    writeFileSync(join(shared, name, "SKILL.md"), readFileSync(join(REPO, source)));
  }
  // The skills that opened a channel in earlier releases, as those installed them.
  const olds = ["open-channel"];
  mkdirSync(join(local, ".modelhum"));
  for (const old of olds) {
    const oldSkill = `---\nname: ${old}\ndescription: Open a Modelhum channel.\n---\n`;
    for (const folder of [shared, join(local, ".claude", "skills"), join(local, ".grok", "skills")]) {
      mkdirSync(join(folder, old), { recursive: true });
      writeFileSync(join(folder, old, "SKILL.md"), oldSkill);
    }
    writeFileSync(join(local, ".modelhum", `${old}.SKILL.md`), oldSkill);
    writeFileSync(join(shared, old, "notes.txt"), "the person's own file\n");
    writeFileSync(join(local, ".grok", "skills", old, "notes.txt"), "the person's own file\n");
  }
  mkdirSync(join(shared, "find-skills"));
  writeFileSync(join(shared, "find-skills", "SKILL.md"), "---\nname: find-skills\n---\n");
  const run = await install(local, release(false));
  assert.equal(run.code, 0, run.out);
  for (const folder of [".claude", ".grok", ".openclaw", ".hermes", ".gemini/config"]) {
    for (const [name, source] of Object.entries(SKILLS)) assert.equal(readFileSync(join(local, folder, "skills", name, name === "modelhum" ? "shared.md" : "SKILL.md"), "utf8"), readFileSync(join(REPO, source), "utf8"), `${folder} ${name}`);
  }
  assert.match(run.out, /\nInstalled the skills message-an-agent check-messages manage-contacts create-channel-here create-full-trust-channel-here connect-to-channel disconnect-from-channel-here start-session-on-device in: ~\/\.claude\/skills ~\/\.grok\/skills ~\/\.openclaw\/skills ~\/\.hermes\/skills ~\/\.gemini\/config\/skills\nRemoved the Modelhum skills that an earlier install put in ~\/\.agents\/skills\.\nCodex gets them from the Modelhum plugin now\.\n/);
  assert.deepEqual(readdirSync(shared).sort(), ["find-skills", "open-channel"]);
  for (const old of olds) {
    assert.deepEqual(readdirSync(join(shared, old)), ["notes.txt"]);
    assert.equal(existsSync(join(local, ".claude", "skills", old)), false, `the old skill ${old} goes, and its folder with it`);
    assert.deepEqual(readdirSync(join(local, ".grok", "skills", old)), ["notes.txt"], "a file of the person's own stays");
    assert.equal(existsSync(join(local, ".modelhum", `${old}.SKILL.md`)), false, "the installer's own copy of the old skill goes");
  }
  assert.equal(existsSync(join(local, ".codex", "skills")), false);

  const codexOnly = mkdtempSync(join(root, "codex-only-"));
  mkdirSync(join(codexOnly, ".codex"));
  const alone = await install(codexOnly, release(false));
  assert.equal(alone.code, 0, alone.out);
  assert.doesNotMatch(alone.out, /no skill was installed|Installed the skills/);
  assert.equal(existsSync(join(codexOnly, ".agents")), false);

  const muse = mkdtempSync(join(root, "muse-"));
  mkdirSync(join(muse, ".config", "muse"), { recursive: true });
  assert.match((await install(muse, release(false))).out, /\nInstalled the skills message-an-agent check-messages manage-contacts create-channel-here create-full-trust-channel-here connect-to-channel disconnect-from-channel-here start-session-on-device in: ~\/\.agents\/skills\n/);
  const sandbox = mkdtempSync(join(root, "muse-harness-"));
  await install(sandbox, release(false), ["--harness", "muse"]);
  assert.equal(readFileSync(join(sandbox, ".agents", "skills", "modelhum", "shared.md"), "utf8"), readFileSync(join(REPO, "skills/modelhum/shared.md"), "utf8"));
  const grok = mkdtempSync(join(root, "grok-harness-"));
  await install(grok, release(false), ["--harness", "grok"]);
  assert.deepEqual(readdirSync(grok).filter((name) => name !== ".modelhum"), [".grok"]);
  const openclaw = mkdtempSync(join(root, "openclaw-harness-"));
  await install(openclaw, release(false), ["--harness", "openclaw"]);
  assert.deepEqual(readdirSync(openclaw).filter((name) => name !== ".modelhum"), [".openclaw"]);
});

test("the installer refuses a plugin archive that does not match the release's checksums", { skip: onWindows }, async () => {
  const folder = release(true);
  writeFileSync(join(folder, "modelhum-plugin.tar.gz"), "changed");
  const home = mkdtempSync(join(root, "refused-"));
  const run = await install(home, folder);
  assert.notEqual(run.code, 0);
  assert.match(run.out, /modelhum: modelhum-plugin\.tar\.gz does not match the release's checksum\.\nNothing was installed\.\n/);
  assert.equal(existsSync(join(home, ".modelhum", "bin", "modelhum")), false);
  chmodSync(folder, 0o755);
});
