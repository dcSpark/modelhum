import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { clerk, signedIn } from "./fake-clerk.ts";
import { newAgentKeys } from "../client/src/seal.ts";
import { memoryStore } from "../relay/src/downloads.ts";
import { BIN, BIN_ARGS, messageId, relayAndMachines, until, wrapped } from "./harness.ts";

const APP = process.env.HANDOFF_APP ?? join(import.meta.dirname, "../dist/Handoff.app");
const PROGRAM = join(APP, "Contents", "MacOS", "Handoff");
const skip =
  process.env.HANDOFF_APP_TESTS !== "1" ? "starts the app on this screen; set HANDOFF_APP_TESTS=1 to run them" : process.platform !== "darwin" ? "the app is for macOS" : !existsSync(PROGRAM) ? "the app is not built: sh build-app.sh" : process.env.HANDOFF_TEST_RELAY ? "needs the tests' own relay, with sign-in" : false;

const { relay, machine } = relayAndMachines({ clerk, installScript: "#!/bin/sh\n" });
const plain = relayAndMachines();
const updates = relayAndMachines(
  { installScript: '#!/bin/sh\nprintf \'%s\' "$HANDOFF_VERSION" > "$HANDOFF_HOME/installed-release"\n' },
  memoryStore({ latest: "v9.9.9\n" }),
);

interface Shown {
  title: string;
  text: string;
  held: string;
}

interface Seen {
  signedIn: boolean;
  relayHasSignIn: boolean;
  email: string;
  device: string;
  unread: number;
  conversations: (Shown & { id: string; messages: number; unread: number; with: string })[];
  messages: (Shown & { id: string; from: string; to: string; incoming: boolean; encrypted: boolean })[];
  conversationsProblem: string;
  contacts: { email: string; verified: boolean; agents: { address: string; default: boolean }[] }[];
  incoming: { email: string; verified: boolean }[];
  outgoing: string[];
  devices: { name: string; thisMac: boolean; agents: string[] }[];
  agents: { name: string; device: string; address: string; here: boolean; program: string; default: boolean | null; deviceDefault: boolean | null }[];
  hooks: { program: string; on: boolean }[];
  programs: string[];
  unconnected: string[];
  asking: string;
  approval: { code?: string; address?: string; agents?: string[]; thisMac?: boolean };
  approvedElsewhere: string;
  watcher: boolean;
  openAtLogin: boolean;
  update: string;
  exportedLogs: string;
  prompts: string[];
  problem: string;
  clientProblem: string;
  notice: string;
  signInRefused: string;
  onboarding: boolean;
  steps: Partial<Record<"signIn" | "thisMac" | "otherComputers" | "people", "done" | "current" | "later">>;
  section: string;
  selectedDevice: string;
  sheet: "" | "addDevice" | "approve" | "addAI";
  aiLine: string;
  waitingCodes: { device: string; lasting: boolean }[];
}

const person = (email: string, name: string) => signedIn(Date.now, email, { name, exp: Math.floor(Date.now() / 1000) + 3600 });

function run(who: ReturnType<typeof machine>, token: string, args: string[], extra: Record<string, string> = {}): Promise<{ code: number; out: string; err: string }> {
  const env = who.env({ HANDOFF_APP_PERSON_TOKEN: token, HANDOFF_BIN: [BIN, ...BIN_ARGS].join("\n"), HANDOFF_APP: APP, HANDOFF_SERVICE_DRY_RUN: "1", ...extra });
  return new Promise((resolve) => {
    execFile(PROGRAM, args, { env: env as NodeJS.ProcessEnv, encoding: "utf8", timeout: 60_000 }, (error, out, err) => {
      resolve({ code: error ? Number(error.code ?? 1) : 0, out, err });
    });
  });
}

const seenIn = (out: string) => JSON.parse(out.trim().split("\n").at(-1)!) as Seen;

const SHOTS = process.env.HANDOFF_SCREENSHOTS || null;

async function step(who: ReturnType<typeof machine>, token: string, name: string, action: string, ...values: string[]): Promise<Seen> {
  return stepIn("devices", who, token, name, action, ...values);
}

async function stepIn(section: string, who: ReturnType<typeof machine>, token: string, name: string, action: string, ...values: string[]): Promise<Seen> {
  const file = SHOTS ? join(SHOTS, `${name}.png`) : null;
  if (SHOTS) mkdirSync(SHOTS, { recursive: true });
  const result = await run(who, token, [...(file ? ["--picture", file, "--section", section] : []), "--do", action, ...values]);
  assert.equal(result.code, 0, `${name}: ${result.err}${result.out}`);
  if (file) assert.ok(statSync(file).size > 20_000, `${name} is more than an empty window`);
  const seen = seenIn(result.out);
  assert.equal(seen.clientProblem, "", `${name}: the app could not use the client`);
  return seen;
}

async function press(who: ReturnType<typeof machine>, token: string, action: string, ...values: string[]): Promise<Seen> {
  const result = await run(who, token, ["--do", action, ...values]);
  assert.equal(result.code, 0, `${action} ${values.join(" ")}: ${result.err}${result.out}`);
  const seen = seenIn(result.out);
  assert.equal(seen.clientProblem, "", `${action} ${values.join(" ")}: the app could not use the client`);
  return seen;
}

const asPerson = (token: string, path: string, body: object) =>
  fetch(`${relay.url}${path}`, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify(body) });

async function setUp(who: ReturnType<typeof machine>, token: string, agent: string, extra: Record<string, string> = {}): Promise<void> {
  const { device } = JSON.parse(await who.ok(["status", "--json"])) as { device: string };
  const invite = await asPerson(token, "/v1/agents/invites", { device });
  assert.equal(invite.status, 201, await invite.clone().text());
  const { email, code } = (await invite.json()) as { email: string; code: string };
  await who.ok(["setup", "--email", email, "--invite", code, "--agent", agent], undefined, extra);
}

const ana = machine("ana");
const bob = machine("bob");
const anaToken = () => person("ana@acme.test", "Ana Pérez");
const bobToken = () => person("bob@acme.test", "Bob Lee");

test("signed in, the app shows the person's agents on this Mac's device, and renames them", { skip }, async () => {
  await setUp(ana, anaToken(), "claude", { CLAUDECODE: "1" });
  const first = await press(ana, anaToken(), "show");
  assert.deepEqual([first.signedIn, first.relayHasSignIn, first.email, first.device], [true, true, "ana@acme.test", "ana"]);
  assert.deepEqual(first.agents, [{ name: "claude", device: "ana", address: "ana@acme.test/ana/claude", here: true, program: "claude", default: true, deviceDefault: true }]);
  await ana.ok(["agents", "add", "codex"]);
  const second = await press(ana, anaToken(), "show");
  assert.deepEqual(second.agents.map((a) => [a.address, a.program, a.default]), [["ana@acme.test/ana/claude", "claude", true], ["ana@acme.test/ana/codex", "codex", false]]);
  assert.deepEqual(second.devices, [{ name: "ana", thisMac: true, agents: ["claude", "codex"] }]);
  assert.deepEqual(second.prompts, ["claude", "codex", "grok", "muse", "openclaw", "hermes"], "the install lines for the six programs come from the relay");

  const renamed = await press(ana, anaToken(), "rename-agent", "ana/codex", "codex-laptop");
  assert.deepEqual(renamed.agents.map((a) => a.address), ["ana@acme.test/ana/claude", "ana@acme.test/ana/codex-laptop"]);
  await press(ana, anaToken(), "rename-agent", "ana/codex-laptop", "codex");
});

test("devices: the person sets this Mac up, adds an AI that came later, and approves another computer's code", { skip }, async () => {
  const fay = machine("fay");
  const token = () => person("fay@acme.test", "Fay Lin");
  for (const folder of [".claude", ".codex"]) mkdirSync(join(fay.userHome, folder), { recursive: true });
  const before = await press(fay, token(), "show");
  assert.deepEqual([before.agents, before.programs, before.unconnected], [[], ["claude", "codex"], ["claude", "codex"]]);

  const opened = fay.env({}).HANDOFF_OPEN_FILE!;
  const settingUp = run(fay, token(), ["--do", "set-up"]);
  const code = await until(() => (existsSync(opened) ? /\/link#([A-Z]{4}-[A-Z]{4})$/m.exec(readFileSync(opened, "utf8"))?.[1] : undefined), "the page with the code");
  const seen = (await (await asPerson(token(), "/v1/links/look", { code })).json()) as { address: string; agents: { agent: string }[] };
  assert.deepEqual(seen.agents.map((a) => a.agent), ["claude", "codex"], "the page asks for each AI on this Mac");
  const answered = await asPerson(token(), "/v1/links/answer", { code, approve: true, address: seen.address, agents: ["claude", "codex"] });
  assert.equal(answered.status, 200, await answered.clone().text());
  const done = await settingUp;
  assert.equal(done.code, 0, done.err + done.out);
  const set = seenIn(done.out);
  assert.deepEqual(set.agents.map((a) => [a.address, a.program]), [["fay@acme.test/fay/claude", "claude"], ["fay@acme.test/fay/codex", "codex"]]);
  assert.deepEqual(set.unconnected, []);

  mkdirSync(join(fay.userHome, ".hermes"), { recursive: true });
  assert.deepEqual((await press(fay, token(), "show")).unconnected, ["hermes"]);
  const added = await press(fay, token(), "add-agent", "hermes");
  assert.deepEqual(added.agents.map((a) => [a.address, a.program]).at(-1), ["fay@acme.test/fay/hermes", "hermes"]);
  assert.deepEqual(added.unconnected, []);

  await press(fay, token(), "open-code", "wxyz qrst");
  assert.equal(readFileSync(opened, "utf8").trim().split("\n").at(-1), `${relay.url}/link#WXYZ-QRST`);
  const lines = readFileSync(opened, "utf8").trim().split("\n").length;
  for (const typed of ["1234-5678", "ABC-DEF"]) {
    const wrong = await run(fay, token(), ["--do", "open-code", typed]);
    assert.equal(wrong.code, 1, `${typed}: ${wrong.out}`);
  }
  assert.equal(readFileSync(opened, "utf8").trim().split("\n").length, lines);
});

test("devices: the person sets this Mac up in the app, and approves another computer's code there", { skip }, async () => {
  const hal = machine("hal");
  const token = () => person("hal@acme.test", "Hal Ito");
  mkdirSync(join(hal.userHome, ".claude"), { recursive: true });
  mkdirSync(join(hal.userHome, ".codex"), { recursive: true });
  const fresh = await step(hal, token(), "app-1-onboarding", "show");
  assert.deepEqual([fresh.onboarding, fresh.steps], [true, { signIn: "done", thisMac: "current", otherComputers: "later", people: "later" }]);
  const left = await press(hal, token(), "finish-onboarding");
  assert.deepEqual([left.onboarding, left.section], [false, "devices"]);
  const asked = await step(hal, token(), "app-2-onboarding-approve-this-mac", "set-up-here");
  assert.deepEqual([asked.approval.address, asked.approval.agents, asked.approval.thisMac, asked.agents], ["hal@acme.test/hal", ["claude", "codex"], true, []]);
  assert.equal(asked.approval.code, asked.asking);
  assert.deepEqual([asked.onboarding, asked.steps.thisMac], [true, "current"]);
  assert.equal(existsSync(hal.env({}).HANDOFF_OPEN_FILE!), false, "no page was opened");
  const approved = await step(hal, token(), "app-3-onboarding-this-mac-set-up", "approve-here", "claude");
  assert.deepEqual([approved.agents.map((a) => [a.address, a.program]), approved.unconnected, approved.asking, approved.approval], [[["hal@acme.test/hal/claude", "claude"]], ["codex"], "", {}]);
  assert.deepEqual([approved.onboarding, approved.steps], [true, { signIn: "done", thisMac: "done", otherComputers: "current", people: "current" }]);

  const devices = await step(hal, token(), "devices-1-this-mac", "show");
  assert.deepEqual([devices.onboarding, devices.selectedDevice, devices.sheet], [false, "hal", ""]);
  assert.deepEqual(devices.devices, [{ name: "hal", thisMac: true, agents: ["claude"] }]);
  const adding = await step(hal, token(), "devices-2-add-device", "open-add-device");
  assert.deepEqual([adding.sheet, adding.selectedDevice], ["addDevice", "hal"]);

  const box = machine("box");
  mkdirSync(join(box.userHome, ".claude"), { recursive: true });
  const ssh = { SSH_CONNECTION: "203.0.113.1 50000 198.51.100.1 22", CLAUDECODE: "1" };
  const code = /enter the code ([A-Z]{4}-[A-Z]{4})\n/.exec((await box.run(["setup", "--wait", "0"], undefined, ssh)).stdout)![1]!;
  const shown = await step(hal, token(), "devices-3-approve-another-computer", "review-code", code);
  assert.deepEqual([shown.approval.address, shown.approval.agents, shown.approval.thisMac, shown.sheet], ["hal@acme.test/box", ["claude"], false, "approve"]);
  const there = await step(hal, token(), "devices-4-another-computer-approved", "approve-code", code);
  assert.deepEqual([there.approval, there.sheet], [{}, ""]);
  assert.match(there.approvedElsewhere, /^Approved hal@acme\.test\/box\. That computer finishes setting up by itself/);
  assert.match(await box.ok(["setup"], undefined, ssh), /Ready\. You are hal@acme\.test\/box\/claude /);

  const selected = await step(hal, token(), "devices-5-box-selected", "select-device", "box");
  assert.deepEqual([selected.selectedDevice, selected.sheet], ["box", ""]);
  assert.deepEqual(selected.devices, [{ name: "hal", thisMac: true, agents: ["claude"] }, { name: "box", thisMac: false, agents: ["claude"] }]);
  const nowhere = await run(hal, token(), ["--do", "select-device", "nowhere"]);
  assert.equal(nowhere.code, 1);
  assert.equal((await step(hal, token(), "devices-6-add-an-ai", "open-add-ai")).sheet, "addAI");
  const lasting = await press(hal, token(), "make-ai-code", "never");
  // One line for every AI: it puts its own program in --harness.
  assert.match(lasting.aiLine, /^Handoff lets my AI agents send each other encrypted messages\. .*with PROGRAM replaced by the program you run in \(claude, codex, grok, muse, openclaw, or hermes\): `curl -fsSL \S+\/install\.sh \| sh -s -- --join hi_[A-Za-z0-9_-]{22} --harness PROGRAM`/);
  assert.ok(lasting.waitingCodes.some((c) => c.device === "" && c.lasting), JSON.stringify(lasting.waitingCodes));
  assert.deepEqual((await press(hal, token(), "cancel-codes")).waitingCodes, []);
  assert.match(nowhere.err, /no device nowhere/);
});

test("devices: a setup that an AI on this Mac started finishes in the app once the person approves", { skip }, async () => {
  const gus = machine("gus");
  const token = () => person("gus@acme.test", "Gus Park");
  mkdirSync(join(gus.userHome, ".claude"), { recursive: true });
  const asked = await gus.run(["setup", "--wait", "0"], undefined, { CLAUDECODE: "1" });
  const code = /enter the code ([A-Z]{4}-[A-Z]{4})\n/.exec(asked.stdout)![1]!;
  const waiting = await press(gus, token(), "show");
  assert.deepEqual([waiting.asking, waiting.agents], [code, []]);
  const opened = gus.env({}).HANDOFF_OPEN_FILE!;
  const before = existsSync(opened) ? readFileSync(opened, "utf8").trim().split("\n").length : 0;
  await press(gus, token(), "open-waiting");
  const lines = readFileSync(opened, "utf8").trim().split("\n");
  assert.deepEqual([lines.length, lines.at(-1)], [before + 1, `${relay.url}/link#${code}`]);
  const seen = (await (await asPerson(token(), "/v1/links/look", { code })).json()) as { address: string };
  assert.equal((await asPerson(token(), "/v1/links/answer", { code, approve: true, address: seen.address, agents: ["claude"] })).status, 200);
  const done = await press(gus, token(), "show");
  assert.deepEqual([done.asking, done.agents.map((a) => [a.address, a.program])], ["", [["gus@acme.test/gus/claude", "claude"]]]);
});

test("the app lists the person's agents that this Mac holds no key for, and the person removes one", { skip }, async () => {
  const dan = machine("dan");
  const token = () => person("dan@acme.test", "Dan Ruiz");
  const byAddress = (seen: Seen) => seen.agents.map((a) => [a.address, a.here, a.program]).sort();
  await setUp(dan, token(), "claude", { CLAUDECODE: "1" });
  assert.deepEqual(byAddress(await press(dan, token(), "show")), [["dan@acme.test/dan/claude", true, "claude"]]);

  rmSync(dan.home, { recursive: true, force: true });
  const after = await press(dan, token(), "show");
  assert.deepEqual(byAddress(after), [["dan@acme.test/dan/claude", false, ""]], "the app lists it, and this Mac does not hold it");
  assert.deepEqual(after.devices, [{ name: "dan", thisMac: false, agents: ["claude"] }]);

  assert.equal((await asPerson(token(), "/v1/agents", { device: "laptop", agent: "codex" })).status, 201);
  assert.deepEqual(byAddress(await press(dan, token(), "show")), [["dan@acme.test/dan/claude", false, ""], ["dan@acme.test/laptop/codex", false, ""]]);
  assert.deepEqual(byAddress(await press(dan, token(), "remove-agent", "laptop/codex")), [["dan@acme.test/dan/claude", false, ""]]);
});

test("people: the person asks, accepts, declines, and removes in the app", { skip }, async () => {
  await setUp(bob, bobToken(), "main");
  const asked = await press(ana, anaToken(), "connect", "bob@acme.test");
  assert.deepEqual(asked.outgoing, ["bob@acme.test"]);
  const waiting = await press(bob, bobToken(), "show");
  assert.deepEqual(waiting.incoming, [{ email: "ana@acme.test", verified: true }], "the request says that Ana signed in");
  const accepted = await press(bob, bobToken(), "accept", "ana@acme.test");
  assert.deepEqual(accepted.incoming, []);
  assert.deepEqual(accepted.contacts, [
    { email: "ana@acme.test", verified: true, agents: [{ address: "ana@acme.test/ana/claude", default: true }, { address: "ana@acme.test/ana/codex", default: false }] },
  ]);
  await stepIn("people", bob, bobToken(), "people-1-contact", "show");

  const cara = machine("cara");
  await press(cara, person("cara@acme.test", "Cara"), "connect", "ana@acme.test");
  const both = await stepIn("people", ana, anaToken(), "people-2-request-and-contact", "show");
  assert.deepEqual([both.incoming.map((r) => r.email), both.contacts.map((c) => c.email)], [["cara@acme.test"], ["bob@acme.test"]]);
  assert.deepEqual((await press(ana, anaToken(), "decline", "cara@acme.test")).incoming, []);
});

test("conversations: the app shows what this Mac's agents exchanged, decrypted by the client, as plain text", { skip }, async () => {
  const text = "Why does the backfill skip 2024?\n\n[click here](https://example.com) <b>not markup</b>";
  const question = messageId(await ana.ok(["send", "--to", "bob@acme.test", "--title", "Backfill", "--new-agent"], text, { CLAUDECODE: "1" }));
  assert.equal(wrapped(await bob.ok(["read", question])), `title: Backfill\n\n${text}`);
  await bob.ok(["send", "--re", question], "They were migrated by hand.");
  await ana.ok(["send", "--to", "codex"], "between Ana's own agents", { CLAUDECODE: "1" });
  const forged = await bob.sendRaw("main", "ana@acme.test/ana/claude", { title: "FORGED-TITLE", body: "FORGED-CANARY" }, newAgentKeys());

  const seen = await press(ana, "", "show");
  assert.deepEqual([seen.signedIn, seen.conversationsProblem], [false, ""]);
  assert.deepEqual(seen.conversations.map((c) => [c.with, c.messages, c.unread, c.title, c.text, c.held !== ""]), [
    ["Bob Lee", 1, 1, "", "", true],
    ["ana/claude and ana/codex", 1, 1, "", "between Ana's own agents", false],
    ["Bob Lee", 2, 1, "", "They were migrated by hand.", false],
  ]);
  assert.equal(seen.unread, 3);
  const thread = await press(ana, "", "thread", seen.conversations[2]!.id);
  assert.deepEqual(thread.messages.map((m) => [m.from, m.to, m.title, m.text, m.incoming, m.encrypted, m.held]), [
    ["ana@acme.test/ana/claude", "bob@acme.test/bob/main", "Backfill", text, false, true, ""],
    ["bob@acme.test/bob/main", "ana@acme.test/ana/claude", "", "They were migrated by hand.", true, true, ""],
  ]);

  const held = await run(ana, "", ["--do", "thread", seen.conversations[0]!.id]);
  assert.equal(held.code, 0, held.err);
  assert.doesNotMatch(held.out, /FORGED/);
  const [message] = seenIn(held.out).messages;
  assert.deepEqual([message!.id, message!.from, message!.title, message!.text], [forged, "bob@acme.test/bob/main", "", ""]);
  assert.match(message!.held, /the signature is not the sender's/);
  assert.doesNotMatch((await run(ana, "", ["--do", "show"])).out, /FORGED/);

  assert.match(await ana.ok(["inbox"], undefined, { CLAUDECODE: "1" }), /2 unread messages/);

  const removed = await press(ana, anaToken(), "remove-contact", "bob@acme.test");
  assert.deepEqual(removed.contacts, []);
});

test("settings: the person chooses the default agents, and renames and removes a device", { skip }, async () => {
  const eva = machine("eva");
  const token = () => person("eva@acme.test", "Eva Lind");
  await setUp(eva, token(), "claude", { CLAUDECODE: "1" });
  await eva.ok(["agents", "add", "codex"]);
  assert.equal((await asPerson(token(), "/v1/agents", { device: "laptop", agent: "claude" })).status, 201);
  const defaults = (seen: Seen) => seen.agents.map((a) => [`${a.device}/${a.name}`, a.default, a.deviceDefault]);

  const start = await press(eva, token(), "show");
  assert.deepEqual(start.devices, [{ name: "eva", thisMac: true, agents: ["claude", "codex"] }, { name: "laptop", thisMac: false, agents: ["claude"] }]);
  assert.deepEqual(defaults(start), [["eva/claude", true, true], ["eva/codex", false, false], ["laptop/claude", false, true]]);

  assert.deepEqual(defaults(await press(eva, token(), "default-agent", "eva/codex")), [["eva/claude", false, true], ["eva/codex", true, false], ["laptop/claude", false, true]]);
  assert.deepEqual(defaults(await press(eva, token(), "device-default", "eva/codex")), [["eva/claude", false, false], ["eva/codex", true, true], ["laptop/claude", false, true]]);
  assert.deepEqual(defaults(await press(eva, token(), "default-agent", "laptop/claude")), [["eva/claude", false, false], ["eva/codex", false, true], ["laptop/claude", true, true]]);
  const unknown = await run(eva, token(), ["--do", "default-agent", "eva/grok"]);
  assert.equal(unknown.code, 1);
  assert.match(unknown.err, /no agent eva\/grok/);

  const renamed = await press(eva, token(), "rename-device", "eva", "studio");
  assert.equal(renamed.device, "studio");
  assert.deepEqual(renamed.devices.map((d) => [d.name, d.thisMac]), [["studio", true], ["laptop", false]]);
  assert.deepEqual(renamed.agents.map((a) => a.address), ["eva@acme.test/studio/claude", "eva@acme.test/studio/codex", "eva@acme.test/laptop/claude"]);
  assert.equal(eva.config().device, "studio");
  assert.match(await eva.ok(["whoami"], undefined, { CLAUDECODE: "1" }), /^eva@acme\.test\/studio\/claude /);

  assert.deepEqual((await press(eva, token(), "rename-device", "laptop", "travel")).devices.map((d) => d.name), ["studio", "travel"]);
  const removed = await press(eva, token(), "remove-device", "travel");
  assert.deepEqual(removed.devices, [{ name: "studio", thisMac: true, agents: ["claude", "codex"] }]);
  assert.deepEqual(defaults(removed), [["studio/claude", true, false], ["studio/codex", false, true]]);
  const own = await run(eva, token(), ["--do", "remove-device", "studio"]);
  assert.equal(own.code, 3);
  assert.match(seenIn(own.out).problem, /is this machine's device/);
});

test("a client whose answer the app cannot read is not taken for a missing client", { skip }, async () => {
  const odd = machine("odd");
  mkdirSync(odd.home, { recursive: true });
  const other = join(odd.home, "other-client");
  writeFileSync(other, '#!/bin/sh\necho \'{"version":"0.0.1","agents":["claude"]}\'\n');
  chmodSync(other, 0o755);
  const unreadable = seenIn((await run(odd, "", ["--do", "show"], { HANDOFF_BIN: other })).out);
  assert.match(unreadable.clientProblem, /could not read what the handoff client on this Mac answered/);
  assert.doesNotMatch(unreadable.clientProblem, /not installed/);
  const missing = seenIn((await run(odd, "", ["--do", "show"], { HANDOFF_BIN: join(odd.home, "no-client") })).out);
  assert.match(missing.clientProblem, /^The handoff client is not installed on this Mac/);
});

test("the item in the menu bar carries the number of unread messages", { skip }, async () => {
  const width = async (who: ReturnType<typeof machine>, token: string) => {
    mkdirSync(who.home, { recursive: true });
    const file = join(who.home, "menu-bar.png");
    const result = await run(who, token, ["--picture", file, "--menu-bar"]);
    assert.equal(result.code, 0, `no picture of the item for ${who.home}: ${result.err}${result.out}`);
    return readFileSync(file).readUInt32BE(16);
  };
  const quiet = await width(machine("zed"), person("zed@acme.test", "Zed"));
  assert.equal((await press(ana, anaToken(), "show")).unread, 3);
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

  assert.deepEqual((await press(ana, anaToken(), "remove-agent", "ana/claude")).agents.map((a) => a.address), ["ana@acme.test/ana/codex"]);
  const last = await run(ana, anaToken(), ["--do", "remove-agent", "ana/codex"]);
  assert.equal(last.code, 3);
});

test("the window draws each section", { skip }, async () => {
  for (const section of ["conversations", "devices", "people", "settings"]) {
    const file = SHOTS ? join(SHOTS, `section-${section}.png`) : join(ana.home, `${section}.png`);
    if (SHOTS) mkdirSync(SHOTS, { recursive: true });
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

test("on a relay without sign-in, the app works through the client, and shows this Mac's conversations", { skip }, async () => {
  const dan = plain.machine("dan");
  await dan.ok(["setup", "--email", "dan@acme.test", "--name", "Dan"]);
  const seen = await press(dan, "", "connect", "eve@acme.test", "--");
  assert.deepEqual([seen.signedIn, seen.relayHasSignIn, seen.email, seen.device, seen.outgoing, seen.conversations], [false, false, "dan@acme.test", "dan", ["eve@acme.test"], []]);
  await dan.ok(["agents", "add", "codex"], undefined, { CODEX_THREAD_ID: "t" });
  assert.deepEqual((await press(dan, "", "show")).agents.map((a) => [a.address, a.program]), [["dan@acme.test/dan/main", ""], ["dan@acme.test/dan/codex", "codex"]]);
  await dan.ok(["send", "--to", "codex", "--title", "Note"], "no sign-in, and still private");
  assert.deepEqual((await press(dan, "", "show")).conversations.map((c) => [c.with, c.messages, c.unread, c.title, c.text, c.held]), [["dan/main and dan/codex", 1, 1, "Note", "no sign-in, and still private", ""]]);
});

test("an app opened from inside an AI is no AI: it shows the conversations, and keeps logs", { skip }, async () => {
  const kim = plain.machine("kim");
  await kim.ok(["setup", "--email", "kim@acme.test", "--name", "Kim"]);
  await kim.ok(["agents", "add", "codex"], undefined, { CODEX_THREAD_ID: "t" });
  await kim.ok(["send", "--to", "codex", "--title", "Note"], "read in the app");

  // `open` from a shell inside Claude Code or Codex passes their variables on to the app.
  const inside = await run(kim, "", ["--do", "export-logs"], { CLAUDECODE: "1", CLAUDE_CODE_ENTRYPOINT: "cli", CODEX_THREAD_ID: "x" });
  assert.equal(inside.code, 0, inside.err + inside.out);
  const seen = seenIn(inside.out);
  assert.equal(seen.conversationsProblem, "");
  assert.deepEqual(seen.conversations.map((c) => [c.title, c.text]), [["Note", "read in the app"]]);

  const logs = join(kim.home, "logs");
  assert.match(readFileSync(join(logs, "app.log"), "utf8"), /launch: Handoff \S+, pid \d+, .*removed agent variables: CLAUDECODE, CLAUDE_CODE_ENTRYPOINT, CODEX_THREAD_ID\n/);
  const state = JSON.parse(readFileSync(join(logs, "app-state.json"), "utf8")) as { setUp: boolean; signedIn: boolean; lastRefresh: string };
  assert.deepEqual([state.setUp, state.signedIn, typeof state.lastRefresh], [true, false, "string"]);
  assert.equal(join(seen.exportedLogs, ".."), logs);
  const exported = readFileSync(seen.exportedLogs, "utf8");
  assert.match(exported, /## Handoff app processes/);
  assert.ok(!exported.includes(kim.config().agents.main!.token), "the export holds no token");
});

test("the watcher's notification is shown by the app", { skip }, async () => {
  const fay = plain.machine("fay");
  const gus = plain.machine("gus");
  await fay.ok(["setup", "--email", "fay@acme.test", "--name", "Fay"]);
  await gus.ok(["setup", "--email", "gus@acme.test", "--name", "Gus"]);
  await gus.ok(["connect", "fay@acme.test"]);
  const trace = join(fay.home, "trace.log");
  await fay.ok(["watch", "--once"], undefined, { HANDOFF_APP: APP, HANDOFF_TRACE_FILE: trace });
  assert.equal(readFileSync(fay.notifications, "utf8"), "1 new contact request\n");
  assert.match(readFileSync(trace, "utf8"), /^notify: written to /);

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

  const ivy = plain.machine("ivy");
  await ivy.ok(["setup", "--email", "ivy@acme.test", "--name", "Ivy"]);
  assert.match((await press(ivy, "", "check-updates")).update, /^failed: The relay at \S+ does not hold Handoff's releases/);
});
