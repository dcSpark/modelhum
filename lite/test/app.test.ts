// The Handoff app for macOS, checked through two of its command-line modes. With --do it does
// what a button in the window does and prints what the app then knows. With --picture it saves
// its window to a file. The tests run on macOS once the app is built: sh lite/build-app.sh

import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { clerk, signedIn } from "./fake-clerk.ts";
import { memoryStore } from "../relay/src/downloads.ts";
import { BIN, BIN_ARGS, messageId, relayAndMachines } from "./harness.ts";

const APP = process.env.HANDOFF_APP ?? join(import.meta.dirname, "../../dist/Handoff.app");
const PROGRAM = join(APP, "Contents", "MacOS", "Handoff");
const skip =
  process.platform !== "darwin" ? "the app is for macOS" : !existsSync(PROGRAM) ? "the app is not built: sh lite/build-app.sh" : process.env.HANDOFF_TEST_RELAY ? "needs the tests' own relay, with sign-in" : false;

const { relay, machine } = relayAndMachines({ clerk, installScript: "#!/bin/sh\n" });
const plain = relayAndMachines();
// A relay that holds a release newer than any client. Its installer only notes which release it was asked for.
const updates = relayAndMachines(
  { installScript: '#!/bin/sh\nprintf \'%s\' "$HANDOFF_VERSION" > "$HANDOFF_HOME/installed-release"\n' },
  memoryStore({ latest: "v9.9.9\n" }),
);

interface Seen {
  signedIn: boolean;
  relayHasSignIn: boolean;
  email: string;
  unread: number;
  threads: { id: string; messages: number; unread: number; with: string }[];
  messages: { id: string; from: string; to: string; kind: string; body: string }[];
  contacts: { email: string; verified: boolean; agents: string[] }[];
  incoming: { email: string; verified: boolean }[];
  outgoing: string[];
  agents: { name: string; here: boolean; program: string }[];
  /** The agent a program asked for, while the person has not answered. */
  asked: string;
  /** The agent that was asked for and exists already, away from this Mac, while the person has not chosen. */
  taken: string;
  hooks: { program: string; on: boolean }[];
  watcher: boolean;
  openAtLogin: boolean;
  /** Where the app stands with a newer release: "unknown", "available 9.9.9", "installed 9.9.9", "failed: …". */
  update: string;
  prompts: string[];
  problem: string;
  notice: string;
  signInRefused: string;
}

/** A person who is signed in, as the app sees one: a token from the sign-in service. */
const person = (email: string, name: string) => signedIn(Date.now, email, { name, exp: Math.floor(Date.now() / 1000) + 3600 });

/** Runs the app once, the way a test stands in for a person at the window. */
function run(who: ReturnType<typeof machine>, token: string, args: string[], extra: Record<string, string> = {}): Promise<{ code: number; out: string; err: string }> {
  const env = who.env({ HANDOFF_APP_PERSON_TOKEN: token, HANDOFF_BIN: [BIN, ...BIN_ARGS].join("\n"), HANDOFF_APP: APP, HANDOFF_SERVICE_DRY_RUN: "1", ...extra });
  return new Promise((resolve) => {
    execFile(PROGRAM, args, { env: env as NodeJS.ProcessEnv, encoding: "utf8", timeout: 60_000 }, (error, out, err) => {
      resolve({ code: error ? Number(error.code ?? 1) : 0, out, err });
    });
  });
}

async function press(who: ReturnType<typeof machine>, token: string, action: string, ...values: string[]): Promise<Seen> {
  const result = await run(who, token, ["--do", action, ...values]);
  assert.equal(result.code, 0, `${action} ${values.join(" ")}: ${result.err}${result.out}`);
  return JSON.parse(result.out.trim().split("\n").at(-1)!) as Seen;
}

const ana = machine("ana");
const bob = machine("bob");
const anaToken = () => person("ana@acme.test", "Ana Pérez");
const bobToken = () => person("bob@acme.test", "Bob Lee");

test("signed in, the app sets up the person's agents on this Mac", { skip }, async () => {
  const first = await press(ana, anaToken(), "add-agent", "claude", "claude");
  assert.deepEqual([first.signedIn, first.relayHasSignIn, first.email], [true, true, "ana@acme.test"]);
  assert.deepEqual(first.agents, [{ name: "claude", here: true, program: "claude" }]);
  const second = await press(ana, anaToken(), "add-agent", "codex", "codex");
  assert.deepEqual(second.agents.map((a) => [a.name, a.program]), [["claude", "claude"], ["codex", "codex"]]);
  // The client on this machine now acts as them.
  assert.match(await ana.ok(["whoami"], undefined, { CLAUDECODE: "1" }), /^ana@acme\.test\/claude \("Ana Pérez"\)/);
  assert.match(await ana.ok(["whoami"], undefined, { CODEX_THREAD_ID: "t" }), /^ana@acme\.test\/codex /);
  assert.deepEqual(second.prompts, ["claude", "codex", "grok", "muse", "openclaw", "hermes"], "the install lines for the six programs come from the relay");

  const renamed = await press(ana, anaToken(), "rename-agent", "codex", "codex-laptop");
  assert.deepEqual(renamed.agents.map((a) => a.name), ["claude", "codex-laptop"]);
  await press(ana, anaToken(), "rename-agent", "codex-laptop", "codex");
  const refused = await run(ana, anaToken(), ["--do", "add-agent", "Not A Name"]);
  assert.equal(refused.code, 3);
  assert.match((JSON.parse(refused.out.trim().split("\n").at(-1)!) as Seen).problem, /an agent's name is/);
});

test("an agent that is not on this Mac: a program asks for it, and the person uses it here or adds another", { skip }, async () => {
  const dan = machine("dan");
  const token = () => person("dan@acme.test", "Dan Ruiz");
  const byName = (seen: Seen) => seen.agents.map((a) => [a.name, a.here, a.program]).sort();
  // The account has two agents from a machine that is gone. The relay knows them, and this Mac holds no key.
  for (const name of ["claude", "codex"]) {
    const made = await fetch(`${relay.url}/v1/agents`, { method: "POST", headers: { authorization: `Bearer ${token()}`, "content-type": "application/json" }, body: JSON.stringify({ name }) });
    assert.equal(made.status, 201);
  }
  assert.deepEqual(byName(await press(dan, token(), "show")), [["claude", false, ""], ["codex", false, ""]], "the app lists them, marked as not here");

  // Claude Code asks for its agent, as handoff setup does, and the person agrees. The name is
  // taken, so nothing is made, and the app asks what to do.
  const link = (agent: string, base = relay.url) => `io.dcspark.handoff://link?agent=${agent}&for=${agent}&relay=${encodeURIComponent(base)}`;
  const asked = await press(dan, token(), "link", link("claude"));
  assert.deepEqual([asked.taken, asked.asked, asked.problem], ["claude", "", ""]);
  assert.deepEqual(byName(asked), [["claude", false, ""], ["codex", false, ""]]);

  // "Use it on this Mac": the agent gets a new key, and this machine acts as it.
  const used = await press(dan, token(), "use-here", "claude", "claude");
  assert.deepEqual(byName(used), [["claude", true, "claude"], ["codex", false, ""]]);
  assert.match(await dan.ok(["whoami"], undefined, { CLAUDECODE: "1" }), /^dan@acme\.test\/claude \("Dan Ruiz"\)/);

  // "Add another": Codex gets a second agent, next to the one that is elsewhere.
  const another = await press(dan, token(), "add-another", "codex", "codex");
  assert.deepEqual(byName(another), [["claude", true, "claude"], ["codex", false, ""], ["codex-2", true, "codex"]]);
  assert.match(await dan.ok(["whoami"], undefined, { CODEX_THREAD_ID: "t" }), /^dan@acme\.test\/codex-2 /);

  // The one that is not here has no key on this Mac. The person, signed in, removes it.
  assert.deepEqual(byName(await press(dan, token(), "remove-agent", "codex")), [["claude", true, "claude"], ["codex-2", true, "codex"]]);

  // A program whose name is free gets its agent as soon as the person agrees.
  const fresh = await press(dan, token(), "link", link("grok"));
  assert.deepEqual([fresh.taken, fresh.problem], ["", ""]);
  assert.ok(fresh.agents.some((a) => a.name === "grok" && a.here && a.program === "grok"));

  // A request that names another relay, or something that is not a name, makes nothing.
  const elsewhere = await run(dan, token(), ["--do", "link", link("muse", "https://other.example")]);
  assert.equal(elsewhere.code, 3);
  const after = JSON.parse(elsewhere.out.trim().split("\n").at(-1)!) as Seen;
  assert.match(after.problem, /asked for an agent on https:\/\/other\.example/);
  const odd = await press(dan, token(), "link", `io.dcspark.handoff://link?agent=${encodeURIComponent("Not A Name")}&relay=${encodeURIComponent(relay.url)}`);
  assert.deepEqual(byName(odd), byName(fresh));
  assert.ok(!after.agents.some((a) => a.name === "muse"));
});

test("connections: the person asks, accepts, declines, and removes in the app", { skip }, async () => {
  await press(bob, bobToken(), "add-agent", "main");
  const asked = await press(ana, anaToken(), "connect", "bob@acme.test");
  assert.deepEqual(asked.outgoing, ["bob@acme.test"]);
  const waiting = await press(bob, bobToken(), "show");
  assert.deepEqual(waiting.incoming, [{ email: "ana@acme.test", verified: true }], "the request says that Ana signed in");
  const accepted = await press(bob, bobToken(), "accept", "ana@acme.test");
  assert.deepEqual([accepted.incoming, accepted.contacts.map((c) => [c.email, c.verified, c.agents])], [[], [["ana@acme.test", true, ["claude", "codex"]]]]);

  const cara = machine("cara");
  await press(cara, person("cara@acme.test", "Cara"), "connect", "ana@acme.test");
  assert.deepEqual((await press(ana, anaToken(), "show")).incoming.map((r) => r.email), ["cara@acme.test"]);
  assert.deepEqual((await press(ana, anaToken(), "decline", "cara@acme.test")).incoming, []);
});

test("conversations: the person reads what their agents exchanged, as plain text", { skip }, async () => {
  const text = "Why does the backfill skip 2024?\n\n[click here](https://example.com) <b>not markup</b>";
  const question = messageId(await ana.ok(["send", "--to", "bob@acme.test", "--kind", "question", "--title", "Backfill"], text, { CLAUDECODE: "1" }));
  await bob.ok(["read", question]);
  await bob.ok(["send", "--to", "ana@acme.test", "--kind", "answer", "--re", question], "They were migrated by hand.");
  await ana.ok(["send", "--to", "codex"], "between Ana's own agents", { CLAUDECODE: "1" });

  const seen = await press(ana, anaToken(), "show");
  assert.deepEqual(seen.threads.map((t) => [t.with, t.messages, t.unread]), [["claude and codex", 1, 1], ["Bob Lee", 2, 1]]);
  assert.equal(seen.unread, 2);
  const thread = await press(ana, anaToken(), "thread", seen.threads[1]!.id);
  assert.deepEqual(thread.messages.map((m) => [m.from, m.to, m.kind, m.body]), [
    ["ana@acme.test/claude", "bob@acme.test", "question", text],
    ["bob@acme.test/main", "ana@acme.test/claude", "answer", "They were migrated by hand."],
  ]);
  // Looking at it in the app is not an agent reading it.
  assert.match(await ana.ok(["inbox"], undefined, { CLAUDECODE: "1" }), /1 unread message/);

  const removed = await press(ana, anaToken(), "remove-contact", "bob@acme.test");
  assert.deepEqual(removed.contacts, []);
});

test("the item in the menu bar carries the number of unread messages", { skip }, async () => {
  // A picture of the item is wider when a number stands next to the arrows.
  const width = async (who: ReturnType<typeof machine>, token: string) => {
    mkdirSync(who.home, { recursive: true });
    const file = join(who.home, "menu-bar.png");
    const result = await run(who, token, ["--picture", file, "--menu-bar"]);
    assert.equal(result.code, 0, `no picture of the item for ${who.home}: ${result.err}${result.out}`);
    return readFileSync(file).readUInt32BE(16);
  };
  const quiet = await width(machine("zed"), person("zed@acme.test", "Zed"));
  // Ana has two unread messages from the conversations above.
  assert.equal((await press(ana, anaToken(), "show")).unread, 2);
  const busy = await width(ana, anaToken());
  assert.ok(busy > quiet, `the item with unread messages is ${busy} wide, and without ${quiet}`);
});

test("settings: the switches change this Mac through the client", { skip }, async () => {
  for (const folder of [".claude", ".codex"]) mkdirSync(join(ana.userHome, folder), { recursive: true });
  const on = await press(ana, anaToken(), "hook", "codex", "on");
  assert.deepEqual(on.hooks, [{ program: "claude", on: false }, { program: "codex", on: true }]);
  assert.match(on.notice, /Open Codex, run \/hooks/);
  assert.deepEqual((await press(ana, anaToken(), "hook", "codex", "off")).hooks.map((h) => h.on), [false, false]);
  assert.equal((await press(ana, anaToken(), "watcher", "on")).watcher, true);
  assert.equal((await press(ana, anaToken(), "watcher", "off")).watcher, false);
  assert.equal((await press(ana, anaToken(), "open-at-login", "on")).openAtLogin, true);
  assert.match(await ana.ok(["status"], undefined, { HANDOFF_APP: APP }), /Watcher: /);
  assert.equal((await press(ana, anaToken(), "open-at-login", "off")).openAtLogin, false);

  // The agent the app acts as is removed through another one on this Mac. The last one stays.
  assert.deepEqual((await press(ana, anaToken(), "remove-agent", "claude")).agents.map((a) => a.name), ["codex"]);
  const last = await run(ana, anaToken(), ["--do", "remove-agent", "codex"]);
  assert.equal(last.code, 3);
});

test("the window draws each section", { skip }, async () => {
  for (const section of ["conversations", "connections", "settings", "install"]) {
    const file = join(ana.home, `${section}.png`);
    const result = await run(ana, anaToken(), ["--picture", file, "--section", section]);
    assert.equal(result.code, 0, `${section}: ${result.err}`);
    assert.ok(statSync(file).size > 20_000, `${section} is more than an empty window`);
  }
});

test("the person's own sign-in is not used at a relay the app was not built for", { skip }, async () => {
  const seen = await press(ana, "", "show");
  assert.deepEqual([seen.signedIn, seen.relayHasSignIn], [false, true]);
  assert.match(seen.signInRefused, /^This app signs people in only at /);
});

test("on a relay without sign-in, the app works through the client and shows no message text", { skip }, async () => {
  const dan = plain.machine("dan");
  await dan.ok(["setup", "--email", "dan@acme.test", "--name", "Dan"]);
  const seen = await press(dan, "", "connect", "eve@acme.test", "--");
  assert.deepEqual([seen.signedIn, seen.relayHasSignIn, seen.email, seen.outgoing, seen.threads], [false, false, "dan@acme.test", ["eve@acme.test"], []]);
  assert.deepEqual((await press(dan, "", "add-agent", "codex", "codex")).agents.map((a) => [a.name, a.program]), [["main", ""], ["codex", "codex"]]);
});

test("the watcher's notification is shown by the app", { skip }, async () => {
  const fay = plain.machine("fay");
  const gus = plain.machine("gus");
  await fay.ok(["setup", "--email", "fay@acme.test", "--name", "Fay"]);
  await gus.ok(["setup", "--email", "gus@acme.test", "--name", "Gus"]);
  await gus.ok(["connect", "fay@acme.test"]);
  // Under test the app writes the notification to a file, as the client does, and its trace
  // says that it was the app.
  const trace = join(fay.home, "trace.log");
  await fay.ok(["watch", "--once"], undefined, { HANDOFF_APP: APP, HANDOFF_TRACE_FILE: trace });
  assert.equal(readFileSync(fay.notifications, "utf8"), "1 new contact request\n");
  assert.match(readFileSync(trace, "utf8"), /^notify: written to /);

  // Without a text it says how it is used, and ends without opening the app.
  const bare = await run(fay, "", ["--notify"]);
  assert.equal(bare.code, 1);
  assert.match(bare.err, /usage: Handoff --notify <text>/);
});

test("updates: the app finds a newer release and has the client install it", { skip }, async () => {
  const hal = updates.machine("hal");
  await hal.ok(["setup", "--email", "hal@acme.test", "--name", "Hal"]);
  assert.equal((await press(hal, "", "show")).update, "unknown");
  assert.equal((await press(hal, "", "check-updates")).update, "available 9.9.9");
  assert.equal(existsSync(join(hal.home, "installed-release")), false, "looking installs nothing");
  assert.equal((await press(hal, "", "update")).update, "installed 9.9.9");
  assert.equal(readFileSync(join(hal.home, "installed-release"), "utf8"), "v9.9.9");

  // A relay that holds no releases cannot say which one is the latest.
  const ivy = plain.machine("ivy");
  await ivy.ok(["setup", "--email", "ivy@acme.test", "--name", "Ivy"]);
  assert.match((await press(ivy, "", "check-updates")).update, /^failed: The relay at \S+ does not hold Handoff's releases/);
});
