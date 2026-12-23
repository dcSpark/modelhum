import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { test } from "node:test";
import { clerk, signedIn } from "./fake-clerk.ts";
import { messageId, relayAndMachines, until, wrapped } from "./harness.ts";

const skip = process.env.MODELHUM_TEST_RELAY ? "needs the test's own relay, with sign-in" : false;
const { relay, machine } = relayAndMachines({ clerk });
const withoutSignIn = relayAndMachines();

const CODE_SHOWN = /enter this code:\n  ([A-Z]{4}-[A-Z]{4})\n/;

async function personAnswers(email: string, code: string, approve = true, ticked?: string[]): Promise<{ address: string; device: string; agents: { agent: string; address: string }[] }> {
  const person = signedIn(Date.now, email, { name: email[0]!.toUpperCase() + email.slice(1, email.indexOf("@")) });
  const ask = async (path: string, body: object) => {
    const response = await fetch(`${relay.url}${path}`, { method: "POST", headers: { authorization: `Bearer ${person}`, "content-type": "application/json" }, body: JSON.stringify(body) });
    assert.equal(response.status, 200, `${path}: ${await response.clone().text()}`);
    return (await response.json()) as { address: string; device: string; agents: { agent: string; address: string }[] };
  };
  await ask("/v1/person", {});
  const seen = await ask("/v1/links/look", { code });
  await ask("/v1/links/answer", { code, approve, address: seen.address, agents: ticked ?? seen.agents.map((a) => a.agent) });
  return seen;
}

async function approvedSetup(who: ReturnType<typeof machine>, email: string, args: string[] = [], extra: Record<string, string> = {}): Promise<void> {
  const asking = who.start(["setup", ...args], undefined, extra);
  const code = await until(() => CODE_SHOWN.exec(asking.output().stdout)?.[1] ?? (asking.ended() && assert.fail(`setup ended: ${asking.output().stderr}`)), "the code");
  await personAnswers(email, code);
  const done = await asking.done;
  assert.equal(done.code, 0, done.stderr);
}

const withPrograms = (who: ReturnType<typeof machine>, ...folders: string[]) => {
  for (const folder of folders) mkdirSync(join(who.userHome, folder), { recursive: true });
};

const opened = (who: ReturnType<typeof machine>) => {
  const file = join(dirname(who.home), `${basename(who.home)}-asked.log`);
  return existsSync(file) ? readFileSync(file, "utf8").trim().split("\n") : [];
};

test("A-18: setup opens the relay's page with its code, and one approval gives each AI program on the machine its agent", { skip }, async () => {
  const kim = machine("kim");
  withPrograms(kim, ".claude", ".codex");
  const waiting = kim.start(["setup"], undefined, { CLAUDECODE: "1" });
  const code = await until(() => CODE_SHOWN.exec(waiting.output().stdout)?.[1], "the code");
  assert.deepEqual(opened(kim), [`${relay.url}/link#${code}`]);
  assert.match(
    waiting.output().stdout,
    new RegExp(`^To set up Claude Code and Codex on this machine, the person approves it in a browser\\.\\n\\nThe page is open in this machine's browser\\.\\nIf it is not, open this page on any device:\\n  ${relay.url}/link\\nSign in, and enter this code:\\n  ${code}\\n`),
  );
  assert.equal(waiting.ended(), false, "it waits for the person");
  const seen = await personAnswers("kim@acme.test", code);
  assert.deepEqual(seen.agents.map((a) => a.address), ["kim@acme.test/kim/claude", "kim@acme.test/kim/codex"]);
  const done = await waiting.done;
  assert.equal(done.code, 0, done.stderr);
  assert.match(
    done.stdout,
    /\nReady\. You are kim@acme\.test\/kim\/claude \("Kim"\) on \S+\.\n\nThis machine also has these agents:\n {2}kim@acme\.test\/kim\/codex for Codex\nCodex gets the Modelhum skills and hooks from the Modelhum plugin\.\n\nTo add the plugin to Codex, run:\n {2}modelhum plugin install --only codex\n\nTo add a contact, run:\n {2}modelhum contacts add /,
  );
  const { device, agents } = kim.config();
  assert.deepEqual([device, agents.claude!.for, agents.codex!.for, agents.claude!.registered, agents.codex!.registered], ["kim", "claude", "codex", true, true]);
  assert.match(await kim.ok(["status"], undefined, { CODEX_THREAD_ID: "t" }), /^You are kim@acme\.test\/kim\/codex /, "Codex has its agent without a setup of its own");
  assert.equal(existsSync(join(kim.home, "link.json")), false);
  assert.match(await kim.ok(["setup", "--email", "someone@else.test"], undefined, { CLAUDECODE: "1" }).catch((e: Error) => e.message), /already set up as kim@acme\.test/);

  const lee = machine("lee");
  withPrograms(lee, ".claude", ".codex", ".hermes");
  const asked = lee.start(["setup", "--device", "Desk"], undefined, { CLAUDECODE: "1" });
  const leeCode = await until(() => CODE_SHOWN.exec(asked.output().stdout)?.[1], "the code");
  assert.deepEqual((await personAnswers("lee@acme.test", leeCode, true, ["codex"])).agents.map((a) => a.address), ["lee@acme.test/desk/claude", "lee@acme.test/desk/codex", "lee@acme.test/desk/hermes"]);
  const partly = await asked.done;
  assert.equal(partly.code, 0, partly.stderr);
  assert.match(partly.stdout, /\nThis machine is set up, but the person approved no agent for Claude Code\.\nTo add one, run:\n {2}modelhum agents add\n\nThis machine also has these agents:\n {2}lee@acme\.test\/desk\/codex for Codex\n/);
  assert.deepEqual(Object.keys(lee.config().agents), ["codex"]);

  const mo = machine("mo");
  withPrograms(mo, ".claude", ".codex");
  const one = await mo.run(["setup", "--agent", "helper", "--wait", "0"], undefined, { SSH_CONNECTION: "203.0.113.1 50000 198.51.100.1 22" });
  assert.match(one.stdout, /^To set up the agent helper on this machine, the person approves it in a browser\.\n\nOpen this page on any device:\n {2}\S+\/link\nSign in, and enter this code:\n {2}[A-Z]{4}-[A-Z]{4}\n/);
  assert.deepEqual(opened(mo), []);
});

test("A-18: a machine is set up when the person approves its code in a browser on any device, also after setup stopped waiting", { skip }, async () => {
  const pat = machine("pat");
  const waiting = pat.start(["setup"], undefined, { CLAUDECODE: "1" });
  const code = await until(() => CODE_SHOWN.exec(waiting.output().stdout)?.[1], "the code");
  assert.equal(waiting.ended(), false, "it waits for the person");
  assert.equal((await personAnswers("pat@acme.test", code)).address, "pat@acme.test/pat");
  const done = await waiting.done;
  assert.equal(done.code, 0, done.stderr);
  assert.match(done.stdout, /\nReady\. You are pat@acme\.test\/pat\/claude \("Pat"\) on \S+\.\n\nTo add a contact, run:\n {2}modelhum contacts add /);
  const { device, agents } = pat.config();
  assert.deepEqual([device, agents.claude!.for, agents.claude!.registered], ["pat", "claude", true]);
  assert.equal(existsSync(join(pat.home, "link.json")), false);
  assert.match(await pat.ok(["status"], undefined, { CLAUDECODE: "1" }), /^You are pat@acme\.test\/pat\/claude \("Pat"\) /);

  const quinn = machine("quinn");
  const first = await quinn.run(["setup", "--wait", "1"], undefined, { CODEX_THREAD_ID: "t" });
  assert.equal(first.code, 3);
  const kept = CODE_SHOWN.exec(first.stdout)![1]!;
  assert.match(first.stderr, new RegExp(`nobody approved this machine within 1 seconds\\.\\nThe code ${kept} works until \\d\\d:\\d\\d UTC\\.\\n\\nWhen the person has approved it at ${relay.url}/link, run:\\n  modelhum setup\\n`));
  await personAnswers("quinn@acme.test", kept);
  const second = await quinn.ok(["setup"], undefined, { CODEX_THREAD_ID: "t" });
  assert.match(second, /^Ready\. You are quinn@acme\.test\/quinn\/codex /, "no second code");
  assert.equal(opened(quinn).length, 1);

  const twin = machine("pat-twin");
  const again = twin.start(["setup"], undefined, { MODELHUM_DEVICE: "pat", CLAUDECODE: "1" });
  assert.equal((await personAnswers("pat@acme.test", await until(() => CODE_SHOWN.exec(again.output().stdout)?.[1], "the code"))).device, "pat-2");
  const twinDone = await again.done;
  assert.match(twinDone.stdout, /You are pat@acme\.test\/pat-2\/claude .*\n\nThis machine is the device pat-2, because another machine of yours is pat\.\nIf pat was this machine before a new setup, take the name back with:\n {2}modelhum devices remove pat\n {2}modelhum devices rename pat\n/);
});

test("status that finishes a setup starts the watcher, as setup does, and later ones leave a stopped watcher alone", { skip }, async () => {
  const ora = machine("ora");
  const asked = await ora.run(["setup", "--agent", "claude", "--no-browser", "--wait", "0"]);
  assert.equal(asked.code, 3);
  const watcher = async () => (JSON.parse(await ora.ok(["status", "--json"])) as { setUp: boolean; watcher: { service: boolean } });
  const waiting = await watcher();
  assert.deepEqual([waiting.setUp, waiting.watcher.service], [false, false], "a computer that nobody approved has no watcher");

  await personAnswers("ora@acme.test", CODE_SHOWN.exec(asked.stdout)![1]!);
  const done = await watcher();
  assert.deepEqual([done.setUp, done.watcher.service], [true, true]);

  await ora.ok(["watch", "stop"]);
  assert.equal((await watcher()).watcher.service, false, "it stays stopped");

  const bot = machine("ora-bot");
  const cloud = { MODELHUM_HARNESS: "grok-bot", MODELHUM_LAUNCH: "grok-bot:grok-bot" };
  const botAsked = await bot.run(["setup", "--agent", "grok", "--wait", "0"], undefined, cloud);
  await personAnswers("ora@acme.test", CODE_SHOWN.exec(botAsked.stdout)![1]!);
  const botDone = JSON.parse(await bot.ok(["status", "--json"], undefined, cloud)) as { setUp: boolean; watcher: { service: boolean } };
  assert.deepEqual([botDone.setUp, botDone.watcher.service], [true, false], "a program in the cloud has no watcher");
});

test("A-18: two programs that set one machine up at the same time share one code when the machine has both", { skip }, async () => {
  const una = machine("una");
  withPrograms(una, ".claude", ".codex");
  const programs: Record<string, string>[] = [{ CLAUDECODE: "1" }, { CODEX_THREAD_ID: "t" }];
  const setups = programs.map((program) => una.start(["setup", "--wait", "60"], undefined, program));
  const codes = await Promise.all(setups.map((setup) => until(() => CODE_SHOWN.exec(setup.output().stdout)?.[1], "the code")));
  assert.equal(codes[0], codes[1], "the second setup waits on the first one's request");
  assert.equal(opened(una).length, 1, "one page opens");
  await personAnswers("una@acme.test", codes[0]!);
  const ends = await Promise.all(setups.map((setup) => setup.done));
  for (const end of ends) assert.equal(end.code, 0, end.stderr);
  assert.deepEqual(ends.map((end) => /You are (\S+)/.exec(end.stdout)?.[1]).sort(), ["una@acme.test/una/claude", "una@acme.test/una/codex"]);
  const { agents } = una.config();
  assert.deepEqual([Object.keys(agents).sort(), agents.claude!.registered, agents.codex!.registered], [["claude", "codex"], true, true]);
  assert.match(await una.ok(["status"], undefined, programs[0]), /^You are una@acme\.test\/una\/claude /);
  assert.match(await una.ok(["status"], undefined, programs[1]), /^You are una@acme\.test\/una\/codex /);
});

test("A-18: two programs that set one machine up at the same time, each with a request, become two agents of its one device", { skip }, async () => {
  const uma = machine("uma");
  const programs: Record<string, string>[] = [{ CLAUDECODE: "1" }, { CODEX_THREAD_ID: "t" }];
  const setups = programs.map((program) => uma.start(["setup", "--wait", "60"], undefined, program));
  const codes = await Promise.all(setups.map((setup) => until(() => CODE_SHOWN.exec(setup.output().stdout)?.[1], "the code")));
  assert.notEqual(codes[0], codes[1]);
  assert.deepEqual([(await personAnswers("uma@acme.test", codes[0]!)).agents[0]!.address, (await personAnswers("uma@acme.test", codes[1]!)).agents[0]!.address], ["uma@acme.test/uma/claude", "uma@acme.test/uma/codex"]);
  for (const setup of setups) assert.equal((await setup.done).code, 0, setup.output().stderr);

  const { device, agents } = uma.config();
  assert.deepEqual([device, Object.keys(agents).sort(), agents.claude!.registered, agents.codex!.registered], ["uma", ["claude", "codex"], true, true]);
  assert.match(await uma.ok(["status"], undefined, programs[0]), /^You are uma@acme\.test\/uma\/claude /);
  assert.match(await uma.ok(["status"], undefined, programs[1]), /^You are uma@acme\.test\/uma\/codex /);
  assert.equal(existsSync(join(uma.home, "link.json")), false);
});

test("A-18: a request that another person approved, on a machine that was set up meanwhile, adds nothing to it", { skip }, async () => {
  const vic = machine("vic");
  const setups = ([{ CLAUDECODE: "1" }, { CODEX_THREAD_ID: "t" }] as Record<string, string>[]).map((program) => vic.start(["setup", "--wait", "60"], undefined, program));
  const codes = await Promise.all(setups.map((setup) => until(() => CODE_SHOWN.exec(setup.output().stdout)?.[1], "the code")));
  await personAnswers("vic@acme.test", codes[0]!);
  assert.equal((await setups[0]!.done).code, 0);
  await personAnswers("wes@acme.test", codes[1]!);
  const other = await setups[1]!.done;
  assert.equal(other.code, 3);
  assert.match(other.stderr, /this machine was set up as vic@acme\.test\/vic while this request waited\.\nwes@acme\.test approved this request as wes@acme\.test\/vic\/codex\.\nThis machine did not keep them\.\n/);
  assert.deepEqual([vic.config().email, Object.keys(vic.config().agents)], ["vic@acme.test", ["claude"]]);
  assert.equal(existsSync(join(vic.home, "link.json")), false);
});

test("A-18: a request that the person declined sets up nothing", { skip }, async () => {
  const rae = machine("rae");
  const first = await rae.run(["setup", "--wait", "0"]);
  assert.equal(first.code, 3);
  await personAnswers("rae@acme.test", CODE_SHOWN.exec(first.stdout)![1]!, false);
  const declined = await rae.run(["setup"]);
  assert.equal(declined.code, 3);
  assert.match(declined.stderr, /the person declined this machine's request in the browser\.\nNothing was set up\.\n\nTo ask again, run:\n {2}modelhum setup\n/);
  assert.deepEqual([existsSync(join(rae.home, "config.json")), existsSync(join(rae.home, "link.json"))], [false, false]);
});

test("people who signed in are marked, and their agents say that the address is theirs", { skip }, async () => {
  const sol = machine("sol");
  const tom = machine("tom");
  await approvedSetup(sol, "sol@acme.test", [], { CLAUDECODE: "1" });
  await approvedSetup(tom, "tom@acme.test", ["--agent", "main"]);
  await sol.ok(["contacts", "add", "tom@acme.test"]);
  const asked = await tom.ok(["contacts"]);
  assert.match(asked, /sol@acme\.test \("Sol"\) {2}signed in {2}asked on \S+\n {4}modelhum contacts accept sol@acme\.test\n/);
  assert.doesNotMatch(asked, /did not verify the addresses/);
  await tom.ok(["contacts", "accept", "sol@acme.test"]);
  assert.match(await sol.ok(["contacts"]), /Contacts \(1\):\n {2}tom@acme\.test \("Tom"\) {2}signed in {2}since \S+\n {4}tom@acme\.test\/tom\/main /);

  const id = messageId(await sol.ok(["send", "--to", "tom@acme.test", "--new-agent"], "Which queue?"));
  const read = await tom.ok(["read", id]);
  assert.match(read, /from: sol@acme\.test\/sol\/claude \("Sol"\), your contact since \S+\. They signed in, so the address is theirs\./);
  assert.doesNotMatch(read, /does not verify/);
  assert.equal(wrapped(read), "Which queue?");
});
