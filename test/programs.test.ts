// How the AI programs on a machine get their agents on a relay with sign-in: a setup that stopped
// waiting before the person approved (rule A-18), which agent a program acts as (rule A-19), and
// the skill that each program gets with its agent (rule A-20). These tests have a relay of their
// own, because each machine that waits for the person counts against the one network address
// that all test machines share.

import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { clerk, signedIn } from "./fake-clerk.ts";
import { relayAndMachines, until } from "./harness.ts";

const skip = process.env.HANDOFF_TEST_RELAY ? "needs the test's own relay, with sign-in" : false;
const { relay, machine } = relayAndMachines({ clerk });
type Machine = ReturnType<typeof machine>;

const CODE_SHOWN = /enter the code ([A-Z]{4}-[A-Z]{4})\n/;

/** A request to the relay as the signed-in person whose email this is. */
const asPerson = (email: string, path: string, body: object) =>
  fetch(`${relay.url}${path}`, { method: "POST", headers: { authorization: `Bearer ${signedIn(Date.now, email, { name: "Person" })}`, "content-type": "application/json" }, body: JSON.stringify(body) });

/** Answers a machine's code as the page does: approves it with the agents the person ticked, all of them unless the test says, or declines it. */
async function answer(email: string, code: string, approve = true, ticked?: string[]): Promise<void> {
  const ask = async (path: string, body: object) => {
    const response = await asPerson(email, path, body);
    assert.equal(response.status, 200, `${path}: ${await response.clone().text()}`);
    return (await response.json()) as { address: string; agents: { agent: string }[] };
  };
  const seen = await ask("/v1/links/look", { code });
  await ask("/v1/links/answer", approve ? { code, approve, address: seen.address, agents: ticked ?? seen.agents.map((a) => a.agent) } : { code, approve });
}

/** Runs setup, and approves the machine as the page does. Returns what setup printed. */
async function setUp(who: Machine, email: string, extra: Record<string, string> = {}, ticked?: string[]): Promise<string> {
  const asking = who.start(["setup"], undefined, extra);
  const code = await until(() => CODE_SHOWN.exec(asking.output().stdout)?.[1] ?? (asking.ended() && assert.fail(`setup ended: ${asking.output().stderr}`)), "the code");
  await answer(email, code, true, ticked);
  const done = await asking.done;
  assert.equal(done.code, 0, done.stderr);
  return done.stdout;
}

/** The machine has these programs, as the folders they keep in the person's home say. */
const withPrograms = (who: Machine, ...folders: string[]) => {
  for (const folder of folders) mkdirSync(join(who.userHome, folder), { recursive: true });
};

const write = (file: string, text: string) => {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text);
};

/** Where a program reads the Handoff skill: .claude for Claude Code, .agents for Codex, .hermes for Hermes. */
const skillOf = (who: Machine, folder: string, name = "handoff") => join(who.userHome, folder, "skills", name, "SKILL.md");
const CHANNEL_SKILLS = ["create-channel-here", "connect-to-channel"];

test("A-18: a setup that stopped waiting finishes when the machine's status is looked at, once the person approved", { skip }, async () => {
  const kit = machine("kit");
  withPrograms(kit, ".claude", ".codex");
  // An AI runs setup, and it stops waiting before the person approves.
  const asked = await kit.run(["setup", "--wait", "0"], undefined, { CLAUDECODE: "1" });
  assert.equal(asked.code, 3);
  const code = CODE_SHOWN.exec(asked.stdout)![1]!;
  // Status names the request that waits, with the page and the code that approve it.
  type Status = { setUp: boolean; asking: { code: string; page: string } | null; agents: { address: string; program: string | null }[] };
  const before = JSON.parse(await kit.ok(["status", "--json"])) as Status;
  assert.deepEqual([before.setUp, before.asking?.code, before.asking?.page], [false, code, `${relay.url}/link`]);
  assert.ok(
    (await kit.ok(["status"])).startsWith(
      `This machine waits for the person to approve it: open ${relay.url}/link in a browser, sign in, and enter the code ${code}. Once they approve, handoff status or handoff setup finishes setting it up.\n`,
    ),
  );

  // The person approves. The page learns that the machine has not picked it up yet.
  await answer("kit@acme.test", code);
  const answered = async (email: string) => {
    const response = await asPerson(email, "/v1/links/answered", { code });
    return response.ok ? ((await response.json()) as { state: string }).state : response.status;
  };
  assert.equal(await answered("kit@acme.test"), "approved");
  // The next look sets the machine up, as the Handoff app's look every 20 seconds does.
  const after = JSON.parse(await kit.ok(["status", "--json"])) as Status;
  assert.deepEqual([after.setUp, after.asking, after.agents.map((a) => [a.address, a.program])], [true, null, [["kit@acme.test/kit/claude", "claude"], ["kit@acme.test/kit/codex", "codex"]]]);
  assert.equal(await answered("kit@acme.test"), "collected", "the page says that the machine is set up");
  assert.equal(await answered("someone@acme.test"), 404, "only the person who approved is told");

  // A request that the person declined goes when status looks, and the machine stays as it was.
  const lee = machine("lee");
  const declined = CODE_SHOWN.exec((await lee.run(["setup", "--wait", "0"], undefined, { CLAUDECODE: "1" })).stdout)![1]!;
  await answer("lee@acme.test", declined, false);
  const gone = JSON.parse(await lee.ok(["status", "--json"])) as Status;
  assert.deepEqual([gone.setUp, gone.asking], [false, null]);
  assert.equal(existsSync(join(lee.home, "link.json")), false);
});

test("A-18: setup --no-browser asks without opening a page, for the Handoff app to show the request", { skip }, async () => {
  const ivy = machine("ivy");
  withPrograms(ivy, ".claude");
  const asked = await ivy.run(["setup", "--no-browser", "--wait", "0"]);
  assert.equal(asked.code, 3);
  assert.match(asked.stdout, new RegExp(`^To set up Claude Code on this machine, the person signs in at \\S+ and approves it\\.\\nOpen ${relay.url}/link in a browser, on this or any other device, sign in, and enter the code [A-Z]{4}-[A-Z]{4}\\n`));
  assert.equal(existsSync(ivy.env({}).HANDOFF_OPEN_FILE!), false, "no page was opened");
  assert.match((JSON.parse(await ivy.ok(["status", "--json"])) as { asking: { code: string } | null }).asking?.code ?? "", /^[A-Z]{4}-[A-Z]{4}$/);
});

test("A-19: a program that the person unticked acts as no other program's agent, and can add its own", { skip }, async () => {
  const sam = machine("sam");
  withPrograms(sam, ".claude", ".codex");
  const inCodex = { CODEX_THREAD_ID: "t" };
  // Claude Code runs setup, and the person unticks Codex on the page.
  await setUp(sam, "sam@acme.test", { CLAUDECODE: "1" }, ["claude"]);

  // Codex is told how to get an agent, and it writes nothing under Claude's address.
  const refused = await sam.run(["inbox"], undefined, inCodex);
  assert.equal(refused.code, 3);
  assert.match(refused.stderr, /this is Codex, and it has no agent of its own on this machine\. It does not act as another program's agent, so that what it writes goes out under its own address\. Give it one with: handoff agents add\n/);
  const sent = await sam.run(["send", "--to", "claude"], "hello", inCodex);
  assert.equal(sent.code, 3, sent.stdout);
  // Its sessions' hooks stay quiet.
  const hook = await sam.run(["notice", "hook", "--harness", "codex"], JSON.stringify({ session_id: "s1" }));
  assert.deepEqual([hook.code, hook.stdout, hook.stderr], [0, "", ""]);
  // Setup says the same, and status names no agent that it acts as.
  assert.match(await sam.ok(["setup"], undefined, inCodex), /^Already set up for sam@acme\.test on \S+\.\nThis is Codex, and it has no agent of its own on this machine yet\. To give it one, run: handoff agents add\n/);
  assert.equal((JSON.parse(await sam.ok(["status", "--json"], undefined, inCodex)) as { you: string | null }).you, null);

  // The person can still name an agent. Codex adds its own with no further approval (rule A-13).
  assert.match(await sam.ok(["--as", "claude", "status"], undefined, inCodex), /^You are sam@acme\.test\/sam\/claude /);
  assert.match(await sam.ok(["agents", "add"], undefined, inCodex), /Added the agent sam@acme\.test\/sam\/codex\.\nCommands run from Codex on this machine now act as it\.\n/);
  assert.match(await sam.ok(["status"], undefined, inCodex), /^You are sam@acme\.test\/sam\/codex /);
  assert.match(await sam.ok(["status"], undefined, { CLAUDECODE: "1" }), /^You are sam@acme\.test\/sam\/claude /);
});

test("A-19: an agent that belongs to no program is any program's until it has its own", { skip }, async () => {
  // Set up outside any program, with a name of the person's: the agent belongs to no program.
  const ned = machine("ned");
  withPrograms(ned, ".codex");
  const asking = ned.start(["setup", "--agent", "helper"]);
  const code = await until(() => CODE_SHOWN.exec(asking.output().stdout)?.[1], "the code");
  const person = signedIn(Date.now, "ned@acme.test", { name: "Ned" });
  const ask = (path: string, body: object) => fetch(`${relay.url}${path}`, { method: "POST", headers: { authorization: `Bearer ${person}`, "content-type": "application/json" }, body: JSON.stringify(body) }).then((r) => r.json() as Promise<{ address: string }>);
  const seen = await ask("/v1/links/look", { code });
  await ask("/v1/links/answer", { code, approve: true, address: seen.address, agents: ["helper"] });
  assert.equal((await asking.done).code, 0);
  assert.match(await ned.ok(["status"], undefined, { CODEX_THREAD_ID: "t" }), /^You are ned@acme\.test\/ned\/helper .*\n[\s\S]*\nThis is Codex, and here it acts as the agent helper\. To give it its own agent, run: handoff agents add\n/);
});

test("A-20: each program that gets an agent gets the Handoff skills, from the copies the installer kept", { skip }, async () => {
  // The installer ran when only Claude Code was here. It gave Claude Code the skills and kept a copy of each.
  const tia = machine("tia");
  withPrograms(tia, ".claude");
  write(skillOf(tia, ".claude"), "the skill Claude Code has\n");
  write(join(tia.home, "SKILL.md"), "the skill the installer checked\n");
  for (const name of CHANNEL_SKILLS) {
    write(skillOf(tia, ".claude", name), `the ${name} skill Claude Code has\n`);
    write(join(tia.home, `${name}.SKILL.md`), `the ${name} skill the installer checked\n`);
  }

  // Codex came later. Setup runs with no program's mark, as from the app, and the person approves both.
  withPrograms(tia, ".codex");
  const said = await setUp(tia, "tia@acme.test");
  assert.match(said, /\nThis machine also has tia@acme\.test\/tia\/codex for Codex\.\nGave the Handoff skills to Codex, so that it knows how to use Handoff\.\n/);
  assert.equal(readFileSync(skillOf(tia, ".agents"), "utf8"), "the skill the installer checked\n");
  for (const name of CHANNEL_SKILLS) assert.equal(readFileSync(skillOf(tia, ".agents", name), "utf8"), `the ${name} skill the installer checked\n`);
  assert.equal(readFileSync(skillOf(tia, ".claude"), "utf8"), "the skill Claude Code has\n", "a skill that is there stays as it is");

  // Hermes came after setup. Adding its agent gives it the skill too.
  withPrograms(tia, ".hermes");
  assert.match(
    await tia.ok(["agents", "add", "hermes"]),
    /^Added the agent tia@acme\.test\/tia\/hermes\.\nCommands run from Hermes on this machine now act as it\.\nGave the Handoff skills to Hermes, so that it knows how to use Handoff\.\n$/,
  );
  assert.equal(readFileSync(skillOf(tia, ".hermes"), "utf8"), "the skill the installer checked\n");
  for (const name of CHANNEL_SKILLS) assert.equal(readFileSync(skillOf(tia, ".hermes", name), "utf8"), `the ${name} skill the installer checked\n`);

  // The program that runs the command gets no second copy: it runs Handoff already.
  const vic = machine("vic");
  withPrograms(vic, ".claude");
  write(join(vic.home, "SKILL.md"), "the skill the installer checked\n");
  await setUp(vic, "vic@acme.test", { CLAUDECODE: "1" });
  assert.equal(existsSync(skillOf(vic, ".claude")), false);

  // A machine whose install kept no copy says what gives the skill.
  const uma = machine("uma");
  withPrograms(uma, ".claude", ".codex");
  assert.match(await setUp(uma, "uma@acme.test"), /\nThe Handoff skill is missing for Claude Code and Codex, and this machine keeps no copy of it\. To install it, run the Handoff install command again\.\n/);
  assert.equal(existsSync(skillOf(uma, ".agents")), false);
});
