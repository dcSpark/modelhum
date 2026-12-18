// install.sh and install.ps1 install the flavor of Modelhum that MODELHUM_FLAVOR names, with the
// names that client/src/flavor.ts gives it, and refuse a flavor that flavors.json does not have.
// install.sh runs here for real, from a release folder of stand-in files.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { FLAVOR_NAMES, flavorNamed, SKILLS, skillFolder, skillReleaseFile, type Flavor } from "../client/src/flavor.ts";

const ROOT = join(import.meta.dirname, "..");
const INSTALLER = readFileSync(join(ROOT, "install.sh"), "utf8");
const WINDOWS_INSTALLER = readFileSync(join(ROOT, "install.ps1"), "utf8");

const os = process.platform === "darwin" ? "darwin" : "linux";
const arch = process.arch === "arm64" ? "arm64" : "x64";
const work = realpathSync(mkdtempSync(join(tmpdir(), "modelhum-installers-")));
after(() => rmSync(work, { recursive: true, force: true }));

const camel = (words: string[]) => words.map((word, i) => (i === 0 ? word : word[0]!.toUpperCase() + word.slice(1))).join("");

/** The rows of a flavor table, as { flavor: { key: value } }, with each key as client/src/flavor.ts names it. */
function rows(table: string, row: RegExp, assignment: RegExp, key: (name: string) => string): Record<string, Record<string, string>> {
  return Object.fromEntries([...table.matchAll(row)].map(([, flavor, assignments]) => [flavor, Object.fromEntries([...assignments!.matchAll(assignment)].map(([, name, value]) => [key(name!), value]))]));
}

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const names = (flavor: Flavor, keys: string[]) => Object.fromEntries(keys.map((key) => [key, flavor[key as keyof Flavor]]));

test("the flavor tables of install.sh and install.ps1 give each flavor of flavors.json its names", () => {
  const sh = /\nFLAVOR="\$\{MODELHUM_FLAVOR:-production\}"\ncase "\$FLAVOR" in\n([\s\S]*?)\nesac\n/.exec(INSTALLER)?.[1];
  assert.ok(sh, "install.sh has its flavor table after the flavor line");
  const shRows = rows(sh, /^ {2}(\w+)\) (.*) ;;$/gm, /FLAVOR_(\w+)="([^"]*)"/g, (name) => camel(name.toLowerCase().split("_")));
  assert.deepEqual(Object.keys(shRows), FLAVOR_NAMES);
  for (const name of FLAVOR_NAMES) assert.deepEqual(shRows[name], names(flavorNamed(name), ["app", "appFile", "identifier", "command", "home", "skillPrefix"]), name);

  const ps1 = /\n {2}\$Flavor = if \(\$env:MODELHUM_FLAVOR\) \{ \$env:MODELHUM_FLAVOR \} else \{ "production" \}\n {2}switch -CaseSensitive \(\$Flavor\) \{\n([\s\S]*?)\n {4}default \{/.exec(WINDOWS_INSTALLER)?.[1];
  assert.ok(ps1, "install.ps1 has its flavor table after the flavor line");
  const ps1Rows = rows(ps1, /^ {4}"(\w+)" \{ (.*) \}$/gm, /\$Flavor(\w+) = "([^"]*)"/g, (name) => name[0]!.toLowerCase() + name.slice(1));
  assert.deepEqual(Object.keys(ps1Rows), FLAVOR_NAMES);
  for (const name of FLAVOR_NAMES) assert.deepEqual(ps1Rows[name], names(flavorNamed(name), ["app", "appFile", "command", "home", "skillPrefix", "watchRunValue"]), name);
});

const sha256 = (bytes: string | Buffer) => createHash("sha256").update(bytes).digest("hex");

/** Writes the release files of one flavor into a release folder: a stand-in client, the skills, and a stand-in app. */
function addRelease(folder: string, flavor: Flavor) {
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, `${flavor.command}-${os}-${arch}`), `#!/bin/sh\necho 1.0.0-${flavor.name}\n`, { mode: 0o755 });
  for (const { name, file } of SKILLS) {
    const skill = readFileSync(join(ROOT, "skill", file), "utf8").replace(/^name: .*$/m, `name: ${skillFolder(flavor, name)}`);
    writeFileSync(join(folder, skillReleaseFile(flavor, file)), skill);
  }
  if (os === "darwin") {
    const app = join(work, "stand-in", flavor.name, `${flavor.app}.app`);
    mkdirSync(join(app, "Contents", "MacOS"), { recursive: true });
    writeFileSync(join(app, "Contents", "MacOS", flavor.appFile), `#!/bin/sh\n# ${flavor.name}\n`, { mode: 0o755 });
    assert.equal(spawnSync("ditto", ["-c", "-k", "--keepParent", app, join(folder, `${flavor.appFile}-${os}-${arch}.zip`)]).status, 0);
  } else {
    writeFileSync(join(folder, `${flavor.appFile}-${os}-${arch}.AppImage`), `#!/bin/sh\n# ${flavor.name}\n`, { mode: 0o755 });
  }
}

function sumUp(folder: string) {
  const files = readdirSync(folder).filter((name) => name !== "checksums.txt");
  writeFileSync(join(folder, "checksums.txt"), files.map((name) => `${sha256(readFileSync(join(folder, name)))}  ${name}\n`).join(""));
}

const PATH = "/usr/bin:/bin:/usr/sbin:/sbin";

function install(script: string, home: string, release: string, env: Record<string, string> = {}, cwd?: string, args: string[] = []): { code: number; out: string; err: string } {
  const ran = spawnSync("sh", ["-s", "--", ...args], { cwd, input: script, encoding: "utf8", env: { PATH, HOME: home, MODELHUM_DOWNLOAD_BASE: `file://${release}`, DISPLAY: ":99", ...env }, timeout: 60_000 });
  return { code: ran.status ?? 1, out: ran.stdout, err: ran.stderr };
}

test("an installer refuses a flavor that flavors.json does not have, before it changes anything", () => {
  const home = join(work, "home-nightly");
  mkdirSync(join(home, ".claude"), { recursive: true });
  const refused = install(INSTALLER, home, join(work, "nowhere"), { MODELHUM_FLAVOR: "nightly" });
  assert.equal(refused.code, 1);
  assert.equal(refused.err, `modelhum: MODELHUM_FLAVOR is nightly, which is not a flavor of Modelhum.\nSet it to ${FLAVOR_NAMES.join(" or ")}.\n`);
  assert.deepEqual(readdirSync(home), [".claude"]);
  assert.ok(WINDOWS_INSTALLER.includes(`default { throw "modelhum: MODELHUM_FLAVOR is $Flavor, which is not a flavor of Modelhum.\`nSet it to ${FLAVOR_NAMES.join(" or ")}." }`));
});

test("the website installer selects Grok Bot only in its workspace and verifies its plugin before a change", () => {
  const home = join(work, "ordinary");
  const workspace = join(work, "cloud");
  const release = join(work, "grok-release");
  mkdirSync(home);
  mkdirSync(workspace);
  const script = INSTALLER.replaceAll("/workspace", workspace);
  for (const name of FLAVOR_NAMES) {
    const flavor = flavorNamed(name);
    addRelease(release, flavor);
    const plugin = flavor.command + "-grok-bot";
    const archive = join(release, plugin + ".zip");
    const pack = spawnSync("sh", [join(ROOT, "client/build-web-plugin.sh"), "--grok-bot", archive], { env: { ...process.env, MODELHUM_FLAVOR: name }, encoding: "utf8" });
    assert.equal(pack.status, 0, pack.stderr);
    sumUp(release);
    const dir = join(workspace, "grok-bot", flavor.home);
    const env = { MODELHUM_FLAVOR: name, GROK_BOT_CLAIM_PRINCIPAL: "private-marker" };
    const done = install(script, home, release, env);
    assert.equal(done.code, 0, done.err);
    assert.ok(done.out.includes(`sh ${dir}/bin/grok-bot.sh setup --agent grok --wait 0 --no-browser`));
    assert.match(done.out, /personal webhook routine/);
    assert.match(done.out, /Ask before you create, change or resume/);
    assert.doesNotMatch(done.out, /private-marker|notices on\b|watch install|opens the relay|no skill was installed/);
    assert.deepEqual(readdirSync(home), []);
    assert.ok(existsSync(join(dir, "bin", flavor.command)));
    for (const [source, target] of [["SKILL.md", "grok-bot.SKILL.md"], ["scripts/modelhum.sh", "bin/grok-bot.sh"]] as const) {
      const packed = spawnSync("unzip", ["-p", archive, `skills/${plugin}/${source}`]);
      assert.equal(packed.status, 0);
      assert.deepEqual(readFileSync(join(dir, target)), packed.stdout);
    }
    const helper = join(dir, "bin/grok-bot.sh");
    const before = readFileSync(helper);
    writeFileSync(archive, "damaged");
    const broken = install(script, home, release, env);
    assert.notEqual(broken.code, 0);
    assert.match(broken.err, /checksum/);
    assert.deepEqual(readFileSync(helper), before);
    rmSync(archive);
    sumUp(release);
    assert.notEqual(install(script, home, release, env).code, 0);
    assert.deepEqual(readFileSync(helper), before);
  }
  const ordinary = install(script, home, release);
  assert.equal(ordinary.code, 0, ordinary.err);
  assert.ok(existsSync(join(home, ".modelhum/bin/modelhum")), "the workspace alone is not a Grok Bot marker");
  assert.doesNotMatch(ordinary.out, /grok-bot|webhook|ChatGPT Work/);
});

test("the website installer recognizes a Work session and verifies the matching web ZIP before changing files", () => {
  const home = join(work, "chat-home");
  const workspace = join(work, "chat-workspace");
  const session = join(workspace, "scratch", "e00a0a017944");
  const release = join(work, "chat-release");
  mkdirSync(session, { recursive: true });
  mkdirSync(join(home, ".claude"), { recursive: true });
  const script = INSTALLER.replaceAll("/workspace", workspace);
  for (const name of FLAVOR_NAMES) {
    const flavor = flavorNamed(name);
    addRelease(release, flavor);
    const plugin = flavor.command + "-web";
    const archive = join(release, plugin + ".zip");
    const pack = spawnSync("sh", [join(ROOT, "client/build-web-plugin.sh"), archive], { env: { ...process.env, MODELHUM_FLAVOR: name }, encoding: "utf8" });
    assert.equal(pack.status, 0, pack.stderr);
    sumUp(release);
    const env = { MODELHUM_FLAVOR: name };
    const dir = join(workspace, flavor.home);
    const installed = install(script, home, release, env, session);
    assert.equal(installed.code, 0, installed.err);
    const skill = join(dir, "chatgpt-work");
    const runner = join(skill, "scripts/modelhum.sh");
    assert.ok(installed.out.includes(`sh ${runner} setup --agent chatgpt --wait 0 --no-browser`), installed.out);
    const uploaded = join(skill, plugin + ".zip");
    assert.deepEqual(readFileSync(uploaded), readFileSync(archive));
    assert.ok(installed.out.split("\n").includes("  " + uploaded));
    assert.ok(installed.out.includes(`use Plugin Creator to save ${flavor.app} Private`));
    assert.match(installed.out, /Reuse an existing copy/);
    assert.match(installed.out, /on request/);
    assert.doesNotMatch(installed.out, /Connect the MCP server|Add custom|channel\.message/);
    assert.equal(installed.out.includes("Shinkai Foundation"), name === "production");
    assert.match(installed.out, /OpenAI/);
    assert.doesNotMatch(installed.out, /Grok Bot|webhook|watch install|notices on|desktop|no skill was installed/);
    assert.deepEqual(readdirSync(home), [".claude"]);
    assert.deepEqual(readdirSync(join(home, ".claude")), []);
    assert.deepEqual(readdirSync(join(dir, "bin")), [flavor.command]);
    for (const file of ["SKILL.md", "scripts/modelhum.sh"]) {
      const packed = spawnSync("unzip", ["-p", archive, `skills/${plugin}-private/${file}`]);
      assert.equal(packed.status, 0);
      assert.deepEqual(readFileSync(join(skill, file)), packed.stdout);
    }
    const explicit = install(script, home, release, env, home, ["--harness", "chatgpt-work"]);
    assert.equal(explicit.out, installed.out, explicit.err);
    const chat = install(script, home, release, { ...env, GROK_BOT_CLAIM_PRINCIPAL: "test", MODELHUM_HARNESS: "chatgpt-work" });
    assert.equal(chat.out, installed.out, chat.err);
    for (const cwd of [workspace, join(workspace, "scratch")]) {
      const again = install(script, home, release, env, cwd);
      assert.equal(again.out, installed.out, again.err);
    }
    const before = readFileSync(runner);
    const verified = readFileSync(uploaded);
    writeFileSync(archive, "damaged");
    assert.match(install(script, home, release, env, session).err, /checksum/);
    sumUp(release);
    assert.match(install(script, home, release, env, session).err, /plugin is incomplete/);
    rmSync(archive);
    sumUp(release);
    assert.notEqual(install(script, home, release, env, session).code, 0);
    assert.deepEqual(readFileSync(runner), before);
    assert.deepEqual(readFileSync(uploaded), verified);
  }
});

test("Work detection respects other programs, custom homes and the device approval boundary", () => {
  const workspace = join(work, "shared");
  const session = join(workspace, "scratch", "abc123def456");
  const home = join(work, "custom");
  const release = join(work, "custom-release");
  const script = INSTALLER.replaceAll("/workspace", workspace);
  mkdirSync(session, { recursive: true });
  mkdirSync(home);
  addRelease(release, flavorNamed("production"));
  sumUp(release);
  assert.match(install(script, home, release, {}, session, ["--join", `hi_${"a".repeat(43)}.${"A".repeat(32)}`]).err, /without --join/);
  assert.match(install(script, home, release, { GROK_BOT_CLAIM_PRINCIPAL: "" }, session).err, /Grok Bot/);
  assert.match(install(INSTALLER.replaceAll("/workspace", join(work, "absent")), home, release, {}, home, ["--harness", "chatgpt-work"]).err, /ChatGPT Work/);
  assert.deepEqual(readdirSync(home), []);
  const custom = join(home, "custom");
  assert.equal(install(script, home, release, { MODELHUM_HOME: custom }, session).code, 0);
  assert.ok(existsSync(join(custom, "bin/modelhum")));
  assert.equal(install(script, home, release, {}, session, ["--harness", "claude"]).code, 0);
  assert.ok(existsSync(join(home, ".modelhum/bin/modelhum")));
  assert.deepEqual(readdirSync(workspace), ["scratch"]);
});

test("ChatGPT desktop installs the local client and offers the app, even inside a scratch folder", () => {
  const workspace = join(work, "desktop-project");
  const session = join(workspace, "scratch", "local");
  const script = INSTALLER.replaceAll("/workspace", workspace);
  const release = join(work, "desktop-release");
  mkdirSync(session, { recursive: true });
  for (const name of FLAVOR_NAMES) {
    const flavor = flavorNamed(name);
    addRelease(release, flavor);
    sumUp(release);
    const home = mkdtempSync(join(work, "desktop-"));
    const env = { MODELHUM_FLAVOR: name, CODEX_INTERNAL_ORIGINATOR_OVERRIDE: name === "production" ? "Codex Desktop" : "ChatGPT Desktop" };
    const app = os === "darwin" ? join(home, "Applications", flavor.app + ".app") : join(home, flavor.home, flavor.appFile + ".AppImage");
    const local = install(script, home, release, env, session);
    assert.equal(local.code, 0, local.err);
    assert.ok(existsSync(join(home, flavor.home, "bin", flavor.command)));
    assert.ok(!existsSync(app));
    assert.match(local.out, /MODELHUM_NO_APP=0/);
    assert.doesNotMatch(local.out, /ChatGPT Work|MCP server|channel\.message|--no-browser/);
    const runtime = install(script, home, release, { MODELHUM_FLAVOR: name, CODEX_APP_RUNTIME_CLI_PATH: "/desktop/cli" }, session);
    assert.equal(runtime.code, 0, runtime.err);
    assert.ok(!existsSync(app));
    const withApp = install(script, home, release, { ...env, MODELHUM_NO_APP: "0" }, session);
    assert.equal(withApp.code, 0, withApp.err);
    assert.ok(existsSync(app));
    const again = install(script, home, release, env, session);
    assert.equal(again.code, 0, again.err);
    assert.ok(existsSync(app));
    assert.doesNotMatch(again.out, /MODELHUM_NO_APP=0/);
  }
  assert.deepEqual(readdirSync(workspace), ["scratch"]);
});

test("each flavor installs under its own names, and the two sit side by side in one home", () => {
  const release = join(work, "release");
  for (const name of FLAVOR_NAMES) addRelease(release, flavorNamed(name));
  sumUp(release);
  const home = join(work, "home-both");
  for (const folder of [".claude", ".grok", ".hermes", "Library/LaunchAgents"]) mkdirSync(join(home, folder), { recursive: true });
  const production = flavorNamed("production");
  writeFileSync(join(home, "Library", "LaunchAgents", `${production.watchLabel}.plist`), "");

  const previous = join(home, ".claude", "skills", "modelhum");
  mkdirSync(previous, { recursive: true });
  writeFileSync(join(previous, "SKILL.md"), "---\nname: modelhum\n---\n");
  writeFileSync(join(previous, "notes.md"), "Keep this file.");
  const said: Record<string, string> = {};
  for (const name of [...FLAVOR_NAMES, "production"]) {
    const done = install(INSTALLER, home, release, { MODELHUM_FLAVOR: name });
    assert.equal(done.code, 0, done.out + done.err);
    said[name] = done.out;
  }

  for (const name of FLAVOR_NAMES) {
    const flavor = flavorNamed(name);
    const client = join(home, flavor.home, "bin", flavor.command);
    assert.equal(readFileSync(client, "utf8"), `#!/bin/sh\necho 1.0.0-${name}\n`, name);
    const installedApp = os === "darwin" ? `${flavor.app}.app` : `${flavor.appFile}.AppImage`;
    const app = os === "darwin" ? join(home, "Applications", installedApp, "Contents", "MacOS", flavor.appFile) : join(home, flavor.home, installedApp);
    assert.equal(readFileSync(app, "utf8"), `#!/bin/sh\n# ${name}\n`, name);
    for (const { name: skill, file } of SKILLS) {
      const released = readFileSync(join(release, skillReleaseFile(flavor, file)), "utf8");
      assert.match(released, new RegExp(`^name: ${skillFolder(flavor, skill)}$`, "m"));
      assert.equal(readFileSync(join(home, flavor.home, file), "utf8"), released, "the flavor's folder keeps the skill under production's name");
      for (const programs of [".claude", ".grok", ".hermes"]) assert.equal(readFileSync(join(home, programs, "skills", skillFolder(flavor, skill), skill === "modelhum" ? "shared.md" : "SKILL.md"), "utf8"), released);
    }
    assert.match(said[name]!, new RegExp(`^Installed ${flavor.command} 1\\.0\\.0-${name} at ${escape(client)}\\.$`, "m"));
    assert.match(said[name]!, new RegExp(`^Installed the skills ${SKILLS.filter(({ name }) => name !== "modelhum").map(({ name: skill }) => skillFolder(flavor, skill)).join(" ")} in: ~/\\.claude/skills ~/\\.grok/skills ~/\\.hermes/skills$`, "m"));
    assert.match(said[name]!, new RegExp(`^Installed the ${flavor.app} app at .*/${escape(installedApp)}\\.$`, "m"));
    assert.match(said[name]!, new RegExp(`^ {2}${escape(client)} setup --email <your email>$`, "m"));
  }
  assert.equal(existsSync(join(previous, "SKILL.md")), false);
  assert.equal(readFileSync(join(previous, "notes.md"), "utf8"), "Keep this file.");
  assert.doesNotMatch(said.production!, /background watcher/, "no account is set up");
  assert.doesNotMatch(said.dev!, /background watcher/, "production's watcher is not dev's");
  assert.doesNotMatch(said.production!, /xperimental/);
  assert.doesNotMatch(said.dev!, /\/\.modelhum\/|bin\/modelhum\b(?!-)|Modelhum (app|plugin|skills)/);
});

test("reinstall restarts only the installed watcher and leaves update restarts to the updater", () => {
  for (const name of FLAVOR_NAMES) {
    const flavor = flavorNamed(name);
    const release = join(work, "restart-" + name);
    addRelease(release, flavor);
    writeFileSync(join(release, flavor.command + "-" + os + "-" + process.arch), [
      "#!/bin/sh",
      'if [ "$*" = "watch install" ]; then echo called >> "$HOME/watch.log"; exit "$WATCH_RESULT"; fi',
      "echo 1.0.0",
    ].join("\n"));
    sumUp(release);
    const home = join(work, "restart-home-" + name);
    mkdirSync(join(home, flavor.home), { recursive: true });
    writeFileSync(join(home, flavor.home, "config.json"), "{}");
    mkdirSync(join(home, ".config/systemd/user"), { recursive: true });
    writeFileSync(join(home, ".config/systemd/user", flavor.watchUnit), "");
    const restart = (result: string, updating: string) => {
      const done = install(INSTALLER, home, release, { MODELHUM_FLAVOR: name, WATCH_RESULT: result, MODELHUM_UPDATING: updating });
      assert.equal(done.code, 0, done.out + done.err);
      return done.out;
    };
    assert.match(restart("0", "0"), /Restarted the background watcher\./);
    assert.doesNotMatch(restart("0", "1"), /background watcher/);
    const failed = restart("3", "0");
    assert.ok(failed.includes("Could not restart the background watcher.\nTo restart it, run:\n  " + join(home, flavor.home, "bin", flavor.command) + " watch install"));
    assert.equal(readFileSync(join(home, "watch.log"), "utf8"), "called\ncalled\n");
  }
});

test("on Windows, install.sh hands its flavor to install.ps1, also the one that a relay wrote in", () => {
  const release = join(work, "release-windows");
  mkdirSync(release, { recursive: true });
  writeFileSync(join(release, "install.ps1"), WINDOWS_INSTALLER);
  sumUp(release);
  const fakes = join(work, "windows-bin");
  mkdirSync(fakes, { recursive: true });
  const fake = (name: string, body: string) => {
    writeFileSync(join(fakes, name), `#!/bin/sh\n${body}\n`);
    chmodSync(join(fakes, name), 0o755);
  };
  fake("uname", 'case "$1" in -s) echo MINGW64_NT-10.0 ;; *) echo x86_64 ;; esac');
  fake("cygpath", 'echo "$2"');
  fake("powershell.exe", 'echo "install.ps1 ran with MODELHUM_FLAVOR=$MODELHUM_FLAVOR"');
  const asWindows = (script: string, env: Record<string, string>) => install(script, join(work, "home-windows"), release, { PATH: `${fakes}:${PATH}`, ...env });

  assert.match(asWindows(INSTALLER, { MODELHUM_FLAVOR: "dev" }).out, /^install\.ps1 ran with MODELHUM_FLAVOR=dev$/m);
  assert.match(asWindows(INSTALLER, {}).out, /^install\.ps1 ran with MODELHUM_FLAVOR=production$/m);
  const served = INSTALLER.replace('FLAVOR="${MODELHUM_FLAVOR:-production}"', 'FLAVOR="${MODELHUM_FLAVOR:-dev}"');
  assert.notEqual(served, INSTALLER);
  assert.match(asWindows(served, {}).out, /^install\.ps1 ran with MODELHUM_FLAVOR=dev$/m);
  assert.equal(existsSync(join(work, "home-windows", ".modelhum")), false);
});
