import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { FLAVOR } from "../client/src/flavor.ts";
import { clerk, signedIn } from "./fake-clerk.ts";
import { relayAndMachines, until } from "./harness.ts";

const skip = process.env.MODELHUM_TEST_RELAY ? "needs the test's own relay, with sign-in" : false;
const { relay, machine } = relayAndMachines({ clerk });
type Machine = ReturnType<typeof machine>;

const CODE_SHOWN = /enter this code:\n  ([A-Z]{4}-[A-Z]{4})\n/;

const asPerson = (email: string, path: string, body: object) =>
  fetch(`${relay.url}${path}`, { method: "POST", headers: { authorization: `Bearer ${signedIn(Date.now, email, { name: "Person" })}`, "content-type": "application/json" }, body: JSON.stringify(body) });

async function answer(email: string, code: string, approve = true, ticked?: string[]): Promise<void> {
  const ask = async (path: string, body: object) => {
    const response = await asPerson(email, path, body);
    assert.equal(response.status, 200, `${path}: ${await response.clone().text()}`);
    return (await response.json()) as { address: string; agents: { agent: string }[] };
  };
  await ask("/v1/person", {});
  const seen = await ask("/v1/links/look", { code });
  await ask("/v1/links/answer", approve ? { code, approve, address: seen.address, agents: ticked ?? seen.agents.map((a) => a.agent) } : { code, approve });
}

async function setUp(who: Machine, email: string, extra: Record<string, string> = {}, ticked?: string[]): Promise<string> {
  const asking = who.start(["setup"], undefined, extra);
  const code = await until(() => CODE_SHOWN.exec(asking.output().stdout)?.[1] ?? (asking.ended() && assert.fail(`setup ended: ${asking.output().stderr}`)), "the code");
  await answer(email, code, true, ticked);
  const done = await asking.done;
  assert.equal(done.code, 0, done.stderr);
  return done.stdout;
}

const withPrograms = (who: Machine, ...folders: string[]) => {
  for (const folder of folders) mkdirSync(join(who.userHome, folder), { recursive: true });
};

const write = (file: string, text: string) => {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text);
};

const skillOf = (who: Machine, folder: string, name = "modelhum") => join(who.userHome, folder, "skills", name, name === "modelhum" ? "shared.md" : "SKILL.md");
const COMMAND_SKILLS = ["message-an-agent", "check-messages", "manage-contacts", "create-channel-here", "create-full-trust-channel-here", "connect-to-channel", "disconnect-from-channel-here", "start-session-on-device"];

test("A-18: a setup that stopped waiting finishes when the machine's status is looked at, once the person approved", { skip }, async () => {
  const kit = machine("kit");
  withPrograms(kit, ".claude", ".codex");
  const asked = await kit.run(["setup", "--wait", "0"], undefined, { CLAUDECODE: "1" });
  assert.equal(asked.code, 3);
  const code = CODE_SHOWN.exec(asked.stdout)![1]!;
  type Status = { setUp: boolean; asking: { code: string; page: string } | null; agents: { address: string; program: string | null }[] };
  const before = JSON.parse(await kit.ok(["status", "--json"])) as Status;
  assert.deepEqual([before.setUp, before.asking?.code, before.asking?.page], [false, code, `${relay.url}/link`]);
  assert.ok(
    (await kit.ok(["status"])).startsWith(
      `This machine waits for the person to approve it.\n\nOpen this page on any device:\n  ${relay.url}/link\nSign in, and enter this code:\n  ${code}\n\nWhen the person approves it, modelhum status or modelhum setup finishes the setup.\n`,
    ),
  );

  await answer("kit@acme.test", code);
  const answered = async (email: string) => {
    const response = await asPerson(email, "/v1/links/answered", { code });
    return response.ok ? ((await response.json()) as { state: string }).state : response.status;
  };
  assert.equal(await answered("kit@acme.test"), "approved");
  const after = JSON.parse(await kit.ok(["status", "--json"])) as Status;
  assert.deepEqual([after.setUp, after.asking, after.agents.map((a) => [a.address, a.program])], [true, null, [["kit@acme.test/kit/claude", "claude"], ["kit@acme.test/kit/codex", "codex"]]]);
  assert.equal(await answered("kit@acme.test"), "collected", "the page says that the machine is set up");
  assert.equal(await answered("someone@acme.test"), 404, "only the person who approved is told");

  const lee = machine("lee");
  const declined = CODE_SHOWN.exec((await lee.run(["setup", "--wait", "0"], undefined, { CLAUDECODE: "1" })).stdout)![1]!;
  await answer("lee@acme.test", declined, false);
  const gone = JSON.parse(await lee.ok(["status", "--json"])) as Status;
  assert.deepEqual([gone.setUp, gone.asking], [false, null]);
  assert.equal(existsSync(join(lee.home, "link.json")), false);
});

test("A-18: setup --no-browser asks without opening a page, for the Modelhum app to show the request", { skip }, async () => {
  const ivy = machine("ivy");
  withPrograms(ivy, ".claude");
  const asked = await ivy.run(["setup", "--no-browser", "--wait", "0"]);
  assert.equal(asked.code, 3);
  assert.match(asked.stdout, new RegExp(`^To set up Claude Code on this machine, the person approves it in a browser\\.\\n\\nOpen this page on any device:\\n  ${relay.url}/link\\nSign in, and enter this code:\\n  [A-Z]{4}-[A-Z]{4}\\n`));
  assert.equal(existsSync(ivy.env({}).MODELHUM_OPEN_FILE!), false, "no page was opened");
  assert.match((JSON.parse(await ivy.ok(["status", "--json"])) as { asking: { code: string } | null }).asking?.code ?? "", /^[A-Z]{4}-[A-Z]{4}$/);
});

test("A-19: a program that the person unticked acts as no other program's agent, and can add its own", { skip }, async () => {
  const sam = machine("sam");
  withPrograms(sam, ".claude", ".codex");
  const inCodex = { CODEX_THREAD_ID: "t" };
  await setUp(sam, "sam@acme.test", { CLAUDECODE: "1" }, ["claude"]);

  const refused = await sam.run(["inbox"], undefined, inCodex);
  assert.equal(refused.code, 3);
  assert.match(refused.stderr, /^modelhum: Codex has no agent of its own on this machine\.\nIt cannot act as the agent of another program\.\n\nTo give it one, run:\n {2}modelhum agents add\n$/);
  const sent = await sam.run(["send", "--to", "claude"], "hello", inCodex);
  assert.equal(sent.code, 3, sent.stdout);
  const hook = await sam.run(["notice", "hook", "--harness", "codex"], JSON.stringify({ session_id: "s1" }));
  assert.deepEqual([hook.code, hook.stdout, hook.stderr], [0, "", ""]);
  assert.match(await sam.ok(["setup"], undefined, inCodex), /^Already set up for sam@acme\.test on \S+\.\n\nCodex has no agent of its own on this machine\.\nTo give it one, run:\n {2}modelhum agents add\n/);
  assert.equal((JSON.parse(await sam.ok(["status", "--json"], undefined, inCodex)) as { you: string | null }).you, null);

  assert.match(await sam.ok(["--as", "claude", "status"], undefined, inCodex), /^You are sam@acme\.test\/sam\/claude /);
  assert.match(await sam.ok(["agents", "add"], undefined, inCodex), /Added the agent sam@acme\.test\/sam\/codex\.\nCommands run from Codex on this machine now act as it\.\n/);
  assert.match(await sam.ok(["status"], undefined, inCodex), /^You are sam@acme\.test\/sam\/codex /);
  assert.match(await sam.ok(["status"], undefined, { CLAUDECODE: "1" }), /^You are sam@acme\.test\/sam\/claude /);
});

test("A-19: an agent that belongs to no program is any program's until it has its own", { skip }, async () => {
  const ned = machine("ned");
  withPrograms(ned, ".codex");
  const asking = ned.start(["setup", "--agent", "helper"]);
  const code = await until(() => CODE_SHOWN.exec(asking.output().stdout)?.[1], "the code");
  const person = signedIn(Date.now, "ned@acme.test", { name: "Ned" });
  const ask = (path: string, body: object) => fetch(`${relay.url}${path}`, { method: "POST", headers: { authorization: `Bearer ${person}`, "content-type": "application/json" }, body: JSON.stringify(body) }).then((r) => r.json() as Promise<{ address: string }>);
  await ask("/v1/person", {});
  const seen = await ask("/v1/links/look", { code });
  await ask("/v1/links/answer", { code, approve: true, address: seen.address, agents: ["helper"] });
  assert.equal((await asking.done).code, 0);
  assert.match(await ned.ok(["status"], undefined, { CODEX_THREAD_ID: "t" }), /^You are ned@acme\.test\/ned\/helper .*\n[\s\S]*\n\nCodex acts as the agent helper on this machine\.\nTo give Codex its own agent, run:\n {2}modelhum agents add\n/);
});

test("A-20: each program that gets an agent gets the Modelhum skills, from the copies the installer kept", { skip }, async () => {
  const tia = machine("tia");
  withPrograms(tia, ".claude");
  write(skillOf(tia, ".claude"), "the skill Claude Code has\n");
  write(join(tia.home, "SKILL.md"), "the skill the installer checked\n");
  for (const name of COMMAND_SKILLS) {
    write(skillOf(tia, ".claude", name), `the ${name} skill Claude Code has\n`);
    write(join(tia.home, `${name}.SKILL.md`), `the ${name} skill the installer checked\n`);
  }

  // Codex and Grok came later. Grok gets the skills in its own folder. Codex gets them from the Modelhum plugin, so it gets none.
  withPrograms(tia, ".codex", ".grok");
  const said = await setUp(tia, "tia@acme.test");
  assert.match(said, /\n\nThis machine also has these agents:\n(?: {2}tia@acme\.test\/tia\/(?:codex for Codex|grok for Grok)\n){2}Gave the Modelhum skills to Grok\.\n/);
  assert.equal(readFileSync(skillOf(tia, ".grok"), "utf8"), "the skill the installer checked\n");
  for (const name of COMMAND_SKILLS) assert.equal(readFileSync(skillOf(tia, ".grok", name), "utf8"), `the ${name} skill the installer checked\n`);
  assert.equal(existsSync(join(tia.userHome, ".agents")), false);
  assert.equal(readFileSync(skillOf(tia, ".claude"), "utf8"), "the skill Claude Code has\n", "a skill that is there stays as it is");

  withPrograms(tia, ".hermes");
  assert.match(
    await tia.ok(["agents", "add", "hermes"]),
    /^Added the agent tia@acme\.test\/tia\/hermes\.\nCommands run from Hermes on this machine now act as it\.\nGave the Modelhum skills to Hermes\.\n$/,
  );
  assert.equal(readFileSync(skillOf(tia, ".hermes"), "utf8"), "the skill the installer checked\n");
  for (const name of COMMAND_SKILLS) assert.equal(readFileSync(skillOf(tia, ".hermes", name), "utf8"), `the ${name} skill the installer checked\n`);

  // Antigravity reads the skills of its app, its IDE and its CLI in one folder, under ~/.gemini.
  withPrograms(tia, ".gemini/antigravity-ide");
  assert.match(
    await tia.ok(["agents", "add", "antigravity"]),
    /^Added the agent tia@acme\.test\/tia\/antigravity\.\nCommands run from Antigravity on this machine now act as it\.\nGave the Modelhum skills to Antigravity\.\n$/,
  );
  assert.equal(readFileSync(skillOf(tia, ".gemini/config"), "utf8"), "the skill the installer checked\n");
  for (const name of COMMAND_SKILLS) assert.equal(readFileSync(skillOf(tia, ".gemini/config", name), "utf8"), `the ${name} skill the installer checked\n`);

  const vic = machine("vic");
  withPrograms(vic, ".claude");
  write(join(vic.home, "SKILL.md"), "the skill the installer checked\n");
  await setUp(vic, "vic@acme.test", { CLAUDECODE: "1" });
  assert.equal(existsSync(skillOf(vic, ".claude")), false);

  const uma = machine("uma");
  withPrograms(uma, ".claude", ".codex");
  assert.match(await setUp(uma, "uma@acme.test"), /\nClaude Code has no Modelhum skill, and this machine has no copy of it\.\nTo install it, run the Modelhum install command again\.\n/);
  assert.equal(existsSync(join(uma.userHome, ".agents")), false);
});

const ACCOUNT_PAGE = "https://accounts.modelhum.com/user";

test("account opens Clerk's account page, and only prints it where it cannot open a browser", async () => {
  const una = machine("una");
  const elsewhere = await una.run(["account"]);
  assert.deepEqual([elsewhere.code, elsewhere.stdout + elsewhere.stderr], [3, `${FLAVOR.command}: This computer uses the relay ${relay.url}, and Modelhum does not know its account page.\n\nTo change your sign-in or delete your account there, ask whoever runs that relay.\n`]);
  assert.equal(existsSync(una.env({}).MODELHUM_OPEN_FILE!), false, "a relay of its own opens no page");
  const opened = await una.run(["account"], undefined, { MODELHUM_RELAY: FLAVOR.relay });
  assert.deepEqual([opened.code, opened.stdout], [0, `The account page is open in the browser:\n  ${ACCOUNT_PAGE}\n`]);
  assert.equal(readFileSync(una.env({}).MODELHUM_OPEN_FILE!, "utf8"), `${ACCOUNT_PAGE}\n`);
  const printed = await una.run(["account"], undefined, { MODELHUM_RELAY: FLAVOR.relay, SSH_CONNECTION: "10.0.0.1 22 10.0.0.2 22" });
  assert.deepEqual([printed.code, printed.stdout], [0, `To change your sign-in or delete your account, open this page in a browser:\n  ${ACCOUNT_PAGE}\n`]);
  assert.equal(readFileSync(una.env({}).MODELHUM_OPEN_FILE!, "utf8"), `${ACCOUNT_PAGE}\n`, "nothing more was opened");
});
