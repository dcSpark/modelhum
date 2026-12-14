// End-to-end tests of what a person does to tidy a machine: marking messages read and deleting
// them from the machine's view (rule P-16 in spec/privacy.md), and putting the machine back to
// how the installer left it (rule A-22 in spec/addresses.md).

import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { newAgentKeys } from "../client/src/seal.ts";
import { clerk, signedIn } from "./fake-clerk.ts";
import { joinWith, messageId, PROTOCOL_HEADER, relayAndMachines, until } from "./harness.ts";

const { relay, machine } = relayAndMachines();
const withSignIn = relayAndMachines({ clerk });
const skipSignIn = process.env.MODELHUM_TEST_RELAY ? "needs the test's own relay, with sign-in" : false;

const ANA = "ana@tidy.test/ana/main";
const BOB = "bob@tidy.test/bob/main";

type Listed = { conversations: { id: string; messages: number; unread: number; last: { id: string; held: string | null; state: string } }[] };
type Thread = { messages: { id: string; state: string; held: string | null }[] };
type PutAway = { read: string[]; deleted: string[] };
type Reset = { relay: string; devices: string[]; kept: string | null; watcher: boolean; forgot: string[] };

const ana = machine("ana");
const bob = machine("bob");
const list = async () => JSON.parse(await ana.ok(["channels", "--json"])) as Listed;
const inThread = (thread: string, who = ana) => who.ok(["channels", thread, "--json"]).then((text) => JSON.parse(text) as Thread);
/** The devices of a person, as modelhum status lists them with their agents. */
const devicesOf = async (who: ReturnType<typeof machine>) => [...new Set((JSON.parse(await who.ok(["status", "--json"])) as { agents: { device: string }[] }).agents.map((a) => a.device))];

test("P-16: a person marks a held message read, and deletes messages and conversations from this machine's view", async () => {
  await ana.ok(["setup", "--email", "ana@tidy.test"]);
  await bob.ok(["setup", "--email", "bob@tidy.test"]);
  await bob.ok(["contacts", "add", "ana@tidy.test"]);
  await ana.ok(["contacts", "accept", "bob@tidy.test"]);

  // Signed with other keys than Bob's, so Ana's machine holds it, and no agent can open it.
  const forged = await bob.sendRaw("main", ANA, { title: "FORGED-TITLE", body: "FORGED-CANARY" }, newAgentKeys());
  const [held] = (await list()).conversations;
  assert.deepEqual([held!.last.id, typeof held!.last.held, held!.unread], [forged, "string", 1]);
  const thread = held!.id;

  // An agent program cannot put it away. It stays for the person.
  for (const action of ["mark-read", "delete"]) {
    const refused = await ana.run(["channels", action, thread, "--json"], undefined, { CLAUDECODE: "1" });
    assert.equal(refused.code, 3, refused.stdout);
    assert.match(refused.stderr, new RegExp(`^modelhum: an AI cannot run modelhum channels ${action}\\.\\nOnly the person puts away unread or held messages, in the Modelhum app or in a terminal\\.\\n$`));
  }
  assert.match(await ana.ok(["inbox"]), new RegExp(forged), "it is still unread");

  // The person marks the conversation read, without a terminal, as the app does.
  assert.deepEqual(JSON.parse(await ana.ok(["channels", "mark-read", thread, "--json"])) as PutAway, { read: [forged], deleted: [] });
  assert.doesNotMatch(await ana.ok(["inbox"]), new RegExp(forged), "it left the agent's inbox");
  assert.equal((await list()).conversations[0]!.unread, 0);
  assert.equal((await inThread(thread, bob)).messages[0]!.state, "read", "the sender sees it read");
  assert.match(await ana.ok(["channels", "mark-read", forged]), /^Nothing to mark, because no message there waits for an agent on this machine\.\n$/);

  // A real message, in a conversation of its own, is deleted by its id while it is unread.
  const real = messageId(await bob.ok(["send", "--to", ANA, "--new-agent"], "hello Ana"));
  const second = (await list()).conversations.find((c) => c.last.id === real)!.id;
  const deleted = await ana.ok(["channels", "delete", real]);
  assert.match(deleted, /^Deleted 1 message from this machine's conversations\.\nOnly this machine stops showing it\.\n1 of them was unread here, and is now marked read\.\nThe sender sees it as read\.\n$/);
  assert.deepEqual((await list()).conversations.map((c) => c.id), [thread], "the conversation had no other message");
  assert.equal((await ana.run(["channels", second, "--json"])).code, 3);
  assert.equal((await inThread(second, bob)).messages[0]!.state, "read");

  // The held one goes with its conversation.
  assert.deepEqual(JSON.parse(await ana.ok(["channels", "delete", thread, "--json"])) as PutAway, { read: [], deleted: [forged] });
  assert.deepEqual((await list()).conversations, []);
  assert.deepEqual((JSON.parse(readFileSync(join(ana.home, "deleted.json"), "utf8")) as { ids: string[] }).ids.sort(), [forged, real].sort());
  assert.equal((await ana.run(["channels", "delete", thread])).code, 3, "nothing is left of it to delete");

  // A new message in a deleted conversation shows it again, with that message alone.
  const again = messageId(await bob.ok(["send", "--channel", second], "are you there?"));
  const back = (await list()).conversations;
  assert.deepEqual(back.map((c) => [c.id, c.messages, c.unread, c.last.id]), [[second, 1, 1, again]]);
  // Bob's machine still has all of it.
  assert.equal((await inThread(second, bob)).messages.length, 2);

  for (const wrong of [["channels", "delete"], ["channels", "delete", "thr_nonsense"], ["channels", "mark-read", thread, "extra"]]) {
    assert.equal((await ana.run(wrong)).code, 1, wrong.join(" "));
  }
});

// ---- putting a machine back to how the installer left it ------------------------------------

/** What the installer puts in the state folder, which a reset keeps. */
function installed(who: ReturnType<typeof machine>): string[] {
  const files = [join(who.home, "bin", "modelhum"), join(who.home, "SKILL.md"), join(who.home, "logs", "client.log")];
  for (const file of files) {
    mkdirSync(join(file, ".."), { recursive: true });
    writeFileSync(file, "installed\n");
  }
  return files;
}

/** The background watcher's definition, as modelhum notices on writes it on this system. */
const serviceFile = (who: ReturnType<typeof machine>) =>
  process.platform === "darwin" ? join(who.userHome, "Library", "LaunchAgents", "io.dcspark.modelhum.watch.plist") : join(who.userHome, ".config", "systemd", "user", "modelhum-watch.service");
// No test starts or stops a real service.
const dry = { MODELHUM_SERVICE_DRY_RUN: "1" };

const answers = async (token: string, path: string) => (await fetch(`${relay.url}${path}`, { headers: { authorization: `Bearer ${token}`, ...PROTOCOL_HEADER } })).status;

test("A-22: modelhum reset removes this machine's device on the relay, forgets its setup, keeps what was installed, and the machine joins again under its name", async () => {
  const [cleo, away] = [machine("cleo"), machine("cleo-away")];
  await cleo.ok(["setup", "--email", "cleo@tidy.test"]);
  await cleo.ok(["agents", "add", "codex"]);
  await joinWith(cleo, away, { device: "cleo-away" });
  const files = installed(cleo);
  const service = serviceFile(cleo);
  mkdirSync(join(service, ".."), { recursive: true });
  writeFileSync(service, "the watcher\n");
  // A message to this machine that it has not read when it is reset.
  const waiting = messageId(await away.ok(["send", "--to", "cleo/main", "--new-agent"], "for before the reset"));
  // A channel that the person opened at this machine's terminal, whose other end this machine keeps.
  await cleo.ok(["--as", "main", "send", "--to", "cleo-away/main", "--new-agent"], "a channel from the terminal");
  assert.ok(existsSync(join(cleo.home, "opened.json")));
  const { token } = cleo.config().agents.main!;

  const asked = await cleo.run(["reset"]);
  assert.equal(asked.code, 1);
  assert.match(asked.stderr, /^modelhum: modelhum reset removes this machine's device and its agents from the relay\.\nThis machine then forgets its agents, keys and channels\.\nThe client and the Modelhum app stay\.\n\nTo continue, run:\n {2}modelhum reset --yes\n$/);
  const done = JSON.parse(await cleo.ok(["reset", "--yes", "--json"], undefined, { ...dry, CODEX_THREAD_ID: "t" })) as Reset;
  assert.deepEqual([done.relay, done.devices, done.kept, done.watcher], ["removed", ["cleo"], null, true]);
  for (const name of ["config.json", "opened.json"]) assert.ok(done.forgot.includes(name), done.forgot.join(" "));
  for (const name of done.forgot) assert.equal(existsSync(join(cleo.home, name)), false, name);
  for (const file of files) assert.ok(existsSync(file), `${file} stays`);
  assert.equal(existsSync(service), false, "the watcher is removed");
  assert.equal((JSON.parse(await cleo.ok(["status", "--json"])) as { setUp: boolean }).setUp, false);

  // On the relay the device and its agents are gone, and what they had not read is not delivered (rule P-11).
  assert.equal(await answers(token, "/v1/me"), 401);
  assert.deepEqual(await devicesOf(away), ["cleo-away"]);
  const sent = JSON.parse(await away.ok(["channels", "--json"])) as Listed;
  assert.equal(sent.conversations.find((c) => c.last.id === waiting)!.last.state, "undelivered");

  // The name is free, so the machine joins again as cleo.
  assert.match(await joinWith(away, cleo, { device: "cleo" }), /Ready\. You are cleo@tidy\.test\/cleo\/main /);
  // At a terminal, reset says what it did and what comes next.
  assert.equal(
    await cleo.ok(["reset", "--yes"], undefined, dry),
    "This machine is reset. It forgot its agents and keys.\n\nRemoved the device cleo and its agents from the relay.\n\nTo set up this machine again, run:\n  modelhum setup\n",
  );

  // A machine that was never set up has nothing to reset on the relay.
  const fresh = machine("cleo-new");
  assert.deepEqual(JSON.parse(await fresh.ok(["reset", "--yes", "--json"], undefined, dry)) as Reset, { relay: "none", devices: [], kept: null, watcher: false, forgot: [] });
  assert.equal(await fresh.ok(["reset", "--yes"], undefined, dry), "This machine was not set up.\n\nTo set it up, run:\n  modelhum setup\n");
});

test("a local reset needs confirmation and works without access to the previous relay", async () => {
  const local = machine("offline-reset");
  await local.ok(["setup", "--email", "offline@tidy.test"]);
  const config = local.config();
  const file = join(local.home, "config.json");
  writeFileSync(file, JSON.stringify({ ...config, relay: "http://127.0.0.1:1" }));
  for (const args of [["--local-only"], ["--local-only", "--yes", "--unless-kept"], ["--local-only=false", "--yes"]]) {
    assert.equal((await local.run(["reset", ...args], undefined, dry)).code, 1);
    assert.ok(existsSync(file));
  }
  const done = JSON.parse(await local.ok(["reset", "--local-only", "--yes", "--json"], undefined, dry)) as Reset;
  assert.equal(done.relay, "kept");
  assert.deepEqual(done.devices, []);
  assert.equal(existsSync(file), false);
  assert.equal(await answers(config.agents.main!.token, "/v1/me"), 200);
});

test("A-22: on a relay without sign-in, reset refuses while this machine holds all of the account's agents, and changes nothing, also with a config.json from before devices", async () => {
  const dot = machine("dot");
  await dot.ok(["setup", "--email", "dot@tidy.test"]);
  const refused = await dot.run(["reset", "--yes"], undefined, dry);
  assert.equal(refused.code, 3);
  assert.match(refused.stderr, /^modelhum: nothing was changed\.\nThis machine has all the agents of dot@tidy\.test, and the relay at \S+ has no sign-in\.\nWithout these agents, nobody can use dot@tidy\.test again\.\n$/);
  assert.match(await dot.ok(["status"]), /^You are dot@tidy\.test\/dot\/main /);

  // A config.json from before devices holds one token, and no device name.
  const { relay: at, email, agents } = dot.config();
  const old = JSON.stringify({ relay: at, email, name: "", token: agents.main!.token });
  writeFileSync(join(dot.home, "config.json"), old, { mode: 0o600 });
  const legacy = await dot.run(["reset", "--yes"], undefined, dry);
  assert.equal(legacy.code, 3, legacy.stdout);
  assert.match(legacy.stderr, /^modelhum: nothing was changed\.\n/);
  assert.equal(readFileSync(join(dot.home, "config.json"), "utf8"), old, "the only token stays");
});

test("A-22: reset removes the device the relay knows this machine as, also after it was renamed from another machine and its old name given to another", async () => {
  const [eve, away] = [machine("eve"), machine("eve-away")];
  await eve.ok(["setup", "--email", "eve@tidy.test"]);
  await joinWith(eve, away, { device: "eve-away" });
  // From the other machine: this one becomes office, and the other one takes the name eve.
  await away.ok(["devices", "rename", "eve", "office"]);
  await away.ok(["devices", "rename", "eve-away", "eve"]);
  assert.equal(eve.config().device, "eve", "this machine's config.json still has its old name");

  const done = JSON.parse(await eve.ok(["reset", "--yes", "--json"], undefined, dry)) as Reset;
  assert.deepEqual([done.relay, done.devices], ["removed", ["office"]]);
  assert.match(await away.ok(["status"]), /^You are eve@tidy\.test\/eve\/main /, "the other machine, now called eve, keeps working");
  assert.deepEqual(await devicesOf(away), ["eve"]);
});

// ---- with sign-in, as in the app ----------------------------------------------------------------

const CODE_SHOWN = /enter this code:\n  ([A-Z]{4}-[A-Z]{4})\n/;

/** Sets a machine up as the person approves it on the relay's page. */
async function approvedSetup(who: ReturnType<typeof withSignIn.machine>, email: string): Promise<void> {
  const person = signedIn(Date.now, email);
  const asking = who.start(["setup"]);
  const code = await until(() => CODE_SHOWN.exec(asking.output().stdout)?.[1] ?? (asking.ended() && assert.fail(`setup ended: ${asking.output().stderr}`)), "the code");
  const ask = async (path: string, body: object) => {
    const response = await fetch(`${withSignIn.relay.url}${path}`, { method: "POST", headers: { authorization: `Bearer ${person}`, "content-type": "application/json" }, body: JSON.stringify(body) });
    assert.equal(response.status, 200, `${path}: ${await response.clone().text()}`);
    return (await response.json()) as { address: string; agents: { agent: string }[] };
  };
  await ask("/v1/person", {});
  const seen = await ask("/v1/links/look", { code });
  await ask("/v1/links/answer", { code, approve: true, address: seen.address, agents: seen.agents.map((a) => a.agent) });
  const done = await asking.done;
  assert.equal(done.code, 0, done.stderr);
}

test("A-22: with sign-in, reset goes on when the relay keeps this machine's only agents, and the person's sign-in removes them, as the app does next", { skip: skipSignIn }, async () => {
  const kai = withSignIn.machine("kai");
  const person = signedIn(Date.now, "kai@tidy.test");
  const removeDevice = (device: string) =>
    fetch(`${withSignIn.relay.url}/v1/devices/remove`, { method: "POST", headers: { authorization: `Bearer ${person}`, "content-type": "application/json" }, body: JSON.stringify({ device }) });

  // Run from a terminal, the client cannot remove the account's last agents, and says how to.
  await approvedSetup(kai, "kai@tidy.test");
  const kept = JSON.parse(await kai.ok(["reset", "--yes", "--json"], undefined, dry)) as Reset;
  assert.deepEqual([kept.relay, kept.devices], ["kept", ["kai"]]);
  assert.equal(kept.kept, "The relay still has the device kai.\nTo remove it, sign in to the Modelhum app as kai@tidy.test and open My Devices.");
  assert.equal(existsSync(join(kai.home, "config.json")), false);
  assert.equal((await removeDevice("kai")).status, 200);

  // A device that was removed from elsewhere before the reset is found gone.
  await approvedSetup(kai, "kai@tidy.test");
  assert.equal(kai.config().device, "kai", "the name was free again");
  assert.equal((await removeDevice("kai")).status, 200);
  const gone = JSON.parse(await kai.ok(["reset", "--yes", "--json"], undefined, dry)) as Reset;
  assert.deepEqual([gone.relay, gone.devices, gone.kept], ["gone", [], null]);
  assert.equal(existsSync(join(kai.home, "config.json")), false);
});

test("A-22: reset clears session history and wider permissions without enabling remote starts", async () => {
  for (const off of [true, false]) {
    const here = machine(off ? "disabled" : "enabled");
    await here.ok(["setup", "--email", (off ? "disabled" : "enabled") + "@tidy.test"]);
    const settings = join(here.home, "remote-sessions.json");
    const history = join(here.home, "started-sessions.json");
    writeFileSync(settings, JSON.stringify({ off, modes: true }));
    writeFileSync(history, JSON.stringify({ answered: [{ id: "old", at: Date.now() }], started: [] }));
    assert.equal((await here.run(["reset", "--local-only"])).code, 1);
    assert.equal(JSON.parse(readFileSync(settings, "utf8")).modes, true);
    assert.ok(existsSync(history));
    await here.ok(["reset", "--yes", "--local-only"], undefined, dry);
    assert.equal(existsSync(history), false);
    if (off) assert.deepEqual(JSON.parse(readFileSync(settings, "utf8")), { off: true });
    else assert.equal(existsSync(settings), false);
  }
});

test("A-22: a reset interrupted after retiring its keys finishes before the next setup", { skip: !!process.env.MODELHUM_BIN }, async () => {
  const here = machine("interrupted");
  await here.ok(["setup", "--email", "before@tidy.test"]);
  const sessions = join(here.home, "started-sessions.json");
  const watch = join(here.home, "watch.json");
  const marker = join(here.home, "snapshot-before-reset");
  writeFileSync(sessions, '{"answered":[],"started":[]}');
  writeFileSync(watch, '{"email":"before@tidy.test"}');
  writeFileSync(join(here.home, "remote-sessions.json"), '{"off":true,"modes":true}');
  const stop = join(here.home, "stop-reset.cjs");
  writeFileSync(stop, [
    'const fs = require("node:fs");',
    'const remove = fs.rmSync;',
    'fs.rmSync = function(file, opts) {',
    '  if (file === process.env.STOP_AT) {',
    '    fs.writeFileSync(process.env.STOP_MARKER, "interrupted");',
    '    process.exit(79);',
    '  }',
    '  return remove(file, opts);',
    '};',
    'require("node:module").syncBuiltinESMExports();',
  ].join("\n"));
  const stopped = await here.run(["reset", "--yes", "--local-only"], undefined, {
    ...dry, NODE_OPTIONS: '--require=' + JSON.stringify(stop), STOP_AT: sessions, STOP_MARKER: marker,
  });
  assert.equal(stopped.code, 79);
  assert.equal(readFileSync(marker, "utf8"), "interrupted");
  assert.ok(existsSync(watch));
  await here.ok(["setup", "--email", "after@tidy.test"]);
  assert.equal(here.config().email, "after@tidy.test");
  assert.equal(existsSync(watch), false, "the new account inherited the old inbox");
  assert.equal(existsSync(sessions), false, "the new account inherited the old starts");
  assert.deepEqual(JSON.parse(readFileSync(join(here.home, "remote-sessions.json"), "utf8")), { off: true });
});
