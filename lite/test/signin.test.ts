// End-to-end tests against a relay with sign-in: accounts are made when a person signs in, and
// the Handoff app hands each agent's identity to the client. The app's part is played here by
// plain requests with a token like the one Clerk gives the app.

import assert from "node:assert/strict";
import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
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

test("on a relay with sign-in, setup asks the Handoff app, and the person agrees there", { skip }, async () => {
  // Claude Code runs setup. The app is asked for an agent for that program, and setup waits.
  const kim = machine("kim");
  const asked = join(kim.userHome, "asked.log");
  const waiting = kim.start(["setup", "--wait", "30"], undefined, { CLAUDECODE: "1", HANDOFF_OPEN_FILE: asked });
  const request = await until(() => existsSync(asked) && readFileSync(asked, "utf8").trim(), "the request to the app");
  assert.equal(request, `io.dcspark.handoff://link?agent=claude&for=claude&relay=${encodeURIComponent(relay.url)}`);
  assert.equal(waiting.ended(), false, "it waits for the person");
  // The person agrees in the app, which makes the agent and hands it to this machine.
  await appAddsAgent(kim, "kim@acme.test", "Kim", "claude", "claude");
  const done = await waiting.done;
  assert.equal(done.code, 0, done.stderr);
  assert.match(done.stdout, /^Ready\. You are kim@acme\.test\/kim\/claude \("Kim"\) on \S+\.\nNext: handoff connect /);
  // An email given out of habit changes nothing: the account is the one the person signs in to.
  assert.match(await kim.ok(["setup", "--email", "someone@else.test"], undefined, { CLAUDECODE: "1" }).catch((e: Error) => e.message), /already set up as kim@acme\.test/);

  // Nobody agrees in time. The agent is told what the person has to do, and how to check.
  const lee = machine("lee");
  const unanswered = await lee.run(["setup", "--email", "lee@acme.test", "--wait", "1"], undefined, { CODEX_THREAD_ID: "t" });
  assert.equal(unanswered.code, 3);
  assert.match(unanswered.stderr, /asks the person to add an agent for Codex on this machine\..*Nothing was agreed to within 1 seconds\..*then run: handoff whoami/);
  // A device name that the person chose travels with the request, because the app makes the agent.
  const named = join(lee.userHome, "asked.log");
  await lee.run(["setup", "--wait", "0", "--device", "Desk"], undefined, { CODEX_THREAD_ID: "t", HANDOFF_OPEN_FILE: named });
  assert.equal(readFileSync(named, "utf8").trim(), `io.dcspark.handoff://link?agent=codex&for=codex&relay=${encodeURIComponent(relay.url)}&device=desk`);
  const still = await lee.run(["whoami"]);
  assert.equal(still.code, 3);
  assert.match(still.stderr, /not set up on this machine yet\. Run: handoff setup\n/);
});

const noApp = (who: ReturnType<typeof machine>) => ({ HANDOFF_OPEN_FILE: "", HANDOFF_APP: join(who.userHome, "no-such.app") });
const CODE_SHOWN = /enter the code ([A-Z]{4}-[A-Z]{4})\n/;

async function personAnswers(email: string, code: string, approve = true): Promise<{ address: string; device: string }> {
  const person = signedIn(Date.now, email, { name: email[0]!.toUpperCase() + email.slice(1, email.indexOf("@")) });
  const ask = async (path: string, body: object) => {
    const response = await fetch(`${relay.url}${path}`, { method: "POST", headers: { authorization: `Bearer ${person}`, "content-type": "application/json" }, body: JSON.stringify(body) });
    assert.equal(response.status, 200, `${path}: ${await response.clone().text()}`);
    return (await response.json()) as { address: string; device: string };
  };
  const seen = await ask("/v1/links/look", { code });
  await ask("/v1/links/answer", { code, approve, address: seen.address });
  return seen;
}

test("A-18: on a relay with sign-in, a machine without the app is set up when the person approves its code in a browser", { skip }, async () => {
  const pat = machine("pat");
  const waiting = pat.start(["setup"], undefined, { ...noApp(pat), CLAUDECODE: "1" });
  const code = await until(() => CODE_SHOWN.exec(waiting.output().stdout)?.[1], "the code");
  assert.match(waiting.output().stdout, new RegExp(`^${relay.url} makes accounts when a person signs in, so that the email is theirs\\. To give Claude Code on this machine its agent:\\n  1\\. Open ${relay.url}/link in a browser, on this or any other device\\.\\n`));
  assert.equal(waiting.ended(), false, "it waits for the person");
  assert.equal((await personAnswers("pat@acme.test", code)).address, "pat@acme.test/pat/claude");
  const done = await waiting.done;
  assert.equal(done.code, 0, done.stderr);
  assert.match(done.stdout, /\nReady\. You are pat@acme\.test\/pat\/claude \("Pat"\) on \S+\.\nNext: handoff connect /);
  const { device, agents } = pat.config();
  assert.deepEqual([device, agents.claude!.for, agents.claude!.registered], ["pat", "claude", true]);
  assert.equal(existsSync(join(pat.home, "link.json")), false);
  assert.match(await pat.ok(["whoami"], undefined, { CLAUDECODE: "1" }), /^pat@acme\.test\/pat\/claude \("Pat"\) /);

  const quinn = machine("quinn");
  const first = await quinn.run(["setup", "--wait", "1"], undefined, { ...noApp(quinn), CODEX_THREAD_ID: "t" });
  assert.equal(first.code, 3);
  const kept = CODE_SHOWN.exec(first.stdout)![1]!;
  assert.match(first.stderr, new RegExp(`nobody approved within 1 seconds\\. The code ${kept} works until \\d\\d:\\d\\d UTC\\. When the person has approved it at ${relay.url}/link, run handoff setup again, which then finishes\\.`));
  await personAnswers("quinn@acme.test", kept);
  const second = await quinn.ok(["setup"], undefined, { ...noApp(quinn), CODEX_THREAD_ID: "t" });
  assert.match(second, /^Ready\. You are quinn@acme\.test\/quinn\/codex /, "no second code");

  const twin = machine("pat-twin");
  const again = twin.start(["setup"], undefined, { ...noApp(twin), HANDOFF_DEVICE: "pat", CLAUDECODE: "1" });
  assert.equal((await personAnswers("pat@acme.test", await until(() => CODE_SHOWN.exec(again.output().stdout)?.[1], "the code"))).device, "pat-2");
  const twinDone = await again.done;
  assert.match(twinDone.stdout, /You are pat@acme\.test\/pat-2\/claude .*\nThis machine is the device pat-2, because pat is another machine of yours\. If pat was this machine before it was set up again, remove it with handoff devices remove pat, then take its name with handoff devices rename pat\n/);
});

test("A-18: two programs that set one machine up at the same time become two agents of its one device", { skip }, async () => {
  const uma = machine("uma");
  const programs: Record<string, string>[] = [{ CLAUDECODE: "1" }, { CODEX_THREAD_ID: "t" }];
  const setups = programs.map((program) => uma.start(["setup", "--wait", "60"], undefined, { ...noApp(uma), ...program }));
  const codes = await Promise.all(setups.map((setup) => until(() => CODE_SHOWN.exec(setup.output().stdout)?.[1], "the code")));
  assert.notEqual(codes[0], codes[1]);
  assert.deepEqual([(await personAnswers("uma@acme.test", codes[0]!)).address, (await personAnswers("uma@acme.test", codes[1]!)).address], ["uma@acme.test/uma/claude", "uma@acme.test/uma/codex"]);
  for (const setup of setups) assert.equal((await setup.done).code, 0, setup.output().stderr);

  const { device, agents } = uma.config();
  assert.deepEqual([device, Object.keys(agents).sort(), agents.claude!.registered, agents.codex!.registered], ["uma", ["claude", "codex"], true, true]);
  assert.match(await uma.ok(["whoami"], undefined, programs[0]), /^uma@acme\.test\/uma\/claude /);
  assert.match(await uma.ok(["whoami"], undefined, programs[1]), /^uma@acme\.test\/uma\/codex /);
  assert.equal(existsSync(join(uma.home, "link.json")), false);
});

test("A-18: a request that another person approved, on a machine that was set up meanwhile, adds nothing to it", { skip }, async () => {
  const vic = machine("vic");
  const setups = ([{ CLAUDECODE: "1" }, { CODEX_THREAD_ID: "t" }] as Record<string, string>[]).map((program) => vic.start(["setup", "--wait", "60"], undefined, { ...noApp(vic), ...program }));
  const codes = await Promise.all(setups.map((setup) => until(() => CODE_SHOWN.exec(setup.output().stdout)?.[1], "the code")));
  await personAnswers("vic@acme.test", codes[0]!);
  assert.equal((await setups[0]!.done).code, 0);
  await personAnswers("wes@acme.test", codes[1]!);
  const other = await setups[1]!.done;
  assert.equal(other.code, 3);
  assert.match(other.stderr, /this machine was set up as vic@acme\.test\/vic while this request waited, and wes@acme\.test approved this one as wes@acme\.test\/vic\/codex\. Nothing of that agent is kept on this machine\./);
  assert.deepEqual([vic.config().email, Object.keys(vic.config().agents)], ["vic@acme.test", ["claude"]]);
  assert.equal(existsSync(join(vic.home, "link.json")), false);
});

test("A-18: --browser leaves the app out, and a request that the person declined sets up nothing", { skip }, async () => {
  const rae = machine("rae");
  const asked = join(rae.userHome, "asked.log");
  const first = await rae.run(["setup", "--browser", "--wait", "0"], undefined, { HANDOFF_OPEN_FILE: asked });
  assert.equal(first.code, 3);
  assert.equal(existsSync(asked), false, "the app was not asked");
  await personAnswers("rae@acme.test", CODE_SHOWN.exec(first.stdout)![1]!, false);
  const declined = await rae.run(["setup", "--browser"], undefined, { HANDOFF_OPEN_FILE: asked });
  assert.equal(declined.code, 3);
  assert.match(declined.stderr, /the person declined this machine's request in the browser, so nothing was set up\. To ask again, run: handoff setup\n/);
  assert.deepEqual([existsSync(join(rae.home, "config.json")), existsSync(join(rae.home, "link.json"))], [false, false]);

  const refused = await withoutSignIn.machine("plain").run(["setup", "--browser"]);
  assert.equal(refused.code, 1);
  assert.match(refused.stderr, /has no sign-in, so there is nothing to sign in to in a browser\. Run: handoff setup --email <your email>/);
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
