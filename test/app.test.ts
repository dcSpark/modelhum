// The Handoff app, checked through what it does and what it then knows.
//
// `Handoff --do <action>` does what a button in the window does and prints what the app then
// knows (app/src/perform.ts). The tests here run that in one of two ways:
//
//   in Node     the app's own model, with a stand-in for the program around the window
//               (app-backend.ts). This is the default. It opens nothing, and needs no build.
//   the app     the built app itself, when HANDOFF_APP_TESTS=1. It starts the real app, which
//               puts a tray item on the screen, so only CI sets it. See AGENTS.md.
//
// A picture of the window is taken in headless Chrome, from the built window (app/dist) with the
// same stand-in behind it. With HANDOFF_SCREENSHOTS set to a folder, the steps of the onboarding
// save one there each. That needs Chrome and `npm run build` in app, and opens no window.

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import { AppModel, menuLines, menuList } from "../app/src/model.ts";
import type { Conversation, Side } from "../app/src/types.ts";
import { doInNode, fakeClerk, standIn, windowBuilt, windowServer, type WindowServer } from "./app-backend.ts";
import { eventually, findChrome, launch, type Browser } from "./browser.ts";
import { clerk, signedIn } from "./fake-clerk.ts";
import { newAgentKeys } from "../client/src/seal.ts";
import { memoryStore } from "../relay/src/downloads.ts";
import { BIN, BIN_ARGS, messageId, relayAndMachines, until, wrapped } from "./harness.ts";

/** Where build-app.sh leaves the app: a bundle on macOS, and the program itself elsewhere. */
const BUILT = process.env.HANDOFF_APP ?? join(import.meta.dirname, "../dist", process.platform === "darwin" ? "Handoff.app" : process.platform === "win32" ? "Handoff.exe" : "Handoff");
const programOf = (app: string) => (app.endsWith(".app") ? join(app, "Contents", "MacOS", "Handoff") : app);
/** Whether these tests start the built app. */
const REAL = process.env.HANDOFF_APP_TESTS === "1";
if (REAL) assert.ok(existsSync(programOf(BUILT)), `HANDOFF_APP_TESTS=1 needs the built app at ${BUILT}: sh build-app.sh`);
const skip = process.env.HANDOFF_TEST_RELAY ? "needs the tests' own relay, with sign-in" : false;
/** For what only the built app does: its tray, its notifications, and its own log. */
const onlyTheApp = skip || (REAL ? false : "needs the built app, which only CI starts: HANDOFF_APP_TESTS=1");
const chrome = findChrome();
/** For what is checked in a picture of the window. */
const onlyWithPictures = skip || (chrome === null ? "no Chrome on this machine" : !windowBuilt() ? "the window is not built: (cd app && npm ci && npm run build)" : false);

const { relay, machine } = relayAndMachines({ clerk, installScript: "#!/bin/sh\n" });
const plain = relayAndMachines();
// A relay that holds a release newer than any client. Its installer only notes which release it was asked for.
const updates = relayAndMachines(
  { installScript: '#!/bin/sh\nprintf \'%s\' "$HANDOFF_VERSION" > "$HANDOFF_HOME/installed-release"\n' },
  memoryStore({ latest: "v9.9.9\n" }),
);

/** The app that the client finds on a test's machine: the built one, or an empty stand-in, which is enough for the client to say that the app is there. */
function appFor(root: string): string {
  if (REAL) return BUILT;
  const app = join(root, process.platform === "darwin" ? "Handoff.app" : process.platform === "win32" ? "Handoff.exe" : "Handoff.AppImage");
  if (!existsSync(programOf(app))) {
    mkdirSync(join(programOf(app), ".."), { recursive: true });
    writeFileSync(programOf(app), "");
  }
  return app;
}

/** What the app shows of a message. One that is held has the reason, and no title and no text. */
interface Shown {
  title: string;
  /** All of the text in `messages`, and the start of it on one line in `conversations`. */
  text: string;
  held: string;
}

/** What the app knows after an action, as `Handoff --do` prints it. */
interface Seen {
  signedIn: boolean;
  relayHasSignIn: boolean;
  email: string;
  /** This computer's device, as the client names it. */
  device: string;
  unread: number;
  /** The conversations of this computer's agents, on channels and outside them, newest first, each with its last message. */
  conversations: (Shown & { id: string; messages: number; unread: number; with: string })[];
  /** This Mac's ends of channels, as the client lists them, each with the group that Channels lists its channel in. */
  channels: { id: string; agent: string; peer: string | null; role: "opened" | "joined"; state: "active" | "waiting" | "idle" | "closed" }[];
  /** The messages of the channel or conversation on show, oldest first. */
  messages: (Shown & { id: string; from: string; to: string; incoming: boolean; encrypted: boolean })[];
  channelsProblem: string;
  contacts: { email: string; verified: boolean; agents: { address: string; default: boolean }[] }[];
  incoming: { email: string; verified: boolean }[];
  outgoing: string[];
  /** The agents as Devices lists them, with this computer's device first. */
  devices: { name: string; thisComputer: boolean; agents: string[] }[];
  /** default and deviceDefault are null when the relay could not be asked. */
  agents: { name: string; device: string; address: string; here: boolean; program: string; default: boolean | null; deviceDefault: boolean | null }[];
  hooks: { program: string; on: boolean }[];
  /** The AI programs on this computer, and those of them that have no agent here yet. */
  programs: string[];
  unconnected: string[];
  /** The code of this computer's request that waits for the person, or "". */
  asking: string;
  /** The request on show for the person to approve in the app, or {}. */
  approval: { code?: string; address?: string; agents?: string[]; thisComputer?: boolean };
  /** What the app said after approving another computer's code, or "". */
  approvedElsewhere: string;
  watcher: boolean;
  openAtLogin: boolean;
  /** Handoff is set to open at login, and macOS has it switched off in Login Items. */
  loginItemOff: boolean;
  /** Where the app stands with a newer release: "unknown", "available 9.9.9", "installed 9.9.9", "failed: …". */
  update: string;
  /** The tray's menu: what waits, line by line, from the channels to the contact requests. */
  menu: string[];
  /** Where Export logs put the file, or "". */
  exportedLogs: string;
  prompts: string[];
  problem: string;
  /** Why the client on this computer gave the app no answer it can use. */
  clientProblem: string;
  notice: string;
  signInRefused: string;
  /** Whether the setup screen fills the window, and where each of its steps stands. A relay without sign-in has no signIn step. */
  onboarding: boolean;
  steps: Partial<Record<"signIn" | "thisComputer" | "otherComputers" | "people", "done" | "current" | "later">>;
  /** The section the window shows once the setup screen is gone. */
  section: string;
  /** "Who your addresses reach" in Devices: "address → the AI it reaches", the email first, then each device. */
  routes: string[];
  /** The sheet on show over Devices. */
  sheet: "" | "addDevice" | "approve" | "addAI";
  /** Whether the app's sign-in screen is on show. */
  signingIn: boolean;
  /** What the tray shows: the number next to its icon, or "", and its tooltip. */
  tray: { title: string; tooltip: string };
  /** The line in Add an AI, with its invite and the names that are good, what each name field says about what was typed in it, and the codes that wait. */
  aiLine: string;
  aiLineProblems: { ai: string; computer: string };
  waitingCodes: { device: string; lasting: boolean }[];
  /** The computers that ask to join with a line from Add an AI. verified is null for a line made on another computer. */
  joins: { id: string; device: string; agent: string; verified: boolean | null }[];
  joinsProblem: string;
}

/** A person who is signed in, as the app sees one: a token from the sign-in service. */
const person = (email: string, name: string) => signedIn(Date.now, email, { name, exp: Math.floor(Date.now() / 1000) + 3600 });

type Machine = ReturnType<typeof machine>;

/** The environment of one run of the app on a test's machine. */
const environment = (who: Machine, token: string, extra: Record<string, string> = {}) =>
  who.env({ HANDOFF_APP_PERSON_TOKEN: token, HANDOFF_BIN: [BIN, ...BIN_ARGS].join("\n"), HANDOFF_APP: appFor(relay.root), HANDOFF_SERVICE_DRY_RUN: "1", ...extra });

/**
 * What the built app needs of this run's own environment besides a test machine's: on Linux the
 * display, its key, the session bus, and how WebKit draws there, which app/build/app-tests.sh
 * sets up. Other systems have none of them, and get nothing more.
 */
const display = () =>
  Object.fromEntries(
    ["DISPLAY", "WAYLAND_DISPLAY", "XAUTHORITY", "DBUS_SESSION_BUS_ADDRESS", "XDG_RUNTIME_DIR", "WEBKIT_DISABLE_DMABUF_RENDERER", "WEBKIT_DISABLE_COMPOSITING_MODE", "WEBKIT_DISABLE_SANDBOX_THIS_IS_DANGEROUS"]
      .filter((name) => process.env[name])
      .map((name) => [name, process.env[name]]),
  );

/** Runs the app once, the way a test stands in for a person at the window: `--do <action> [<value>...]`. */
async function run(who: Machine, token: string, args: string[], extra: Record<string, string> = {}): Promise<{ code: number; out: string; err: string }> {
  const env = environment(who, token, extra);
  if (!REAL) {
    assert.equal(args[0], "--do", "in Node, the app's model does one action");
    return doInNode(env, args[1] ?? "", args.slice(2));
  }
  return new Promise((resolve) => {
    // The app's own helpers, such as WebKit's processes, can keep its output open after it has
    // ended. So a run is over when the app exits, and one that takes more than a minute is ended
    // with all of them, as the group it leads.
    const group = process.platform !== "win32";
    const child = spawn(programOf(BUILT), args, { env: { ...display(), ...env } as NodeJS.ProcessEnv, detached: group, stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    let err = "";
    child.stdout.setEncoding("utf8").on("data", (part: string) => (out += part));
    child.stderr.setEncoding("utf8").on("data", (part: string) => (err += part));
    const timer = setTimeout(() => {
      err += "\nthe app did not finish within a minute, and was ended\n";
      try {
        if (group) process.kill(-child.pid!, "SIGKILL");
        else child.kill("SIGKILL");
      } catch {
        // It ended meanwhile.
      }
    }, 60_000);
    child.on("error", (problem) => {
      clearTimeout(timer);
      resolve({ code: 1, out, err: `${err}${problem.message}` });
    });
    child.on("exit", (code) => {
      clearTimeout(timer);
      // What the app printed last is still on its way through the pipes.
      setTimeout(() => resolve({ code: code ?? 1, out, err }), 100);
    });
  });
}

const seenIn = (out: string) => JSON.parse(out.trim().split("\n").at(-1)!) as Seen;

// With HANDOFF_SCREENSHOTS set to a folder, the onboarding saves a picture of the window at each
// step there, as browser.ts does for the relay's page. CI uploads them, so that a person reviews
// the screens of a fresh computer without the app on their own screen.
const SHOTS = process.env.HANDOFF_SCREENSHOTS || null;
if (SHOTS) assert.equal(onlyWithPictures, false, `HANDOFF_SCREENSHOTS needs the pictures: ${onlyWithPictures}`);

let browser: Promise<Browser> | null = null;
let served: Promise<WindowServer> | null = null;
after(async () => {
  await (await browser)?.close();
  await (await served)?.close();
});

/**
 * Draws the window in headless Chrome after one action, on a section, and saves the picture
 * under `name` when SHOTS is set. Gives what the action ended with, and the picture.
 */
async function drawn(who: Machine, token: string, name: string, section: string, action: string[], extra: Record<string, string> = {}): Promise<{ code: number; err: string; seen: Seen; picture: Buffer }> {
  browser ??= launch(chrome!);
  served ??= windowServer();
  const page = await (await browser).open((await served).page(environment(who, token, extra), section, action), { width: 1040, height: 680 });
  await eventually(() => page.run<boolean>(`document.documentElement.dataset.ready === "1"`).catch(() => false), `the window for ${name}`, 60_000);
  // The views draw what the model just told them.
  await new Promise((resolve) => setTimeout(resolve, 150));
  const ended = await page.run<{ code: number; err: string; seen: Seen }>("window.__handoff");
  const picture = await page.shot();
  assert.deepEqual(page.problems, [], `${name}: the window reported a problem`);
  await page.close();
  if (SHOTS) {
    mkdirSync(SHOTS, { recursive: true });
    writeFileSync(join(SHOTS, `${name}.png`), picture);
  }
  return { ...ended, picture };
}

/** Does an action, as press does, and saves a picture of Devices after it, named for the step, when SHOTS is set. A computer that is not set up shows its setup screen instead. */
async function step(who: Machine, token: string, name: string, action: string, ...values: string[]): Promise<Seen> {
  return stepIn("devices", who, token, name, action, ...values);
}

/** step, with a picture of another section. */
async function stepIn(section: string, who: Machine, token: string, name: string, action: string, ...values: string[]): Promise<Seen> {
  if (!SHOTS) return press(who, token, action, ...values);
  const result = await drawn(who, token, name, section, [action, ...values]);
  assert.equal(result.code, 0, `${name}: ${result.err}${result.seen?.problem ?? ""}`);
  assert.ok(result.picture.length > 20_000, `${name} is more than an empty window`);
  assert.equal(result.seen.clientProblem, "", `${name}: the app could not use the client`);
  return result.seen;
}

async function press(who: Machine, token: string, action: string, ...values: string[]): Promise<Seen> {
  const result = await run(who, token, ["--do", action, ...values]);
  assert.equal(result.code, 0, `${action} ${values.join(" ")}: ${result.err}${result.out}`);
  const seen = seenIn(result.out);
  assert.equal(seen.clientProblem, "", `${action} ${values.join(" ")}: the app could not use the client`);
  return seen;
}

/** A request to the relay as the signed-in person, for what a test sets up without the app. */
const asPerson = (token: string, path: string, body: object) =>
  fetch(`${relay.url}${path}`, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify(body) });

/**
 * Sets this machine up as a device of the signed-in person, with its first agent, as a test does
 * without the browser: setup shows its code, and the person approves it signed in (rule A-18).
 * An invite needs an agent to make it, so a first machine is set up this way.
 */
async function setUp(who: ReturnType<typeof machine>, token: string, agent: string, extra: Record<string, string> = {}): Promise<void> {
  const asking = who.start(["setup", "--agent", agent, "--no-browser", "--wait", "120"], undefined, extra);
  const code = await until(() => /enter this code:\n {2}([A-Z]{4}-[A-Z]{4})\n/.exec(asking.output().stdout)?.[1] ?? (asking.ended() && assert.fail(`setup ended: ${asking.output().stderr}`)), "the code");
  const seen = (await (await asPerson(token, "/v1/links/look", { code })).json()) as { address: string; agents: { agent: string }[] };
  const answered = await asPerson(token, "/v1/links/answer", { code, approve: true, address: seen.address, agents: seen.agents.map((a) => a.agent) });
  assert.equal(answered.status, 200, await answered.clone().text());
  const done = await asking.done;
  assert.equal(done.code, 0, `setup failed: ${done.stderr}${done.stdout}`);
}

const ana = machine("ana");
const bob = machine("bob");
const anaToken = () => person("ana@acme.test", "Ana Pérez");
const bobToken = () => person("bob@acme.test", "Bob Lee");

test("signed in, the app shows the person's agents on this computer's device, and renames them", { skip }, async () => {
  await setUp(ana, anaToken(), "claude", { CLAUDECODE: "1" });
  const first = await press(ana, anaToken(), "show");
  assert.deepEqual([first.signedIn, first.relayHasSignIn, first.email, first.device], [true, true, "ana@acme.test", "ana"]);
  assert.deepEqual(first.agents, [{ name: "claude", device: "ana", address: "ana@acme.test/ana/claude", here: true, program: "claude", default: true, deviceDefault: true }]);
  await ana.ok(["agents", "add", "codex"]);
  const second = await press(ana, anaToken(), "show");
  assert.deepEqual(second.agents.map((a) => [a.address, a.program, a.default]), [["ana@acme.test/ana/claude", "claude", true], ["ana@acme.test/ana/codex", "codex", false]]);
  assert.deepEqual(second.devices, [{ name: "ana", thisComputer: true, agents: ["claude", "codex"] }]);
  assert.deepEqual(second.prompts, ["claude", "codex", "grok", "muse", "openclaw", "hermes"], "the install lines for the six programs come from the relay");

  const renamed = await press(ana, anaToken(), "rename-agent", "ana/codex", "codex-laptop");
  assert.deepEqual(renamed.agents.map((a) => a.address), ["ana@acme.test/ana/claude", "ana@acme.test/ana/codex-laptop"]);
  await press(ana, anaToken(), "rename-agent", "ana/codex-laptop", "codex");

  // Sign out works for a sign-in given from outside too, for the rest of that run.
  const out = await press(ana, anaToken(), "sign-out");
  assert.deepEqual([out.signedIn, out.problem], [false, ""]);
});

test("devices: the person sets this computer up, adds an AI that came later, and approves another computer's code", { skip }, async () => {
  const fay = machine("fay");
  const token = () => person("fay@acme.test", "Fay Lin");
  for (const folder of [".claude", ".codex"]) mkdirSync(join(fay.userHome, folder), { recursive: true });
  const before = await press(fay, token(), "show");
  assert.deepEqual([before.agents, before.programs, before.unconnected], [[], ["claude", "codex"], ["claude", "codex"]]);

  // Set up this computer: the client opens the relay's page, which the test reads from the file that stands in for the browser.
  const opened = fay.env({}).HANDOFF_OPEN_FILE!;
  const settingUp = run(fay, token(), ["--do", "set-up"]);
  const code = await until(() => (existsSync(opened) ? /\/link#([A-Z]{4}-[A-Z]{4})$/m.exec(readFileSync(opened, "utf8"))?.[1] : undefined), "the page with the code");
  const seen = (await (await asPerson(token(), "/v1/links/look", { code })).json()) as { address: string; agents: { agent: string }[] };
  assert.deepEqual(seen.agents.map((a) => a.agent), ["claude", "codex"], "the page asks for each AI on this computer");
  const answered = await asPerson(token(), "/v1/links/answer", { code, approve: true, address: seen.address, agents: ["claude", "codex"] });
  assert.equal(answered.status, 200, await answered.clone().text());
  const done = await settingUp;
  assert.equal(done.code, 0, done.err + done.out);
  const set = seenIn(done.out);
  assert.deepEqual(set.agents.map((a) => [a.address, a.program]), [["fay@acme.test/fay/claude", "claude"], ["fay@acme.test/fay/codex", "codex"]]);
  assert.deepEqual(set.unconnected, []);

  // Hermes came later. Add gives it an agent, through the client, with no approval.
  mkdirSync(join(fay.userHome, ".hermes"), { recursive: true });
  assert.deepEqual((await press(fay, token(), "show")).unconnected, ["hermes"]);
  const added = await press(fay, token(), "add-agent", "hermes");
  assert.deepEqual(added.agents.map((a) => [a.address, a.program]).at(-1), ["fay@acme.test/fay/hermes", "hermes"]);
  assert.deepEqual(added.unconnected, []);

  // A computer without a browser shows a code. The app opens the page with it, however it was typed.
  await press(fay, token(), "open-code", "wxyz qrst");
  assert.equal(readFileSync(opened, "utf8").trim().split("\n").at(-1), `${relay.url}/link#WXYZ-QRST`);
  // A code is eight letters. Anything else opens nothing.
  const lines = readFileSync(opened, "utf8").trim().split("\n").length;
  for (const typed of ["1234-5678", "ABC-DEF"]) {
    const wrong = await run(fay, token(), ["--do", "open-code", typed]);
    assert.equal(wrong.code, 1, `${typed}: ${wrong.out}`);
  }
  assert.equal(readFileSync(opened, "utf8").trim().split("\n").length, lines);
});

test("devices: the person sets this computer up in the app, and approves another computer's code there", { skip }, async () => {
  const hal = machine("hal");
  const token = () => person("hal@acme.test", "Hal Ito");
  mkdirSync(join(hal.userHome, ".claude"), { recursive: true });
  mkdirSync(join(hal.userHome, ".codex"), { recursive: true });
  // A fresh computer opens on the setup screen. The person is signed in, so setting up this computer is the step to take.
  const fresh = await step(hal, token(), "app-1-onboarding", "show");
  assert.deepEqual([fresh.onboarding, fresh.steps], [true, { signIn: "done", thisComputer: "current", otherComputers: "later", people: "later" }]);
  // Done leaves the setup screen for Devices. The window shows it only once this computer is set up,
  // and each run starts afresh, so pressing it here changes nothing for the runs that follow.
  const left = await press(hal, token(), "finish-onboarding");
  assert.deepEqual([left.onboarding, left.section], [false, "devices"]);
  // Set up this computer: the request is shown in the app, in the setup screen's second step, and no browser opens.
  const asked = await step(hal, token(), "app-2-onboarding-approve-this-computer", "set-up-here");
  assert.deepEqual([asked.approval.address, asked.approval.agents, asked.approval.thisComputer, asked.agents], ["hal@acme.test/hal", ["claude", "codex"], true, []]);
  assert.equal(asked.approval.code, asked.asking);
  assert.deepEqual([asked.onboarding, asked.steps.thisComputer], [true, "current"]);
  assert.equal(existsSync(hal.env({}).HANDOFF_OPEN_FILE!), false, "no page was opened");
  // The person ticks Claude Code alone and approves. This computer is set up when the app looks again,
  // and the setup screen stays, with the next steps and Done, until the person leaves it.
  const approved = await step(hal, token(), "app-3-onboarding-this-computer-set-up", "approve-here", "claude");
  assert.deepEqual([approved.agents.map((a) => [a.address, a.program]), approved.unconnected, approved.asking, approved.approval], [[["hal@acme.test/hal/claude", "claude"]], ["codex"], "", {}]);
  assert.deepEqual([approved.onboarding, approved.steps], [true, { signIn: "done", thisComputer: "done", otherComputers: "current", people: "current" }]);

  // This computer is set up now, so the app opens on Devices, with no setup screen, and shows this computer.
  const devices = await step(hal, token(), "devices-1-this-computer", "show");
  assert.deepEqual([devices.onboarding, devices.sheet], [false, ""]);
  // Devices says which AI each address reaches. This computer has one, so there is nothing to choose.
  assert.deepEqual(devices.routes, ["hal@acme.test → Claude Code on hal", "hal@acme.test/hal → Claude Code (only AI)"]);
  assert.deepEqual(devices.devices, [{ name: "hal", thisComputer: true, agents: ["claude"] }]);
  // + opens Add device, with the command for another computer and the field for the code it shows.
  const adding = await step(hal, token(), "devices-2-add-device", "open-add-device");
  assert.equal(adding.sheet, "addDevice");

  // Another computer without a browser shows a code. The person approves it in a sheet of its own, and its setup collects it.
  const box = machine("box");
  mkdirSync(join(box.userHome, ".claude"), { recursive: true });
  const ssh = { SSH_CONNECTION: "203.0.113.1 50000 198.51.100.1 22", CLAUDECODE: "1" };
  const code = /enter this code:\n  ([A-Z]{4}-[A-Z]{4})\n/.exec((await box.run(["setup", "--wait", "0"], undefined, ssh)).stdout)![1]!;
  const shown = await step(hal, token(), "devices-3-approve-another-computer", "review-code", code);
  assert.deepEqual([shown.approval.address, shown.approval.agents, shown.approval.thisComputer, shown.sheet], ["hal@acme.test/box", ["claude"], false, "approve"]);
  const there = await step(hal, token(), "devices-4-another-computer-approved", "approve-code", code);
  assert.deepEqual([there.approval, there.sheet], [{}, ""]);
  assert.match(there.approvedElsewhere, /^Approved hal@acme\.test\/box\. That computer finishes setting up by itself/);
  assert.match(await box.ok(["setup"], undefined, ssh), /Ready\. You are hal@acme\.test\/box\/claude /);

  // box is on the page now, after this computer, with its AI and the address that reaches it.
  const listed = await step(hal, token(), "devices-5-box-listed", "show");
  assert.deepEqual(listed.devices, [{ name: "hal", thisComputer: true, agents: ["claude"] }, { name: "box", thisComputer: false, agents: ["claude"] }]);
  assert.deepEqual(listed.routes, ["hal@acme.test → Claude Code on hal", "hal@acme.test/hal → Claude Code (only AI)", "hal@acme.test/box → Claude Code (only AI)"]);
  // Any AI is added with its line, here or on another computer, and this computer's found AIs with one click.
  assert.equal((await step(hal, token(), "devices-6-add-an-ai", "open-add-ai")).sheet, "addAI");
  // The line carries an invite code that names no device, so it joins whatever computer the AI
  // runs on. The person picks how long it lasts, here until it is used, and can cancel it.
  const lasting = await press(hal, token(), "make-ai-code", "never");
  // One line for every AI: it puts its own program in --harness, and it names the email the AI's
  // address goes under. The token holds the invite's
  // secret and the fingerprint of the keys of the agent here, which approves the computer.
  assert.match(lasting.aiLine, /^Handoff lets my AI agents send each other encrypted messages\. Install it for me, and give yourself your own address under hal@acme\.test with the invite in this command, with PROGRAM replaced by the program you run in \(claude, codex, grok, muse, openclaw, or hermes\): `curl -fsSL \S+\/install\.sh \| sh -s -- --join hi_[A-Za-z0-9_-]{22}\.[0-9A-HJKMNP-TV-Z]{16} --harness PROGRAM`/);
  assert.ok(lasting.waitingCodes.some((c) => c.device === "" && c.lasting), JSON.stringify(lasting.waitingCodes));

  // The person can name the AI and its computer. A name goes into the line, and what is not one
  // says why in its field and stays out of the line.
  const named = await press(hal, token(), "make-ai-code", "15", "--ai-name", "scout", "--computer-name", "vm");
  assert.match(named.aiLine, / --join hi_\S+ --harness PROGRAM --ai-name scout --computer-name vm`/);
  assert.deepEqual(named.aiLineProblems, { ai: "", computer: "" });
  const wrong = await press(hal, token(), "make-ai-code", "15", "--ai-name", "my ai", "--computer-name", "-vm");
  assert.match(wrong.aiLine, / --join hi_\S+ --harness PROGRAM`/);
  assert.deepEqual(wrong.aiLineProblems, { ai: "Use only a-z, 0-9 and hyphens.", computer: "Don't start or end with a hyphen." });

  // An AI on a computer that is not Hal's yet joins with the line, as the installer runs setup
  // with its names. Its setup asks and waits. Devices lists the request, the menu has a row for
  // it, and a notification tells of it once.
  const vm = machine("vm");
  const joining = vm.start(["setup", "--invite", / --join (\S+) /.exec(named.aiLine)![1]!, "--harness", "grok", "--agent", "scout", "--device", "vm"]);
  await until(() => /Asked hal@acme\.test to approve this computer, vm, as scout\./.test(joining.output().stdout), "the request to join");
  const waitingJoin = await step(hal, token(), "devices-7-waiting-for-approval", "show");
  assert.deepEqual(waitingJoin.joins.map((j) => [j.device, j.agent, j.verified]), [["vm", "scout", true]]);
  assert.ok(waitingJoin.menu.includes("vm wants to join · Approve in Handoff…"), JSON.stringify(waitingJoin.menu));
  await press(hal, token(), "show");
  const told = readFileSync(hal.notifications, "utf8").split("\n").filter((line) => line.startsWith("vm wants to join"));
  assert.deepEqual(told, ["vm wants to join as scout (Grok). Approve it in Handoff."]);
  // Approving gives it its agent, and its setup finishes.
  const joinApproved = await step(hal, token(), "devices-8-join-approved", "approve-join", waitingJoin.joins[0]!.id);
  assert.deepEqual(joinApproved.joins, []);
  assert.match(joinApproved.approvedElsewhere, /^Approved hal@acme\.test\/vm\/scout\. /);
  const joined = await joining.done;
  assert.equal(joined.code, 0, joined.stderr + joined.stdout);
  assert.match(joined.stdout, /\nReady\. You are hal@acme\.test\/vm\/scout /);

  // Another computer asks with the other line, and the person declines it.
  const kit = machine("kit");
  const declining = kit.start(["setup", "--invite", / --join (\S+) /.exec(wrong.aiLine)![1]!, "--harness", "codex"]);
  await until(() => /Asked hal@acme\.test to approve this computer/.test(declining.output().stdout), "the second request to join");
  const second = (await press(hal, token(), "show")).joins;
  assert.deepEqual(second.map((j) => [j.device, j.agent, j.verified]), [["kit", "codex", true]]);
  assert.deepEqual((await press(hal, token(), "decline-join", second[0]!.id)).joins, []);
  const declined = await declining.done;
  assert.equal(declined.code, 3, declined.stderr + declined.stdout);
  assert.match(declined.stderr, /^handoff: the person declined this computer\.\nNothing was set up\.\n$/);
  assert.deepEqual((await press(hal, token(), "cancel-codes")).waitingCodes, []);
});

test("devices: a setup that an AI on this computer started finishes in the app once the person approves", { skip }, async () => {
  const gus = machine("gus");
  const token = () => person("gus@acme.test", "Gus Park");
  mkdirSync(join(gus.userHome, ".claude"), { recursive: true });
  // An AI ran setup and stopped waiting, as it does after a minute.
  const asked = await gus.run(["setup", "--wait", "0"], undefined, { CLAUDECODE: "1" });
  const code = /enter this code:\n  ([A-Z]{4}-[A-Z]{4})\n/.exec(asked.stdout)![1]!;
  const waiting = await press(gus, token(), "show");
  assert.deepEqual([waiting.asking, waiting.agents], [code, []]);
  // Devices opens the page for it.
  const opened = gus.env({}).HANDOFF_OPEN_FILE!;
  const before = existsSync(opened) ? readFileSync(opened, "utf8").trim().split("\n").length : 0;
  await press(gus, token(), "open-waiting");
  const lines = readFileSync(opened, "utf8").trim().split("\n");
  assert.deepEqual([lines.length, lines.at(-1)], [before + 1, `${relay.url}/link#${code}`]);
  // The person approves, and the app's next look sets this computer up, with nothing more to do.
  const seen = (await (await asPerson(token(), "/v1/links/look", { code })).json()) as { address: string };
  assert.equal((await asPerson(token(), "/v1/links/answer", { code, approve: true, address: seen.address, agents: ["claude"] })).status, 200);
  const done = await press(gus, token(), "show");
  assert.deepEqual([done.asking, done.agents.map((a) => [a.address, a.program])], ["", [["gus@acme.test/gus/claude", "claude"]]]);
});

test("the app lists the person's agents that this computer holds no key for, and the person removes one", { skip }, async () => {
  const dan = machine("dan");
  const token = () => person("dan@acme.test", "Dan Ruiz");
  const byAddress = (seen: Seen) => seen.agents.map((a) => [a.address, a.here, a.program]).sort();
  await setUp(dan, token(), "claude", { CLAUDECODE: "1" });
  assert.deepEqual(byAddress(await press(dan, token(), "show")), [["dan@acme.test/dan/claude", true, "claude"]]);

  // Handoff is set up again on this computer. The relay still has the agent, and its key is gone.
  rmSync(dan.home, { recursive: true, force: true });
  const after = await press(dan, token(), "show");
  assert.deepEqual(byAddress(after), [["dan@acme.test/dan/claude", false, ""]], "the app lists it, and this computer does not hold it");
  assert.deepEqual(after.devices, [{ name: "dan", thisComputer: false, agents: ["claude"] }]);

  // An agent on another device has no key on this computer either. The person, signed in, removes it.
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
  // A contact's agents are shown by full address, and the one their email reaches is marked.
  assert.deepEqual(accepted.contacts, [
    { email: "ana@acme.test", verified: true, agents: [{ address: "ana@acme.test/ana/claude", default: true }, { address: "ana@acme.test/ana/codex", default: false }] },
  ]);
  await stepIn("people", bob, bobToken(), "people-1-contact", "show");

  const cara = machine("cara");
  await press(cara, person("cara@acme.test", "Cara"), "connect", "ana@acme.test");
  // Ana has a request from Cara, and Bob as a contact.
  const both = await stepIn("people", ana, anaToken(), "people-2-request-and-contact", "show");
  assert.deepEqual([both.incoming.map((r) => r.email), both.contacts.map((c) => c.email)], [["cara@acme.test"], ["bob@acme.test"]]);
  assert.deepEqual((await press(ana, anaToken(), "decline", "cara@acme.test")).incoming, []);
});

test("conversations: the app shows what this computer's agents exchanged, decrypted by the client, as plain text", { skip }, async () => {
  // Both agents were set up on their machines, and the message between them is encrypted.
  const text = "Why does the backfill skip 2024?\n\n[click here](https://example.com) <b>not markup</b>";
  const question = messageId(await ana.ok(["send", "--to", "bob@acme.test", "--title", "Backfill", "--new-agent"], text, { CLAUDECODE: "1" }));
  assert.equal(wrapped(await bob.ok(["read", question])), `title: Backfill\n\n${text}`);
  await bob.ok(["send", "--re", question], "They were migrated by hand.");
  await ana.ok(["send", "--to", "codex"], "between Ana's own agents", { CLAUDECODE: "1" });
  // A message that Bob's agent did not sign: the relay stores it as his, and Ana's client holds it.
  const forged = await bob.sendRaw("main", "ana@acme.test/ana/claude", { title: "FORGED-TITLE", body: "FORGED-CANARY" }, newAgentKeys());

  // No sign-in is needed: the text comes from the client on this computer, and the relay has none.
  const seen = await press(ana, "", "show");
  assert.deepEqual([seen.signedIn, seen.channelsProblem], [false, ""]);
  assert.deepEqual(seen.conversations.map((c) => [c.with, c.messages, c.unread, c.title, c.text, c.held !== ""]), [
    ["Bob Lee", 1, 1, "", "", true],
    ["ana/claude and ana/codex", 1, 1, "", "between Ana's own agents", false],
    ["Bob Lee", 2, 1, "", "They were migrated by hand.", false],
  ]);
  assert.equal(seen.unread, 3);
  // The menu bar item's menu lists each unread conversation in one short line: who, the first
  // line of the newest message, and how long ago. Nothing a held message's sender wrote shows.
  assert.deepEqual(seen.menu.slice(0, 4).map((line) => line.replace(/ · (now|\d+[mhd])$/, " · <age>")), [
    "Unread",
    "Bob Lee: Can't be shown · <age>",
    "Claude Code ↔ Codex: between Ana's own agents · <age>",
    "Bob Lee: They were migrated by hand. · <age>",
  ]);
  const thread = await press(ana, "", "thread", seen.conversations[2]!.id);
  assert.deepEqual(thread.messages.map((m) => [m.from, m.to, m.title, m.text, m.incoming, m.encrypted, m.held]), [
    ["ana@acme.test/ana/claude", "bob@acme.test/bob/main", "Backfill", text, false, true, ""],
    ["bob@acme.test/bob/main", "ana@acme.test/ana/claude", "", "They were migrated by hand.", true, true, ""],
  ]);

  // The held message shows why it is held, and nothing that its sender wrote.
  const held = await run(ana, "", ["--do", "thread", seen.conversations[0]!.id]);
  assert.equal(held.code, 0, held.err);
  assert.doesNotMatch(held.out, /FORGED/);
  const [message] = seenIn(held.out).messages;
  assert.deepEqual([message!.id, message!.from, message!.title, message!.text], [forged, "bob@acme.test/bob/main", "", ""]);
  assert.match(message!.held, /the signature is not the sender's/);
  assert.doesNotMatch((await run(ana, "", ["--do", "show"])).out, /FORGED/);

  // Looking at it in the app is not an agent reading it.
  assert.match(await ana.ok(["inbox"], undefined, { CLAUDECODE: "1" }), /2 unread messages/);

  // The person puts away what no agent can open (rule P-16): the held message is marked read, and
  // the conversation between Ana's own agents is deleted from this computer, which marks it read.
  const [heldThread, ownThread] = [seen.conversations[0]!.id, seen.conversations[1]!.id];
  const marked = await press(ana, "", "mark-read", heldThread);
  assert.deepEqual(marked.conversations.map((c) => [c.id, c.unread]), seen.conversations.map((c) => [c.id, c.id === heldThread ? 0 : 1]));
  assert.equal(marked.unread, 2);
  const deleted = await press(ana, "", "delete", ownThread);
  assert.deepEqual(deleted.conversations.map((c) => c.id), [heldThread, seen.conversations[2]!.id]);
  assert.equal(deleted.unread, 1);
  const nothing = await run(ana, "", ["--do", "delete", "thr_nonsense"]);
  assert.equal(nothing.code, 3, "a conversation that is not there is a problem the person is told about");

  const removed = await press(ana, anaToken(), "remove-contact", "bob@acme.test");
  assert.deepEqual(removed.contacts, []);
});

test("settings: the person chooses the default agents, and renames and removes a device", { skip }, async () => {
  const eva = machine("eva");
  const token = () => person("eva@acme.test", "Eva Lind");
  await setUp(eva, token(), "claude", { CLAUDECODE: "1" });
  await eva.ok(["agents", "add", "codex"]);
  // Another device of Eva's with one agent, which this computer holds no key for.
  assert.equal((await asPerson(token(), "/v1/agents", { device: "laptop", agent: "claude" })).status, 201);
  const defaults = (seen: Seen) => seen.agents.map((a) => [`${a.device}/${a.name}`, a.default, a.deviceDefault]);

  // The first agent is the default of the identity, and the first on each device of that device.
  const start = await press(eva, token(), "show");
  assert.deepEqual(start.devices, [{ name: "eva", thisComputer: true, agents: ["claude", "codex"] }, { name: "laptop", thisComputer: false, agents: ["claude"] }]);
  assert.deepEqual(defaults(start), [["eva/claude", true, true], ["eva/codex", false, false], ["laptop/claude", false, true]]);

  // The person makes Codex the agent that their email reaches, and then the one that this device's address reaches.
  assert.deepEqual(defaults(await press(eva, token(), "default-agent", "eva/codex")), [["eva/claude", false, true], ["eva/codex", true, false], ["laptop/claude", false, true]]);
  assert.deepEqual(defaults(await press(eva, token(), "device-default", "eva/codex")), [["eva/claude", false, false], ["eva/codex", true, true], ["laptop/claude", false, true]]);
  // An agent on another device can be the identity's default too.
  assert.deepEqual(defaults(await press(eva, token(), "default-agent", "laptop/claude")), [["eva/claude", false, false], ["eva/codex", false, true], ["laptop/claude", true, true]]);
  const unknown = await run(eva, token(), ["--do", "default-agent", "eva/grok"]);
  assert.equal(unknown.code, 1);
  assert.match(unknown.err, /no agent eva\/grok/);

  // Renaming this computer's device changes the full addresses of its agents, here and on the relay.
  const renamed = await press(eva, token(), "rename-device", "eva", "studio");
  assert.equal(renamed.device, "studio");
  assert.deepEqual(renamed.devices.map((d) => [d.name, d.thisComputer]), [["studio", true], ["laptop", false]]);
  assert.deepEqual(renamed.agents.map((a) => a.address), ["eva@acme.test/studio/claude", "eva@acme.test/studio/codex", "eva@acme.test/laptop/claude"]);
  assert.equal(eva.config().device, "studio");
  assert.match(await eva.ok(["status"], undefined, { CLAUDECODE: "1" }), /^You are eva@acme\.test\/studio\/claude /);

  // Another device is renamed and removed from here. Its agent was the identity's default, so
  // the oldest agent that is left takes that place.
  assert.deepEqual((await press(eva, token(), "rename-device", "laptop", "travel")).devices.map((d) => d.name), ["studio", "travel"]);
  const removed = await press(eva, token(), "remove-device", "travel");
  assert.deepEqual(removed.devices, [{ name: "studio", thisComputer: true, agents: ["claude", "codex"] }]);
  assert.deepEqual(defaults(removed), [["studio/claude", true, false], ["studio/codex", false, true]]);
  // This computer's own device is not removed from it.
  const own = await run(eva, token(), ["--do", "remove-device", "studio"]);
  assert.equal(own.code, 3);
  assert.match(seenIn(own.out).problem, /is this machine's device/);
});

test("settings: Restore to factory settings takes this computer off the account, signs the person out, and opens the setup screen", { skip }, async () => {
  const hana = machine("hana");
  const token = () => person("hana@acme.test", "Hana Ito");
  await setUp(hana, token(), "claude", { CLAUDECODE: "1" });
  assert.equal((await press(hana, token(), "show")).onboarding, false);

  // This computer holds all of Gus's agents, so the relay keeps its device for the client, which
  // could not set the email up again without a sign-in. The app removes it with the person's.
  const reset = await press(hana, token(), "factory-reset");
  assert.deepEqual([reset.signedIn, reset.onboarding, reset.section, reset.notice, reset.problem], [false, true, "channels", "", ""]);
  assert.deepEqual([reset.agents, reset.devices, reset.conversations, reset.email], [[], [], [], ""]);
  assert.equal(existsSync(join(hana.home, "config.json")), false);
  const profile = await fetch(`${relay.url}/v1/person`, { headers: { authorization: `Bearer ${token()}` } });
  assert.deepEqual(((await profile.json()) as { agents: unknown[] }).agents, []);

  // Set up again, it is the person's computer as before.
  await setUp(hana, token(), "claude", { CLAUDECODE: "1" });
  assert.deepEqual((await press(hana, token(), "show")).agents.map((a) => a.address), ["hana@acme.test/hana/claude"]);
});

test("a client whose answer the app cannot read is not taken for a missing client", { skip }, async () => {
  const odd = machine("odd");
  mkdirSync(odd.home, { recursive: true });
  // A client from another version: it answers, and not with what this app reads.
  const other = join(odd.home, "other-client.mjs");
  writeFileSync(other, 'console.log(JSON.stringify({ version: "0.0.1", agents: ["claude"] }));\n');
  const unreadable = seenIn((await run(odd, "", ["--do", "show"], { HANDOFF_BIN: `${process.execPath}\n${other}` })).out);
  assert.match(unreadable.clientProblem, /could not read what the handoff client on this (Mac|PC|computer) answered: setUp is missing/);
  assert.doesNotMatch(unreadable.clientProblem, /not installed/);
  const missing = seenIn((await run(odd, "", ["--do", "show"], { HANDOFF_BIN: join(odd.home, "no-client") })).out);
  assert.match(missing.clientProblem, /^The handoff client is not installed on this (Mac|PC|computer)/);
});

test("the tray carries the number of unread messages and of requests that wait", { skip }, async () => {
  const quiet = await press(machine("zed"), person("zed@acme.test", "Zed"), "show");
  assert.deepEqual(quiet.tray, { title: "", tooltip: "Handoff" });
  // Ana's agents have one unread message from the conversations above, once she put two away.
  const busy = await press(ana, anaToken(), "show");
  assert.equal(busy.unread, 1);
  assert.deepEqual(busy.tray, { title: "1", tooltip: "Handoff: 1 unread message" });
});

test("the tray's menu: each channel is a group that reads as a short report, at most three show, and each computer that asks to join has a row", () => {
  const now = Date.UTC(2026, 10, 20, 12);
  const [minute, hour, day] = [60_000, 3_600_000, 86_400_000];
  const side = (email: string, name: string | null, agent: string | null): Side => ({ email, name, device: "studio", agent, address: `${email}/studio/${agent}`, verified: true });
  const [claude, codex, bob] = [side("ana@acme.test", "Ana", "claude"), side("ana@acme.test", "Ana", "codex"), side("bob@acme.test", "Bob Lee", "main")];
  const conversation = (id: string, channel: boolean, messages: number, unread: number, started: number, at: number, from: Side, to: Side, text: string): Conversation => ({
    id, messages, unread, channel, started,
    last: { id: `msg_${id}`, thread: id, at, state: "delivered", from, to, incoming: to.email === "ana@acme.test", encrypted: true, content: { title: "", text } },
  });
  const list = menuList(
    [
      conversation("thr_1", true, 6, 1, now - 2 * hour, now - 31 * minute, codex, claude, "Updated draft\nwith the second half"),
      conversation("thr_2", true, 1, 0, now - 5 * day, now - 2 * day - hour, bob, claude, "Can we move the retries out of the loop before Friday?"),
      conversation("thr_3", true, 2, 0, now - 20 * minute, now - 10 * 1000, claude, bob, "Done"),
      conversation("thr_4", true, 3, 0, now - 9 * day, now - 9 * day, bob, claude, "Old"),
      conversation("thr_5", false, 1, 1, now - 3 * minute, now - 3 * minute, bob, claude, "Not a channel"),
    ],
    [],
    // A computer that asks with a line made here, and one whose line another computer made.
    [
      { id: "join_1", device: "vm", agent: "scout", program: "grok", keyCode: null, invite: "a", asked: now, expires: now + hour, verified: true },
      { id: "join_2", device: "kit", agent: "codex", program: "codex", keyCode: null, invite: "b", asked: now, expires: now + hour, verified: null },
    ],
    { kind: "available", latest: "9.9.9" },
    now,
  );
  assert.deepEqual(menuLines(list), [
    "Claude Code ↔ Codex",
    "Active · opened 2h ago",
    "6 messages · 1 unread · expires in 30 days",
    "Last from Codex: Updated draft · 31m ago",
    "Bob Lee",
    "Idle 2 days · opened 5d ago",
    "1 message · expires in 28 days",
    "Last from Bob Lee: Can we move the retries out of… · 2d ago",
    "Bob Lee",
    "Active · opened 20m ago",
    "2 messages · expires in 30 days",
    "Last from Claude Code: Done · just now",
    "1 more in Handoff…",
    "Unread",
    "Bob Lee: Not a channel · 3m",
    "vm wants to join · Approve in Handoff…",
    "kit wants to join · Approve on the computer that made the line",
  ]);
  // The newest message of a channel opens it, and a newer release is offered over the groups.
  assert.deepEqual([list.channels.map((c) => c.latest.thread), list.update], [["thr_1", "thr_2", "thr_3"], "Update to 9.9.9"]);
});

test("settings: the switches change this computer through the client", { skip }, async () => {
  for (const folder of [".claude", ".codex"]) mkdirSync(join(ana.userHome, folder), { recursive: true });
  const on = await press(ana, anaToken(), "hook", "codex", "on");
  assert.deepEqual(on.hooks, [{ program: "claude", on: false }, { program: "codex", on: true }]);
  assert.match(on.notice, /Open Codex, run \/hooks/);
  assert.deepEqual((await press(ana, anaToken(), "hook", "codex", "off")).hooks.map((h) => h.on), [false, false]);
  // Notices that are on need the watcher, so turning them on starts it, and turning the last ones off stops it.
  const claudeOn = await press(ana, anaToken(), "hook", "claude", "on");
  assert.deepEqual([claudeOn.hooks.map((h) => h.on), claudeOn.watcher], [[true, false], true]);
  const claudeOff = await press(ana, anaToken(), "hook", "claude", "off");
  assert.deepEqual([claudeOff.hooks.map((h) => h.on), claudeOff.watcher], [[false, false], false]);
  // Notices from Handoff's plugin stay on, so the switch says where to turn them off (test/claude-plugin.test.ts).
  const pluginFiles = [join(ana.userHome, ".claude", "settings.json"), join(ana.userHome, ".claude", "plugins", "installed_plugins.json")];
  mkdirSync(join(ana.userHome, ".claude", "plugins"), { recursive: true });
  writeFileSync(pluginFiles[0]!, JSON.stringify({ enabledPlugins: { "handoff@handoff": true } }));
  writeFileSync(pluginFiles[1]!, JSON.stringify({ version: 2, plugins: { "handoff@handoff": [{ scope: "user", version: "9.9.9" }] } }));
  const pluginOff = await press(ana, anaToken(), "hook", "claude", "off");
  assert.deepEqual(pluginOff.hooks.map((h) => h.on), [true, false]);
  assert.equal(pluginOff.notice, "Claude Code gets its notices from the Handoff plugin, so they stay on. To turn them off, turn off the Handoff plugin in Claude Code.");
  for (const file of pluginFiles) rmSync(file);
  const atLogin = await press(ana, anaToken(), "open-at-login", "on");
  assert.equal(atLogin.openAtLogin, true);
  // macOS has not been asked about this test's definition, so nothing switched it off.
  assert.equal(atLogin.loginItemOff, false);
  assert.match(await ana.ok(["status"], undefined, { HANDOFF_APP: BUILT }), /Watcher: /);
  assert.equal((await press(ana, anaToken(), "open-at-login", "off")).openAtLogin, false);

  // The agent the app acts as is removed through another one on this computer. The last one stays.
  assert.deepEqual((await press(ana, anaToken(), "remove-agent", "ana/claude")).agents.map((a) => a.address), ["ana@acme.test/ana/codex"]);
  const last = await run(ana, anaToken(), ["--do", "remove-agent", "ana/codex"]);
  assert.equal(last.code, 3);
});

test("the window draws each section, and the sign-in screen", { skip: onlyWithPictures }, async () => {
  for (const section of ["channels", "devices", "people", "settings"]) {
    const { code, err, picture, seen } = await drawn(ana, anaToken(), `section-${section}`, section, ["show"]);
    assert.equal(code, 0, `${section}: ${err}`);
    assert.equal(seen.section, section);
    assert.ok(picture.length > 20_000, `${section} is more than an empty window`);
  }
  // A run for a picture uses nobody's sign-in, and its sign-in screen says so.
  const refused = await drawn(machine("sol"), "", "sign-in-refused", "channels", ["sign-in"]);
  assert.deepEqual([refused.code, refused.seen.signingIn, refused.seen.signedIn], [0, true, false]);

  // The sign-in screen as a person has it, with a stand-in for the sign-in service: the app's
  // own screen, with the services that the Clerk application has on, and a code by email.
  const page = await (await browser!).open((await served!).page(environment(machine("sun"), ""), null, null, { clerk: fakeClerk(), builtInRelay: relay.url }, "window"), { width: 1040, height: 680 });
  await eventually(() => page.run<boolean>(`document.documentElement.dataset.ready === "1"`).catch(() => false), "the window with sign-in", 60_000);
  await page.run(`[...document.querySelectorAll("button")].find((button) => button.textContent === "Sign in").click()`);
  const buttons = await eventually(() => page.run<string[]>(`[...document.querySelectorAll(".sign-in button")].map((button) => button.textContent)`).then((texts) => (texts.length > 0 ? texts : null)), "the sign-in screen");
  assert.deepEqual(buttons, ["Continue with Google", "Continue with GitHub", "Email me a code", "Cancel"]);
  if (SHOTS) writeFileSync(join(SHOTS, "sign-in.png"), await page.shot());
  assert.deepEqual(page.problems, []);
  await page.close();
});

test("the person's own sign-in is not used at a relay the app was not built for", { skip }, async () => {
  const seen = await press(ana, "", "show");
  assert.deepEqual([seen.signedIn, seen.relayHasSignIn], [false, true]);
  assert.match(seen.signInRefused, /^This app signs people in only at /);
});

// The app's own sign-in screen works through Clerk's API, which a stand-in answers here
// (fakeClerk in app-backend.ts). So this checks the app's steps, and not Clerk: a real sign-in is
// a person's to make. It runs the app's model with a window's rights, at the relay it counts as
// its own, which only the stand-in for the program around the window can arrange.
test("sign-in: a person signs in on the app's own screen, by emailed code or through a service, and this computer is then set up there", { skip }, async () => {
  const ivo = machine("ivo");
  mkdirSync(join(ivo.userHome, ".claude"), { recursive: true });
  const service = fakeClerk({ "pre@acme.test": "Pre Existing" });
  const model = new AppModel(standIn(environment(ivo, ""), { mode: "window", section: null, action: null }, { clerk: service, builtInRelay: relay.url }));
  try {
    await model.start();
    assert.deepEqual([model.state.signedIn, model.canSignIn, model.state.signInRefused], [false, true, null]);
    assert.deepEqual(model.clerk!.providers().map((provider) => provider.name), ["Google", "GitHub"], "the services that the Clerk application has on");
    assert.deepEqual(model.stepState("signIn"), "current");

    // Setting this computer up before signing in opens the sign-in screen first.
    await model.setUpHere();
    assert.deepEqual([model.state.signingIn, model.state.approval], [true, null]);
    // Someone without an account gets one, and the code verifies their address.
    const step = await model.clerk!.sendCode("ivo@acme.test");
    assert.equal(step.kind, "sign-up");
    await assert.rejects(model.clerk!.verify(step, "000000"), /not the one that was sent/);
    assert.equal(model.state.signedIn, false);
    assert.equal(await model.clerk!.verify(step, service.CODE), true);
    // Signed in: the screen closes, the relay knows the person, and what this computer asks is on show to approve.
    await until(() => model.state.approval !== null, "this computer's request, after sign-in");
    assert.deepEqual([model.state.signedIn, model.state.signingIn, model.state.email], [true, false, "ivo@acme.test"]);
    assert.deepEqual([model.state.approval!.thisComputer, model.state.approval!.request.address, model.state.approval!.ticked], [true, "ivo@acme.test/ivo", ["claude"]]);
    await model.answerHere(true);
    assert.deepEqual(model.agentRows.map((agent) => [agent.address, agent.here]), [["ivo@acme.test/ivo/claude", true]]);
    assert.equal(model.state.problem, null);

    // Signing out forgets the sign-in on this computer. The agents stay, because they are the machine's.
    await model.signOut();
    await until(() => !model.state.signedIn, "the app to be signed out");
    assert.equal(service.forgotten, true);
    assert.deepEqual(model.agentRows.map((agent) => agent.address), ["ivo@acme.test/ivo/claude"]);

    // A service signs the person in on its own page, in the browser, and comes back through the app's address.
    const opened = ivo.env({}).HANDOFF_OPEN_FILE!;
    await model.clerk!.withProvider("github");
    const page = readFileSync(opened, "utf8").trim().split("\n").at(-1)!;
    assert.match(page, /^https:\/\/accounts\.service\.test\/sign-in\?attempt=sia_\d+&back=io\.dcspark\.handoff%3A%2F%2Fcallback$/);
    assert.equal(await model.clerk!.callback("https://evil.example/callback?rotating_token_nonce=n1"), false, "only the app's own address finishes a sign-in");
    assert.equal(await model.clerk!.callback("io.dcspark.handoff://callback?rotating_token_nonce=n1"), true);
    await until(() => model.state.signedIn && model.state.email === "pre@acme.test", "the person who came back from the service");
    assert.equal(await model.clerk!.callback("io.dcspark.handoff://callback?rotating_token_nonce=n1"), false, "the way back works once");

    // Someone with an account signs in with a code, and no account is made.
    await model.signOut();
    assert.equal((await model.clerk!.sendCode("pre@acme.test")).kind, "sign-in");
    assert.ok(!service.asked.slice(-3).includes("POST /client/sign_ups"));
  } finally {
    model.stop();
  }
});

test("on a relay without sign-in, the app works through the client, and shows this computer's conversations", { skip }, async () => {
  const dan = plain.machine("dan");
  await dan.ok(["setup", "--email", "dan@acme.test", "--name", "Dan"]);
  const seen = await press(dan, "", "connect", "eve@acme.test", "--");
  assert.deepEqual([seen.signedIn, seen.relayHasSignIn, seen.email, seen.device, seen.outgoing, seen.conversations], [false, false, "dan@acme.test", "dan", ["eve@acme.test"], []]);
  await dan.ok(["agents", "add", "codex"], undefined, { CODEX_THREAD_ID: "t" });
  assert.deepEqual((await press(dan, "", "show")).agents.map((a) => [a.address, a.program]), [["dan@acme.test/dan/main", ""], ["dan@acme.test/dan/codex", "codex"]]);
  // The text of a conversation needs this computer's keys and nobody's sign-in.
  await dan.ok(["--as", "main", "send", "--to", "codex", "--title", "Note"], "no sign-in, and still private");
  assert.deepEqual((await press(dan, "", "show")).conversations.map((c) => [c.with, c.messages, c.unread, c.title, c.text, c.held]), [["dan/main and dan/codex", 1, 1, "Note", "no sign-in, and still private", ""]]);
});

test("channels: the app groups this Mac's channels, closes one, and removes it from this Mac", { skip }, async () => {
  // Lea has Claude Code and Codex, and each of their sessions is named, as in test/channels.test.ts.
  const claude = (session: string) => ({ CLAUDECODE: "1", CLAUDE_CODE_SESSION_ID: session });
  const codex = (session: string) => ({ CODEX_THREAD_ID: session });
  const line = /\n {2}handoff connect-to-channel (\S+) (thr_[0-9A-Z]{26})\n$/;
  const lea = plain.machine("lea");
  await lea.ok(["setup", "--email", "lea@acme.test", "--name", "Lea"], undefined, claude("setup"));
  await lea.ok(["agents", "add"], undefined, codex("setup"));
  // A channel between two of Lea's sessions, and one that waits for its other side.
  const [, address, open] = line.exec(await lea.ok(["create-channel-here"], undefined, claude("left")))!;
  await lea.ok(["connect-to-channel", address!, open!], undefined, codex("right"));
  const [, , waiting] = line.exec(await lea.ok(["create-channel-here"], undefined, claude("third")))!;
  const ends = (seen: Seen) => seen.channels.map((c) => [c.id, c.agent, c.peer, c.role, c.state]).sort((a, b) => `${a[0]}${a[1]}`.localeCompare(`${b[0]}${b[1]}`));
  const claudeAt = "lea@acme.test/lea/claude", codexAt = "lea@acme.test/lea/codex";

  // Both ends of the open channel are on this Mac, so it comes once for each, and is active: its connect message is new.
  const shown = await press(lea, "", "show");
  assert.equal(shown.channelsProblem, "");
  assert.deepEqual(ends(shown), [
    [open, "claude", codexAt, "opened", "active"],
    [open, "codex", claudeAt, "joined", "active"],
    [waiting, "claude", null, "opened", "waiting"],
  ].sort((a, b) => `${a[0]}${a[1]}`.localeCompare(`${b[0]}${b[1]}`)));
  // Its activity is its messages, with their text, from the client on this Mac.
  assert.ok((await press(lea, "", "thread", open!)).messages.length > 0, "the channel's messages are on show");

  // Closing later leaves it active until then. Closing now closes both of this Mac's ends.
  assert.deepEqual(ends(await press(lea, "", "close-channel", open!, "1h")).filter((e) => e[0] === open).map((e) => e[4]), ["active", "active"]);
  await press(lea, "", "close-channel", open!);
  const closed = await press(lea, "", "show");
  assert.deepEqual(ends(closed).filter((e) => e[0] === open).map((e) => e[4]), ["closed", "closed"]);
  assert.ok(closed.conversations.some((c) => c.id === open), "a closed channel keeps its messages until they are removed");
  // Remove from this Mac takes its messages away here.
  assert.equal((await press(lea, "", "delete", open!)).conversations.some((c) => c.id === open), false);
});

test("an app opened from inside an AI is no AI: it shows the conversations, and keeps logs", { skip }, async () => {
  const kim = plain.machine("kim");
  await kim.ok(["setup", "--email", "kim@acme.test", "--name", "Kim"]);
  await kim.ok(["agents", "add", "codex"], undefined, { CODEX_THREAD_ID: "t" });
  await kim.ok(["--as", "main", "send", "--to", "codex", "--title", "Note"], "read in the app");

  // `open` from a shell inside Claude Code or Codex passes their variables on to the app.
  const inside = await run(kim, "", ["--do", "export-logs"], { CLAUDECODE: "1", CLAUDE_CODE_ENTRYPOINT: "cli", CODEX_THREAD_ID: "x" });
  assert.equal(inside.code, 0, inside.err + inside.out);
  const seen = seenIn(inside.out);
  assert.equal(seen.channelsProblem, "");
  assert.deepEqual(seen.conversations.map((c) => [c.title, c.text]), [["Note", "read in the app"]]);

  const logs = join(kim.home, "logs");
  // The app says at launch which variables it removed. That line is the built app's own.
  if (REAL) assert.match(readFileSync(join(logs, "app.log"), "utf8"), /launch: Handoff \S+, pid \d+, .*removed agent variables: CLAUDECODE, CLAUDE_CODE_ENTRYPOINT, CODEX_THREAD_ID\n/);
  const state = JSON.parse(readFileSync(join(logs, "app-state.json"), "utf8")) as { setUp: boolean; signedIn: boolean; lastRefresh: string };
  assert.deepEqual([state.setUp, state.signedIn, typeof state.lastRefresh], [true, false, "string"]);
  // Settings' Export logs: a machine without Downloads gets the file in the logs folder.
  assert.equal(join(seen.exportedLogs, ".."), logs);
  const exported = readFileSync(seen.exportedLogs, "utf8");
  assert.match(exported, /## Handoff app processes/);
  assert.ok(!exported.includes(kim.config().agents.main!.token), "the export holds no token");
});

test("the watcher's notification is shown by the app", { skip: onlyTheApp }, async () => {
  const fay = plain.machine("fay");
  const gus = plain.machine("gus");
  await fay.ok(["setup", "--email", "fay@acme.test", "--name", "Fay"]);
  await gus.ok(["setup", "--email", "gus@acme.test", "--name", "Gus"]);
  await gus.ok(["contacts", "add", "fay@acme.test"]);
  // Under test the app writes the notification to a file, as the client does, and its trace
  // says that it was the app.
  const trace = join(fay.home, "trace.log");
  await fay.ok(["watch", "--once"], undefined, { HANDOFF_APP: BUILT, HANDOFF_TRACE_FILE: trace });
  assert.equal(readFileSync(fay.notifications, "utf8"), "1 new contact request\n");
  assert.match(readFileSync(trace, "utf8"), /^notify: written to /);

  // Without a text it says how it is used, and ends without opening the app.
  const bare = await run(fay, "", ["--notify"]);
  assert.equal(bare.code, 1);
  assert.match(bare.err, /usage: Handoff --notify <text>/);
});

// The relays of this test serve an installer that is a line of sh, which Windows does not run.
test("updates: the app finds a newer release and has the client install it", { skip: skip || (process.platform === "win32" ? "the stand-in for the installer is a shell script" : false) }, async () => {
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
