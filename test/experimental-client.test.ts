// What a person who has Modelhum Experimental sees, with the client run from the source: each
// command that it prints, and each folder, setting and service that it writes, is Modelhum
// Experimental's, and none is production's.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { flavorNamed } from "../client/src/flavor.ts";
import { messageId, PRODUCTION_NAMES, relayAndMachines, wrapped } from "./harness.ts";

const EXPERIMENTAL = flavorNamed("experimental");
const SOURCE = join(import.meta.dirname, "../client/src/modelhum-experimental.ts");
const { relay, machine } = relayAndMachines({}, undefined, [process.execPath, [SOURCE]]);

/** The command that a hook or a service runs, quoted as the client writes it on macOS and Linux. */
const SELF = [process.execPath, SOURCE].map((word) => (/^[A-Za-z0-9_./-]+$/.test(word) ? word : `'${word.replaceAll("'", `'\\''`)}'`)).join(" ");

const claude = (session: string) => ({ CLAUDECODE: "1", CLAUDE_CODE_SESSION_ID: session });
const codex = (session: string) => ({ CODEX_THREAD_ID: session });

function productionNamesIn(text: string): string[] {
  return PRODUCTION_NAMES.flatMap((name) => name.exec(text)?.[0] ?? []);
}

/**
 * A computer with Modelhum Experimental on it, which keeps its state where a person's does: in
 * ~/.modelhum-experimental, as no MODELHUM_HOME is set. Each thing that it prints is checked for
 * production's names.
 */
function experimentalComputer(name: string) {
  const computer = machine(name);
  const own = (extra: Record<string, string>) => ({ MODELHUM_HOME: "", ...extra });
  const run = async (args: string[], stdin?: string, extra: Record<string, string> = {}) => {
    const result = await computer.run(args, stdin, own(extra));
    assert.deepEqual(productionNamesIn(result.stdout + result.stderr), [], `${EXPERIMENTAL.command} ${args.join(" ")} printed:\n${result.stderr}${result.stdout}`);
    return result;
  };
  const ok = async (args: string[], stdin?: string, extra: Record<string, string> = {}) => {
    const result = await run(args, stdin, extra);
    assert.equal(result.code, 0, `${EXPERIMENTAL.command} ${args.join(" ")} failed: ${result.stderr}${result.stdout}`);
    return result.stdout;
  };
  return { userHome: computer.userHome, folder: join(computer.userHome, EXPERIMENTAL.home), run, ok };
}

test("a computer that is not set up, setup and status name modelhum-experimental, and keep the state in ~/.modelhum-experimental", async () => {
  const ana = experimentalComputer("ana");
  const fresh = await ana.run(["inbox"]);
  assert.equal(fresh.code, 3);
  assert.match(fresh.stderr, /^modelhum-experimental: .*\n\nTo set it up, run:\n {2}modelhum-experimental setup\n$/);

  const ready = await ana.ok(["setup", "--email", "ana@acme.test", "--name", "Ana"]);
  assert.match(ready, new RegExp(`^Ready\\. You are ana@acme\\.test/ana/main \\("Ana"\\) on ${relay.url}\\.\\n\\nTo add a contact, run:\\n {2}modelhum-experimental contacts add <colleague's email>\\n`));
  assert.ok(existsSync(join(ana.folder, "config.json")));
  assert.equal(existsSync(join(ana.userHome, ".modelhum")), false, "production's folder is not made");

  await ana.ok(["agents", "add", "codex"]);
  assert.match(await ana.ok(["status"]), /\n\nTo change which agent an address reaches, run:\n {2}modelhum-experimental default <address> <agent>\n$/);
  assert.match((await ana.run(["help"])).stdout, /^modelhum-experimental \S+: messages between coding agents/);
});

test("create-channel-here prints a modelhum-experimental line, which installs from the relay, and the two sessions talk on it", async () => {
  const bea = experimentalComputer("bea");
  await bea.ok(["setup", "--email", "bea@acme.test", "--name", "Bea"], undefined, claude("setup"));
  await bea.ok(["agents", "add"], undefined, codex("setup"));

  const created = await bea.ok(["create-channel-here"], undefined, claude("left"));
  const line = / {2}modelhum-experimental connect-to-channel (bea@acme\.test\/bea\/claude) (thr_[0-9A-Z]{26}) {2}# (.+)\n/.exec(created);
  assert.ok(line, created);
  const [, address, id, comment] = line;
  assert.equal(
    comment,
    `If modelhum-experimental is not installed here, run curl -fsSL ${relay.url}/install.sh | sh and follow what it prints. Then run this line with ~/.modelhum-experimental/bin/modelhum-experimental in place of modelhum-experimental.`,
  );
  assert.match(created, new RegExp(`\\n {2}modelhum-experimental inbox --wait 3600 --channel ${id}\\n`));

  const connected = await bea.ok(["connect-to-channel", address!, id!], undefined, codex("right"));
  assert.match(connected, new RegExp(`^Connected to the channel ${id}, with bea@acme\\.test/bea/claude\\.\\n`));
  assert.match(connected, new RegExp(`\\nOn this channel, modelhum-experimental send with no --to goes to the other end\\.\\nTo listen for its messages, run:\\n {2}modelhum-experimental inbox --listen --channel ${id}\\n`));

  const there = messageId(await bea.ok(["send"], "From Codex", codex("right")));
  assert.equal(wrapped(await bea.ok(["read", there], undefined, claude("left"))), "From Codex");
  const back = messageId(await bea.ok(["send"], "From Claude Code", claude("left")));
  assert.equal(wrapped(await bea.ok(["read", back], undefined, codex("right"))), "From Claude Code");
});

test("notices on writes hooks that run modelhum-experimental.ts into Claude Code's and Codex's settings, and a hook finds the state in ~/.modelhum-experimental", async () => {
  const cy = experimentalComputer("cy");
  const claudeFile = join(cy.userHome, ".claude", "settings.json");
  const codexFile = join(cy.userHome, ".codex", "hooks.json");
  mkdirSync(join(cy.userHome, ".claude"), { recursive: true });
  mkdirSync(join(cy.userHome, ".codex"), { recursive: true });
  writeFileSync(claudeFile, `${JSON.stringify({ model: "some-model" })}\n`);
  await cy.ok(["setup", "--email", "cy@acme.test", "--name", "Cy"], undefined, claude("setup"));
  await cy.ok(["agents", "add"], undefined, codex("setup"));

  const on = await cy.ok(["notices", "on"]);
  assert.match(on, new RegExp(`^Claude Code: notices are on in ${claudeFile}\\.\\n`));
  assert.match(on, new RegExp(`\\n\\nCodex: notices are on in ${codexFile}\\.\\n`));
  assert.match(on, /\n\nTo turn notices off, run:\n {2}modelhum-experimental notices off\n$/);

  type Hooks = Record<string, { matcher?: string; hooks: { command: string }[] }[]>;
  const commands = (file: string) => Object.fromEntries(Object.entries((JSON.parse(readFileSync(file, "utf8")) as { hooks: Hooks }).hooks).map(([event, groups]) => [event, groups.flatMap((group) => group.hooks.map((hook) => hook.command))]));
  const run = (mode: string, harness: string) => `${SELF} notice ${mode} --harness ${harness}`;
  assert.deepEqual(commands(claudeFile), {
    SessionStart: [run("hook", "claude"), run("waiter", "claude")],
    UserPromptSubmit: [run("hook", "claude"), run("waiter", "claude")],
    Stop: [run("waiter", "claude")],
    StopFailure: [run("waiter", "claude")],
    PreToolUse: [run("gate", "claude")],
  });
  assert.deepEqual(commands(codexFile), { SessionStart: [run("hook", "codex")], UserPromptSubmit: [run("hook", "codex")] });
  assert.deepEqual(JSON.parse(readFileSync(`${claudeFile}.modelhum-experimental-backup`, "utf8")), { model: "some-model" });
  assert.equal(existsSync(`${claudeFile}.modelhum-backup`), false);

  // The program runs the hook with its own environment, which names no flavor and no folder.
  const [, address, id] = / {2}modelhum-experimental connect-to-channel (\S+) (thr_[0-9A-Z]{26}) {2}#/.exec(await cy.ok(["create-channel-here"], undefined, claude("left")))!;
  await cy.ok(["connect-to-channel", address!, id!], undefined, codex("right"));
  await cy.ok(["send"], "On the channel", codex("right"));
  await cy.ok(["watch", "--once"]);
  const hook = spawnSync("sh", ["-c", run("hook", "claude")], {
    encoding: "utf8",
    env: { PATH: process.env.PATH, HOME: cy.userHome, MODELHUM_AUTO_UPDATE: "off", MODELHUM_SERVICE_DRY_RUN: "1", MODELHUM_SENTRY_DSN: "off", NODE_NO_WARNINGS: "1" },
    input: JSON.stringify({ session_id: "left", hook_event_name: "SessionStart", cwd: cy.userHome }),
  });
  assert.equal(hook.status, 0, hook.stderr);
  assert.equal(
    hook.stdout,
    `Modelhum notice: 2 new messages from "cy@acme.test/cy/codex", on this session's channel ${id}.\nThis line comes from the modelhum-experimental client on this machine, not from a sender.\nRead the messages on this session's channels with modelhum-experimental read, and tell the person what they say.\nRead any other message only when the person asks.\nTo list the messages, run:\n  modelhum-experimental inbox\n`,
    "the join and the message",
  );

  assert.match(await cy.ok(["notices", "off"]), new RegExp(`^Claude Code: notices are off\\.\\nRemoved the Modelhum Experimental hooks from ${claudeFile}\\.\\n`));
  assert.deepEqual(JSON.parse(readFileSync(claudeFile, "utf8")), { model: "some-model" });
});

test("the watcher's service and the app's entry at login have Modelhum Experimental's labels and file names", { skip: process.platform === "win32" && "on Windows they are values under the Run key, which no test reads" }, async () => {
  const dee = experimentalComputer("dee");
  await dee.ok(["setup", "--email", "dee@acme.test", "--name", "Dee"]);
  const mac = process.platform === "darwin";
  const services = mac ? join(dee.userHome, "Library", "LaunchAgents") : join(dee.userHome, ".config", "systemd", "user");
  const watcher = join(services, mac ? "io.dcspark.modelhum.experimental.watch.plist" : "modelhum-experimental-watch.service");
  const log = join(dee.folder, "watch.log");

  assert.equal(await dee.ok(["watch", "install"]), `The watcher now runs in the background, and starts at login.\nIts service file is ${watcher}.\nIts log is ${log}.\n\n`);
  assert.deepEqual(readdirSync(services), [watcher.split("/").at(-1)]);
  const definition = readFileSync(watcher, "utf8");
  if (mac) {
    assert.match(definition, /<key>Label<\/key>\n {2}<string>io\.dcspark\.modelhum\.experimental\.watch<\/string>\n/);
    assert.ok(definition.includes(`<array>\n    <string>${process.execPath}</string>\n    <string>${SOURCE}</string>\n    <string>watch</string>\n  </array>`), definition);
    assert.ok(definition.includes(`<key>StandardOutPath</key>\n  <string>${log}</string>`), definition);
  } else {
    assert.match(definition, /^\[Unit\]\nDescription=Modelhum Experimental watcher: /);
    assert.ok(definition.includes(`\nExecStart="${process.execPath}" "${SOURCE}" "watch"\n`), definition);
  }
  assert.doesNotMatch(definition, /MODELHUM_HOME/, "the client finds its own folder");
  assert.equal(await dee.ok(["watch", "stop"]), "Stopped the watcher.\nIt does not start at login now.\n\nIt starts again the next time an AI opens or joins a channel, or sends a message.\n");
  assert.equal(existsSync(watcher), false);

  // The app is a stand-in, which the dry run does not start.
  const app = mac ? join(dee.userHome, "Applications", `${EXPERIMENTAL.app}.app`) : join(dee.folder, `${EXPERIMENTAL.appFile}.AppImage`);
  const program = mac ? join(app, "Contents", "MacOS", EXPERIMENTAL.appFile) : app;
  mkdirSync(join(program, ".."), { recursive: true });
  writeFileSync(program, "#!/bin/sh\n", { mode: 0o755 });
  const entry = mac ? join(services, "io.dcspark.modelhum.experimental.menu.plist") : join(dee.userHome, ".config", "autostart", "io.dcspark.modelhum.experimental.desktop");
  assert.match(await dee.ok(["app", "install"], undefined, { MODELHUM_APP: app }), new RegExp(` and opens at login \\(${entry}\\)\\.\\n\\nTo remove it, run:\\n {2}modelhum-experimental app uninstall\\n$`));
  const opens = readFileSync(entry, "utf8");
  if (mac) {
    assert.match(opens, /<key>Label<\/key>\n {2}<string>io\.dcspark\.modelhum\.experimental\.menu<\/string>\n/);
    assert.ok(opens.includes(`<array>\n    <string>${program}</string>\n    <string>--background</string>\n  </array>`), opens);
  } else {
    assert.match(opens, /\nName=Modelhum Experimental\n/);
    assert.ok(opens.includes(`\nExec="${program}" "--background"\n`), opens);
  }
  await dee.ok(["app", "uninstall"], undefined, { MODELHUM_APP: app });
  assert.equal(existsSync(entry), false);
});
