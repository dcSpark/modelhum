// Every machine has its own HOME and MODELHUM_HOME. Its installed client is a sh script in
// MODELHUM_HOME/bin that says a chosen version and runs this repository's client for the rest. PATH
// never has the real modelhum, and the app is a file that nothing runs.

import assert from "node:assert/strict";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, type AddressInfo } from "node:net";
import { join, relative } from "node:path";
import { test } from "node:test";
import { commandOn, fakeShell, installClient, joinWith, PATH_WITHOUT_MODELHUM, relayAndMachines } from "./harness.ts";

const onWindows = process.platform === "win32" && "the installed client of these tests is a sh script";

const PARTS = ["client", "PATH", "setup", "relay", "other devices", "updates", "app", "Claude Code", "Codex", "other AI programs", "MCP server", "watcher"];
const FIX_AND_RUN_AGAIN = "modelhum: fix the problems above.\nThen, to check again, run:\n  modelhum doctor\n";

const { relay, machine } = relayAndMachines();
type Machine = ReturnType<typeof machine>;

function write(file: string, text: string, mode = 0o644): void {
  mkdirSync(join(file, ".."), { recursive: true });
  writeFileSync(file, text, { mode });
}

async function setUp(who: Machine, version = "dev"): Promise<string> {
  await who.ok(["setup", "--email", `${who.home.split(/[\\/]/).at(-1)}@acme.test`]);
  await who.ok(["watch", "stop"]);
  return installClient(who, version);
}

const doctor = (who: Machine, extra: Record<string, string>, ...args: string[]) => who.run(["doctor", ...args], undefined, extra);

/** The app, as a file that nothing runs, with its version where the client reads it. */
function placeApp(who: Machine, version: string): string {
  if (process.platform === "darwin") {
    const app = join(who.userHome, "Apps", "Modelhum.app");
    write(join(app, "Contents", "MacOS", "Modelhum"), "");
    write(join(app, "Contents", "Info.plist"), `<plist><dict>\n<key>ModelhumVersion</key>\n<string>${version}</string>\n</dict></plist>\n`);
    return app;
  }
  const program = join(who.userHome, "Apps", "Modelhum.AppImage");
  write(program, "");
  write(join(who.home, "logs", "app-state.json"), JSON.stringify({ version }));
  return program;
}

/**
 * Claude Code with the Modelhum plugin on at 9.8.6, while the copy that the installer keeps is
 * 9.8.7, the skills as files next to the plugin, and the hooks in settings.json too.
 */
function claudeWithProblems(who: Machine): void {
  const claude = join(who.userHome, ".claude");
  write(join(who.home, "plugin", "plugins", "claude-code", ".claude-plugin", "plugin.json"), JSON.stringify({ name: "modelhum", version: "9.8.7" }));
  const hook = { type: "command", command: `${join(who.home, "bin", "modelhum")} notice hook --harness claude`, timeout: 5 };
  write(
    join(claude, "settings.json"),
    JSON.stringify({
      enabledPlugins: { "modelhum@modelhum": true },
      extraKnownMarketplaces: { modelhum: { source: { source: "directory", path: join(who.home, "plugin") } } },
      hooks: { SessionStart: [{ hooks: [hook] }], UserPromptSubmit: [{ hooks: [hook] }] },
    }),
  );
  write(join(claude, "plugins", "installed_plugins.json"), JSON.stringify({ version: 2, plugins: { "modelhum@modelhum": [{ scope: "user", version: "9.8.6" }] } }));
  write(join(claude, "skills", "modelhum", "SKILL.md"), "---\nname: modelhum\ndescription: The modelhum skill.\n---\n\n# modelhum\n");
}

const PLUGIN_UPDATE = "Claude Code runs the Modelhum plugin 9.8.6, and this computer has version 9.8.7.\n\nTo update it, run:\n  modelhum plugin update";
const SKILLS_TWICE = "Claude Code has the Modelhum plugin, and also the Modelhum skills as files in ~/.claude/skills.\nEach Modelhum skill shows two times.\n\nTo remove the files, run:\n  modelhum notices on --only claude";
const HOOKS_TWICE = "Claude Code has the Modelhum hooks in the plugin, and also in ~/.claude/settings.json.\nEach hook runs two times.\n\nTo remove them from settings.json, run:\n  modelhum notices on --only claude";

test("on a computer without the installed client, without modelhum on PATH and not set up, doctor exits 3 and says what to do about each", { skip: onWindows }, async () => {
  const ana = machine("ana");
  // Without MODELHUM_HOME, the client is in ~/.modelhum, and the line for PATH says $HOME.
  const zsh = fakeShell(relay.root, PATH_WITHOUT_MODELHUM, undefined, "zsh");
  const run = await doctor(ana, { PATH: PATH_WITHOUT_MODELHUM, SHELL: zsh, MODELHUM_HOME: "" });
  assert.equal(run.code, 3, run.stderr);
  assert.equal(readFileSync(`${zsh}.calls`, "utf8"), "-ilc\n", "it looks for modelhum on the PATH of the person's shell too");
  assert.equal(run.stderr, FIX_AND_RUN_AGAIN);
  const [said, checked] = run.stdout.split("\n\nChecked:\n");
  assert.equal(
    said,
    [
      "Found 3 problems.",
      "The modelhum client is not installed at ~/.modelhum/bin/modelhum.\nThe plugins' hooks, the MCP server and the Modelhum app run it from there.\n\nTo install it, run:\n  curl -fsSL https://modelhum.com/install.sh | sh",
      'The modelhum command is not on PATH.\nAn AI then has to run it as ~/.modelhum/bin/modelhum.\n\nTo put it on PATH, add this line to ~/.zshrc:\n  export PATH="$HOME/.modelhum/bin:$PATH"\nNew terminals and new AI sessions then find it.',
      "Modelhum is not set up on this machine.\n\nTo set it up, run:\n  modelhum setup",
    ].join("\n\n"),
  );
  const lines = checked!.trimEnd().split("\n");
  assert.deepEqual(lines.map((line) => /^- ([^:]+):/.exec(line)?.[1]), PARTS);
  assert.ok(lines.includes("- client: not installed at ~/.modelhum/bin/modelhum"), checked);
  assert.ok(lines.includes(`- relay: ${relay.url} answers`), checked);
  assert.match(checked!, /\n- MCP server: answers, with \d+ tools\n/, "without the installed client, it asks the server of the client that runs doctor");

  const bash = await doctor(ana, { PATH: PATH_WITHOUT_MODELHUM, SHELL: fakeShell(relay.root, PATH_WITHOUT_MODELHUM, undefined, "bash") });
  const line = `export PATH="${join(ana.home, "bin")}:$PATH"`;
  assert.ok(bash.stdout.includes(`add this line to ${process.platform === "darwin" ? "~/.bash_profile" : "~/.bashrc"}:\n  ${line}\n`), bash.stdout);
});

test("on a computer where everything works, doctor finds no problems and lists what it checked", { skip: onWindows }, async () => {
  const bea = machine("bea");
  const path = await setUp(bea, "9.9.9");
  const run = await doctor(bea, { PATH: path });
  assert.equal(run.code, 0, run.stdout + run.stderr);
  assert.equal(run.stderr, "");
  const installed = join(bea.home, "bin", "modelhum");
  assert.equal(
    run.stdout.replace(/answers, with \d+ tools/, "answers, with N tools"),
    [
      "Found no problems.",
      "",
      "Checked:",
      `- client: 9.9.9 at ${installed}`,
      `- PATH: modelhum is ${installed}`,
      "- setup: bea@acme.test, the device bea, the agent main",
      `- relay: ${relay.url} answers, and accepts the agent main`,
      "- other devices: none",
      "- updates: a development build, so it does not look for releases",
      "- app: not installed. It is optional.",
      "- Claude Code: not on this computer",
      "- Codex: not on this computer",
      "- other AI programs: none of them is on this computer",
      "- MCP server: answers, with N tools",
      "- watcher: not running, so this computer does not answer the person's other devices. modelhum watch install starts it, and so does an AI that opens or joins a channel, or sends a message.",
      "",
    ].join("\n"),
  );
});

test("a modelhum command that only the person's shell has on its PATH is no problem, as when the Modelhum app runs doctor with the system's PATH", { skip: onWindows }, async () => {
  const kit = machine("kit");
  const path = await setUp(kit);
  const shell = fakeShell(relay.root, path);
  const run = await doctor(kit, { PATH: PATH_WITHOUT_MODELHUM, SHELL: shell });
  assert.equal(run.code, 0, run.stdout + run.stderr);
  assert.ok(run.stdout.includes(`\n- PATH: modelhum is ${join(kit.home, "bin", "modelhum")}, on the PATH of the person's shell\n`), run.stdout);
  assert.equal(readFileSync(`${shell}.calls`, "utf8"), "-ilc\n");
});

test("Claude Code: an older plugin, the skills as files next to it, and its hooks in settings.json too are each a problem, and notices on removes the two last", { skip: onWindows }, async () => {
  const cy = machine("cy");
  const path = await setUp(cy);
  claudeWithProblems(cy);
  const run = await doctor(cy, { PATH: path });
  assert.equal(run.code, 3, run.stderr);
  assert.ok(run.stdout.startsWith(["Found 3 problems.", PLUGIN_UPDATE, SKILLS_TWICE, HOOKS_TWICE, "Checked:\n"].join("\n\n")), run.stdout);
  assert.match(run.stdout, /\n- Claude Code: the Modelhum plugin 9\.8\.6 is on\n/);

  await cy.ok(["notices", "on", "--only", "claude"], undefined, { PATH: path });
  const after = await doctor(cy, { PATH: path });
  assert.ok(after.stdout.startsWith(`Found 1 problem.\n\n${PLUGIN_UPDATE}\n\nChecked:\n`), after.stdout);
});

test("Codex without the Modelhum plugin is a problem, because Codex gets the skills only from it", { skip: onWindows }, async () => {
  const dee = machine("dee");
  const path = await setUp(dee);
  mkdirSync(join(dee.userHome, ".codex"));
  const run = await doctor(dee, { PATH: path });
  assert.equal(run.code, 3, run.stderr);
  assert.ok(
    run.stdout.startsWith(
      "Found 1 problem.\n\nCodex does not have the Modelhum plugin.\nCodex gets the Modelhum skills, notices and MCP server only from the plugin.\n\nTo add it, run:\n  modelhum plugin install --only codex\n\nChecked:\n",
    ),
    run.stdout,
  );
  assert.match(run.stdout, /\n- Codex: no Modelhum plugin\n/);
});

test("an app of another version than the installed client is a problem, and its fix depends on which of the two is older", { skip: onWindows }, async () => {
  const eli = machine("eli");
  const path = await setUp(eli, "0.20.0");
  const app = placeApp(eli, "0.21.0");
  const newer = await doctor(eli, { PATH: path, MODELHUM_APP: app });
  assert.equal(newer.code, 3, newer.stderr);
  assert.ok(
    newer.stdout.includes(
      `\n\nThe Modelhum app is version 0.21.0, and the installed client is version 0.20.0.\nThe app cannot read what a client of another version answers.\n\nTo bring both to the latest release, run:\n  ${commandOn(eli)} update\n\n`,
    ),
    newer.stdout,
  );
  assert.ok(newer.stdout.includes(`\n- app: 0.21.0 at ~/Apps/${app.split("/").at(-1)}, not running, does not open at login\n`), newer.stdout);

  placeApp(eli, "0.19.0");
  const older = await doctor(eli, { PATH: path, MODELHUM_APP: app });
  assert.ok(
    older.stdout.includes(
      `\n\nThe Modelhum app is version 0.19.0, and the installed client is version 0.20.0.\nThe app cannot read what a client of another version answers.\n\nTo get the app of the client's release, run the install command again:\n  curl -fsSL ${relay.url}/install.sh | sh\n\n`,
    ),
    older.stdout,
  );
});

test("a watcher that runs another version than the installed client is a problem", { skip: onWindows }, async () => {
  const fia = machine("fia");
  const path = await setUp(fia, "0.20.0");
  // A running watcher, as far as watch.json says: this test's own process, which runs.
  write(join(fia.home, "watch.json"), JSON.stringify({ pid: process.pid, version: "0.19.0", heartbeat: Date.now(), relay: relay.url, email: "fia@acme.test", agents: {} }));
  const run = await doctor(fia, { PATH: path });
  assert.equal(run.code, 3, run.stderr);
  assert.ok(run.stdout.startsWith("Found 1 problem.\n\nThe watcher runs Modelhum 0.19.0, and the installed client is 0.20.0.\n\nTo restart it with the installed client, run:\n  modelhum watch install\n\nChecked:\n"), run.stdout);
  assert.match(run.stdout, /\n- watcher: runs Modelhum 0\.19\.0, and does not start at login\n$/);
});

test("a relay that cannot be reached is a problem, with the network as the next thing to check", { skip: onWindows }, async () => {
  const gus = machine("gus");
  const path = await setUp(gus);
  const closed = createServer();
  await new Promise<void>((resolve) => closed.listen(0, "127.0.0.1", resolve));
  const port = (closed.address() as AddressInfo).port;
  await new Promise((resolve) => closed.close(resolve));
  const config = gus.config();
  writeFileSync(join(gus.home, "config.json"), JSON.stringify({ ...config, relay: `http://127.0.0.1:${port}` }));

  const run = await doctor(gus, { PATH: path });
  assert.equal(run.code, 3, run.stderr);
  assert.match(run.stdout, new RegExp(`^Found 1 problem\\.\\n\\nCould not reach the relay at http://127\\.0\\.0\\.1:${port} \\([^)]*\\)\\n\\nCheck the network, then run this again:\\n {2}modelhum doctor\\n\\nChecked:\\n`));
  assert.match(run.stdout, new RegExp(`\\n- relay: could not ask http://127\\.0\\.0\\.1:${port}\\n`));
});

/** Each file and folder under `folder` with what the file holds, except under `except`. */
function tree(folder: string, except?: string): Record<string, string> {
  const found: Record<string, string> = {};
  const walk = (at: string) => {
    for (const entry of readdirSync(at, { withFileTypes: true })) {
      const path = join(at, entry.name);
      if (path === except) continue;
      if (entry.isDirectory()) {
        found[`${relative(folder, path)}/`] = "";
        walk(path);
      } else {
        found[relative(folder, path)] = readFileSync(path, "base64");
      }
    }
  };
  if (existsSync(folder)) walk(folder);
  return found;
}

test("doctor changes nothing: HOME and MODELHUM_HOME have the same files with the same contents after it, except the logs", { skip: onWindows }, async () => {
  const hal = machine("hal");
  const path = await setUp(hal, "0.20.0");
  claudeWithProblems(hal);
  mkdirSync(join(hal.userHome, ".codex"));
  mkdirSync(join(hal.userHome, ".grok"));
  write(join(hal.home, "SKILL.md"), "---\nname: modelhum\n---\n");
  const app = placeApp(hal, "0.21.0");
  const before = { home: tree(hal.userHome), modelhum: tree(hal.home, join(hal.home, "logs")) };

  for (const args of [[], ["--json"]]) {
    const run = await doctor(hal, { PATH: path, MODELHUM_APP: app }, ...args);
    assert.equal(run.code, 3, run.stderr);
  }
  assert.deepEqual({ home: tree(hal.userHome), modelhum: tree(hal.home, join(hal.home, "logs")) }, before);
});

test("doctor --json has the same checks as the text, and counts the problems that it lists", { skip: onWindows }, async () => {
  const ivy = machine("ivy");
  const path = await setUp(ivy);
  claudeWithProblems(ivy);
  mkdirSync(join(ivy.userHome, ".codex"));
  const text = await doctor(ivy, { PATH: path });
  const json = await doctor(ivy, { PATH: path }, "--json");
  assert.equal(json.code, 3, json.stderr);
  assert.equal(json.stderr, FIX_AND_RUN_AGAIN);
  const report = JSON.parse(json.stdout) as { version: string; problems: number; checks: { part: string; found: string; problems: string[]; notes: string[] }[] };
  assert.equal(report.version, "dev");
  assert.deepEqual(report.checks.map((check) => check.part), PARTS);
  const problems = report.checks.flatMap((check) => check.problems);
  assert.equal(report.problems, problems.length);
  assert.equal(problems.length, 4);
  assert.deepEqual(report.checks.find((check) => check.part === "Claude Code")!.problems, [PLUGIN_UPDATE, SKILLS_TWICE, HOOKS_TWICE]);
  const notes = report.checks.flatMap((check) => check.notes);
  const checked = ["Checked:", ...report.checks.map(({ part, found }) => `- ${part}: ${found}`)].join("\n");
  assert.equal(text.stdout.replace(/with \d+ tools/, "with N tools"), `${["Found 4 problems.", ...problems, ...notes, checked].join("\n\n")}\n`.replace(/with \d+ tools/, "with N tools"));
});

test("doctor takes no other argument", async () => {
  const jo = machine("jo");
  for (const args of [["extra"], ["--fix"]]) {
    const run = await doctor(jo, { PATH: PATH_WITHOUT_MODELHUM }, ...args);
    assert.equal(run.code, 1, args.join(" "));
  }
});

test("doctor says how the keys of the person's other devices stand, and names one that was set up again", { skip: onWindows }, async () => {
  const ike = machine("ike");
  const path = await setUp(ike, "9.9.9");
  const studio = machine("ike-studio");
  await joinWith(ike, studio, { device: "studio" });
  const laptop = machine("ike-laptop");
  await joinWith(studio, laptop, { device: "laptop" });
  const others = async (who: Machine) => {
    const run = await doctor(who, { PATH: path });
    return { ...run, line: /\n- other devices: (.*)\n/.exec(run.stdout)?.[1]?.split(", ").find((line) => line.includes("laptop")) };
  };


  assert.equal((await others(ike)).line, "this computer did not write to laptop yet");
  assert.equal((await others(studio)).line, "laptop has the keys that this computer remembers");

  await ike.ok(["send", "--to", "ike@acme.test/laptop/main", "--new-agent"], "hello laptop");
  const known = await others(ike);
  assert.equal(known.line, "laptop has the keys that this computer remembers");
  assert.doesNotMatch(known.stdout, /other keys/);

  // The laptop is set up again under its name, so it has other keys at the same address.
  await ike.ok(["devices", "remove", "laptop"]);
  await joinWith(studio, machine("ike-laptop-again"), { device: "laptop", extra: { MODELHUM_DEVICE: "laptop" } });
  const pins = join(ike.home, "keys.json");
  const before = readFileSync(pins);
  const changed = await others(ike);
  assert.deepEqual(readFileSync(pins), before, "doctor leaves the remembered keys unchanged");
  assert.equal(changed.code, 3);
  assert.equal(changed.line, "laptop has other keys than this computer remembers");
  assert.ok(
    changed.stdout.includes(
      "\n\nThe device laptop has other keys than this computer remembers.\nThis happens when that machine was reset and set up again.\nA relay that wants to read the messages can also do this.\n" +
        "This computer sends nothing to laptop, and holds what comes from it, until the person accepts the new keys.\n\nOnly if the person set up laptop again themselves, they do one of these:\n- In the Modelhum app, open My Devices. Select Approve on laptop, or Approve again in its menu.\n- At a terminal, run:\n  modelhum contacts trust ike@acme.test/laptop/main\n\n",
    ),
    changed.stdout,
  );

  const report = JSON.parse((await doctor(ike, { PATH: path }, "--json")).stdout) as { checks: { part: string; newKeys?: { device: string; agents: { address: string; keyCode: string }[] }[] }[] };
  const [asked, ...more] = report.checks.find((check) => check.part === "other devices")!.newKeys!;
  assert.deepEqual([asked!.device, asked!.agents.map(({ address }) => address), more], ["laptop", ["ike@acme.test/laptop/main"], []]);
  assert.match(asked!.agents[0]!.keyCode, /^\d{4}( \d{4}){9}$/, "the code that the app shows");

  await ike.ok(["contacts", "trust", "ike@acme.test/laptop/main"]);
  const accepted = await others(ike);
  assert.equal(accepted.line, "laptop has the keys that this computer remembers");
  assert.doesNotMatch(accepted.stdout, /other keys/);
});
