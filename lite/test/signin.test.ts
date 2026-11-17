// End-to-end tests against a relay with sign-in: accounts are made when a person signs in, on
// the relay's page or in the Handoff app. The person's part is played here by plain requests
// with a token like the one Clerk gives them.

import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, statSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { test } from "node:test";
import { clerk, signedIn } from "./fake-clerk.ts";
import { publicKeysOf } from "../client/src/seal.ts";
import { messageId, PROTOCOL_HEADER, relayAndMachines, until, wrapped } from "./harness.ts";

// These need a relay that trusts the test's stand-in for Clerk, so they do not run against another relay.
const skip = process.env.HANDOFF_TEST_RELAY ? "needs the test's own relay, with sign-in" : false;
const { relay, machine } = relayAndMachines({ clerk });
const withoutSignIn = relayAndMachines();

/**
 * What the app does after sign-in: it asks the client which device this machine is, makes an
 * agent there on the relay, and passes its identity to the client, which makes the agent's keys.
 */
async function appAddsAgent(who: ReturnType<typeof machine>, email: string, name: string, agent: string, program?: string): Promise<{ output: string; token: string }> {
  const { device } = JSON.parse(await who.ok(["status", "--json"])) as { device: string };
  const response = await fetch(`${relay.url}/v1/agents`, {
    method: "POST",
    headers: { authorization: `Bearer ${signedIn(Date.now, email, { name })}`, "content-type": "application/json" },
    body: JSON.stringify({ device, agent }),
  });
  assert.equal(response.status, 201);
  const { token } = (await response.json()) as { token: string };
  const output = await who.ok(["agents", "import"], JSON.stringify({ relay: relay.url, email, name, token, ...(program ? { for: program } : {}) }));
  return { output, token };
}

const CODE_SHOWN = /enter the code ([A-Z]{4}-[A-Z]{4})\n/;

/** What the page does for the person: it looks the code up, and approves the device it showed with the agents they ticked, which are all of them unless the test says. */
async function personAnswers(email: string, code: string, approve = true, ticked?: string[]): Promise<{ address: string; device: string; agents: { agent: string; address: string }[] }> {
  const person = signedIn(Date.now, email, { name: email[0]!.toUpperCase() + email.slice(1, email.indexOf("@")) });
  const ask = async (path: string, body: object) => {
    const response = await fetch(`${relay.url}${path}`, { method: "POST", headers: { authorization: `Bearer ${person}`, "content-type": "application/json" }, body: JSON.stringify(body) });
    assert.equal(response.status, 200, `${path}: ${await response.clone().text()}`);
    return (await response.json()) as { address: string; device: string; agents: { agent: string; address: string }[] };
  };
  const seen = await ask("/v1/links/look", { code });
  await ask("/v1/links/answer", { code, approve, address: seen.address, agents: ticked ?? seen.agents.map((a) => a.agent) });
  return seen;
}

/** The machine has these programs, as the folders they keep in the person's home say. */
const withPrograms = (who: ReturnType<typeof machine>, ...folders: string[]) => {
  for (const folder of folders) mkdirSync(join(who.userHome, folder), { recursive: true });
};

const opened = (who: ReturnType<typeof machine>) => {
  const file = join(dirname(who.home), `${basename(who.home)}-asked.log`);
  return existsSync(file) ? readFileSync(file, "utf8").trim().split("\n") : [];
};

test("A-18: setup opens the relay's page with its code, and one approval gives each AI program on the machine its agent", { skip }, async () => {
  // Claude Code runs setup on a machine that has Codex too. The page opens with the code after #.
  const kim = machine("kim");
  withPrograms(kim, ".claude", ".codex");
  const waiting = kim.start(["setup"], undefined, { CLAUDECODE: "1" });
  const code = await until(() => CODE_SHOWN.exec(waiting.output().stdout)?.[1], "the code");
  assert.deepEqual(opened(kim), [`${relay.url}/link#${code}`]);
  assert.match(
    waiting.output().stdout,
    new RegExp(`^To set up Claude Code and Codex on this machine, the person signs in at ${relay.url} and approves it\\.\\nThe page is open in this machine's browser\\. If it is not, open ${relay.url}/link in a browser, on this or any other device, sign in, and enter the code ${code}\\n`),
  );
  assert.equal(waiting.ended(), false, "it waits for the person");
  const seen = await personAnswers("kim@acme.test", code);
  assert.deepEqual(seen.agents.map((a) => a.address), ["kim@acme.test/kim/claude", "kim@acme.test/kim/codex"]);
  const done = await waiting.done;
  assert.equal(done.code, 0, done.stderr);
  // No installer ran on this test machine, so it keeps no skill to give Codex (rule A-20).
  assert.match(
    done.stdout,
    /\nReady\. You are kim@acme\.test\/kim\/claude \("Kim"\) on \S+\.\nThis machine also has kim@acme\.test\/kim\/codex for Codex\.\nThe Handoff skill is missing for Codex, and this machine keeps no copy of it\. To install it, run the Handoff install command again\.\nNext: handoff connect /,
  );
  const { device, agents } = kim.config();
  assert.deepEqual([device, agents.claude!.for, agents.codex!.for, agents.claude!.registered, agents.codex!.registered], ["kim", "claude", "codex", true, true]);
  assert.match(await kim.ok(["whoami"], undefined, { CODEX_THREAD_ID: "t" }), /^kim@acme\.test\/kim\/codex /, "Codex has its agent without a setup of its own");
  assert.equal(existsSync(join(kim.home, "link.json")), false);
  // An email given out of habit changes nothing: the account is the one the person signs in to.
  assert.match(await kim.ok(["setup", "--email", "someone@else.test"], undefined, { CLAUDECODE: "1" }).catch((e: Error) => e.message), /already set up as kim@acme\.test/);

  // The person ticks only Codex. Claude Code, which ran setup, is told how to get one later.
  const lee = machine("lee");
  withPrograms(lee, ".claude", ".codex", ".hermes");
  const asked = lee.start(["setup", "--device", "Desk"], undefined, { CLAUDECODE: "1" });
  const leeCode = await until(() => CODE_SHOWN.exec(asked.output().stdout)?.[1], "the code");
  assert.deepEqual((await personAnswers("lee@acme.test", leeCode, true, ["codex"])).agents.map((a) => a.address), ["lee@acme.test/desk/claude", "lee@acme.test/desk/codex", "lee@acme.test/desk/hermes"]);
  const partly = await asked.done;
  assert.equal(partly.code, 0, partly.stderr);
  assert.match(partly.stdout, /\nReady\. The person approved no agent for Claude Code, so this program has none yet\. To add one, run: handoff agents add\nThis machine also has lee@acme\.test\/desk\/codex for Codex\.\n/);
  assert.deepEqual(Object.keys(lee.config().agents), ["codex"]);

  // --agent asks for that one agent alone, and over SSH nothing opens.
  const mo = machine("mo");
  withPrograms(mo, ".claude", ".codex");
  const one = await mo.run(["setup", "--agent", "helper", "--wait", "0"], undefined, { SSH_CONNECTION: "203.0.113.1 50000 198.51.100.1 22" });
  assert.match(one.stdout, /^To set up the agent helper on this machine, the person signs in at \S+ and approves it\.\nOpen \S+\/link in a browser, on this or any other device, sign in, and enter the code [A-Z]{4}-[A-Z]{4}\n/);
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
  assert.match(done.stdout, /\nReady\. You are pat@acme\.test\/pat\/claude \("Pat"\) on \S+\.\nNext: handoff connect /);
  const { device, agents } = pat.config();
  assert.deepEqual([device, agents.claude!.for, agents.claude!.registered], ["pat", "claude", true]);
  assert.equal(existsSync(join(pat.home, "link.json")), false);
  assert.match(await pat.ok(["whoami"], undefined, { CLAUDECODE: "1" }), /^pat@acme\.test\/pat\/claude \("Pat"\) /);

  // An agent program's setup stops waiting after a minute, here one second. Run again, it picks
  // up the same request, and opens no second page.
  const quinn = machine("quinn");
  const first = await quinn.run(["setup", "--wait", "1"], undefined, { CODEX_THREAD_ID: "t" });
  assert.equal(first.code, 3);
  const kept = CODE_SHOWN.exec(first.stdout)![1]!;
  assert.match(first.stderr, new RegExp(`nobody approved within 1 seconds\\. The code ${kept} works until \\d\\d:\\d\\d UTC\\. When the person has approved it at ${relay.url}/link, run handoff setup again, which then finishes\\.`));
  await personAnswers("quinn@acme.test", kept);
  const second = await quinn.ok(["setup"], undefined, { CODEX_THREAD_ID: "t" });
  assert.match(second, /^Ready\. You are quinn@acme\.test\/quinn\/codex /, "no second code");
  assert.equal(opened(quinn).length, 1);

  const twin = machine("pat-twin");
  const again = twin.start(["setup"], undefined, { HANDOFF_DEVICE: "pat", CLAUDECODE: "1" });
  assert.equal((await personAnswers("pat@acme.test", await until(() => CODE_SHOWN.exec(again.output().stdout)?.[1], "the code"))).device, "pat-2");
  const twinDone = await again.done;
  assert.match(twinDone.stdout, /You are pat@acme\.test\/pat-2\/claude .*\nThis machine is the device pat-2, because pat is another machine of yours\. If pat was this machine before it was set up again, remove it with handoff devices remove pat, then take its name with handoff devices rename pat\n/);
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
  // The agents were collected once, so the tokens that this machine keeps work.
  assert.match(await una.ok(["whoami"], undefined, programs[0]), /^una@acme\.test\/una\/claude /);
  assert.match(await una.ok(["whoami"], undefined, programs[1]), /^una@acme\.test\/una\/codex /);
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
  assert.match(await uma.ok(["whoami"], undefined, programs[0]), /^uma@acme\.test\/uma\/claude /);
  assert.match(await uma.ok(["whoami"], undefined, programs[1]), /^uma@acme\.test\/uma\/codex /);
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
  assert.match(other.stderr, /this machine was set up as vic@acme\.test\/vic while this request waited, and wes@acme\.test approved this one as wes@acme\.test\/vic\/codex\. Nothing of them is kept on this machine\./);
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
  assert.match(declined.stderr, /the person declined this machine's request in the browser, so nothing was set up\. To ask again, run: handoff setup\n/);
  assert.deepEqual([existsSync(join(rae.home, "config.json")), existsSync(join(rae.home, "link.json"))], [false, false]);
});

test("the app signs the person in and hands this machine its agents", { skip }, async () => {
  const sol = machine("sol");
  const first = await appAddsAgent(sol, "sol@acme.test", "Sol", "claude", "claude");
  assert.equal(first.output, "This machine now has the agent sol@acme.test/sol/claude.\n");
  assert.ok(!first.output.includes(first.token), "the token is not printed");
  assert.equal(statSync(join(sol.home, "config.json")).mode & 0o777, 0o600);
  // The agent is ready only with keys: they were made on this machine, and the relay has their public halves.
  const { device, agents } = sol.config();
  assert.deepEqual([device, agents.claude!.registered], ["sol", true]);
  const me = (await (await fetch(`${relay.url}/v1/me`, { headers: { authorization: `Bearer ${first.token}`, ...PROTOCOL_HEADER } })).json()) as { keys: object };
  assert.deepEqual(me.keys, publicKeysOf(agents.claude!.keys));
  await appAddsAgent(sol, "sol@acme.test", "Sol", "codex", "codex");
  assert.match(await sol.ok(["whoami"], undefined, { CLAUDECODE: "1" }), /^sol@acme\.test\/sol\/claude \("Sol"\) on \S+\nYour other agents: sol@acme\.test\/sol\/codex\n$/);
  assert.match(await sol.ok(["whoami"], undefined, { CODEX_THREAD_ID: "t" }), /^sol@acme\.test\/sol\/codex /);
  const stored = JSON.parse(readFileSync(join(sol.home, "config.json"), "utf8")) as { agents: Record<string, { for?: string }> };
  assert.deepEqual(Object.entries(stored.agents).map(([name, entry]) => [name, entry.for]), [["claude", "claude"], ["codex", "codex"]]);

  // What is not an agent's identity is refused, and so is one for another account.
  for (const input of ["", "{}", "not json at all", JSON.stringify({ relay: relay.url, email: "sol@acme.test", agent: "x", token: "hk_short" })]) {
    const bad = await sol.run(["agents", "import"], input);
    assert.notEqual(bad.code, 0, input);
  }
  const other = await sol.run(["agents", "import"], JSON.stringify({ relay: relay.url, email: "eve@acme.test", name: "Eve", agent: "main", token: `hk_${"A".repeat(43)}` }));
  assert.equal(other.code, 3);
  assert.match(other.stderr, /this machine is set up as sol@acme\.test/);
  // An agent that was made on another device is not this machine's.
  const elsewhere = await fetch(`${relay.url}/v1/agents`, {
    method: "POST",
    headers: { authorization: `Bearer ${signedIn(Date.now, "sol@acme.test", { name: "Sol" })}`, "content-type": "application/json" },
    body: JSON.stringify({ device: "laptop", agent: "claude" }),
  });
  const misplaced = await sol.run(["agents", "import"], JSON.stringify({ relay: relay.url, email: "sol@acme.test", name: "Sol", token: ((await elsewhere.json()) as { token: string }).token }));
  assert.equal(misplaced.code, 3);
  assert.match(misplaced.stderr, /this machine is the device sol, and that agent is on the device laptop/);

  // A machine without the app joins with an invite code, as before.
  const code = /--invite (hi_[A-Za-z0-9_-]{22})/.exec(await sol.ok(["agents", "invite", "server"]))![1]!;
  assert.match(await machine("sol-server").ok(["setup", "--email", "sol@acme.test", "--invite", code]), /You are sol@acme\.test\/server\/main /);
});

test("people who signed in are marked, and their agents say that the address is theirs", { skip }, async () => {
  const sol = machine("sol");
  const tom = machine("tom");
  await appAddsAgent(tom, "tom@acme.test", "Tom", "main");
  await sol.ok(["connect", "tom@acme.test"]);
  const asked = await tom.ok(["contacts"]);
  assert.match(asked, /sol@acme\.test \("Sol"\) {2}signed in {2}asked on \S+ {4}accept with: handoff accept sol@acme\.test\n/);
  assert.doesNotMatch(asked, /not verified by the relay/);
  await tom.ok(["accept", "sol@acme.test"]);
  assert.match(await sol.ok(["contacts"]), /Contacts \(1\):\n {2}tom@acme\.test \("Tom"\) {2}signed in {2}since \S+\n {4}tom@acme\.test\/tom\/main /);

  const id = messageId(await sol.ok(["send", "--to", "tom@acme.test", "--new-agent", "--kind", "question"], "Which queue?"));
  const read = await tom.ok(["read", id]);
  assert.match(read, /from: sol@acme\.test\/sol\/claude \("Sol"\), your contact since \S+\. They signed in, so the address is theirs\./);
  assert.doesNotMatch(read, /does not verify/);
  assert.equal(wrapped(read), "Which queue?");
});
