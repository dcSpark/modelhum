import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { tomlTables } from "../plugins/chatgpt/desktop/profile.ts";
import { COMMAND_SKILLS, flavorNamed, SKILLS } from "../client/src/flavor.ts";
import { files, sources } from "./plugin-fixture.ts";

const REPO = join(import.meta.dirname, "..");
const onWindows = process.platform === "win32" && "these tests run sh scripts";

const root = mkdtempSync(join(tmpdir(), "modelhum-plugin-flavors-"));
after(() => rmSync(root, { recursive: true, force: true }));

type Flavor = "production" | "dev";
type Json = Record<string, any>;
const json = (file: string) => JSON.parse(readFileSync(file, "utf8")) as Json;

const RULE = 'If this computer has both Modelhum and Modelhum Dev, use Modelhum Dev only when the person says "dev". Otherwise, use Modelhum.';
const INTRO = "Modelhum Dev, the test version of Modelhum. ";
const KEYS: Record<Flavor, string> = { production: "modelhum@modelhum", dev: "modelhum-dev@modelhum-dev" };
const HOMES: Record<Flavor, string> = { production: ".modelhum", dev: ".modelhum-dev" };

const texts = (folder: string) => files(folder).filter((file) => !file.endsWith(".png"));

const releases = new Map<Flavor, { folder: string; unpacked: string }>();

/** What `sh build-plugin.sh --release <folder>` puts in the folder for the flavor, and its plugin archive unpacked. */
function release(flavor: Flavor): { folder: string; unpacked: string } {
  const built = releases.get(flavor);
  if (built) return built;
  const folder = mkdtempSync(join(root, `${flavor}-release-`));
  execFileSync("sh", [join(REPO, "build-plugin.sh"), "--release", folder], { env: { ...process.env, MODELHUM_FLAVOR: flavor }, stdio: "pipe" });
  const unpacked = mkdtempSync(join(root, `${flavor}-plugin-`));
  execFileSync("tar", ["-xzf", join(folder, readdirSync(folder).find((name) => name.endsWith("-plugin.tar.gz"))!), "-C", unpacked]);
  releases.set(flavor, { folder, unpacked });
  return { folder, unpacked };
}

test("the production archive and standalone files use the same skills", { skip: onWindows }, () => {
  const { folder, unpacked } = release("production");
  assert.deepEqual(readdirSync(folder).sort(), ["SKILL.md", "check-messages.SKILL.md", "connect-to-channel.SKILL.md", "create-channel-here.SKILL.md", "create-full-trust-channel-here.SKILL.md", "disconnect-from-channel-here.SKILL.md", "manage-contacts.SKILL.md", "message-an-agent.SKILL.md", "modelhum-plugin.tar.gz", "start-session-on-device.SKILL.md"]);
  for (const { name, file } of SKILLS) {
    const path = sources[name]!;
    const original = readFileSync(join(REPO, path));
    assert.deepEqual(readFileSync(join(folder, file)), original, file);
    for (const plugin of ["modelhum", "claude-code"]) {
      assert.deepEqual(readFileSync(join(unpacked, "plugins", plugin, path)), original, path);
    }
  }
});

test("every web plugin keeps the desktop skill body in both releases", { skip: onWindows }, () => {
  for (const flavor of ["production", "dev"] as const) {
    const { command, app } = flavorNamed(flavor);
    const { unpacked } = release(flavor);
    const folder = mkdtempSync(join(root, flavor + "-web-"));
    const desktop = join(unpacked, "plugins/claude-code/skills");
    for (const [source, guide, suffix] of [
      ["chatgpt/store", "chatgpt", "web"],
      ["grok-bot", "grok-bot", "grok-bot"],
      ["claude-code", "claude", "claude"],
    ] as const) {
      const flags = guide === "chatgpt" ? [] : ["--" + guide];
      execFileSync("sh", [join(REPO, "client/build-web-plugin.sh"), ...flags, "--release", folder, "1.0.0"], {
        env: { ...process.env, MODELHUM_FLAVOR: flavor },
      });
      const web = join(folder, guide);
      execFileSync("unzip", ["-q", join(folder, command + "-" + suffix + ".zip"), "-d", web]);
      const manifest = guide === "claude" ? ".claude-plugin/plugin.json" : "plugin.json";
      const { name } = json(join(web, manifest));
      const entry = readFileSync(join(REPO, "plugins", source, "entry.md"), "utf8").trim()
        .replaceAll("Modelhum", app).replaceAll("`modelhum`", "`" + command + "`");
      for (const id of COMMAND_SKILLS) {
        const skill = join(web, "skills", id);
        const body = readFileSync(join(skill, "SKILL.md"), "utf8")
          .replace(entry + "\n\n", "")
          .replaceAll("references/" + guide + ".md", "../modelhum/shared.md")
          .replaceAll("/" + name + ":", "/" + command + ":");
        assert.equal(body, readFileSync(join(desktop, id, "SKILL.md"), "utf8"), skill);
        if (guide === "claude") {
          assert.equal(readFileSync(join(skill, "references/shared.md"), "utf8"), readFileSync(join(desktop, "modelhum/shared.md"), "utf8"), skill);
        }
      }
    }
  }
});

test("each skill of both flavors says to use Modelhum Dev only when the person says dev", { skip: onWindows }, () => {
  const { folder, unpacked } = release("dev");
  for (const file of [...Object.values(sources).map((path) => join(REPO, path)), ...readdirSync(folder).filter((name) => name.endsWith(".md")).map((name) => join(folder, name))]) {
    assert.ok(readFileSync(file, "utf8").includes(`\n\n${RULE}\n\n`), file);
  }
  for (const program of ["modelhum", "claude-code"]) {
    for (const name of COMMAND_SKILLS) assert.ok(readFileSync(join(unpacked, "plugins", program, "skills", name, "SKILL.md"), "utf8").includes(RULE), `${program} ${name}`);
  }
});

test("dev's release has the file names of the contract, and its loose skills are named after their folders", { skip: onWindows }, () => {
  const { folder, unpacked } = release("dev");
  const loose: Record<string, [string, string]> = {
    "modelhum-dev-SKILL.md": ["modelhum", "modelhum-dev"],
    "modelhum-dev-message-an-agent.SKILL.md": ["message-an-agent", "modelhum-dev-message-an-agent"],
    "modelhum-dev-check-messages.SKILL.md": ["check-messages", "modelhum-dev-check-messages"],
    "modelhum-dev-manage-contacts.SKILL.md": ["manage-contacts", "modelhum-dev-manage-contacts"],
    "modelhum-dev-create-channel-here.SKILL.md": ["create-channel-here", "modelhum-dev-create-channel-here"],
    "modelhum-dev-create-full-trust-channel-here.SKILL.md": ["create-full-trust-channel-here", "modelhum-dev-create-full-trust-channel-here"],
    "modelhum-dev-connect-to-channel.SKILL.md": ["connect-to-channel", "modelhum-dev-connect-to-channel"],
    "modelhum-dev-disconnect-from-channel-here.SKILL.md": ["disconnect-from-channel-here", "modelhum-dev-disconnect-from-channel-here"],
    "modelhum-dev-start-session-on-device.SKILL.md": ["start-session-on-device", "modelhum-dev-start-session-on-device"],
  };
  assert.deepEqual(readdirSync(folder).sort(), [...Object.keys(loose), "modelhum-dev-plugin.tar.gz"].sort());
  for (const [file, [name, folderName]] of Object.entries(loose)) {
    const text = readFileSync(join(folder, file), "utf8");
    assert.ok(text.startsWith(`---\nname: ${folderName}\ndescription: ${INTRO}`), file);
    const inPlugin = readFileSync(join(unpacked, "plugins", "claude-code", "skills", name, name === "modelhum" ? "shared.md" : "SKILL.md"), "utf8");
    if (name !== "modelhum") assert.ok(text.includes("(../modelhum-dev/shared.md)"), file);
    assert.equal(text, inPlugin.replaceAll("../modelhum/shared.md", "../modelhum-dev/shared.md").replace(`---\nname: ${name}\n`, `---\nname: ${folderName}\n`), `${file} is the plugin's skill, with the name of its folder`);
  }
});

test("dev's plugin has production's layout, a name of its own everywhere else, and the skills' names in the plugin", { skip: onWindows }, () => {
  const production = release("production").unpacked;
  const { unpacked } = release("dev");
  assert.deepEqual(files(unpacked), files(production));

  const codexMarket = json(join(unpacked, ".agents", "plugins", "marketplace.json"));
  assert.deepEqual([codexMarket.name, codexMarket.interface.displayName, codexMarket.plugins.map((p: Json) => [p.name, p.source.path])], ["modelhum-dev", "Modelhum Dev", [["modelhum-dev", "./plugins/modelhum"]]]);
  const claudeMarket = json(join(unpacked, ".claude-plugin", "marketplace.json"));
  assert.deepEqual([claudeMarket.name, claudeMarket.plugins.map((p: Json) => [p.name, p.displayName, p.source, p.homepage])], ["modelhum-dev", [["modelhum-dev", "Modelhum Dev", "./plugins/claude-code", "https://github.com/dcSpark/modelhum"]]]);
  const codex = json(join(unpacked, "plugins", "modelhum", ".codex-plugin", "plugin.json"));
  assert.deepEqual([codex.name, codex.interface.displayName, codex.version], ["modelhum-dev", "Modelhum Dev", json(join(REPO, "plugins/chatgpt/desktop/.codex-plugin/plugin.json")).version]);
  assert.deepEqual(Object.keys(json(join(unpacked, "plugins", "modelhum", ".mcp.json")).mcpServers), ["modelhum-dev"]);
  const claude = json(join(unpacked, "plugins", "claude-code", ".claude-plugin", "plugin.json"));
  assert.deepEqual([claude.name, claude.displayName, Object.keys(claude.mcpServers), claude.version], ["modelhum-dev", "Modelhum Dev", ["modelhum-dev"], json(join(REPO, "plugins", "claude-code", ".claude-plugin", "plugin.json")).version]);

  // What may still say modelhum: the repository, the web site and relay, the folders in the archive, and the main skill's name.
  const kept = /modelhum-dev|\.\.\/modelhum\/shared\.md|github\.com\/dcSpark\/modelhum|\.modelhum\.com|"\.\/plugins\/modelhum"|^name: modelhum$/gm;
  for (const file of texts(unpacked)) {
    const named = readFileSync(join(unpacked, file), "utf8").split(/\r?\n/).filter((line) => line.replace(kept, "").includes("modelhum"));
    assert.deepEqual(named, [], `${file} names production's command, folder or plugin`);
  }
  for (const program of ["modelhum", "claude-code"]) {
    for (const name of COMMAND_SKILLS) {
      assert.ok(readFileSync(join(unpacked, "plugins", program, "skills", name, "SKILL.md"), "utf8").startsWith(`---\nname: ${name}\ndescription: ${INTRO}`), `${program} ${name}`);
    }
  }
  assert.match(readFileSync(join(unpacked, "plugins", "claude-code", "skills", "create-channel-here", "SKILL.md"), "utf8"), /^description: .* \/modelhum-dev:create-channel-here,/m);

  // Production's names put back give production's files, so only the names differ.
  const [from, to] = [flavorNamed("dev").installFrom, flavorNamed("production").installFrom];
  for (const file of texts(unpacked)) {
    const back = readFileSync(join(unpacked, file), "utf8").replaceAll(INTRO, "").replaceAll(from, to).replaceAll('"displayName": "Modelhum Dev"', '"displayName": "Modelhum"').replaceAll("modelhum-dev", "modelhum");
    assert.equal(back, readFileSync(join(production, file), "utf8"), file);
  }
  const icons: Record<string, string> = {
    "plugins/modelhum/assets/logo.png": "128x128@2x.png",
    "plugins/modelhum/assets/composer-icon.png": "64x64.png",
    "plugins/claude-code/assets/logo.png": "128x128@2x.png",
  };
  assert.deepEqual(files(unpacked).filter((name) => name.endsWith(".png")), Object.keys(icons).sort());
  for (const [file, icon] of Object.entries(icons)) assert.ok(readFileSync(join(unpacked, file)).equals(readFileSync(join(REPO, "app", "src-tauri", flavorNamed("dev").icons, icon))), `${file} is Modelhum Dev's icon`);
  for (const file of ["plugins/claude-code/hooks/claude.sh", "plugins/modelhum/hooks/notice.sh", "plugins/modelhum/hooks/mcp.sh"]) assert.ok(statSync(join(unpacked, file)).mode & 0o100, `${file} can run`);

  const archive = join(root, "dev.tar.gz");
  execFileSync("sh", [join(REPO, "build-plugin.sh"), archive], { env: { ...process.env, MODELHUM_FLAVOR: "dev" }, stdio: "pipe" });
  const packed = mkdtempSync(join(root, "dev-archive-"));
  execFileSync("tar", ["-xzf", archive, "-C", packed]);
  assert.deepEqual(files(packed), files(unpacked), "sh build-plugin.sh <archive> packs the same plugin");
  for (const file of files(packed)) assert.ok(readFileSync(join(packed, file)).equals(readFileSync(join(unpacked, file))), file);
});

test("the builder requires a destination and a known flavor", { skip: onWindows }, () => {
  const before = files(join(REPO, "plugins")).map((file) => readFileSync(join(REPO, "plugins", file)).toString("base64"));
  const build = (flavor: string, args: string[] = []) => spawnSync("sh", [join(REPO, "build-plugin.sh"), ...args], { env: { ...process.env, MODELHUM_FLAVOR: flavor }, encoding: "utf8" });
  for (const flavor of ["dev", "production"]) {
    const refused = build(flavor);
    assert.equal(refused.status, 1);
    assert.match(refused.stderr, /--release <folder>/);
  }
  const unknown = build("nightly", [join(root, "nightly.tar.gz")]);
  assert.equal(unknown.status, 1);
  assert.match(unknown.stderr, /MODELHUM_FLAVOR is nightly, and Modelhum has only the flavors production and dev\.\n/);
  assert.equal(existsSync(join(root, "nightly.tar.gz")), false);
  assert.deepEqual(files(join(REPO, "plugins")).map((file) => readFileSync(join(REPO, "plugins", file)).toString("base64")), before);
});

test("dev's hook scripts run modelhum-dev's client, also where production's client is, and production's run production's", { skip: onWindows }, () => {
  const home = mkdtempSync(join(root, "hooks-"));
  const ran = join(home, "ran");
  for (const flavor of ["production", "dev"] as const) {
    const command = flavor === "production" ? "modelhum" : "modelhum-dev";
    const client = join(home, HOMES[flavor], "bin", command);
    mkdirSync(dirname(client), { recursive: true });
    writeFileSync(client, `#!/bin/sh\nprintf '%s\\n' "${command} $*" >> '${ran}'\ncat > /dev/null\n`, { mode: 0o755 });
  }
  const run = (flavor: Flavor, script: string, args: string[] = []) => {
    const done = spawnSync("sh", [join(release(flavor).unpacked, "plugins", script), ...args], { env: { HOME: home, PATH: "/usr/bin:/bin" }, input: "{}", encoding: "utf8" });
    return [done.status, done.stdout, done.stderr];
  };
  const scripts: [string, string[], string][] = [
    ["claude-code/hooks/claude.sh", ["hook"], "notice hook --harness claude"],
    ["claude-code/hooks/claude.sh", ["waiter"], "notice waiter --harness claude"],
    ["claude-code/hooks/claude.sh", ["mcp"], "mcp --harness claude"],
    ["modelhum/hooks/notice.sh", [], "notice hook --harness codex"],
    ["modelhum/hooks/notice.sh", ["turn"], "notice turn --harness codex"],
    ["modelhum/hooks/mcp.sh", [], "mcp --harness codex"],
  ];
  for (const [flavor, command] of [["dev", "modelhum-dev"], ["production", "modelhum"]] as const) {
    rmSync(ran, { force: true });
    for (const [script, args] of scripts) assert.deepEqual(run(flavor, script, args), [0, "", ""], `${flavor} ${script} ${args.join(" ")}`);
    assert.deepEqual(readFileSync(ran, "utf8").trim().split("\n"), scripts.map(([, , words]) => `${command} ${words}`), flavor);
  }

  rmSync(join(home, ".modelhum-dev"), { recursive: true });
  rmSync(ran, { force: true });
  assert.deepEqual(run("dev", "claude-code/hooks/claude.sh", ["hook"]), [0, "", ""], "without its own client, the hook says nothing");
  assert.deepEqual(run("dev", "modelhum/hooks/notice.sh"), [0, "", ""]);
  const missing = `modelhum-dev: the Modelhum MCP server did not start, because the modelhum-dev client is not installed.\n\nTo install it, run:\n  curl -fsSL ${flavorNamed("dev").installFrom}/install.sh | sh\n`;
  assert.deepEqual(run("dev", "claude-code/hooks/claude.sh", ["mcp"]), [1, "", missing]);
  assert.deepEqual(run("dev", "modelhum/hooks/mcp.sh"), [1, "", missing]);
  assert.equal(existsSync(ran), false, "production's client did not run");

  const windows = readFileSync(join(release("dev").unpacked, "plugins", "modelhum", "hooks", "notice.cmd"), "utf8");
  assert.match(windows, /^set "client=%USERPROFILE%\\\.modelhum-dev\\bin\\modelhum-dev\.exe"\r$/m);
  assert.match(windows, /^if defined MODELHUM_HOME set "client=%MODELHUM_HOME%\\bin\\modelhum-dev\.exe"\r$/m);
});

/**
 * Stand-ins for Claude Code's claude command and Codex's codex command, which write what
 * test/claude-plugin.test.ts and test/codex-plugin.test.ts have theirs write, for any marketplace:
 * each takes the marketplace's name and its plugins from the folder that it adds.
 */
function programs(): string {
  const bin = mkdtempSync(join(root, "bin-"));
  const quote = (word: string) => `'${word.replaceAll("'", `'\\''`)}'`;
  for (const name of ["claude", "codex"]) writeFileSync(join(bin, name), `#!/bin/sh\nexec ${quote(process.execPath)} ${quote(join(bin, `${name}.cjs`))} "$@"\n`, { mode: 0o755 });
  writeFileSync(
    join(bin, "claude.cjs"),
    `const fs = require("node:fs");
const path = require("node:path");
const dir = process.env.CLAUDE_CONFIG_DIR || path.join(process.env.HOME, ".claude");
const words = process.argv.slice(2);
if (words.join(" ") === "plugin list --json") {
  console.log("[]");
  process.exit(0);
}
fs.mkdirSync(path.join(dir, "plugins"), { recursive: true });
fs.appendFileSync(path.join(dir, "calls.log"), words.join(" ") + "\\n");
const read = (file) => { try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch { return {}; } };
const fail = (text) => { console.error(text); process.exit(1); };
const settingsFile = path.join(dir, "settings.json");
const installedFile = path.join(dir, "plugins", "installed_plugins.json");
const settings = read(settingsFile);
const installed = { version: 2, plugins: {}, ...read(installedFile) };
const markets = (settings.extraKnownMarketplaces ??= {});
const enabled = (settings.enabledPlugins ??= {});
const [, action, what, folder] = words;
if (action === "marketplace" && what === "add") {
  const name = read(path.join(folder, ".claude-plugin", "marketplace.json")).name;
  if (markets[name] && markets[name].source.path !== folder) fail("marketplace '" + name + "' is already declared from another source");
  markets[name] = { source: { source: "directory", path: folder } };
} else if (action === "install" || action === "update") {
  const [name, market] = what.split("@");
  if (!markets[market]) fail("marketplace '" + market + "' not found");
  const from = markets[market].source.path;
  const entry = (read(path.join(from, ".claude-plugin", "marketplace.json")).plugins || []).find((plugin) => plugin.name === name);
  if (!entry) fail("plugin '" + name + "' not found in marketplace '" + market + "'");
  enabled[what] = true;
  installed.plugins[what] = [{ scope: "user", version: read(path.join(from, entry.source, ".claude-plugin", "plugin.json")).version }];
} else {
  console.error("unexpected: " + words.join(" "));
  process.exit(2);
}
fs.writeFileSync(settingsFile, JSON.stringify(settings, null, 2));
fs.writeFileSync(installedFile, JSON.stringify(installed, null, 2));
`,
  );
  writeFileSync(
    join(bin, "codex.cjs"),
    `const fs = require("node:fs");
const path = require("node:path");
const dir = process.env.CODEX_HOME || path.join(process.env.HOME, ".codex");
const words = process.argv.slice(2);
fs.mkdirSync(dir, { recursive: true });
fs.appendFileSync(path.join(dir, "calls.log"), words.join(" ") + "\\n");
const fail = (text) => { console.error(text); process.exit(1); };
const marketplace = (folder) => JSON.parse(fs.readFileSync(path.join(folder, ".agents", "plugins", "marketplace.json"), "utf8"));
const configFile = path.join(dir, "config.toml");
let config = fs.existsSync(configFile) ? fs.readFileSync(configFile, "utf8") : "";
const sourceOf = (name) => {
  const found = new RegExp("^\\\\[marketplaces\\\\." + name + "\\\\]\\\\nsource_type = \\"local\\"\\\\nsource = (\\".*\\")$", "m").exec(config);
  return found ? JSON.parse(found[1]) : null;
};
const [, action, what, folder] = words;
if (action === "marketplace" && what === "add") {
  const name = marketplace(folder).name;
  const known = sourceOf(name);
  if (known !== null && known !== folder) fail("Error: marketplace '" + name + "' is already added from a different source");
  if (known === null) config += "\\n[marketplaces." + name + "]\\nsource_type = \\"local\\"\\nsource = " + JSON.stringify(folder) + "\\n";
} else if (action === "add") {
  const [name, market] = what.split("@");
  const from = sourceOf(market);
  if (from === null) fail("Error: marketplace '" + market + "' not found");
  const entry = marketplace(from).plugins.find((plugin) => plugin.name === name);
  if (!entry) fail("Error: plugin '" + name + "' not found in marketplace '" + market + "'");
  const version = JSON.parse(fs.readFileSync(path.join(from, entry.source.path, ".codex-plugin", "plugin.json"), "utf8")).version;
  // Codex copies the plugin into its cache, under the version in its manifest, in place of the one it had.
  const cache = path.join(dir, "plugins", "cache", market, name);
  fs.rmSync(cache, { recursive: true, force: true });
  fs.mkdirSync(path.join(cache, version), { recursive: true });
  const table = '[plugins."' + what + '"]\\nenabled = ';
  config = config.includes(table) ? config.replace(table + "false", table + "true") : config + "\\n" + table + "true\\n";
} else {
  console.error("unexpected: " + words.join(" "));
  process.exit(2);
}
fs.writeFileSync(configFile, config);
`,
  );
  return bin;
}

test("both flavors' plugins on one computer: each client adds its own under its own key, and plugin update of one leaves the other's", { skip: onWindows }, () => {
  const home = mkdtempSync(join(root, "both-"));
  for (const program of [".claude", ".codex"]) mkdirSync(join(home, program));
  const path = `${programs()}:/usr/bin:/bin`;
  const place = (flavor: Flavor, version?: string) => {
    const folder = join(home, HOMES[flavor], "plugin");
    rmSync(folder, { recursive: true, force: true });
    cpSync(release(flavor).unpacked, folder, { recursive: true });
    for (const manifest of ["modelhum/.codex-plugin/plugin.json", "claude-code/.claude-plugin/plugin.json"]) {
      const file = join(folder, "plugins", manifest);
      if (version) writeFileSync(file, JSON.stringify({ ...json(file), version }, null, 2));
    }
    return folder;
  };
  const client = (flavor: Flavor, args: string[]) => {
    const source = join(REPO, "client", "src", flavor === "production" ? "modelhum.ts" : "modelhum-dev.ts");
    const env = { HOME: home, PATH: path, MODELHUM_RELAY: "http://127.0.0.1:1", MODELHUM_SERVICE_DRY_RUN: "1", MODELHUM_AUTO_UPDATE: "off", MODELHUM_SENTRY_DSN: "off", NODE_NO_WARNINGS: "1" };
    const done = spawnSync(process.execPath, [source, ...args], { env, encoding: "utf8" });
    assert.equal(done.status, 0, `${flavor} ${args.join(" ")}: ${done.stderr}${done.stdout}`);
    return done.stdout;
  };
  const calls = (program: string) => readFileSync(join(home, program, "calls.log"), "utf8").trim().split("\n");
  const state = () => {
    const settings = json(join(home, ".claude", "settings.json"));
    const installed = json(join(home, ".claude", "plugins", "installed_plugins.json")).plugins;
    const codex = tomlTables(readFileSync(join(home, ".codex", "config.toml"), "utf8"));
    const of = (flavor: Flavor) => {
      const key = KEYS[flavor];
      const [plugin, marketplace] = key.split("@") as [string, string];
      return {
        claude: { enabled: settings.enabledPlugins[key], marketplace: settings.extraKnownMarketplaces[marketplace]?.source.path, installed: installed[key]?.map((install: Json) => install.version) },
        codex: { enabled: codex.get(JSON.stringify(["plugins", key]))?.get("enabled"), marketplace: codex.get(JSON.stringify(["marketplaces", marketplace]))?.get("source"), cached: readdirSync(join(home, ".codex", "plugins", "cache", marketplace, plugin)) },
      };
    };
    return { production: of("production"), dev: of("dev"), keys: Object.keys(settings.enabledPlugins).sort() };
  };
  const folders = { production: place("production"), dev: place("dev") };
  const version = json(join(REPO, "plugins", "claude-code", ".claude-plugin", "plugin.json")).version as string;
  const placed = (flavor: Flavor, at: string) => ({ claude: { enabled: true, marketplace: folders[flavor], installed: [at] }, codex: { enabled: true, marketplace: folders[flavor], cached: [at] } });

  for (const flavor of ["production", "dev"] as const) {
    const said = client(flavor, ["plugin", "install"]);
    const { app } = flavorNamed(flavor);
    assert.ok(said.startsWith(`Added the ${app} plugin ${version} to Claude Code.\n`), said);
    assert.ok(said.includes(`\nAdded the ${app} plugin ${version} to Codex.\n`), said);
  }
  const both = state();
  assert.deepEqual(both, { production: placed("production", version), dev: placed("dev", version), keys: [KEYS.dev, KEYS.production] });
  assert.deepEqual(calls(".claude"), [`plugin marketplace add ${folders.production}`, `plugin install ${KEYS.production} --scope user`, `plugin marketplace add ${folders.dev}`, `plugin install ${KEYS.dev} --scope user`]);
  assert.deepEqual(calls(".codex"), [`plugin marketplace add ${folders.production}`, `plugin add ${KEYS.production}`, `plugin marketplace add ${folders.dev}`, `plugin add ${KEYS.dev}`]);

  place("dev", "9.9.9");
  assert.match(client("dev", ["plugin", "update"]), /^The Modelhum Dev plugin in Claude Code is now version 9\.9\.9\.\n\nThe Modelhum Dev plugin in Codex is now version 9\.9\.9\.\n/);
  const updated = state();
  assert.deepEqual(updated, { ...both, dev: placed("dev", "9.9.9") }, "production's plugin is as it was");
  assert.deepEqual(calls(".claude").slice(4), [`plugin update ${KEYS.dev} --scope user`]);
  assert.deepEqual(calls(".codex").slice(4), [`plugin add ${KEYS.dev}`]);

  assert.equal(client("production", ["plugin", "update"]), `The Modelhum plugin in Claude Code is up to date, at version ${version}.\n\nThe Modelhum plugin in Codex is up to date, at version ${version}.\n`);
  assert.deepEqual(state(), updated, "dev's plugin is as it was");
  assert.deepEqual(calls(".claude").slice(5), [`plugin update ${KEYS.production} --scope user`]);
  assert.deepEqual(calls(".codex").slice(5), [`plugin add ${KEYS.production}`]);
});
