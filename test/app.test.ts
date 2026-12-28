import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import { AppModel, canApprove, channelList, channelMine, closeVerb, cloudPrompt, doctorParagraphs, findChannel, here, isOlder, menuLines, menuList, sideAI } from "../app/src/model.ts";
import type { ChannelEnd, ClientStatus, Conversation, JoinRequest, Side } from "../app/src/types.ts";
import type { Tray } from "../app/src/backend.ts";
import { doInNode, fakeClerk, standIn, windowBuilt, windowServer, type Instead, type WindowServer } from "./app-backend.ts";
import { eventually, findChrome, launch, type Browser, type Page } from "./browser.ts";
import { clerk, signedIn } from "./fake-clerk.ts";
import { startIngest } from "./ingest.ts";
import { FLAVOR } from "../client/src/flavor.ts";
import { fingerprint, parseToken } from "../client/src/join.ts";
import { keyCode, newAgentKeys, publicKeysOf } from "../client/src/seal.ts";
import { memoryStore } from "../relay/src/downloads.ts";
import { runOnce } from "../app/src/perform.ts";
import { BIN, BIN_ARGS, installClient, joinWith, messageId, openClaudeDesktop, PATH_WITHOUT_MODELHUM, PROTOCOL_HEADER, relayAndMachines, threadId, until, waitingJoin, wrapped } from "./harness.ts";

/** Where build-app.sh leaves the app: a bundle on macOS, and the program itself elsewhere. */
const BUILT = process.env.MODELHUM_APP ?? join(import.meta.dirname, "../dist", process.platform === "darwin" ? `${FLAVOR.app}.app` : process.platform === "win32" ? `${FLAVOR.appFile}.exe` : FLAVOR.appFile);
const programOf = (app: string) => (app.endsWith(".app") ? join(app, "Contents", "MacOS", FLAVOR.appFile) : app);
/** Whether these tests start the built app. */
const REAL = process.env.MODELHUM_APP_TESTS === "1";
if (REAL) assert.ok(existsSync(programOf(BUILT)), `MODELHUM_APP_TESTS=1 needs the built app at ${BUILT}: sh build-app.sh`);
const skip = process.env.MODELHUM_TEST_RELAY ? "needs the tests' own relay, with sign-in" : false;
/** For what only the built app does: its tray, its notifications, and its own log. */
const onlyTheApp = skip || (REAL ? false : "needs the built app, which only CI starts: MODELHUM_APP_TESTS=1");
const chrome = findChrome();
/** For what is checked in a picture of the window. */
const onlyWithPictures = skip || (chrome === null ? "no Chrome on this machine" : !windowBuilt() ? "the window is not built: (cd app && npm ci && npm run build)" : false);

let browser: Promise<Browser> | null = null;
let served: Promise<WindowServer> | null = null;
after(async () => {
  try {
    await (await browser)?.close();
  } finally {
    await (await served)?.close();
  }
});

const { relay, machine } = relayAndMachines({ clerk, installScript: "#!/bin/sh\n", windowsInstallScript: "# test" });
const plain = relayAndMachines();
const updates = relayAndMachines(
  { installScript: '#!/bin/sh\nprintf \'%s\' "$MODELHUM_VERSION" > "$MODELHUM_HOME/installed-release"\n' },
  memoryStore({ latest: "v9.9.9\n" }),
);

/** The app that the client finds on a test's machine: the built one, or a stand-in. */
const appFor = (root: string) => (REAL ? BUILT : standInApp(root));

/** An empty stand-in for the app, of no version, which is enough for the client to say that the app is there. */
function standInApp(root: string): string {
  const app = join(root, process.platform === "darwin" ? `${FLAVOR.app}.app` : process.platform === "win32" ? `${FLAVOR.appFile}.exe` : `${FLAVOR.appFile}.AppImage`);
  if (!existsSync(programOf(app))) {
    mkdirSync(join(programOf(app), ".."), { recursive: true });
    writeFileSync(programOf(app), "");
  }
  return app;
}

interface Shown {
  title: string;
  text: string;
  held: string;
}

interface Seen {
  relay: string;
  signedIn: boolean;
  /** The account this computer is set up for, when the person signed in to another one, or "". */
  setUpForAnother: string;
  relayHasSignIn: boolean;
  email: string;
  device: string;
  unread: number;
  conversations: (Shown & { id: string; messages: number; unread: number; with: string })[];
  /** This computer's ends of channels, as the client lists them, each with the group that Channels lists its channel in. */
  channels: { id: string; agent: string; peer: string | null; role: "opened" | "joined"; state: "active" | "waiting" | "idle" | "closed" }[];
  messages: (Shown & { id: string; from: string; to: string; incoming: boolean; encrypted: boolean; client: string })[];
  channelsProblem: string;
  contacts: { email: string; verified: boolean; agents: { address: string; default: boolean }[] }[];
  incoming: { email: string; verified: boolean }[];
  outgoing: string[];
  devices: { name: string; thisComputer: boolean; approval: "approved" | "notApproved" | null; agents: string[]; modelhum: string }[];
  agents: { name: string; device: string; address: string; here: boolean; program: string; default: boolean | null; deviceDefault: boolean | null }[];
  hooks: { program: string; on: boolean }[];
  programs: string[];
  /** Whether the chats of Claude Desktop use this computer's client: missing, added, or "" where the client cannot add it. */
  claudeExtension: string;
  /** The file of the extension while the app shows how to install it in Claude Desktop, or "". */
  finishingInClaude: string;
  unconnected: string[];
  asking: string;
  approval: { code?: string; address?: string; agents?: string[]; thisComputer?: boolean };
  approvedElsewhere: string;
  newKeys: { device: string; agents: { address: string; keyCode: string }[] }[];
  contactNewKeys: { email: string; keyCode: string; newKeys: { address: string; keyCode: string }[] } | null;
  contactKeys: { target: string; keyCode: string; devices: { device: string; keyCode: string; agents: { address: string; keyCode: string; state: string }[] }[] } | null;
  contactTrust: { email: string; level: string; changed: { address: string; keyCode: string }[]; waiting: { address: string; keyCode: string }[] }[];
  watcher: boolean;
  openAtLogin: boolean;
  /** Modelhum is set to open at login, and macOS has it switched off in Login Items. */
  loginItemOff: boolean;
  analytics: { on: boolean; sends: boolean } | null;
  autoUpdate: boolean | null;
  /** The feedback form: "" while it is closed, else writing, sending, sent, or "failed: " and why. */
  feedback: string;
  update: string;
  /** The tray's menu: what waits, line by line, from the channels to the contact requests. */
  menu: string[];
  exportedLogs: string;
  /** What the doctor found: its state, the problems, the notes, each checked part as "<part>: <found>", and why it could not check. */
  doctor: { state: "unknown" | "checking" | "done" | "failed"; problems: string[]; notes: string[]; checked: string[]; failed: string };
  prompts: string[];
  problem: string;
  clientProblem: string;
  notice: string;
  signInRefused: string;
  onboarding: boolean;
  steps: Partial<Record<"signIn" | "thisComputer" | "otherComputers" | "people", "done" | "current" | "later">>;
  section: string;
  routes: string[];
  sheet: "" | "addDevice" | "approve" | "addAI";
  /** Whether the app's sign-in screen is on show. */
  signingIn: boolean;
  /** What the tray shows: the number next to its icon, or "", and its tooltip. */
  tray: { title: string; tooltip: string };
  aiLine: string;
  aiLineProblems: { ai: string; computer: string };
  waitingCodes: { device: string; lasting: boolean }[];
  /** The computers that ask to join with a line from Add an AI. verified is null for a line made on another computer. */
  joins: { id: string; device: string; agent: string; verified: boolean | null }[];
  joinsProblem: string;
}

const person = (email: string, name: string) => signedIn(Date.now, email, { name, exp: Math.floor(Date.now() / 1000) + 3600 });

type Machine = ReturnType<typeof machine>;

/** The environment of one run of the app on a test's machine. */
const environment = (who: Machine, token: string, extra: Record<string, string> = {}) =>
  who.env({ MODELHUM_APP_PERSON_TOKEN: token, MODELHUM_BIN: [BIN, ...BIN_ARGS].join("\n"), MODELHUM_APP: appFor(relay.root), MODELHUM_SERVICE_DRY_RUN: "1", ...extra });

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

const SHOTS = process.env.MODELHUM_SCREENSHOTS || null;
if (SHOTS) assert.equal(onlyWithPictures, false, `MODELHUM_SCREENSHOTS needs the pictures: ${onlyWithPictures}`);

/**
 * Draws the window in headless Chrome after one action, on a section, and saves the picture
 * under `name` when SHOTS is set. Gives what the action ended with, and the picture.
 */
async function drawn(
  who: Machine,
  token: string,
  name: string,
  section: string,
  action: string[],
  extra: Record<string, string> = {},
  presses: string[] = [],
): Promise<{ code: number; err: string; seen: Seen; picture: Buffer; text: string; nav: string[] }> {
  browser ??= launch(chrome!);
  served ??= windowServer();
  const page = await (await browser).open((await served).page(environment(who, token, extra), section, action), { width: 1040, height: 680 });
  await eventually(() => page.run<boolean>(`document.documentElement.dataset.ready === "1"`).catch(() => false), `the window for ${name}`, 60_000);
  // The views draw what the model just told them.
  await new Promise((resolve) => setTimeout(resolve, 150));
  const ended = await page.run<{ code: number; err: string; seen: Seen }>("window.__modelhum");
  for (const label of presses) {
    const pressed = await page.run<boolean>(
      `(() => { const button = [...document.querySelectorAll("button")].find((one) => one.getAttribute("aria-label") === ${JSON.stringify(label)} || one.textContent.includes(${JSON.stringify(label)})); button?.click(); return button !== undefined; })()`,
    );
    assert.ok(pressed, `${name}: a button says ${label}`);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  const picture = await page.shot();
  const text = await page.run<string>("document.body.innerText");
  const nav = await page.run<string[]>(`[...document.querySelectorAll(".sidebar .nav")].map((button) => button.textContent)`);
  assert.deepEqual(page.problems, [], `${name}: the window reported a problem`);
  await page.close();
  if (SHOTS) {
    mkdirSync(SHOTS, { recursive: true });
    writeFileSync(join(SHOTS, `${name}.png`), picture);
  }
  return { ...ended, picture, text, nav };
}

async function step(who: Machine, token: string, name: string, action: string, ...values: string[]): Promise<Seen> {
  return stepIn("devices", who, token, name, action, ...values);
}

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

/** Presses a button as the person does in the window. The client refuses an approval, and trust in a contact, from a run with --do. */
async function click(who: Machine, token: string, action: string, ...values: string[]): Promise<Seen> {
  const result = await runOnce(new AppModel(standIn(environment(who, token), { mode: "picture", section: null, action: ["show"] })), action, values);
  assert.equal(result.code, 0, `${action} ${values.join(" ")}: ${result.err}${result.out}`);
  return seenIn(result.out);
}

const asPerson = (token: string, path: string, body: object) =>
  fetch(`${relay.url}${path}`, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify(body) });

async function setUp(who: ReturnType<typeof machine>, token: string, agent: string, extra: Record<string, string> = {}): Promise<void> {
  const asking = who.start(["setup", "--agent", agent, "--no-browser", "--wait", "120"], undefined, extra);
  const code = await until(() => /enter this code:\n {2}([A-Z]{4}-[A-Z]{4})\n/.exec(asking.output().stdout)?.[1] ?? (asking.ended() && assert.fail(`setup ended: ${asking.output().stderr}`)), "the code");
  assert.equal((await asPerson(token, "/v1/person", {})).status, 200, "the person signs in on the relay's page");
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
  assert.deepEqual(second.devices, [{ name: "ana", thisComputer: true, approval: null, agents: ["claude", "codex"], modelhum: "Modelhum dev" }]);
  assert.deepEqual(second.prompts, ["claude", "codex", "grok", "muse", "openclaw", "hermes", "antigravity"], "the install lines for the seven programs come from the relay");

  const renamed = await press(ana, anaToken(), "rename-agent", "ana/codex", "codex-laptop");
  assert.deepEqual(renamed.agents.map((a) => a.address), ["ana@acme.test/ana/claude", "ana@acme.test/ana/codex-laptop"]);
  await press(ana, anaToken(), "rename-agent", "ana/codex-laptop", "codex");

  // Sign out works for a sign-in given from outside too, for the rest of that run.
  const out = await press(ana, anaToken(), "sign-out");
  assert.deepEqual([out.signedIn, out.problem], [false, ""]);
});

test("closing the test window server waits for a client that is still writing", async () => {
  const server = await windowServer();
  const started = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const backend = standIn(environment(machine("drain"), ""), { mode: "window", section: null, action: null });
  backend.log = async () => {
    started.resolve();
    await release.promise;
  };
  const page = new URL(server.pageFor(backend));
  const url = new URL("/backend/" + page.searchParams.get("backend") + "/log", page);
  const request = fetch(url, { method: "POST", body: '["late write"]' }).catch(() => null);
  await started.promise;
  let stopped = false;
  const closed = server.close().then(() => { stopped = true; });
  try {
    await request;
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(stopped, false);
  } finally {
    release.resolve();
    await closed;
  }
});

test("devices: the person sets this computer up, adds an AI that came later, and approves another computer's code", { skip }, async () => {
  const fay = machine("fay");
  const token = () => person("fay@acme.test", "Fay Lin");
  for (const folder of [".claude", ".codex"]) mkdirSync(join(fay.userHome, folder), { recursive: true });
  const before = await press(fay, token(), "show");
  assert.deepEqual([before.agents, before.programs, before.unconnected], [[], ["claude", "codex"], ["claude", "codex"]]);

  const opened = fay.env({}).MODELHUM_OPEN_FILE!;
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

test("devices: the person sets this computer up in the app, and approves another computer's code there", { skip }, async () => {
  const hal = machine("hal");
  const token = () => person("hal@acme.test", "Hal Ito");
  mkdirSync(join(hal.userHome, ".claude"), { recursive: true });
  mkdirSync(join(hal.userHome, ".codex"), { recursive: true });
  const fresh = await step(hal, token(), "app-1-onboarding", "show");
  assert.deepEqual([fresh.onboarding, fresh.steps], [true, { signIn: "done", thisComputer: "current", otherComputers: "later", people: "later" }]);
  const left = await press(hal, token(), "finish-onboarding");
  assert.deepEqual([left.onboarding, left.section], [false, "devices"]);
  const asked = await step(hal, token(), "app-2-onboarding-approve-this-computer", "set-up-here");
  assert.deepEqual([asked.approval.address, asked.approval.agents, asked.approval.thisComputer, asked.agents], ["hal@acme.test/hal", ["claude", "codex"], true, []]);
  assert.equal(asked.approval.code, asked.asking);
  assert.deepEqual([asked.onboarding, asked.steps.thisComputer], [true, "current"]);
  assert.equal(existsSync(hal.env({}).MODELHUM_OPEN_FILE!), false, "no page was opened");
  const approved = await step(hal, token(), "app-3-onboarding-this-computer-set-up", "approve-here", "claude");
  assert.deepEqual([approved.agents.map((a) => [a.address, a.program]), approved.unconnected, approved.asking, approved.approval], [[["hal@acme.test/hal/claude", "claude"]], ["codex"], "", {}]);
  assert.deepEqual([approved.onboarding, approved.steps], [true, { signIn: "done", thisComputer: "done", otherComputers: "current", people: "current" }]);

  const devices = await step(hal, token(), "devices-1-this-computer", "show");
  assert.deepEqual([devices.onboarding, devices.sheet], [false, ""]);
  // Devices says which AI each address reaches. This computer has one, so there is nothing to choose.
  assert.deepEqual(devices.routes, ["hal@acme.test → Claude Code on hal", "hal@acme.test/hal → Claude Code (only AI)"]);
  assert.deepEqual(devices.devices, [{ name: "hal", thisComputer: true, approval: null, agents: ["claude"], modelhum: "Modelhum dev" }]);
  const adding = await step(hal, token(), "devices-2-add-device", "open-add-device");
  assert.equal(adding.sheet, "addDevice");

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

  const listed = await step(hal, token(), "devices-5-box-listed", "show");
  // No message from the other computer opened here, so its version of Modelhum is not known (rule P-23).
  assert.deepEqual(listed.devices.map(({ approval: _, ...device }) => device), [
    { name: "hal", thisComputer: true, agents: ["claude"], modelhum: "Modelhum dev" },
    { name: "box", thisComputer: false, agents: ["claude"], modelhum: "Modelhum version not known" },
  ]);
  assert.deepEqual(listed.routes, ["hal@acme.test → Claude Code on hal", "hal@acme.test/hal → Claude Code (only AI)", "hal@acme.test/box → Claude Code (only AI)"]);
  assert.equal((await step(hal, token(), "devices-6-add-an-ai", "open-add-ai")).sheet, "addAI");
  const lasting = await press(hal, token(), "make-ai-code", "never");
  // One line for every AI: it puts its own program in --harness, and it names the email the AI's
  // address goes under. The token holds the invite's
  // secret and the fingerprint of the keys of the agent here, which approves the computer.
  assert.match(lasting.aiLine, /^Modelhum lets my AI agents send each other encrypted messages\. Install it for me, and give yourself your own address under hal@acme\.test with the invite in this command, with PROGRAM replaced by the program you run in \(claude, codex, grok, muse, openclaw, hermes, or antigravity\): `curl -fsSL \S+\/install\.sh \| sh -s -- --join hi_[A-Za-z0-9_-]{43}\.[0-9A-HJKMNP-TV-Z]{32} --harness PROGRAM`/);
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
  assert.ok(waitingJoin.menu.includes("vm wants to join · Approve in Modelhum…"), JSON.stringify(waitingJoin.menu));
  await press(hal, token(), "show");
  const told = readFileSync(hal.notifications, "utf8").split("\n").filter((line) => line.startsWith("vm wants to join"));
  assert.deepEqual(told, ["vm wants to join as scout (Grok). Approve it in Modelhum."]);
  // Approving gives it its agent, and its setup finishes.
  const joinId = waitingJoin.joins[0]!.id;
  const unattended = await run(hal, token(), ["--do", "approve-join", joinId]);
  assert.equal(unattended.code, 3);
  assert.match(seenIn(unattended.out).problem, /Only the person can approve a computer that asks to join/);
  const joinApproved = SHOTS ? await step(hal, token(), "devices-8-join-approved", "approve-join", joinId) : await click(hal, token(), "approve-join", joinId);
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
  assert.match(declined.stderr, /^modelhum: the person declined this computer\.\nNothing was set up\.\n$/);
  assert.deepEqual((await press(hal, token(), "cancel-codes")).waitingCodes, []);
});

test("devices: a setup that an AI on this computer started finishes in the app once the person approves", { skip }, async () => {
  const gus = machine("gus");
  const token = () => person("gus@acme.test", "Gus Park");
  mkdirSync(join(gus.userHome, ".claude"), { recursive: true });
  const asked = await gus.run(["setup", "--wait", "0"], undefined, { CLAUDECODE: "1" });
  const code = /enter this code:\n  ([A-Z]{4}-[A-Z]{4})\n/.exec(asked.stdout)![1]!;
  const waiting = await press(gus, token(), "show");
  assert.deepEqual([waiting.asking, waiting.agents], [code, []]);
  const opened = gus.env({}).MODELHUM_OPEN_FILE!;
  const before = existsSync(opened) ? readFileSync(opened, "utf8").trim().split("\n").length : 0;
  await press(gus, token(), "open-waiting");
  const lines = readFileSync(opened, "utf8").trim().split("\n");
  assert.deepEqual([lines.length, lines.at(-1)], [before + 1, `${relay.url}/link#${code}`]);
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

  rmSync(dan.home, { recursive: true, force: true });
  const after = await press(dan, token(), "show");
  assert.deepEqual(byAddress(after), [["dan@acme.test/dan/claude", false, ""]], "the app lists it, and this computer does not hold it");
  assert.deepEqual(after.devices, [{ name: "dan", thisComputer: false, approval: null, agents: ["claude"], modelhum: "Modelhum version not known" }]);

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

test("conversations: the app shows what this computer's agents exchanged, decrypted by the client, as plain text", { skip }, async () => {
  const text = "Why does the backfill skip 2024?\n\n[click here](https://example.com) <b>not markup</b>";
  const asked = await ana.ok(["send", "--to", "bob@acme.test", "--title", "Backfill", "--new-agent"], text, { CLAUDECODE: "1" });
  const question = messageId(asked);
  assert.equal(wrapped(await bob.ok(["read", question])), `title: Backfill\n\n${text}`);
  await bob.ok(["send", "--channel", threadId(asked)], "They were migrated by hand.");
  // A message between the person's own agents opens a channel, which waits for a session of Codex (rule A-21).
  await ana.ok(["--as", "claude", "send", "--to", "codex"], "between Ana's own agents");
  const forged = await bob.sendRaw("main", "ana@acme.test/ana/claude", { title: "FORGED-TITLE", body: "FORGED-CANARY" }, newAgentKeys());

  const out = await press(ana, "", "show");
  assert.equal(out.signedIn, false);

  const seen = await press(ana, anaToken(), "show");
  assert.deepEqual([seen.signedIn, seen.channelsProblem], [true, ""]);
  // The built app keeps from one run to the next that Ana has signed in, so without a sign-in it hides her account. In Node each run is as the first.
  const keepsSignIn = REAL;
  assert.deepEqual(
    [out.email, out.unread, out.conversations, out.channels],
    keepsSignIn ? ["", 0, [], []] : [seen.email, seen.unread, seen.conversations, seen.channels],
    keepsSignIn ? "signing out hides the account" : "the setup of the computer is enough to see its conversations",
  );
  assert.deepEqual(seen.conversations.map((c) => [c.with, c.messages, c.unread, c.title, c.text, c.held !== ""]), [
    ["Bob Lee", 1, 1, "", "", true],
    ["ana/claude and ana/codex", 1, 1, "", "between Ana's own agents", false],
    ["Bob Lee", 2, 1, "", "They were migrated by hand.", false],
  ]);
  assert.equal(seen.unread, 3);
  // Each conversation is a channel, so the menu lists them all with the channels. Ana's message to Bob opened one,
  // which Claude Code holds. Her message to Codex opened one, which waits for a session of Codex. Bob's held message
  // came as an older client's, and it waits for a session of Claude Code. Nothing a held message's sender wrote shows.
  assert.deepEqual(seen.menu.slice(0, 6).map((line) => line.replace(/ · (now|just now|\d+[mhd]|\d+[mhd] ago)$/, " · <age>")), [
    "[waiting] main ↔ Claude Code · bob · Bob Lee ↔ ana",
    "Connect a Claude Code session to read it",
    "[waiting] Claude Code ↔ Codex",
    "Ask Codex to check its messages",
    "[active] Claude Code ↔ main · ana ↔ bob · Bob Lee",
    "Waits for Claude Code · They were migrated by hand. · <age>",
  ]);
  assert.ok(!seen.menu.includes("Unread"), "the menu has no group of conversations outside channels");

  const thread = await press(ana, anaToken(), "thread", seen.conversations[2]!.id);
  assert.deepEqual(thread.messages.map((m) => [m.from, m.to, m.title, m.text, m.incoming, m.encrypted, m.held]), [
    ["ana@acme.test/ana/claude", "bob@acme.test/bob/main", "Backfill", text, false, true, ""],
    ["bob@acme.test/bob/main", "ana@acme.test/ana/claude", "", "They were migrated by hand.", true, true, ""],
  ]);
  // Each message says which version of Modelhum sent it, and Devices says which one this computer
  // has (rule P-23). A client run from its source is "dev".
  assert.deepEqual(thread.messages.map((m) => m.client), ["dev", "dev"]);
  assert.deepEqual(thread.devices.map((d) => [d.name, d.modelhum]), [["ana", "Modelhum dev"]]);

  const held = await run(ana, anaToken(), ["--do", "thread", seen.conversations[0]!.id]);
  assert.equal(held.code, 0, held.err);
  assert.doesNotMatch(held.out, /FORGED/);
  const [message] = seenIn(held.out).messages;
  assert.deepEqual([message!.id, message!.from, message!.title, message!.text], [forged, "bob@acme.test/bob/main", "", ""]);
  assert.match(message!.held, /the signature is not the sender's/);
  assert.doesNotMatch((await run(ana, anaToken(), ["--do", "show"])).out, /FORGED/);

  // The held message came as an older client's, on a thread that is no channel, so it waits for a session (rule A-21).
  assert.match(await ana.ok(["inbox"], undefined, { CLAUDECODE: "1" }), /^1 unread message:\n[\s\S]*\n\n1 channel waits for a session:\n/);

  // The person puts away what no agent can open (rule P-16): the held message is marked read, and
  // the conversation between Ana's own agents is deleted from this computer, which marks it read.
  const [heldThread, ownThread] = [seen.conversations[0]!.id, seen.conversations[1]!.id];
  const marked = await press(ana, anaToken(), "mark-read", heldThread);
  assert.deepEqual(marked.conversations.map((c) => [c.id, c.unread]), seen.conversations.map((c) => [c.id, c.id === heldThread ? 0 : 1]));
  assert.equal(marked.unread, 2);
  const deleted = await press(ana, anaToken(), "delete", ownThread);
  assert.deepEqual(deleted.conversations.map((c) => c.id), [heldThread, seen.conversations[2]!.id]);
  assert.equal(deleted.unread, 1);
  const nothing = await run(ana, anaToken(), ["--do", "delete", "thr_nonsense"]);
  assert.equal(nothing.code, 3, "a conversation that is not there is a problem the person is told about");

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
  assert.deepEqual(start.devices.map(({ approval: _, ...device }) => device), [
    { name: "eva", thisComputer: true, agents: ["claude", "codex"], modelhum: "Modelhum dev" },
    { name: "laptop", thisComputer: false, agents: ["claude"], modelhum: "Modelhum version not known" },
  ]);
  assert.deepEqual(defaults(start), [["eva/claude", true, true], ["eva/codex", false, false], ["laptop/claude", false, true]]);

  assert.deepEqual(defaults(await press(eva, token(), "default-agent", "eva/codex")), [["eva/claude", false, true], ["eva/codex", true, false], ["laptop/claude", false, true]]);
  assert.deepEqual(defaults(await press(eva, token(), "device-default", "eva/codex")), [["eva/claude", false, false], ["eva/codex", true, true], ["laptop/claude", false, true]]);
  assert.deepEqual(defaults(await press(eva, token(), "default-agent", "laptop/claude")), [["eva/claude", false, false], ["eva/codex", false, true], ["laptop/claude", true, true]]);
  const unknown = await run(eva, token(), ["--do", "default-agent", "eva/grok"]);
  assert.equal(unknown.code, 1);
  assert.match(unknown.err, /no agent eva\/grok/);

  const renamed = await press(eva, token(), "rename-device", "eva", "studio");
  assert.equal(renamed.device, "studio");
  assert.deepEqual(renamed.devices.map((d) => [d.name, d.thisComputer]), [["studio", true], ["laptop", false]]);
  assert.deepEqual(renamed.agents.map((a) => a.address), ["eva@acme.test/studio/claude", "eva@acme.test/studio/codex", "eva@acme.test/laptop/claude"]);
  assert.equal(eva.config().device, "studio");
  assert.match(await eva.ok(["status"], undefined, { CLAUDECODE: "1" }), /^You are eva@acme\.test\/studio\/claude /);

  assert.deepEqual((await press(eva, token(), "rename-device", "laptop", "travel")).devices.map((d) => d.name), ["studio", "travel"]);
  const removed = await press(eva, token(), "remove-device", "travel");
  assert.deepEqual(removed.devices, [{ name: "studio", thisComputer: true, approval: null, agents: ["claude", "codex"], modelhum: "Modelhum dev" }]);
  assert.deepEqual(defaults(removed), [["studio/claude", true, false], ["studio/codex", false, true]]);
  const own = await run(eva, token(), ["--do", "remove-device", "studio"]);
  assert.equal(own.code, 3);
  assert.match(seenIn(own.out).problem, /is this machine's device/);
});

/** The real client of a machine, with a status that says what `approved` gives for each agent elsewhere, and a stand-in for `devices approve`. */
function withApprovals(env: Record<string, string | undefined>, approved: (agent: string) => boolean | undefined, approve: () => Promise<{ code: number; out: string; err: string }>, agentHere = true) {
  const backend = standIn(env, { mode: "picture", section: "devices", action: ["show"] });
  const client = backend.client;
  const approvals: string[][] = [];
  let clicked = false;
  backend.client = async (args, options) => {
    if (args[0] === "devices" && args[1] === "approve") {
      approvals.push(args);
      const answer = await approve();
      if (answer.code === 0) clicked = true;
      return { ...answer, launched: true };
    }
    const result = await client(args, options);
    if (args[0] !== "status" || result.code !== 0) return result;
    const said = JSON.parse(result.out) as { agents: { name: string; here: boolean; approved?: boolean | null }[] };
    for (const agent of said.agents) {
      agent.approved = agent.here ? null : clicked || approved(agent.name);
      agent.here &&= agentHere;
    }
    return { ...result, out: JSON.stringify(said) };
  };
  return { backend, approvals };
}

test("My Devices shows whether each other computer of the person is approved, and approves one with one click", { skip: onlyWithPictures }, async () => {
  const mira = machine("miras-macbook-pro");
  const token = person("mira@acme.test", "Mira Sol");
  await setUp(mira, token, "claude", { CLAUDECODE: "1" });
  const other = "guest-macbook-pro-16";
  for (const agent of ["codex", "grok"]) assert.equal((await asPerson(token, "/v1/agents", { device: other, agent })).status, 201);
  browser ??= launch(chrome!);
  served ??= windowServer();
  const env = environment(mira, token);
  const open = async (backend: ReturnType<typeof standIn>) => {
    const page = await (await browser!).open((await served!).pageFor(backend), { width: 940, height: 620 });
    await eventually(() => page.run<boolean>(`document.documentElement.dataset.ready === "1" && document.querySelectorAll(".device-tree").length === 2`).catch(() => false), "both computers", 60_000);
    return page;
  };
  const card = (name: string) => `document.querySelector('section[aria-label="${name}"]')`;
  const heading = (page: Page, name: string) => page.run<string>(`${card(name)}.querySelector(".device-root h2").nextElementSibling.innerText.replace(/\\s+/g, " ").trim()`);
  const approve = `document.querySelector('button[aria-label="Approve ${other}"]')`;
  const effect = new RegExp(`If you approve ${other}, it can start AI sessions on the computer you are using\\. AIs on that computer then act on its messages without asking you\\.`);
  const text = (page: Page) => page.run<string>("document.body.innerText");
  const refuse = () => assert.fail("nothing to approve");

  let answer = (_: { code: number; out: string; err: string }) => {};
  const asks = withApprovals(env, () => false, () => new Promise((resolve) => (answer = resolve)));
  const page = await open(asks.backend);
  try {
    assert.equal(await heading(page, other), "2 AIs · Not approved");
    assert.match(await heading(page, "miras-macbook-pro"), /^This (Mac|PC|computer) · 1 AI$/);
    assert.match(await text(page), effect);
    assert.doesNotMatch(await text(page), /(is|are) not approved\./);
    assert.ok(await page.run(`(() => {
      const state = ${card(other)}.querySelector(".device-approval").getBoundingClientRect();
      const box = ${card(other)}.getBoundingClientRect();
      return state.width > 0 && state.left >= box.left && state.right <= box.right && state.bottom <= innerHeight;
    })()`), "the state is in view beside a long name");

    await page.run(`${approve}.click()`);
    await eventually(() => page.run<boolean>(`${approve}.disabled && !!${approve}.querySelector(".spinner")`), "the spinner");
    answer({ code: 1, out: "", err: "The keys could not be read.\n" });
    await eventually(() => page.run<boolean>(`document.querySelector("[role=alertdialog]")?.innerText.includes("The keys could not be read.") === true`), "the reason");
    await page.run(`document.querySelector("[role=alertdialog] button").click()`);
    await eventually(() => page.run<boolean>(`!${approve}.disabled`), "Approve, to try again");
    assert.equal(await heading(page, other), "2 AIs · Not approved");

    await page.run(`${approve}.click()`);
    await eventually(async () => asks.approvals.length === 2, "the second approval");
    answer({ code: 0, out: JSON.stringify({ device: other, approved: true, agents: [], shared: [], said: `Approved ${other}.\n2 agents of that computer can now start AI sessions.`, refused: [] }), err: "" });
    await eventually(() => page.run<boolean>(`${approve} === null`), "no more to approve");
    assert.equal(await heading(page, other), "2 AIs · Approved");
    assert.match(await page.run<string>(`${card(other)}.querySelector(".device-approval").title`), /^It can start AI sessions on the computer you are using.+ without asking you\.$/);
    assert.ok((await text(page)).includes(`Approved ${other}. 2 agents of that computer can now start AI sessions.`));
    assert.doesNotMatch(await text(page), effect);
    assert.deepEqual(asks.approvals, [["devices", "approve", other, "--json"], ["devices", "approve", other, "--json"]]);
    assert.deepEqual(page.problems, []);
  } finally {
    await page.close();
  }

  const partly = await open(withApprovals(env, (agent) => agent !== "grok", refuse).backend);
  try {
    assert.equal(await heading(partly, other), "2 AIs · Not approved");
    assert.match(await text(partly), new RegExp(`Grok is not approved\\. ${effect.source}`));
    assert.equal(await partly.run(`${approve} !== null`), true);
  } finally {
    await partly.close();
  }

  for (const [why, backend] of [
    ["an older client", withApprovals(env, () => undefined, refuse).backend],
    ["no agent here", withApprovals(env, () => false, refuse, false).backend],
  ] as const) {
    const quiet = await open(backend);
    try {
      assert.equal(await heading(quiet, other), "2 AIs", why);
      assert.equal(await quiet.run(`${approve} === null`), true, why);
      assert.doesNotMatch(await text(quiet), effect, why);
    } finally {
      await quiet.close();
    }
  }
});

test("one confirmation approves all other computers of the person, on the setup screen and in My Devices", { skip: onlyWithPictures }, async () => {
  const lena = machine("lenas-macbook");
  const token = person("lena.park@acme.test", "Lena Park");
  await setUp(lena, token, "claude", { CLAUDECODE: "1" });
  for (const device of ["studio", "tower"]) assert.equal((await asPerson(token, "/v1/agents", { device, agent: "claude" })).status, 201);
  browser ??= launch(chrome!);
  served ??= windowServer();
  const card = `document.querySelector(".approve-others")`;
  const button = `${card}?.querySelector("button")`;
  const differs = "The person reported a different key code for lena.park@acme.test/tower/claude.";
  let answer = { code: 3, out: JSON.stringify({ approved: [], shared: [], said: "Approved studio.\n1 agent of that computer can now start AI sessions.", refused: [{ device: "tower", said: differs, newKeys: [] }] }), err: `modelhum: ${differs}\n` };
  const asks = withApprovals(environment(lena, token), () => false, async () => answer);
  const page = await (await browser).open((await served).pageFor(asks.backend), { width: 940, height: 620 });
  try {
    await eventually(() => page.run<boolean>(`!!${card}`).catch(() => false), "the confirmation", 60_000);
    assert.deepEqual(await page.run(`[...${card}.querySelectorAll("li")].map((li) => li.innerText)`), ["studio", "tower"]);
    assert.match(await page.run<string>(`${card}.innerText`), /they can start AI sessions on the computer you are using\. .+ Approve only computers that are yours\./);
    assert.equal(await page.run(`${button}.innerText`), "Approve all 2");
    await page.run(`${button}.click()`);
    await eventually(() => page.run<boolean>(`document.querySelector("[role=alertdialog]")?.innerText.includes("a different key code") === true`), "the reason for the one that is refused");
    assert.ok((await page.run<string>("document.body.innerText")).includes("Approved studio."), "and the one that is approved");
    await page.run(`document.querySelector("[role=alertdialog] button").click()`);
    answer = { code: 0, out: JSON.stringify({ approved: [], shared: [], said: "Approved studio and tower.", refused: [] }), err: "" };
    await eventually(() => page.run<boolean>(`!!${button} && !${button}.disabled`), "the button, to try again");
    await page.run(`${button}.click()`);
    await eventually(() => page.run<boolean>(`!${card}`), "nothing more to approve");
    assert.deepEqual(asks.approvals, [["devices", "approve", "studio", "tower", "--json"], ["devices", "approve", "studio", "tower", "--json"]]);
    assert.deepEqual(page.problems, []);
  } finally {
    await page.close();
  }
});

test("a computer with new keys: the app shows their codes, and approves it with exactly those when the person accepts them", { skip: onlyWithPictures }, async () => {
  const ines = machine("ines-macbook");
  const token = person("ines.mora@acme.test", "Ines Mora");
  await setUp(ines, token, "claude", { CLAUDECODE: "1" });
  assert.equal((await asPerson(token, "/v1/agents", { device: "tower", agent: "claude" })).status, 201);
  browser ??= launch(chrome!);
  served ??= windowServer();
  const code = "1111 2222 3333 4444 5555 6666 7777 8888 9999 0000";
  const later = code.replace("1111", "1234");
  const address = "ines.mora@acme.test/tower/claude";
  const changed = (keyCode: string) => {
    const said = `The relay now gives other keys for ${address} than this computer remembers.\nrun:\n  modelhum contacts trust ${address}`;
    return { code: 3, out: JSON.stringify({ approved: [], shared: [], said: "", refused: [{ device: "tower", said, newKeys: [{ address, keyCode }] }] }), err: `modelhum: ${said}\n` };
  };
  let answer = changed(code);
  const asks = withApprovals(environment(ines, token), () => false, async () => answer);
  const page = await (await browser).open((await served).pageFor(asks.backend), { width: 940, height: 620 });
  const dialog = `document.querySelector("[role=alertdialog]")`;
  const press = (label: string) => page.run(`[...${dialog}.querySelectorAll("button")].find((b) => b.innerText === "${label}").click()`);
  const approve = `document.querySelector('button[aria-label="Approve tower"]')`;
  const shows = (keyCode: string) => eventually(() => page.run<boolean>(`${dialog}?.innerText.includes("${keyCode}") === true`), "the question with the code");
  try {
    await eventually(() => page.run<boolean>(`!!${approve}`).catch(() => false), "Approve", 60_000);
    await page.run(`${approve}.click()`);
    await shows(code);
    assert.equal(await page.run(`${dialog}.querySelector("h2").innerText`), "tower has new keys");
    assert.doesNotMatch(await page.run<string>(`${dialog}.innerText`), /contacts trust/);
    await press("Cancel");
    await eventually(() => page.run<boolean>(`!${dialog} && !${approve}.disabled`), "no question, and Approve again");
    assert.equal(asks.approvals.length, 1, "Cancel accepts nothing");

    await page.run(`${approve}.click()`);
    await shows(code);
    answer = changed(later);
    await press("Accept and approve");
    await shows(later);
    answer = { code: 0, out: JSON.stringify({ device: "tower", approved: true, agents: [], shared: [], said: "Approved tower.", refused: [] }), err: "" };
    await press("Accept and approve");
    await eventually(() => page.run<boolean>(`!${dialog} && ${approve} === null`), "the approval");
    const plain = ["devices", "approve", "tower", "--json"];
    const accepting = (keyCode: string) => ["devices", "approve", "tower", "--key-code", keyCode, "--json"];
    assert.deepEqual(asks.approvals, [plain, plain, accepting(code), accepting(later)]);
    assert.deepEqual(page.problems, []);
  } finally {
    await page.close();
  }
});

test("Check version and Doctor ask about the new keys of a computer, and Doctor checks again after the person accepts them", { skip }, async () => {
  const [desk, shed] = [machine("quill"), machine("quill-shed")];
  const token = person("quill@acme.test", "Quill");
  await setUp(desk, token, "claude", { CLAUDECODE: "1" });
  await setUp(shed, token, "claude", { CLAUDECODE: "1" });
  const address = "quill@acme.test/quill-shed/claude";
  await click(desk, token, "approve-device", "quill-shed");
  const file = join(desk.home, "keys.json");
  const stored = JSON.parse(readFileSync(file, "utf8")) as { pins: { address: string; keys: object }[] };
  stored.pins.find((one) => one.address === address)!.keys = publicKeysOf(newAgentKeys());
  writeFileSync(file, JSON.stringify(stored));

  const model = new AppModel(standIn(environment(desk, token), { mode: "picture", section: "devices", action: ["show"] }));
  await runOnce(model, "show", []);
  const asked = [{ device: "quill-shed", agents: [{ address, keyCode: keyCode(publicKeysOf(shed.config().agents.claude!.keys)) }] }];
  for (const command of ["version", "update"] as const) {
    assert.equal(await model.deviceCommand("quill-shed", command), null, "a question, and no reply");
    assert.deepEqual(model.state.newKeys, asked);
    model.closeNewKeys("quill-shed");
  }

  const found = () => (model.state.doctor.kind === "done" ? model.state.doctor.report.checks.find((check) => check.part === "other devices")! : null);
  await model.checkThisComputer();
  assert.deepEqual(found()!.newKeys, asked);
  assert.equal(found()!.problems.length, 1);
  model.askAboutNewKeys(found()!.newKeys![0]!);
  assert.deepEqual(model.state.newKeys, asked);
  await model.acceptNewKeys(asked[0]!);
  assert.equal(model.state.problem, null);
  assert.deepEqual([found()!.newKeys, found()!.problems], [null, []]);
});

test("the app shows what a computer answered to Check version and to an update, also with a client from before it", async () => {
  const backend = standIn(environment(machine("rupert"), person("rupert@acme.test", "Rupert")), { mode: "picture", section: "devices", action: ["show"] });
  const answers = async (command: "version" | "update", status: string) => {
    backend.client = async () => ({ code: 0, out: JSON.stringify({ device: "shed", command, status, version: "0.69.0" }), err: "", launched: true });
    return new AppModel(backend).deviceCommand("shed", command);
  };
  assert.deepEqual(await answers("version", "ok"), { ok: true, text: "shed reported Modelhum 0.69.0." });
  assert.deepEqual(await answers("update", "disabled"), { ok: true, text: "shed reported Modelhum 0.69.0.\nAutomatic updates are off on that computer." });
  assert.deepEqual(await answers("update", "a later status"), { ok: true, text: "shed reported Modelhum 0.69.0." });
});

test("Check version in My Devices and Review keys in Doctor open the question about a computer's new keys", { skip: onlyWithPictures, timeout: 180_000 }, async () => {
  const [desk, shed] = [machine("rhea"), machine("rhea-shed")];
  const token = person("rhea@acme.test", "Rhea");
  await setUp(desk, token, "claude", { CLAUDECODE: "1" });
  await setUp(shed, token, "claude", { CLAUDECODE: "1" });
  await click(desk, token, "approve-device", "rhea-shed");
  const file = join(desk.home, "keys.json");
  const stored = JSON.parse(readFileSync(file, "utf8")) as { pins: { address: string; keys: object }[] };
  stored.pins.find((one) => one.address === "rhea@acme.test/rhea-shed/claude")!.keys = publicKeysOf(newAgentKeys());
  writeFileSync(file, JSON.stringify(stored));
  const code = keyCode(publicKeysOf(shed.config().agents.claude!.keys));
  browser ??= launch(chrome!);
  served ??= windowServer();
  const dialog = `document.querySelector("[role=alertdialog]")`;
  const asks = (page: Awaited<ReturnType<Browser["open"]>>) => eventually(() => page.run<boolean>(`${dialog}?.innerText.includes("${code}") === true`), "the question with the code", 60_000);

  const devices = await (await browser).open((await served).page(environment(desk, token), "devices", ["show"]), { width: 940, height: 620 });
  try {
    const root = `document.querySelector('.device-tree[aria-label="rhea-shed"]')`;
    await eventually(() => devices.run<boolean>(`!!${root}?.querySelector(".device-root .menu > button")`).catch(() => false), "the menu", 60_000);
    await devices.run(`${root}.querySelector(".device-root .menu > button").click()`);
    await devices.run(`[...${root}.querySelectorAll("[role=menuitem]")].find((b) => b.innerText === "Check version").click()`);
    await asks(devices);
    assert.equal(await devices.run(`${dialog}.querySelector("h2").innerText`), "rhea-shed has new keys");
    assert.equal(await devices.run(`${root}.querySelector(".device-version[role=status]") === null`), true, "no reply with a command to type");
    assert.deepEqual(devices.problems, []);
  } finally {
    await devices.close();
  }

  const settings = await (await browser).open((await served).page(environment(desk, token), "settings", ["show"]), { width: 940, height: 620 });
  try {
    const row = `[...document.querySelectorAll(".card")].find((one) => one.querySelector(".label")?.textContent === "Doctor")`;
    const press = (label: string, within = "document") => settings.run(`[...${within}.querySelectorAll("button")].find((b) => b.textContent === "${label}").click()`);
    await eventually(() => settings.run<boolean>(`!!${row}`).catch(() => false), "the Doctor row", 60_000);
    await press("Check", row);
    await eventually(() => settings.run<boolean>(`[...document.querySelectorAll("button")].some((b) => b.textContent === "Review keys…")`), "Review keys", 60_000);
    if (SHOTS) writeFileSync(join(SHOTS, "doctor-new-keys.png"), await settings.shot());
    await press("Review keys…");
    await asks(settings);
    assert.deepEqual(settings.problems, []);
  } finally {
    await settings.close();
  }
});

test("accept-new-keys approves a computer that was set up again, and approve-device alone keeps the old keys", { skip }, async () => {
  const [desk, shed] = [machine("desk"), machine("shed")];
  const token = person("remy@acme.test", "Remy Roy");
  await setUp(desk, token, "claude", { CLAUDECODE: "1" });
  await setUp(shed, token, "claude", { CLAUDECODE: "1" });
  const address = "remy@acme.test/shed/claude";
  assert.equal((await click(desk, token, "approve-device", "shed")).newKeys.length, 0);
  const file = join(desk.home, "keys.json");
  const stored = JSON.parse(readFileSync(file, "utf8")) as { pins: { address: string; comparison: string; keys: object; byPerson?: true }[] };
  const pin = stored.pins.find((one) => one.address === address)!;
  const now = pin.keys;
  Object.assign(pin, { keys: publicKeysOf(newAgentKeys()), comparison: "unchecked" });
  writeFileSync(file, JSON.stringify(stored));
  const pinned = () => (JSON.parse(readFileSync(file, "utf8")) as typeof stored).pins.find((one) => one.address === address)!;

  const asks = await runOnce(new AppModel(standIn(environment(desk, token), { mode: "picture", section: "devices", action: ["show"] })), "approve-device", ["shed"]);
  assert.equal(asks.code, 3);
  const { newKeys, problem } = seenIn(asks.out);
  assert.deepEqual(newKeys.map((one) => [one.device, one.agents.map((agent) => agent.address)]), [["shed", [address]]]);
  assert.match(newKeys[0]!.agents[0]!.keyCode, /^\d{4}( \d{4}){9}$/);
  assert.equal(problem, "", "a question, and no error");
  assert.deepEqual(pinned(), pin, "nothing is accepted before the answer");

  const unattended = await run(desk, token, ["--do", "accept-new-keys", "shed"]);
  assert.equal(unattended.code, 3);
  assert.match(seenIn(unattended.out).problem, /Only the person can approve a device/);
  assert.deepEqual(pinned(), pin, "nobody clicks in a run with --do");

  const accepted = await click(desk, token, "accept-new-keys", "shed");
  assert.deepEqual([accepted.newKeys, accepted.problem], [[], ""]);
  assert.match(accepted.approvedElsewhere, /^Approved shed\.\n/);
  assert.equal(accepted.devices.find((device) => device.name === "shed")!.approval, "approved");
  assert.deepEqual([pinned().keys, pinned().comparison, pinned().byPerson], [now, "matched", true]);
});

/** Two contacts that are set up, where `other` can get new keys, as after a new setup of its computer. */
async function contactsHere(name: string, otherName: string) {
  const [here, other] = [machine(name), machine(otherName)];
  const [token, otherToken] = [person(`${name}@acme.test`, name), person(`${otherName}@acme.test`, otherName)];
  await setUp(here, token, "claude", { CLAUDECODE: "1" });
  await setUp(other, otherToken, "claude", { CLAUDECODE: "1" });
  await here.ok(["contacts", "add", `${otherName}@acme.test`]);
  await other.ok(["contacts", "accept", `${name}@acme.test`]);
  const address = `${otherName}@acme.test/${otherName}/claude`;
  const keyNow = () => ({ address, keyCode: keyCode(publicKeysOf(other.config().agents.claude!.keys)) });
  const changeKeys = async () => {
    const config = other.config();
    const { keys: _keys, registered: _registered, ...agent } = config.agents.claude!;
    writeFileSync(join(other.home, "config.json"), JSON.stringify({ ...config, agents: { claude: agent } }));
    await other.ok(["status"]);
  };
  return { here, token, email: `${otherName}@acme.test`, keyNow, changeKeys };
}

test("a contact's trust: the app gives it, asks about new keys for full trust, and ends it, also when the contact is removed", { skip }, async () => {
  const { here, token, email, keyNow, changeKeys } = await contactsHere("sol", "tam");
  assert.deepEqual((await click(here, token, "trust-contact", email)).contactTrust, [{ email, level: "trusted", changed: [], waiting: [] }]);
  await here.ok(["send", "--to", email], "hello");
  await changeKeys();
  await here.ok(["send", "--to", email], "goes on");
  assert.deepEqual((await press(here, token, "show")).contactTrust[0]!.changed.map(({ address, keyCode }) => ({ address, keyCode })), [keyNow()]);
  assert.deepEqual((await click(here, token, "trust-contact", email)).contactTrust[0]!.changed, []);

  const asked = await runOnce(new AppModel(standIn(environment(here, token), { mode: "picture", section: null, action: ["show"] })), "full-trust-contact", [email]);
  assert.equal(asked.code, 3);
  const question = seenIn(asked.out);
  assert.deepEqual([question.contactNewKeys?.newKeys, question.problem, question.contactTrust[0]!.level], [[keyNow()], "", "trusted"]);
  const shown = (await press(here, token, "contact-keys", email)).contactKeys!;
  assert.equal(shown.keyCode, question.contactNewKeys!.keyCode, "one code for the contact");
  assert.deepEqual(shown.devices.map(({ device, agents }) => [device, agents]), [["tam", [{ ...keyNow(), state: "changed" }]]]);
  const approved = await click(here, token, "approve-contact-keys", `${email}/tam`);
  assert.deepEqual(approved.contactKeys!.devices[0]!.agents, [{ ...keyNow(), state: "known" }], "the approval of the device covers its AI");
  assert.deepEqual((await click(here, token, "full-trust-contact", email)).contactTrust, [{ email, level: "full", changed: [], waiting: [] }]);

  assert.deepEqual((await press(here, token, "untrust-contact", email)).contactTrust, []);
  assert.equal((await run(here, token, ["--do", "trust-contact", "nobody@acme.test"])).code, 1);
  await click(here, token, "trust-contact", email);
  assert.deepEqual((await press(here, token, "remove-contact", email)).contactTrust, []);
});

test("a run with --do gives a contact no trust and approves none of their keys, because nobody clicks", { skip }, async () => {
  const { here, token, email } = await contactsHere("wim", "yara");
  for (const action of ["trust-contact", "full-trust-contact", "approve-contact-keys"]) {
    const refused = await run(here, token, ["--do", action, email]);
    assert.equal(refused.code, 3, action);
    assert.match(seenIn(refused.out).problem, /Only the person can/, action);
  }
  assert.equal(existsSync(join(here.home, "contact-trust.json")), false);
  assert.equal(existsSync(join(here.home, "keys.json")), false);
});

test("Contacts: the menu gives trust after a question, and new keys of a contact with full trust are shown with their codes", { skip: onlyWithPictures }, async () => {
  const { here, token, email, keyNow, changeKeys } = await contactsHere("uma", "vik");
  browser ??= launch(chrome!);
  served ??= windowServer();
  const backend = standIn(environment(here, token), { mode: "picture", section: "people", action: ["show"] });
  const page = await (await browser).open((await served).pageFor(backend), { width: 940, height: 620 });
  const dialog = `document.querySelector("[role=alertdialog]")`;
  const click = (where: string, label: string) =>
    eventually(() => page.run<boolean>(`(() => { const one = [...(${where}?.querySelectorAll("button") ?? [])].find((b) => b.innerText === "${label}"); one?.click(); return one !== undefined; })()`).catch(() => false), label, 60_000);
  const row = `document.querySelector(".content, main, body")`;
  const menu = () => eventually(() => page.run<boolean>(`(() => { const more = [...document.querySelectorAll('button[aria-label="More"]')].at(-1); more?.click(); return more !== undefined; })()`).catch(() => false), "the menu", 60_000);
  const shows = (text: string) => eventually(() => page.run<boolean>(`document.body.innerText.includes(${JSON.stringify(text)})`).catch(() => false), text, 60_000);
  try {
    await shows(email);
    await menu();
    await click(row, "Give full trust…");
    await shows("This includes commands and file changes.");
    await click(dialog, "Give full trust");
    await shows("Full trust");
    await eventually(() => page.run<boolean>(`!${dialog} && !document.body.innerText.includes("Full trust paused")`), "full trust, and no question");

    await changeKeys();
    await here.ok(["send", "--to", email], "hello");
    const later = await (await browser).open((await served).pageFor(standIn(environment(here, token), { mode: "picture", section: "people", action: ["show"] })), { width: 940, height: 620 });
    const inLater = (js: string, what: string) => eventually(() => later.run<boolean>(js).catch(() => false), what, 60_000);
    try {
      await inLater(`document.body.innerText.includes("Full trust paused")`, "the pause");
      await inLater(`(() => { const one = [...document.querySelectorAll("button")].find((b) => b.innerText === "Review keys"); one?.click(); return one !== undefined; })()`, "Review keys");
      await inLater(`document.querySelector(".contact-key-tree")?.innerText.includes("${keyNow().keyCode}") === true`, "the codes");
      assert.deepEqual(await later.run(`[...document.querySelectorAll(".contact-key-tree button")].map((b) => b.innerText)`), ["Approve contact", "Approve device", "Approve AI"]);
      await later.run(`document.querySelector('button[aria-label="Approve ${email}"]').click()`);
      await inLater(`document.querySelectorAll(".contact-key-tree button").length === 0 && document.body.innerText.includes("Full trust") && !document.body.innerText.includes("Full trust paused")`, "full trust again");
      assert.deepEqual(later.problems, []);
    } finally {
      await later.close();
    }
    assert.deepEqual(page.problems, []);
  } finally {
    await page.close();
  }
});

test("approve-device approves a computer that needs it, and refuses any other", { skip }, async () => {
  const noor = machine("noor");
  const token = person("noor@acme.test", "Noor Aziz");
  await setUp(noor, token, "claude", { CLAUDECODE: "1" });
  assert.equal((await asPerson(token, "/v1/agents", { device: "laptop", agent: "claude" })).status, 201);
  const { backend, approvals } = withApprovals(environment(noor, token), () => false, async () => ({ code: 0, out: JSON.stringify({ device: "laptop", approved: true, agents: [], shared: [] }), err: "" }));
  const act = async (...action: string[]) => runOnce(new AppModel(backend), action[0]!, action.slice(1));
  const states = (out: string) => seenIn(out).devices.map((device) => [device.name, device.approval]);

  assert.deepEqual(states((await act("show")).out), [["noor", null], ["laptop", "notApproved"]]);
  assert.equal((await act("approve-device", "noor")).code, 1);
  assert.deepEqual(approvals, []);
  const approved = await act("approve-device", "laptop");
  assert.equal(approved.code, 0, approved.err);
  assert.deepEqual(states(approved.out), [["noor", null], ["laptop", "approved"]]);
  assert.equal(seenIn(approved.out).approvedElsewhere, "Approved laptop.");
  assert.deepEqual(approvals, [["devices", "approve", "laptop", "--json"]]);
  assert.equal((await act("approve-device", "laptop")).code, 1);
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

test("settings: Sign out takes this computer off the account, so that another account can sign in and set it up", { skip }, async () => {
  const ines = machine("ines");
  const first = () => person("ines@acme.test", "Ines Vega");
  await setUp(ines, first(), "claude", { CLAUDECODE: "1" });

  const out = await press(ines, first(), "sign-out-here");
  assert.deepEqual([out.signedIn, out.onboarding, out.notice, out.problem, out.agents, out.email], [false, true, "", "", [], ""]);
  assert.equal(existsSync(join(ines.home, "config.json")), false);
  const profile = await fetch(`${relay.url}/v1/person`, { headers: { authorization: `Bearer ${first()}` } });
  assert.deepEqual(((await profile.json()) as { agents: unknown[] }).agents, []);

  const second = () => person("ines.other@acme.test", "Ines Vega");
  await setUp(ines, second(), "claude", { CLAUDECODE: "1" });
  const again = await press(ines, second(), "show");
  assert.deepEqual([again.setUpForAnother, again.agents.map((a) => a.address)], ["", ["ines.other@acme.test/ines/claude"]]);
});

test("settings: Sign out while another account is signed in changes nothing on this computer or on either account", { skip }, async () => {
  const kira = machine("kira");
  const owner = () => person("kira@acme.test", "Kira Holt");
  const other = () => person("kira.other@acme.test", "Kira Holt");
  await setUp(kira, owner(), "claude", { CLAUDECODE: "1" });

  const out = await press(kira, other(), "sign-out-here");
  assert.deepEqual([out.signedIn, out.problem], [false, ""]);
  assert.equal(existsSync(join(kira.home, "config.json")), true);
  const kept = await fetch(`${relay.url}/v1/person`, { headers: { authorization: `Bearer ${owner()}` } });
  assert.deepEqual(((await kept.json()) as { agents: { device: string }[] }).agents.map((agent) => agent.device), ["kira"]);
});

test("sign-in to an account that this computer is not set up for: the app says so, and sets the computer up for it when the person chooses that", { skip }, async () => {
  const joss = machine("joss");
  const old = () => person("joss@acme.test", "Joss Lind");
  const next = () => person("joss.next@acme.test", "Joss Lind");
  await setUp(joss, old(), "claude", { CLAUDECODE: "1" });
  // The old account keeps an agent on another computer, so the relay lets this one leave without the old sign-in.
  await setUp(machine("joss-desk"), old(), "claude", { CLAUDECODE: "1" });

  const mixed = await press(joss, next(), "show");
  assert.deepEqual([mixed.signedIn, mixed.setUpForAnother], [true, "joss@acme.test"]);
  assert.equal((await press(joss, old(), "show")).setUpForAnother, "");

  if (!onlyWithPictures) {
    const sheet = await drawn(joss, next(), "other-account", "devices", ["show"]);
    assert.match(sheet.text, /Switch this (Mac|PC|computer) to joss\.next@acme\.test\?/);
    assert.match(sheet.text, /permanently deletes the Modelhum(?: Dev)? keys and conversations for joss@acme\.test/);
    assert.match(sheet.text, /without signing in to the old account[\s\S]*Sign out…[\s\S]*Switch accounts/);
  }

  const moved = await press(joss, next(), "set-up-for-signed-in");
  assert.deepEqual([moved.setUpForAnother, moved.problem, moved.notice], ["", "", ""]);
  assert.deepEqual([moved.approval.thisComputer, moved.approval.address], [true, "joss.next@acme.test/joss"]);
  const left = await fetch(`${relay.url}/v1/person`, { headers: { authorization: `Bearer ${old()}` } });
  assert.deepEqual(((await left.json()) as { agents: { device: string }[] }).agents.map((agent) => agent.device), ["joss-desk"]);
});

test("switching the last computer completes setup without signing back in to the old account", { skip }, async () => {
  const lena = machine("lena");
  mkdirSync(join(lena.userHome, ".claude"), { recursive: true });
  const old = person("lena@acme.test", "Lena Roth");
  const next = person("lena.next@acme.test", "Lena Roth");
  await setUp(lena, old, "claude", { CLAUDECODE: "1" });
  const other = machine("other-lena");
  await setUp(other, next, "claude", { CLAUDECODE: "1", MODELHUM_DEVICE: "lena" });
  assert.equal(other.config().device, "lena");
  const oldKeys = lena.config().agents.claude!.keys;
  await lena.ok(["create-channel-here"], undefined, { CLAUDECODE: "1", CLAUDE_CODE_SESSION_ID: "old" });
  assert.ok(existsSync(join(lena.home, "channels.json")));

  const moved = await press(lena, next, "set-up-for-signed-in");
  assert.deepEqual([moved.signedIn, moved.setUpForAnother, moved.problem, moved.notice], [true, "", "", ""]);
  assert.equal(moved.approval.address, "lena.next@acme.test/lena-2");
  assert.equal(existsSync(join(lena.home, "channels.json")), false);
  const approved = await press(lena, next, "approve-here", "claude");
  assert.deepEqual(approved.agents.map((a) => a.address).sort(), ["lena.next@acme.test/lena-2/claude", "lena.next@acme.test/lena/claude"]);
  assert.equal(lena.config().email, "lena.next@acme.test");
  assert.ok(oldKeys && lena.config().agents.claude!.keys && JSON.stringify(lena.config().agents.claude!.keys) !== JSON.stringify(oldKeys));

  const kept = await fetch(`${relay.url}/v1/person`, { headers: { authorization: `Bearer ${old}` } });
  assert.deepEqual(((await kept.json()) as { agents: { device: string }[] }).agents.map((a) => a.device), ["lena"]);
});

test("Settings retries a failed status read before asking to remove the computer", { skip: onlyWithPictures }, async () => {
  const local = machine("retry-status");
  const token = person("retry@acme.test", "Rae");
  await setUp(local, token, "claude", { CLAUDECODE: "1" });
  const backend = standIn(environment(local, token), { mode: "window", section: "settings", action: null });
  const client = backend.client;
  let reads = 0;
  backend.client = async (args, options) => {
    if (args[0] === "status" && ++reads === 2) return { code: 1, launched: true, out: "", err: "Status unavailable" };
    return client(args, options);
  };
  browser ??= launch(chrome!);
  served ??= windowServer();
  const page = await (await browser).open((await served).pageFor(backend), { width: 1040, height: 680 });
  try {
    await eventually(() => page.run<boolean>(`document.body.innerText.includes("Status unavailable") && document.documentElement.dataset.ready === "1"`).catch(() => false), "status error");
    await page.run(`[...document.querySelectorAll("main button")].find(b => b.textContent === "Sign out").click()`);
    await eventually(() => page.run<boolean>(`document.querySelector("[role=alertdialog] h2")?.textContent === "Sign out of retry@acme.test?"`), "owner confirmation");
    assert.ok(reads >= 3);
    assert.equal(existsSync(join(local.home, "config.json")), true);
  } finally {
    await page.close();
  }
});

async function enterSignInCode(page: Page, email: string, code: string) {
  const enter = async (text: string, button: string) => {
    await eventually(() => page.run<boolean>(`[...document.querySelectorAll(".sign-in button")].some(b => b.textContent === "${button}") && !!document.querySelector(".sign-in input:enabled")`), button);
    await page.run(`(() => {
      const field = document.querySelector(".sign-in input");
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(field, ${JSON.stringify(text)});
      field.dispatchEvent(new Event("input", { bubbles: true }));
    })()`);
    await page.run(`[...document.querySelectorAll(".sign-in button")].find(b => b.textContent === "${button}").click()`);
  };
  await enter(email, "Email me a code");
  await enter(code, "Verify");
}

test("signing out of the account switch hides both identities and keeps local setup", { skip: onlyWithPictures }, async () => {
  const local = machine("switch-back");
  const owner = person("saved@acme.test", "Saved Owner");
  const next = person("other@acme.test", "Other Person");
  await setUp(local, owner, "claude", { CLAUDECODE: "1" });
  await local.ok(["create-channel-here"], undefined, { CLAUDECODE: "1", CLAUDE_CODE_SESSION_ID: "keep" });
  const channels = readFileSync(join(local.home, "channels.json"));
  const keys = local.config().agents.claude!.keys;
  assert.ok(keys);
  browser ??= launch(chrome!);
  served ??= windowServer();
  const server = await served;
  const client = await browser;
  const page = await client.open(server.page(environment(local, next), "devices", ["show"]));
  try {
    await eventually(() => page.run<boolean>(`document.querySelector("[role=dialog] h2")?.textContent.includes("other@acme.test")`).catch(() => false), "the destination account");
    assert.equal(await page.run(`document.querySelector(".device-tree") === null`), true);
    await page.run(`document.querySelector("[role=dialog] .quiet").click()`);
    await eventually(() => page.run<boolean>(`[...document.querySelectorAll("button")].some(b => b.textContent === "Sign out only")`), "sign-out choices");
    await page.run(`[...document.querySelectorAll("button")].find(b => b.textContent === "Sign out only").click()`);
    await eventually(() => page.run<boolean>(`!document.querySelector("[role=dialog]") && !!document.querySelector(".signed-out")`), "sign-out");
    assert.doesNotMatch(await page.run<string>("document.body.innerText"), /saved@acme|other@acme|Saved Owner|Other Person|switch-back/);
  } finally {
    await page.close();
  }
  assert.ok(channels.equals(readFileSync(join(local.home, "channels.json"))));
  assert.ok(JSON.stringify(keys) === JSON.stringify(local.config().agents.claude!.keys));
  const service = fakeClerk({ "saved@acme.test": "Saved Owner" });
  const reopened = await client.open(server.page(environment(local, ""), "devices", null, { clerk: service, builtInRelay: relay.url }, "window"));
  try {
    await eventually(() => reopened.run<boolean>(`document.documentElement.dataset.ready === "1" && document.querySelector(".signed-out button")?.textContent === "Sign in"`).catch(() => false), "sign-in screen");
    assert.equal(await reopened.run(`document.querySelector(".sidebar, .device-tree, .add-device-tile, .add-device-ai, .routing-options") === null`), true);
    assert.doesNotMatch(await reopened.run<string>("document.body.innerText"), /saved@acme|other@acme|Saved Owner|Other Person|switch-back/);
    if (SHOTS) writeFileSync(join(SHOTS, "signed-out.png"), await reopened.shot());
    await reopened.run(`document.querySelector(".signed-out button").click()`);
    await enterSignInCode(reopened, "saved@acme.test", service.CODE);
    await eventually(() => reopened.run<boolean>(`document.querySelector(".device-tree h2")?.textContent === "switch-back"`), "the owner's device");
    assert.equal(await reopened.run(`document.querySelector(".account .who").textContent`), "Saved Owner");
    assert.deepEqual(reopened.problems, []);
  } finally {
    await reopened.close();
  }
});

/** Opens the window again as one where the person has, or has never, signed in. The pages of one browser share this. */
async function signedInBefore(page: Page, before: boolean): Promise<void> {
  await eventually(() => page.run<boolean>(`document.documentElement.dataset.ready === "1"`).catch(() => false), "the window");
  await page.run(`${before ? `localStorage.setItem("modelhum.signed-in", "yes")` : `localStorage.removeItem("modelhum.signed-in")`}; document.documentElement.dataset.ready = ""; location.reload()`);
  await eventually(() => page.run<boolean>(`document.documentElement.dataset.ready === "1"`).catch(() => false), "the window again");
}

test("a computer that was set up at a terminal shows its devices with no sign-in, until the person signs in and out", { skip: onlyWithPictures }, async () => {
  const local = machine("terminal-setup");
  const email = "terminal@acme.test";
  const token = person(email, "Terminal Owner");
  await setUp(local, token, "claude", { CLAUDECODE: "1" });
  assert.equal((await asPerson(token, "/v1/agents", { device: "cloud-bot", agent: "grok" })).status, 201);
  const service = fakeClerk({ [email]: "Terminal Owner" });
  browser ??= launch(chrome!);
  served ??= windowServer();
  const env = environment(local, "");
  const page = await (await browser).open((await served).page(env, "devices", null, { clerk: service, builtInRelay: relay.url }, "window"), { width: 1040, height: 680 });
  const text = () => page.run<string>("document.body.innerText");
  try {
    await signedInBefore(page, false);
    await eventually(() => page.run<boolean>(`document.querySelectorAll(".device-tree").length === 2`), "both devices");
    assert.equal(await page.run(`document.querySelector(".signed-out")`), null);
    if (SHOTS) writeFileSync(join(SHOTS, "set-up-not-signed-in.png"), await page.shot());
    assert.match(await text(), new RegExp(`is set up as\\s+(Terminal Owner\\s+)?${email.slice(0, 8)}`));
    await page.run(`document.querySelector(".account button").click()`);
    await enterSignInCode(page, email, service.CODE);
    await eventually(async () => /Signed in/.test(await text()), "the sign-in");
    service.endSession();
    await signedInBefore(page, true);
    await eventually(() => page.run<boolean>(`!!document.querySelector(".signed-out")`), "the sign-in screen");
    assert.doesNotMatch(await text(), /terminal@acme|terminal-setup|cloud-bot/);
  } finally {
    await page.close();
  }
});

for (const signedIn of [true, false]) {
  test(`local reset ${signedIn ? "from the switch dialog signs out" : "while signed out returns to setup"} without the old account`, { skip: onlyWithPictures }, async () => {
    const local = machine(signedIn ? "reset-switch" : "reset-out");
    const owner = person(signedIn ? "reset-switch@acme.test" : "reset-out@acme.test", "Old Owner");
    const email = signedIn ? "next-switch@acme.test" : "next-out@acme.test";
    const other = person(email, "New Owner");
    const service = fakeClerk({ [email]: "New Owner" });
    await setUp(local, owner, "claude", { CLAUDECODE: "1" });
    const backend = standIn(environment(local, ""), { mode: "window", section: "devices", action: null }, { clerk: service, builtInRelay: relay.url });
    const client = backend.client;
    const resets: string[][] = [];
    backend.client = async (args, options) => {
      if (args[0] === "reset") resets.push([...args]);
      return client(args, options);
    };
    browser ??= launch(chrome!);
    served ??= windowServer();
    const page = await (await browser).open((await served).pageFor(backend), { width: 940, height: 620 });
    try {
      const click = async (label: string) => {
        const button = `[...document.querySelectorAll("button")].find(b => b.textContent === ${JSON.stringify(label)})`;
        await eventually(() => page.run<boolean>(`!!${button}`), label);
        assert.ok(await page.run(`(() => {
          const b = ${button};
          const r = b.getBoundingClientRect();
          if (document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2) !== b) return false;
          b.click();
          return true;
        })()`), label);
      };
      await signedInBefore(page, true);
      // The Dev client tests also run against the production window in CI.
      const app = await eventually(() => page.run<string>(`document.querySelector(".signed-out h1")?.textContent ?? ""`), "signed-out window");
      assert.match(app, /^Modelhum(?: Dev)?$/);
      if (signedIn) {
        await click("Sign in");
        await enterSignInCode(page, email, service.CODE);
      }
      const open = signedIn ? "Sign out…" : `Reset ${app}…`;
      await click(open);
      const warning = `permanently deletes the ${app} setup`;
      await eventually(() => page.run<boolean>(`document.body.innerText.includes(${JSON.stringify(warning)})`), "local data warning");
      if (SHOTS) writeFileSync(join(SHOTS, signedIn ? "reset-sign-out.png" : "reset-signed-out.png"), await page.shot());
      await page.run(`window.dispatchEvent(new KeyboardEvent("keydown", {key: "Escape"}))`);
      await eventually(() => page.run<boolean>(`!document.body.innerText.includes("After the reset")`), "reset canceled");
      assert.deepEqual(resets, []);
      assert.ok(existsSync(join(local.home, "config.json")));
      await click(open);
      await click(signedIn ? "Reset and sign out" : "Reset");
      await eventually(() => page.run<boolean>(`!!document.querySelector(".onboarding") && !document.querySelector(".scrim")`), "fresh setup");
      assert.deepEqual(resets, [["reset", "--yes", "--local-only", "--json"]]);
      assert.equal(existsSync(join(local.home, "config.json")), false);
      assert.doesNotMatch(await page.run<string>("document.body.innerText"), /New Owner|Old Owner|@acme.test/);
      const profile = (token: string) => fetch(`${relay.url}/v1/person`, { headers: { authorization: `Bearer ${token}` } });
      const original = await profile(owner);
      assert.equal(original.status, 200);
      assert.equal(((await original.json()) as { agents: unknown[] }).agents.length, 1);
      const next = await profile(other);
      if (signedIn) {
        assert.equal(next.status, 200);
        assert.deepEqual(((await next.json()) as { agents: unknown[] }).agents, []);
      } else {
        assert.equal(next.status, 404);
        assert.equal(((await next.json()) as { error: string }).error, "no_account");
      }
      await page.run(`[...document.querySelectorAll(".onboarding button")].find(b => b.textContent === "Sign in").click()`);
      await enterSignInCode(page, email, service.CODE);
      await eventually(() => page.run<boolean>(`document.querySelector(".onboarding")?.innerText.includes("${email}/")`), "setup with the new account");
      assert.equal(await page.run(`document.querySelector(".scrim") === null`), true);
      assert.deepEqual(page.problems, []);
    } finally {
      await page.close();
    }
    assert.deepEqual((await press(local, other, "decline-here")).approval, {});
  });
}

test("the account dialog keeps both choices visible and shows a failed switch above them", { skip: onlyWithPictures }, async () => {
  const local = machine("wide-email");
  await setUp(local, person("wide@acme.test", "Alex"), "claude", { CLAUDECODE: "1" });
  const next = person("alexandra.williamson+engineering@north-america.example.test", "Alex");
  browser ??= launch(chrome!);
  served ??= windowServer();
  const backend = standIn(environment(local, next), { mode: "picture", section: "devices", action: ["show"] });
  const client = backend.client;
  backend.client = async (args, options) => args[0] === "reset" ? { code: 1, launched: true, out: "", err: "Reset failed" } : client(args, options);
  const page = await (await browser).open((await served).pageFor(backend), { width: 520, height: 620 });
  try {
    const buttons = `[...document.querySelectorAll("[role=dialog] .buttons button")]`;
    const reachable = `b => {
      const r = b.getBoundingClientRect();
      return document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2) === b;
    }`;
    await eventually(() => page.run<boolean>(`${buttons}.length === 2`).catch(() => false), "both choices");
    assert.ok(await page.run(`[...document.querySelectorAll("[role=dialog] .body, [role=dialog] .buttons")].every(el => el.scrollWidth <= el.clientWidth)`));
    assert.ok(await page.run(`${buttons}.every(${reachable})`));
    await page.run(`${buttons}.at(-1).click()`);
    await eventually(() => page.run<boolean>(`document.querySelector("[role=alertdialog]")?.innerText.includes("Reset failed") && ${buttons}.length === 2`), "refused switch");
    assert.ok(await page.run(`(${reachable})(document.querySelector("[role=alertdialog] button"))`));
    assert.equal(existsSync(join(local.home, "config.json")), true);
  } finally {
    await page.close();
  }
});

test("a hidden Mac window completes its action after a slow client reply", { skip: onlyTheApp || process.platform !== "darwin" }, async () => {
  const slow = machine("slow-reply");
  mkdirSync(slow.home, { recursive: true });
  const script = join(slow.home, "slow-client.sh");
  writeFileSync(script, `if [ ! -e "$MODELHUM_HOME/delayed" ]; then
  sleep 12
  touch "$MODELHUM_HOME/delayed"
fi
exec "$@"
`);
  const answer = await run(slow, "", ["--do", "show"], { MODELHUM_BIN: ["/bin/sh", script, BIN, ...BIN_ARGS].join("\n") });
  assert.equal(answer.code, 0, answer.err);
  assert.ok(existsSync(join(slow.home, "delayed")));
  assert.equal(seenIn(answer.out).clientProblem, "");
});

test("a client whose answer the app cannot read is not taken for a missing client", { skip }, async () => {
  const odd = machine("odd");
  mkdirSync(odd.home, { recursive: true });
  const other = join(odd.home, "other-client.mjs");
  writeFileSync(other, 'console.log(JSON.stringify({ version: "0.0.1", agents: ["claude"] }));\n');
  const unreadable = seenIn((await run(odd, "", ["--do", "show"], { MODELHUM_BIN: `${process.execPath}\n${other}` })).out);
  assert.match(unreadable.clientProblem, new RegExp(`could not read what the ${FLAVOR.command} client on this (Mac|PC|computer) answered: setUp is missing`));
  assert.doesNotMatch(unreadable.clientProblem, /not installed/);
  const missing = seenIn((await run(odd, "", ["--do", "show"], { MODELHUM_BIN: join(odd.home, "no-client") })).out);
  assert.match(missing.clientProblem, new RegExp(`^The ${FLAVOR.command} client is not installed on this (Mac|PC|computer)`));
  const action = await run(odd, "", ["--do", "connect", "bob@acme.test"], { MODELHUM_BIN: join(odd.home, "no-client") });
  assert.match(seenIn(action.out).problem, new RegExp(`^The ${FLAVOR.command} client is not installed on this (Mac|PC|computer)`));
});

test("the tray does not count messages waiting for an AI", { skip }, async () => {
  const quiet = await press(machine("zed"), person("zed@acme.test", "Zed"), "show");
  assert.deepEqual(quiet.tray, { title: "", tooltip: FLAVOR.app });
  const busy = await press(ana, anaToken(), "show");
  assert.equal(busy.unread, 1);
  assert.deepEqual(busy.tray, { title: "", tooltip: FLAVOR.app });
});

test("P-23: each computer shows the version of Modelhum that its newest message came from, and one older than this computer's is marked", () => {
  const model = new AppModel(standIn(environment(machine("vic"), ""), { mode: "window", section: null, action: null }));
  model.set({
    status: { setUp: true, device: "studio", email: "ana@acme.test", version: "0.12.0" } as ClientStatus,
    clients: [
      { device: "ana@acme.test/studio", client: "0.1.0", at: 4 },
      { device: "Bob@Acme.test/bob", client: "0.13.0", at: 3 },
      { device: "ana@acme.test/laptop", client: "0.11.0", at: 2 },
      { device: "ana@acme.test/laptop", client: "0.9.0", at: 1 },
    ],
  });
  const words = (email: string, device: string) => model.versionSaid(email, device).words;
  assert.deepEqual(
    [words("ana@acme.test", "studio"), words("ana@acme.test", "laptop"), words("bob@acme.test", "bob"), words("ana@acme.test", "travel")],
    ["Modelhum 0.12.0", "Modelhum 0.11.0, older", "Modelhum 0.13.0", "Modelhum version not known"],
  );
  assert.deepEqual(
    [isOlder("0.9.9", "0.12.0"), isOlder("0.12.0", "0.12.0"), isOlder("0.12.0-rc.1", "0.12.0"), isOlder("dev", "0.12.0"), isOlder("0.12.0", "dev")],
    [true, false, false, false, false],
  );
});

async function appDuringUpdate(name: string, version: string) {
  const base = standIn(environment(machine(name), ""), { mode: "window", section: null, action: null });
  const status = await base.client(["status", "--json"]);
  const initial = JSON.parse(status.out);
  const update = { version, reopened: 0 };
  const backend: typeof base = {
    ...base,
    async client(args, options) {
      if (args[0] === "status") return { ...status, out: JSON.stringify({ ...initial, version: update.version }) };
      if (args[0] === "update") return { ...status, out: JSON.stringify({ current: update.version, latest: update.version, available: false }) };
      return base.client(args, options);
    },
    async reopen() {
      update.reopened++;
    },
  };
  return { backend, update };
}

test("an app that starts with a newer client stays open on startup and on refresh", async () => {
  const { backend, update } = await appDuringUpdate("mismatch", "0.58.0-dev.46");
  for (const mode of ["window", "background"] as const) {
    const model = new AppModel({
      ...backend,
      async launch() {
        return { ...(await backend.launch()), mode, version: "0.57.0-dev.44" };
      },
    });
    try {
      await model.start();
      await model.refresh();
      assert.equal(model.state.status?.version, update.version);
      assert.equal(update.reopened, 0, mode);
    } finally {
      model.stop();
    }
  }
});

test("a later Dev build restarts the app once even when the client was newer at startup", async () => {
  const { backend, update } = await appDuringUpdate("dev-build", "0.58.0-dev.46");
  const model = new AppModel(backend);
  model.launch = { ...model.launch, version: "0.57.0-dev.44", mode: "window" };
  await model.refresh();
  assert.equal(update.reopened, 0);
  update.version = "0.58.0-dev.47";
  await model.refresh();
  await model.refresh();
  assert.equal(update.reopened, 1);
  assert.deepEqual(model.state.update, { kind: "installed", latest: update.version });
});

test("Dev builds use numeric order for restarts and leave source builds open", async () => {
  const { backend, update } = await appDuringUpdate("dev-order", "0.58.0-dev.9");
  const app = new AppModel(backend);
  app.launch = { ...app.launch, version: update.version, mode: "background" };
  const source = new AppModel(backend);
  source.launch = { ...source.launch, version: "dev", mode: "window" };
  await app.refresh();
  await source.refresh();
  update.version = "0.58.0-dev.8";
  await app.refresh();
  assert.equal(update.reopened, 0);
  update.version = "0.58.0-dev.10";
  await source.refresh();
  assert.equal(update.reopened, 0);
  await app.refresh();
  assert.equal(update.reopened, 1);
});

test("after the client updates while the app runs, only an older app opens the installed app once", async () => {
  const { backend, update } = await appDuringUpdate("una", "0.13.2");
  const older = new AppModel(backend);
  older.launch = { ...older.launch, version: "0.13.2", mode: "background" };
  const same = new AppModel(backend);
  same.launch = { ...same.launch, version: "9.9.9", mode: "background" };
  const action = new AppModel(backend);
  action.launch = { ...action.launch, version: "0.13.2", mode: "do" };
  for (const app of [older, same, action]) await app.refresh();
  assert.equal(update.reopened, 0);

  update.version = "9.9.9";
  await same.refresh();
  await action.refresh();
  assert.equal(update.reopened, 0, "an app as new as the client, and a run for one action, open nothing");
  await older.refresh();
  await older.refresh();
  assert.equal(update.reopened, 1);
  assert.deepEqual(older.state.update, { kind: "installed", latest: "9.9.9" });
});

test("a status check after a manual update does not open the app a second time", async () => {
  const { backend, update } = await appDuringUpdate("manual", "0.13.2");
  const model = new AppModel(backend);
  model.launch = { ...model.launch, version: update.version, mode: "window" };
  await model.refresh();
  model.set({ update: { kind: "available", latest: "9.9.9" } });
  update.version = "9.9.9";
  await model.installUpdate();
  assert.equal(update.reopened, 1);
  await model.refresh();
  assert.equal(update.reopened, 1);
});

test("the tray's menu: each channel that is not closed has a row with its dot and a grey row, in the order of Channels, at most three, and each computer that asks to join has a row", () => {
  const now = Date.UTC(2026, 10, 20, 12);
  const [minute, hour, day] = [60_000, 3_600_000, 86_400_000];
  const side = (email: string, name: string | null, device: string, agent: string): Side => ({ email, name, device, agent, address: `${email}/${device}/${agent}`, verified: true });
  const [claude, codex, grok, bob] = [side("ana@acme.test", "Ana", "studio", "claude"), side("ana@acme.test", "Ana", "studio", "codex"), side("ana@acme.test", "Ana", "vm", "grok"), side("bob@acme.test", "Bob Lee", "laptop", "main")];
  const programs = new Map([claude, codex, grok].map((s) => [s.address, s.agent!]));
  const conversation = (id: string, unread: number, at: number, from: Side, to: Side, title: string, text: string): Conversation => ({
    id, messages: 3, unread, started: at - hour,
    last: { id: `msg_${id}`, thread: id, at, state: "delivered", from, to, incoming: to.email === "ana@acme.test", encrypted: true, client: "dev", content: { title, text } },
  });
  const end = (id: string, mine: Side, peer: Side | null, role: "opened" | "joined", opened: number, closed = false, held: { session?: string; folder?: string } = {}): ChannelEnd => ({
    id, agent: mine.agent!, address: mine.address, peer: peer?.address ?? null, role, opened, closesAt: closed ? now - minute : null, closed, line: peer ? null : `modelhum connect-to-channel ${mine.address} ${id}`,
    session: held.session ?? null, folder: held.folder ?? null,
  });
  const joins: JoinRequest[] = [
    // A computer that asks with a line made here, and one whose line another computer made.
    { id: "join_1", device: "vm", agent: "scout", program: "grok", keyCode: null, invite: "a", asked: now, expires: now + hour, verified: true },
    { id: "join_2", device: "kit", agent: "codex", program: "codex", keyCode: null, invite: "b", asked: now, expires: now + hour, verified: null },
  ];
  const menu = (ends: ChannelEnd[], conversations: Conversation[]) => menuList(channelList(ends, conversations, programs, now), [], joins, { kind: "available", latest: "9.9.9" }, now);

  // Both ends of the first channel are on this computer, so its sessions tell them apart: by the name that the
  // program gave one, and by the folder of the other, which has none. Its newest message has a title, which shows, and not its path.
  // The sessions of a channel with an end on another computer do not show, and its computers do.
  const ends = [
    end("thr_1", claude, codex, "opened", now - 2 * hour, false, { session: "Fix the relay", folder: "~/src/relay" }),
    end("thr_1", codex, claude, "joined", now - 2 * hour, false, { folder: "~/src/notes" }),
    end("thr_w", claude, null, "opened", now - 20 * minute, false, { session: "Deploy the worker" }),
    end("thr_2", claude, grok, "joined", now - 5 * day, false, { session: "Retries" }),
    end("thr_c", claude, codex, "opened", now - hour, true),
  ];
  const conversations = [
    conversation("thr_1", 1, now - 31 * minute, codex, claude, "Review notes", "/Users/ana/src/app/model.ts\nwith the second half"),
    conversation("thr_2", 0, now - 2 * day - hour, grok, claude, "", "Can we move the retries out of the loop before Friday?"),
    // Closed a minute ago, with a message from just before: the menu leaves it out.
    conversation("thr_c", 0, now - 2 * minute, codex, claude, "Last word", ""),
  ];
  const list = menu(ends, conversations);
  assert.deepEqual(menuLines(list), [
    "[waiting] Claude Code · Deploy the worker",
    "Waits for the other AI to connect",
    "[active] Claude Code ↔ Codex · Fix the relay ↔ notes",
    "Waits for Claude Code · Review notes · 31m ago",
    "[idle] Grok ↔ Claude Code · vm ↔ studio",
    "Idle · Can we move the retries out of… · 2d ago",
    "vm wants to join · Approve in Modelhum…",
    "kit wants to join · Approve on the computer that made the line",
  ]);
  // Each channel's row opens it, and a newer release is offered.
  assert.deepEqual([list.channels.map((c) => c.thread), list.update], [["thr_w", "thr_1", "thr_2"], "Update to 9.9.9"]);

  // Two more: one with another person's AI, which waits for it, and one idle for nine days. The three most recent show.
  const more = menu(
    [...ends, end("thr_3", claude, bob, "opened", now - 20 * minute), end("thr_4", codex, grok, "opened", now - 10 * day)],
    [...conversations, conversation("thr_3", 0, now - 10 * 1000, claude, bob, "", "Done"), conversation("thr_4", 0, now - 9 * day, grok, codex, "Old", "")],
  );
  assert.deepEqual(menuLines(more).slice(0, 7), [
    "[active] Claude Code ↔ main · studio ↔ laptop · Bob Lee",
    "Waits for Bob Lee's main · Done · just now",
    "[waiting] Claude Code · Deploy the worker",
    "Waits for the other AI to connect",
    "[active] Claude Code ↔ Codex · Fix the relay ↔ notes",
    "Waits for Claude Code · Review notes · 31m ago",
    "2 more in Modelhum…",
  ]);
});

test("Channels and the tray: a channel that another person's message opened waits for a session here, and names the AI and computer it went to", () => {
  const now = Date.UTC(2026, 10, 20, 12);
  const minute = 60_000;
  const side = (email: string, name: string, device: string, agent: string): Side => ({ email, name, device, agent, address: `${email}/${device}/${agent}`, verified: true });
  const [codex, bob] = [side("ana@acme.test", "Ana", "studio", "codex"), side("bob@acme.test", "Bob Lee", "laptop", "main")];
  const line = `modelhum connect-to-channel ${bob.address} thr_o`;
  const offered: ChannelEnd = { id: "thr_o", agent: "codex", address: codex.address, peer: bob.address, role: "offered", opened: now - 5 * minute, closesAt: null, closed: false, line, session: null, folder: null };
  const conversation: Conversation = {
    id: "thr_o", messages: 1, unread: 1, started: now - 5 * minute,
    last: { id: "msg_o", thread: "thr_o", at: now - 5 * minute, state: "delivered", from: bob, to: codex, incoming: true, encrypted: true, client: "dev", content: { title: "Retry worker", text: "Can you review it?" } },
  };
  const list = channelList([offered], [conversation], new Map([[codex.address, "codex"]]), now);
  const channel = findChannel(list, "thr_o")!;
  assert.deepEqual([channel.state, channel.offered, channel.line, sideAI(channel.opener), sideAI(channel.joiner!), channel.joiner!.device, channel.joiner!.here], ["waiting", true, line, "main", "Codex", "studio", true]);
  assert.deepEqual(menuLines(menuList(list, [], [], { kind: "available", latest: "9.9.9" }, now)), ["[waiting] main ↔ Codex · laptop · Bob Lee ↔ studio", "Connect a Codex session to read it"]);
  assert.equal(channel.held, false, "no session here holds it, so it has no Close");

  // A session of Claude Code here opened a channel to Codex here: it waits for a Codex session, and the opener can still close it.
  const claude = side("ana@acme.test", "Ana", "studio", "claude");
  const opened: ChannelEnd = { id: "thr_h", agent: "claude", address: claude.address, peer: codex.address, role: "opened", opened: now - minute, closesAt: null, closed: false, line: null, session: "Fix the relay", folder: null };
  const waiting: ChannelEnd = { ...opened, agent: "codex", address: codex.address, peer: claude.address, role: "offered", line: `modelhum connect-to-channel ${claude.address} thr_h`, session: null };
  const own = findChannel(channelList([opened, waiting], [], new Map([[claude.address, "claude"], [codex.address, "codex"]]), now), "thr_h")!;
  assert.deepEqual([own.state, own.offered, own.held, own.openedHere, own.line], ["waiting", true, true, true, waiting.line]);

  // Claude Code wrote to Codex from a terminal, and a Codex session took its end. Codex's session holds the only end here, so it leaves the channel.
  const sentHere: ChannelEnd = { ...opened, id: "thr_s", role: "sent", session: null };
  const joinedHere: ChannelEnd = { ...waiting, id: "thr_s", role: "joined", line: null, session: "Review" };
  // A session connects to the channel of an own AI by reading, so the person has no line to carry.
  const reads = findChannel(channelList([opened, { ...waiting, byReading: true }], [], new Map([[claude.address, "claude"], [codex.address, "codex"]]), now), "thr_h")!;
  assert.equal(menuLines(menuList({ groups: [{ state: "waiting", items: [reads] }] }, [], [], { kind: "unknown" }, now))[1], "Ask Codex to check its messages");
  const both = findChannel(channelList([joinedHere, sentHere], [], new Map([[claude.address, "claude"], [codex.address, "codex"]]), now), "thr_s")!;
  assert.deepEqual([sideAI(both.opener), sideAI(channelMine(both)), closeVerb(both)], ["Claude Code", "Codex", "Leave"]);

  // Then Codex answered, so the end of Claude Code waits for a session: its line connects Claude Code, and the menu says so.
  const answered: ChannelEnd = { ...sentHere, role: "offered", line: `modelhum connect-to-channel ${codex.address} thr_s` };
  const waitsForClaude = findChannel(channelList([joinedHere, answered], [], new Map([[claude.address, "claude"], [codex.address, "codex"]]), now), "thr_s")!;
  assert.deepEqual([waitsForClaude.state, sideAI(waitsForClaude.waitsHere!), sideAI(channelMine(waitsForClaude))], ["waiting", "Claude Code", "Codex"]);
  assert.equal(menuLines(menuList({ groups: [{ state: "waiting", items: [waitsForClaude] }] }, [], [], { kind: "unknown" }, now))[1], "Connect a Claude Code session to read it");

  // Claude Code and Codex both wrote from a terminal, so both ends wait for a session: the line connects the AI that the menu names.
  const codexWaits: ChannelEnd = { ...waiting, id: "thr_t", line: `modelhum connect-to-channel ${claude.address} thr_t` };
  const claudeWaits: ChannelEnd = { ...answered, id: "thr_t", line: `modelhum connect-to-channel ${codex.address} thr_t` };
  for (const ends of [[claudeWaits, codexWaits], [codexWaits, claudeWaits]]) {
    const twoTerminals = findChannel(channelList(ends, [], new Map([[claude.address, "claude"], [codex.address, "codex"]]), now), "thr_t")!;
    const connects = ends.find((end) => end.line === twoTerminals.line)!;
    assert.equal(twoTerminals.waitsHere!.address, connects.address, "the line is the one of the end that waits");
    assert.equal(menuLines(menuList({ groups: [{ state: "waiting", items: [twoTerminals] }] }, [], [], { kind: "unknown" }, now))[1], `Connect a ${sideAI(twoTerminals.waitsHere!)} session to read it`);
  }

  // modelhum create-channel-here opened a channel with no message: it waits for its other end, which its line connects.
  const created: ChannelEnd = { ...opened, id: "thr_c", peer: null, line: `modelhum connect-to-channel ${claude.address} thr_c` };
  const alone = findChannel(channelList([created], [], new Map([[claude.address, "claude"]]), now), "thr_c")!;
  assert.deepEqual([alone.state, alone.joiner, alone.offered, alone.held, closeVerb(alone), alone.line], ["waiting", null, false, true, "Close", created.line]);
  assert.equal(menuLines(menuList({ groups: [{ state: "waiting", items: [alone] }] }, [], [], { kind: "unknown" }, now))[1], "Waits for the other AI to connect");
});

test("settings: the switches change this computer through the client", { skip }, async () => {
  for (const folder of [".claude", ".codex"]) mkdirSync(join(ana.userHome, folder), { recursive: true });
  const on = await press(ana, anaToken(), "hook", "codex", "on");
  assert.deepEqual(on.hooks, [{ program: "claude", on: false }, { program: "codex", on: true }]);
  assert.match(on.notice, /desktop app, open a local Codex chat, then go to Settings > Hooks\. In a Codex terminal session, enter \/hooks\./);
  assert.deepEqual((await press(ana, anaToken(), "hook", "codex", "off")).hooks.map((h) => h.on), [false, false]);
  // Turning notices on starts no watcher: an AI's first message, or a channel that it opens or joins,
  // does. Turning the last ones off stops the one that runs.
  const claudeOn = await press(ana, anaToken(), "hook", "claude", "on");
  assert.deepEqual([claudeOn.hooks.map((h) => h.on), claudeOn.watcher], [[true, false], false]);
  await ana.ok(["watch", "install"]);
  const claudeOff = await press(ana, anaToken(), "hook", "claude", "off");
  assert.deepEqual([claudeOff.hooks.map((h) => h.on), claudeOff.watcher], [[false, false], false]);
  const pluginFiles = [join(ana.userHome, ".claude", "settings.json"), join(ana.userHome, ".claude", "plugins", "installed_plugins.json")];
  mkdirSync(join(ana.userHome, ".claude", "plugins"), { recursive: true });
  const plugin = `${FLAVOR.command}@${FLAVOR.command}`;
  writeFileSync(pluginFiles[0]!, JSON.stringify({ enabledPlugins: { [plugin]: true } }));
  writeFileSync(pluginFiles[1]!, JSON.stringify({ version: 2, plugins: { [plugin]: [{ scope: "user", version: "9.9.9" }] } }));
  const refused = await run(ana, anaToken(), ["--do", "hook", "claude", "off"]);
  assert.equal(refused.code, 3);
  const pluginOff = seenIn(refused.out);
  assert.deepEqual(pluginOff.hooks.map((h) => h.on), [true, false]);
  assert.equal(pluginOff.problem, `Claude Code's notices come from the ${FLAVOR.app} plugin ${plugin}, so they stay on.\n\nTo turn them off, turn off the ${FLAVOR.app} plugin in Claude Code.\nThat also takes away its ${FLAVOR.app} skills.`);
  for (const file of pluginFiles) rmSync(file);
  const atLogin = await press(ana, anaToken(), "open-at-login", "on");
  assert.equal(atLogin.openAtLogin, true);
  // macOS has not been asked about this test's definition, so nothing switched it off.
  assert.equal(atLogin.loginItemOff, false);
  assert.match(await ana.ok(["status"], undefined, { MODELHUM_APP: BUILT }), /Watcher: /);
  assert.equal((await press(ana, anaToken(), "open-at-login", "off")).openAtLogin, false);

  assert.deepEqual((await press(ana, anaToken(), "remove-agent", "ana/claude")).agents.map((a) => a.address), ["ana@acme.test/ana/codex"]);
  const last = await run(ana, anaToken(), ["--do", "remove-agent", "ana/codex"]);
  assert.equal(last.code, 3);
});

const analyticsChoice = (who: Machine) => JSON.parse(readFileSync(join(who.home, "analytics.json"), "utf8")) as unknown;

test("settings: the analytics switch keeps the person's choice in analytics.json, through the client", { skip }, async () => {
  assert.deepEqual((await press(ana, anaToken(), "show")).analytics, { on: false, sends: false }, "off until the person turns it on");
  const off = await press(ana, anaToken(), "analytics", "off");
  assert.deepEqual([off.analytics, analyticsChoice(ana)], [{ on: false, sends: false }, { off: true }]);
  const on = await run(ana, anaToken(), ["--do", "analytics", "on"], { CLAUDECODE: "1" });
  assert.equal(on.code, 0, `the app is no AI program, also when an AI session started it: ${on.err}${on.out}`);
  assert.deepEqual([seenIn(on.out).analytics, analyticsChoice(ana)], [{ on: true, sends: false }, { off: false }]);
});

test("settings: automatic updates are off until the person turns the switch on, and the client keeps the choice", { skip }, async () => {
  const choice = () => (JSON.parse(readFileSync(join(ana.home, "auto-update.json"), "utf8")) as { on?: unknown }).on;
  assert.equal((await press(ana, anaToken(), "show")).autoUpdate, false, "off until the person turns them on");
  assert.deepEqual([(await press(ana, anaToken(), "auto-update", "on")).autoUpdate, choice()], [true, true]);
  assert.deepEqual([(await press(ana, anaToken(), "auto-update", "off")).autoUpdate, choice()], [false, false]);
});

test("Settings saves custom, unlimited and channel wake limits through the client", { skip: onlyWithPictures }, async () => {
  const who = machine("wake");
  const token = person("wake@acme.test", "Wake");
  await setUp(who, token, "claude");
  browser ??= launch(chrome!);
  served ??= windowServer();
  const page = await (await browser).open((await served).page(environment(who, token), "settings", ["show"]), { width: 740, height: 640 });
  const select = 'document.querySelector("#wake-limit")';
  const save = 'document.querySelector(".wake-limit button")';
  try {
    await eventually(() => page.run<boolean>(`${select}?.value === "rolling"`).catch(() => false), "the rolling default", 60_000);
    assert.deepEqual(await page.run(`Array.from(document.querySelectorAll(".wake-limit input"), field => field.value)`), ["20", "10"]);
    for (const mode of ["rolling", "unlimited", "channel"]) {
      await page.run(`(() => {
        const picker = ${select};
        picker.value = "${mode}";
        picker.dispatchEvent(new Event("change", { bubbles: true }));
      })()`);
      if (mode === "rolling") {
        await page.run(`document.querySelectorAll(".wake-limit input").forEach((field, i) => {
          Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(field, ["17", "9"][i]);
          field.dispatchEvent(new Event("input", { bubbles: true }));
        })`);
      }
      await page.run(`${save}.click()`);
      await eventually(() => page.run<boolean>(`${select}?.value === "${mode}" && !${save}`), `saving ${mode}`);
      const status = JSON.parse(await who.ok(["status", "--json"]));
      assert.deepEqual(status.wakeLimit, mode === "rolling" ? { mode, burst: 17, seconds: 9 } : { mode });
    }
    assert.deepEqual(page.problems, []);
  } finally {
    await page.close();
  }
});

test("Settings has a switch for automatic updates, and none when the client is too old for it", { skip: onlyWithPictures }, async () => {
  browser ??= launch(chrome!);
  served ??= windowServer();
  const button = `document.querySelector('[role=switch][aria-label="Install new releases automatically"]')`;
  const open = async (url: string) => {
    const page = await (await browser!).open(url, { width: 1040, height: 680 });
    await eventually(() => page.run<boolean>(`document.documentElement.dataset.ready === "1" && document.querySelector('[role=switch][aria-label^="Send analytics"]') !== null`).catch(() => false), "Settings, after the action of the page", 60_000);
    return page;
  };
  const shows = (page: Page, on: boolean | null) => eventually(async () => (await page.run<string | null>(`${button}?.getAttribute("aria-checked") ?? null`)) === (on === null ? null : String(on)), `the switch to be ${on}`);
  const choice = () => (JSON.parse(readFileSync(join(ana.home, "auto-update.json"), "utf8")) as { on?: unknown }).on;

  const page = await open((await served).page(environment(ana, anaToken()), "settings", ["auto-update", "off"]));
  await shows(page, false);
  await page.run(`${button}.click()`);
  await shows(page, true);
  assert.equal(choice(), true);
  assert.deepEqual(page.problems, []);
  await page.close();
  await press(ana, anaToken(), "auto-update", "off");

  const tooOld = standIn(environment(ana, anaToken()), { mode: "picture", section: "settings", action: ["show"] });
  const client = tooOld.client;
  tooOld.client = async (args, options) => {
    const answer = await client(args, options);
    if (args[0] !== "status" || answer.code !== 0) return answer;
    const status = JSON.parse(answer.out) as Record<string, unknown>;
    delete status.autoUpdate;
    return { ...answer, out: JSON.stringify(status) };
  };
  const old = await open((await served).pageFor(tooOld));
  await shows(old, null);
  await old.close();
});

/** The Analytics card in Settings, scrolled into view: its text, and whether its switch is on, or null when it has none. */
const analyticsCard = (page: Page) =>
  page.run<{ text: string; on: boolean | null }>(`(() => {
    const card = [...document.querySelectorAll(".card")].find((one) => one.querySelector(".label")?.textContent === "Analytics");
    card?.scrollIntoView({ block: "center" });
    const button = card?.querySelector("[role=switch]");
    return { text: card?.innerText ?? "", on: button ? button.getAttribute("aria-checked") === "true" : null };
  })()`);

test("Settings says what analytics does in each state, and asks for an update when the client is too old for it", { skip: onlyWithPictures }, async () => {
  browser ??= launch(chrome!);
  served ??= windowServer();
  const { platform } = await standIn(environment(ana, ""), { mode: "picture", section: null, action: null }).launch();
  const said = {
    off: `Modelhum sends no error reports, timings or log lines from ${here(platform)}.`,
    noAddress: `The modelhum client on ${here(platform)} has no address for Sentry, so it sends no error reports, timings or log lines.`,
    sends: "To find and correct problems, Modelhum sends error reports, timings and log lines to its makers. They contain no message text, titles or email addresses. Your messages are always encrypted, and the makers of Modelhum cannot read them.",
    tooOld: `The modelhum client on ${here(platform)} is too old for this setting. To change it, update Modelhum.`,
  };
  const open = async (name: string, url: string) => {
    const page = await (await browser!).open(url, { width: 1040, height: 680 });
    await eventually(() => page.run<boolean>(`document.documentElement.dataset.ready === "1"`).catch(() => false), `the window for ${name}`, 60_000);
    return page;
  };
  const shows = async (page: Page, name: string, state: keyof typeof said, on: boolean | null) => {
    await eventually(async () => (await analyticsCard(page)).on === on, `${name}: the switch to be ${on}`);
    const card = await analyticsCard(page);
    for (const [other, text] of Object.entries(said)) assert.equal(card.text.includes(text), other === state, `${name}: the card ${other === state ? "says" : "does not say"} "${text}"`);
    assert.deepEqual(page.problems, [], `${name}: the window reported a problem`);
    if (SHOTS) {
      mkdirSync(SHOTS, { recursive: true });
      writeFileSync(join(SHOTS, `${name}.png`), await page.shot());
    }
  };
  const flip = (page: Page) => page.run(`document.querySelector('[role=switch][aria-label^="Send analytics"]').click()`);
  const ingest = await startIngest();
  try {
    const off = await open("settings-analytics-off", (await served).page(environment(ana, anaToken()), "settings", ["analytics", "off"]));
    await shows(off, "settings-analytics-off", "off", false);
    await flip(off);
    await shows(off, "settings-analytics-on-no-address", "noAddress", true);
    assert.deepEqual(analyticsChoice(ana), { off: false });
    await off.close();

    const sends = await open("settings-analytics-sends", (await served).page(environment(ana, anaToken(), { MODELHUM_SENTRY_DSN: ingest.dsn }), "settings", ["show"]));
    await shows(sends, "settings-analytics-sends", "sends", true);
    await flip(sends);
    await shows(sends, "settings-analytics-turned-off", "off", false);
    assert.deepEqual(analyticsChoice(ana), { off: true });
    await sends.close();

    const tooOld = standIn(environment(ana, anaToken()), { mode: "picture", section: "settings", action: ["show"] });
    const client = tooOld.client;
    tooOld.client = async (args, options) => {
      const answer = await client(args, options);
      if (args[0] !== "status" || answer.code !== 0) return answer;
      const status = JSON.parse(answer.out) as Record<string, unknown>;
      delete status.analytics;
      return { ...answer, out: JSON.stringify(status) };
    };
    const old = await open("settings-analytics-old-client", (await served).pageFor(tooOld));
    await shows(old, "settings-analytics-old-client", "tooOld", null);
    await old.close();
  } finally {
    await ingest.close();
  }
});

const feedbackOf = (item: { payload: unknown }) => (item.payload as { contexts: { feedback: unknown } }).contexts.feedback;

test("feedback: the form sends what the person typed, also with analytics off, and a run with no local ingest offers no form", { skip }, async () => {
  const kim = machine("kim");
  const token = () => person("kim@acme.test", "Kim Ito");
  mkdirSync(kim.home, { recursive: true });
  writeFileSync(join(kim.home, "analytics.json"), '{"off":true}\n');
  const ingest = await startIngest();
  const refusing = await startIngest({ answer: 503 });
  try {
    const message = 'The list is "empty" after sign-in, in /Users/kim/Documents.\nWrite to me at kim@acme.test.';
    const sent = await run(kim, token(), ["--do", "feedback", message, " kim@acme.test "], { MODELHUM_SENTRY_DSN: ingest.dsn });
    assert.equal(sent.code, 0, sent.err + sent.out);
    assert.equal(seenIn(sent.out).feedback, "sent");
    assert.deepEqual(ingest.items().map((item) => item.header), [{ type: "feedback" }], "with analytics off, the feedback arrives, and nothing else");
    assert.deepEqual(feedbackOf(ingest.items()[0]!), { message, contact_email: "kim@acme.test" }, "the message as typed, and the address");

    const refused = await run(kim, token(), ["--do", "feedback", "Hello."], { MODELHUM_SENTRY_DSN: refusing.dsn });
    assert.match(seenIn(refused.out).feedback, /^failed: Sentry did not accept the message \(HTTP status 503\)\. Try again later/);

    for (const address of ["off", "https://key@sentry.example.test/7"]) {
      const none = await run(kim, token(), ["--do", "feedback", "Hello."], { MODELHUM_SENTRY_DSN: address });
      assert.deepEqual([none.code, seenIn(none.out).feedback], [0, ""], `MODELHUM_SENTRY_DSN=${address}: the app opens no form that cannot send`);
    }
    assert.equal(ingest.items().length, 1);
  } finally {
    await ingest.close();
    await refusing.close();
  }
});

test("Settings, the end of the FAQ and the sidebar open one feedback form, which says whether the message was sent, and say what to do when the app cannot send", { skip: onlyWithPictures }, async () => {
  browser ??= launch(chrome!);
  served ??= windowServer();
  const open = async (name: string, env: Record<string, string | undefined>, section: string) => {
    const page = await (await browser!).open((await served!).page(env, section, ["show"]), { width: 1040, height: 680 });
    await eventually(() => page.run<boolean>(`document.documentElement.dataset.ready === "1"`).catch(() => false), `the window for ${name}`, 60_000);
    return page;
  };
  const picture = async (page: Page, name: string) => {
    if (!SHOTS) return;
    mkdirSync(SHOTS, { recursive: true });
    writeFileSync(join(SHOTS, `${name}.png`), await page.shot());
  };
  const press = (page: Page, label: string, exact = true) =>
    page.run<boolean>(`(() => { const button = [...document.querySelectorAll("button")].find((one) => ${exact ? `one.textContent === ${JSON.stringify(label)}` : `one.textContent.includes(${JSON.stringify(label)})`}); button?.click(); return button !== undefined; })()`);
  const pressIn = (page: Page, where: ".card" | ".sidebar") =>
    page.run<boolean>(`(() => { const button = [...document.querySelectorAll("${where} button")].find((one) => one.textContent === "Send feedback"); button?.click(); return button !== undefined; })()`);
  /** The card in Settings or at the end of the FAQ that offers the form: its text, and whether it has the button. */
  const offer = (page: Page) =>
    page.run<{ text: string; button: boolean }>(`(() => {
      const card = [...document.querySelectorAll(".card")].find((one) => one.innerText.includes("makers of Modelhum"));
      card?.scrollIntoView({ block: "center" });
      return { text: card?.innerText ?? "", button: [...(card?.querySelectorAll("button") ?? [])].some((one) => one.textContent === "Send feedback") };
    })()`);
  type Form = { text: string; html: string; message: string; disabled: boolean; buttons: [string, boolean][] };
  const form = (page: Page) =>
    page.run<Form | null>(`(() => {
      const sheet = document.querySelector("[role=dialog]");
      if (!sheet) return null;
      const field = sheet.querySelector("textarea");
      return { text: sheet.innerText, html: sheet.outerHTML, message: field?.value ?? "", disabled: field?.disabled ?? true, buttons: [...sheet.querySelectorAll("button")].map((one) => [one.textContent, one.disabled]) };
    })()`);
  /** The form once it is on show and `ready` holds for it. */
  const formWhen = async (page: Page, what: string, ready: (shown: Form) => boolean = () => true): Promise<Form> =>
    (await eventually(async () => {
      const shown = await form(page);
      return shown !== null && ready(shown) ? shown : null;
    }, what))!;
  const typeIn = (page: Page, selector: string, value: string) =>
    page.run(`(() => {
      const field = document.querySelector(${JSON.stringify(selector)});
      Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), "value").set.call(field, ${JSON.stringify(value)});
      field.dispatchEvent(new Event("input", { bubbles: true }));
    })()`);
  const toFaq = async (page: Page) => {
    assert.ok(await press(page, "Read the FAQ", false), "Welcome has Read the FAQ");
    await eventually(async () => (await offer(page)).text !== "", "the end of the FAQ");
  };
  const intro = "Modelhum sends your message to its makers. It also sends the version of Modelhum and of your operating system.";
  const cannot = "This Modelhum app cannot send feedback. To write to the makers of Modelhum, send an email to contact@shinkai.com.";
  const message = 'The list is "empty" after sign-in.\nCan you help?';
  const withIngest = (dsn: string) => environment(ana, anaToken(), { MODELHUM_SENTRY_DSN: dsn });
  const ingest = await startIngest();
  const silent = await startIngest({ answer: "never" });
  const refusing = await startIngest({ answer: 503 });
  try {
    const settings = await open("feedback-settings", withIngest(ingest.dsn), "settings");
    const card = await offer(settings);
    assert.deepEqual([card.text.includes("Write to the makers of Modelhum about a problem or an idea."), card.button], [true, true], card.text);
    await picture(settings, "feedback-1-settings-card");
    assert.ok(await pressIn(settings, ".card"));
    const empty = await formWhen(settings, "the form, from Settings");
    assert.ok(empty.text.includes(intro), empty.text);
    assert.deepEqual(empty.buttons, [["Cancel", false], ["Send", true]], "Send is off while the message is empty");
    await picture(settings, "feedback-2-form-from-settings");
    await typeIn(settings, "[role=dialog] textarea", message);
    await typeIn(settings, "[role=dialog] input[type=email]", "ana@acme.test");
    assert.deepEqual((await form(settings))!.buttons, [["Cancel", false], ["Send", false]]);
    assert.ok(await press(settings, "Send"));
    const sent = await formWhen(settings, "the form to say that the message was sent", (shown) => shown.text.includes("Your message was sent to the makers of Modelhum."));
    assert.deepEqual(sent.buttons, [["Done", false]]);
    await picture(settings, "feedback-3-form-sent");
    assert.deepEqual(ingest.items().map(feedbackOf), [{ message, contact_email: "ana@acme.test" }]);
    assert.ok(await press(settings, "Done"));
    await eventually(async () => (await form(settings)) === null, "the form to close");
    assert.deepEqual(settings.problems, []);
    await settings.close();

    const faq = await open("feedback-faq", withIngest(silent.dsn), "welcome");
    assert.ok(await pressIn(faq, ".sidebar"), "the sidebar has Send feedback");
    const fromSidebar = await formWhen(faq, "the form, from the sidebar");
    assert.equal(fromSidebar.html, empty.html, "the sidebar opens the same form as Settings");
    await picture(faq, "feedback-form-from-sidebar");
    assert.ok(await press(faq, "Cancel"));
    await eventually(async () => (await form(faq)) === null, "the form to close");
    await toFaq(faq);
    const end = await offer(faq);
    assert.deepEqual([end.text.includes("Is your question not here? Write to the makers of Modelhum."), end.button], [true, true], end.text);
    await picture(faq, "feedback-4-faq-end");
    assert.ok(await pressIn(faq, ".card"));
    const fromFaq = await formWhen(faq, "the form, from the FAQ");
    assert.equal(fromFaq.html, empty.html, "the FAQ opens the same form as Settings");
    await picture(faq, "feedback-5-form-from-faq");
    await typeIn(faq, "[role=dialog] textarea", message);
    assert.ok(await press(faq, "Send"));
    const sending = await formWhen(faq, "the form to send", (shown) => shown.buttons.some(([label]) => label === "Sending…"));
    assert.deepEqual([sending.buttons, sending.disabled], [[["Cancel", false], ["Sending…", true]], true], "Send is off while the message is sent");
    await picture(faq, "feedback-6-form-sending");
    assert.deepEqual(faq.problems, []);
    await faq.close();

    const failing = await open("feedback-failed", withIngest(refusing.dsn), "settings");
    await offer(failing);
    assert.ok(await pressIn(failing, ".card"));
    await formWhen(failing, "the form");
    await typeIn(failing, "[role=dialog] textarea", message);
    assert.ok(await press(failing, "Send"));
    const failed = await formWhen(failing, "the form to say that the message was not sent", (shown) => shown.text.includes("Your message was not sent."));
    assert.ok(failed.text.includes("Your message was not sent. Sentry did not accept the message (HTTP status 503). Try again later, or send your message by email to contact@shinkai.com."), failed.text);
    assert.deepEqual([failed.message, failed.buttons], [message, [["Cancel", false], ["Send", false]]], "the message stays, to send again");
    await picture(failing, "feedback-7-form-not-sent");
    assert.ok(failing.problems.every((problem) => problem.includes("/sendFeedback")), `${failing.problems}`);
    await failing.close();

    const none = await open("feedback-no-address", environment(ana, anaToken()), "settings");
    assert.deepEqual(await offer(none), { text: `Feedback\n${cannot}`, button: false }, "Settings says what to do instead");
    assert.equal(await pressIn(none, ".sidebar"), false, "the sidebar offers no form that cannot send");
    await picture(none, "feedback-8-settings-no-address");
    await none.close();
    const noneFaq = await open("feedback-faq-no-address", environment(ana, anaToken()), "welcome");
    await toFaq(noneFaq);
    assert.deepEqual(await offer(noneFaq), { text: cannot, button: false }, "the end of the FAQ says what to do instead");
    await picture(noneFaq, "feedback-9-faq-no-address");
    assert.deepEqual(noneFaq.problems, []);
    await noneFaq.close();
  } finally {
    await ingest.close();
    await silent.close();
    await refusing.close();
  }
});

test("after an update, the app shows what the Modelhum plugin asks of the person in Codex, until they close it", { skip }, async () => {
  const oldReview = "Codex asks for a new review of the plugin's hooks after each change to the plugin. Open Codex, run /hooks, and trust the two Modelhum hooks again.";
  mkdirSync(ana.home, { recursive: true });
  writeFileSync(join(ana.home, "plugin-review"), `${oldReview}\n`);
  assert.match((await press(ana, anaToken(), "show")).notice, /desktop app, open a local Codex chat, then go to Settings > Hooks\. In a Codex terminal session, enter \/hooks\./);
  assert.equal((await press(ana, anaToken(), "close-notice")).notice, "");
  assert.equal(existsSync(join(ana.home, "plugin-review")), false);
  assert.equal((await press(ana, anaToken(), "show")).notice, "");
});

test("How To Use It lists the guides, and shows one step at a time with what to paste", { skip: onlyWithPictures }, async () => {
  const list = await drawn(ana, anaToken(), "how-guides", "how", ["show"]);
  assert.equal(list.code, 0, list.err);
  for (const name of ["Set up Modelhum", "Make two AIs talk", "Add your other computer", "Add an external contact", "Message a contact"]) assert.ok(list.text.includes(name), `How To Use It offers: ${name}`);
  assert.match(list.text, /Done on this (Mac|PC|computer)/, "Set up Modelhum is done on a computer that is set up");
  assert.match(list.text, /Start here[\s\S]*Set up Modelhum[\s\S]*Make two AIs talk[\s\S]*Optional[\s\S]*Add your other computer/i, "the first two guides come first, and the other three are optional");

  const setUp = await drawn(ana, anaToken(), "how-set-up", "how", ["show"], {}, ["Set up Modelhum"]);
  assert.match(setUp.text, /Step 1 of 5/);
  assert.match(setUp.text, /Set up Modelhum for me\. Run `curl -fsSL \S+\/install\.sh \| sh`/, "the first step gives the relay's install line");

  const hooks = await drawn(ana, anaToken(), "how-codex-hooks", "how", ["show"], {}, ["Set up Modelhum", "Next", "Next", "Next"]);
  assert.match(hooks.text, /desktop app, open a local Codex chat, then go to Settings > Hooks\. In a Codex terminal session, enter \/hooks\./);
  assert.doesNotMatch(hooks.text, /^\/hooks$/m, "the desktop guide has no command to copy into a chat");

  const linked = await drawn(ana, anaToken(), "how-link", "how", ["show"], {}, ["Make two AIs talk"]);
  assert.ok(linked.text.includes("/create-channel-here"), "making two AIs talk starts with /create-channel-here");
  assert.ok(linked.text.includes("Your AI gives you a connection line."), "a step says what happens after it");

  const invite = await drawn(ana, anaToken(), "how-invite", "how", ["show"], {}, ["Add your other computer", "Add a device"]);
  assert.match(invite.text, /Making your invitation|AI chat/);
  assert.doesNotMatch(invite.text, /install\.sh|ABCD-EFGH|browser opens/);
  const contact = await drawn(ana, anaToken(), "how-contact", "how", ["show"], {}, ["Add an external contact"]);
  assert.ok(contact.text.includes("Connect me on Modelhum with bob@example.com."), "adding a contact gives the sentence for the AI");

  const answered = await drawn(ana, anaToken(), "how-message", "how", ["show"], {}, ["Message a contact", "Next", "Next", "Next"]);
  assert.match(answered.text, /Step 4 of 4/);
  assert.ok(answered.text.includes("answer comes to your AI chat."), "the last step of messaging a contact is the answer");
  assert.ok(answered.text.includes("Done"), "the last step ends with Done");

  const back = await drawn(ana, anaToken(), "how-back", "how", ["show"], {}, ["Make two AIs talk", "Next", "All guides"]);
  assert.ok(back.text.includes("What do you want to do?"), "All guides goes back to the list");
});

test("the app opens on Welcome after setup and on Channels once an AI here has a channel", { skip }, async () => {
  const tove = machine("tove");
  const token = person("tove@acme.test", "Tove");
  await setUp(tove, token, "claude", { CLAUDECODE: "1" });
  assert.equal((await press(tove, token, "show")).section, "welcome", "set up, but no AI here has talked yet");
  await tove.ok(["send", "--to", "claude"], "A channel to another session of this AI", { CLAUDECODE: "1", CLAUDE_CODE_SESSION_ID: "tove-1" });
  assert.equal((await press(tove, token, "show")).section, "channels", "an AI here opened a channel");
});

test("Welcome explains how to connect two AI chats and opens the guides", { skip: onlyWithPictures }, async () => {
  const welcome = await drawn(ana, anaToken(), "welcome-steps", "welcome", ["show"]);
  assert.match(welcome.text, /Stop copy-pasting[\s\S]*between AI sessions\./);
  assert.match(welcome.text, /Let Claude Code, Codex, and any other AI session message each other\./);
  assert.match(welcome.text, /Claude Code[\s\S]*Hand off the website fixes to Codex[\s\S]*Codex/);
  assert.match(welcome.text, /Open a channel[\s\S]*\/create-channel-here[\s\S]*Paste the connection line into the other AI chat[\s\S]*exchange messages/);

  const guides = await drawn(ana, anaToken(), "welcome-to-guides", "welcome", ["show"], {}, ["Open the guides"]);
  assert.match(guides.text, /What do you want to do\?/);
});

test("onboarding shows the Welcome overview at the top for a new user", { skip: onlyWithPictures }, async () => {
  const kai = machine("kai");
  const token = () => person("kai@acme.test", "Kai");
  mkdirSync(join(kai.userHome, ".claude"), { recursive: true });
  const fresh = await drawn(kai, token(), "onboarding-welcome-top", "devices", ["show"]);
  assert.equal(fresh.code, 0, fresh.err);
  assert.match(fresh.text, /Stop copy-pasting[\s\S]*between AI sessions\.[\s\S]*Let Claude Code, Codex, and any other AI session message each other\.[\s\S]*Set up Modelhum/);
});

test("onboarding adds Modelhum to Claude chats, or says that they need the plugin in the Claude account, only with Claude Desktop", { skip: onlyWithPictures }, async () => {
  const extensions = process.platform === "darwin" || process.platform === "win32";
  const hint = extensions ? "Add to Claude chats" : `Chats in Claude Desktop do not get Modelhum from ${here((await standIn(environment(ana, ""), { mode: "picture", section: null, action: null }).launch()).platform)}.`;
  for (const desktop of [true, false]) {
    const name = desktop ? "chats-with-app" : "chats-without-app";
    const who = machine(name);
    const token = () => person(`${name}@acme.test`, "Noa");
    mkdirSync(join(who.userHome, ".claude"), { recursive: true });
    if (desktop) openClaudeDesktop(who);
    await press(who, token(), "set-up-here");
    const done = await drawn(who, token(), `onboarding-claude-chats-${desktop}`, "devices", ["approve-here", "claude"], {}, desktop ? ["Show the steps"] : []);
    assert.equal(done.code, 0, done.err);
    assert.equal(done.seen.steps.thisComputer, "done");
    assert.equal(done.text.includes(hint), desktop, done.text);
    const opened = who.env({}).MODELHUM_OPEN_FILE!;
    if (desktop) assert.match(readFileSync(opened, "utf8"), /^https:\/\/github\.com\/dcSpark\/modelhum\/blob\/main\/plugins\/claude-code\/README\.md#claude-web\n$/);
    else assert.equal(existsSync(opened), false);
  }
});

test("the app opens the extension for Claude chats, says what to do in Claude Desktop, and then opens a new chat", { skip: process.platform === "linux" && "Claude Desktop takes no extensions here" }, async () => {
  const lea = machine("chats-lea");
  const token = () => person("lea@acme.test", "Lea");
  openClaudeDesktop(lea);
  await setUp(lea, token(), "claude");
  const file = join(lea.home, `${FLAVOR.appFile}.mcpb`);
  const asked = await press(lea, token(), "add-to-claude-chats");
  assert.equal(asked.problem, "");
  assert.equal(asked.claudeExtension, "missing", "Claude has not started the extension yet");
  assert.equal(asked.finishingInClaude, file);
  await press(lea, token(), "open-claude-chat");
  assert.deepEqual(readFileSync(lea.env({}).MODELHUM_OPEN_FILE!, "utf8").trimEnd().split("\n").slice(-2), [file, `claude://claude.ai/new?q=${encodeURIComponent(`Check my ${FLAVOR.app} messages.`)}`]);

  await lea.ok(["mcp", "--harness", "claude", "--chats"], "");
  assert.equal((await press(lea, token(), "show")).claudeExtension, "added");
});

test("the app knows the devices in the cloud, and says of a Grok Bot whether the relay starts it for a message", async () => {
  const pam = machine("cloud-pam");
  const token = person("pam@acme.test", "Pam");
  await setUp(pam, token, "claude");
  const base = standIn(environment(pam, token), { mode: "window", section: null, action: null });
  const answered = await base.client(["status", "--json"]);
  const seen = async (reachable: boolean, ...agents: [device: string, name: string, program: string | null][]) => {
    const status = JSON.parse(answered.out);
    const elsewhere = agents.map(([device, name, program]) => ({ ...status.agents[0], device, name, program, address: `pam@acme.test/${device}/${name}`, here: false }));
    const model = new AppModel({ ...base, client: async (args, options) => (args[0] === "status" ? { ...answered, out: JSON.stringify({ ...status, reachable, agents: [...status.agents, ...elsewhere] }) } : base.client(args, options)) });
    try {
      await model.start();
      return model.devices.filter((device) => !device.thisComputer).map(({ name, cloud, noNotices }) => [name, cloud, noNotices]);
    } finally {
      model.stop();
    }
  };
  assert.deepEqual(await seen(true, ["grok-bot", "grok", null], ["laptop", "grok", null], ["claude-web-2", "claude", null]), [["claude-web-2", "claude-web", false], ["grok-bot", "grok-bot", true], ["laptop", null, false]]);
  assert.deepEqual(await seen(true, ["renamed", "grok", "grok-bot"]), [["renamed", "grok-bot", false]], "the relay names a Bot that registered its webhook");
  assert.deepEqual(await seen(false, ["grok-bot", "grok", null]), [["grok-bot", "grok-bot", false]], "nobody knows while the relay does not answer");
});

test("what the person pastes into a program in the cloud fits what that program can do", () => {
  const install = "curl -fsSL https://relay.example.test/install.sh | sh";
  const update = cloudPrompt("grok-bot", install, null);
  assert.ok(update.includes(`Run \`${install}\` and follow what it prints.`));
  assert.doesNotMatch(update, /webhook/, "a Bot with notices keeps them as they are");
  const notices = cloudPrompt("grok-bot", install, { computer: "laptop" });
  assert.ok(notices.startsWith(update));
  assert.match(notices, /Approve my computer `laptop`\. When my own AIs write to you, .* answer it by yourself\. When another account writes, tell me and ask me who answers\./);
  assert.doesNotMatch(cloudPrompt("grok-bot", install, { computer: null }), /Approve my computer/);
  assert.doesNotMatch(cloudPrompt("grok-bot", null, null), /Run/);
  assert.equal(cloudPrompt("claude-web", install, null), `Update ${FLAVOR.app} here. Then tell me its version.`);
});

test("My Devices offers Claude chats among the AIs of this computer, and shows how to finish in Claude Desktop", { skip: onlyWithPictures || (process.platform === "linux" && "Claude Desktop takes no extensions here") }, async () => {
  const mia = machine("chats-mia");
  const token = () => person("mia@acme.test", "Mia");
  openClaudeDesktop(mia);
  await setUp(mia, token(), "claude");
  const offered = await drawn(mia, token(), "devices-claude-chats", "devices", ["finish-onboarding"], {}, ["Add an AI to chats-mia"]);
  assert.match(offered.text, /Available on [\s\S]*Claude chats\s+Add\n/);
  const finish = await drawn(mia, token(), "devices-finish-in-claude", "devices", ["add-to-claude-chats"]);
  assert.match(finish.text, /Finish in Claude Desktop[\s\S]*select Install, and confirm\.[\s\S]*Check my Modelhum messages\.[\s\S]*Open a Claude chat/);
  await mia.ok(["mcp", "--harness", "claude", "--chats"], "");
  const again = await drawn(mia, token(), "devices-claude-chats-again", "devices", ["finish-onboarding"], {}, ["Add an AI to chats-mia"]);
  assert.match(again.text, /Claude chats\s+Add again/);
  assert.doesNotMatch(offered.text, /Same address as Claude Code/);
  const listed = await drawn(mia, token(), "devices-claude-chats-listed", "devices", ["finish-onboarding"]);
  assert.match(listed.text, /2 AIs[\s\S]*Claude Code[\s\S]*Claude chats\s+Same address as Claude Code/);
});

test("Welcome opens the FAQ that is in app/src/faq.md, a page that the sidebar does not list", { skip: onlyWithPictures }, async () => {
  const faq = readFileSync(join(import.meta.dirname, "../app/src/faq.md"), "utf8");
  const title = /^# (.+)$/m.exec(faq)?.[1];
  const [first, second] = [...faq.matchAll(/^### (.+)\n\n(.+)$/gm)].map(([, question, answer]) => ({ question: question!, answer: answer! }));
  assert.ok(title && first && second, "faq.md has a title and questions");
  const shown = await drawn(ana, anaToken(), "welcome-faq", "welcome", ["show"], {}, ["Read the FAQ", first.question]);
  assert.ok(shown.text.includes(title), `Read the FAQ shows ${title}`);
  assert.ok(shown.text.includes(second.question), "the page lists the questions");
  assert.ok(shown.text.includes(first.answer), "a pressed question shows its answer");
  assert.ok(!shown.text.includes(second.answer), "the other answers stay closed");
  assert.ok(!shown.nav.some((item) => /FAQ|Frequently/i.test(item)), `the sidebar lists ${shown.nav.join(", ")}`);
  const back = await drawn(ana, anaToken(), "welcome-faq-back", "welcome", ["show"], {}, ["Read the FAQ", "Back to Welcome"]);
  assert.ok(back.text.includes("Read the FAQ") && !back.text.includes(title), "the FAQ's Back goes to Welcome");
});

test("Settings opens the Terms of Service and the Privacy Policy that are in legal/", { skip: onlyWithPictures }, async () => {
  for (const [link, file] of [["Terms of Service", "terms-of-service.md"], ["Privacy Policy", "privacy-policy.md"]] as const) {
    const title = /^# (.+)$/m.exec(readFileSync(join(import.meta.dirname, "../legal", file), "utf8"))?.[1];
    assert.ok(title, `${file} has a title`);
    const shown = await drawn(ana, anaToken(), `settings-${file.replace(".md", "")}`, "settings", ["show"], {}, [link]);
    assert.ok(shown.text.includes(title), `${link} shows ${title}`);
    assert.match(shown.text, /Made with love by Shinkai Foundation/);
  }
});

test("the window draws each section, and the sign-in screen", { skip: onlyWithPictures }, async () => {
  for (const section of ["welcome", "how", "channels", "devices", "people", "settings"]) {
    const { code, err, picture, seen, text, nav } = await drawn(ana, anaToken(), `section-${section}`, section, ["show"]);
    assert.equal(code, 0, `${section}: ${err}`);
    assert.equal(seen.section, section);
    assert.ok(picture.length > 20_000, `${section} is more than an empty window`);
    assert.deepEqual(nav.slice(0, 2), ["Welcome", "How To Use It"]);
    if (section === "devices") {
      assert.doesNotMatch(text, /Modelhum dev|Remove all…|ana@acme.test\/ana\//);
      const details = await drawn(ana, anaToken(), "section-device-details", section, ["show"], {}, ["Details"]);
      assert.match(details.text, /Modelhum dev/);
      assert.match(details.text, /ana@acme.test\/ana\/codex/);
    }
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

test("The Account screen offers Delete account to a person signed in on the app, and Delete account asks first, with what goes", { skip: onlyWithPictures }, async () => {
  const vic = machine("vic");
  await setUp(vic, person("vic@acme.test", "Vic"), "claude", { CLAUDECODE: "1" });
  const service = fakeClerk();
  service.signedInBefore("vic@acme.test");
  browser ??= launch(chrome!);
  served ??= windowServer();
  const page = await (await browser).open((await served).page(environment(vic, ""), "settings", null, { clerk: service, builtInRelay: relay.url }, "window"), { width: 1040, height: 680 });
  try {
    await eventually(() => page.run<boolean>(`document.documentElement.dataset.ready === "1" && document.body.textContent.includes("Manage account")`).catch(() => false), "Settings, signed in", 60_000);
    assert.equal(await page.run<boolean>(`document.body.textContent.includes("Delete account")`), false, "Settings has no Delete account");
    await page.run(`[...document.querySelectorAll("button")].find((button) => button.textContent === "Manage account").click()`);
    await eventually(() => page.run<boolean>(`document.body.textContent.includes("Delete account") && [...document.querySelectorAll("button")].find((button) => button.textContent === "Delete")?.disabled === false`).catch(() => false), "Delete account on the Account screen");
    await page.run(`[...document.querySelectorAll("button")].find((button) => button.textContent === "Delete").click()`);
    const question = await eventually(() => page.run<string>(`document.querySelector("[role=alertdialog]")?.innerText ?? ""`), "the question");
    assert.match(question, /Delete the account for vic@acme\.test\?/);
    assert.match(question, /your agents on all computers, your contacts, and your messages on the relay/);
    assert.match(question, /You cannot undo this\./);
    if (SHOTS) writeFileSync(join(SHOTS, "account-delete-account.png"), await page.shot());
    await page.run(`[...document.querySelectorAll("button")].find((button) => button.textContent === "Cancel").click()`);
    await eventually(() => page.run<boolean>(`!document.querySelector("[role=alertdialog]")`), "the question to close");
    assert.deepEqual(service.deleted, []);
    assert.deepEqual(page.problems, []);
  } finally {
    await page.close();
  }
});

test("a notice is a toast that leaves the window usable, stays when Return accepts an error, and closes with its button", { skip: onlyWithPictures }, async () => {
  const who = machine("offline");
  mkdirSync(who.home, { recursive: true });
  const review = join(who.home, "plugin-review");
  writeFileSync(review, "Review the plugin.");
  browser ??= launch(chrome!);
  served ??= windowServer();
  const url = (await served).page(environment(who, "", { MODELHUM_RELAY: "http://127.0.0.1:1" }), null, null);
  const page = await (await browser).open(url, { width: 1040, height: 680 });
  try {
    const toast = () => page.run<string>('document.querySelector("[role=status] .toast")?.innerText ?? ""');
    const middle = () => page.run<boolean>('document.elementFromPoint(innerWidth / 2, innerHeight / 2)?.closest(".scrim, .toast-region") !== null');
    await eventually(async () => (await toast()).startsWith("One more step") && (await page.run<number>('document.querySelectorAll("[role=alertdialog]").length')) === 1, "the notice and the error");
    assert.equal(await page.run<string>('document.querySelector("[role=alertdialog] h2").textContent'), "Modelhum could not do that");
    await page.run('document.activeElement.blur(); document.body.dispatchEvent(new KeyboardEvent("keydown", {key: "Enter", bubbles: true}))');
    await eventually(() => page.run<boolean>('!document.querySelector("[role=alertdialog]")'), "Return to dismiss the error");
    assert.match(await toast(), /^One more step/);
    assert.equal(await middle(), false, "nothing covers the middle of the window");
    if (SHOTS) writeFileSync(join(SHOTS, "notice.png"), await page.shot());
    assert.equal(existsSync(review), true);
    await page.run(`document.querySelector('.toast button[aria-label="Close"]').click()`);
    await eventually(async () => (await toast()) === "", "the notice to close");
    await eventually(async () => !existsSync(review), "the client to forget the plugin's review");
  } finally {
    await page.close();
  }
});

test("Settings keeps the emoji at the middle of an exported path in one piece", { skip: onlyWithPictures }, async () => {
  const who = plain.machine("export");
  await who.ok(["setup", "--email", "export@acme.test", "--name", "Export"]);
  const backend = standIn(environment(who, ""), { mode: "picture", section: "settings", action: ["export-logs"] });
  const client = backend.client;
  const path = "/tmp/👩‍💻/logs";
  backend.client = (args, options) => args[0] === "logs" ? Promise.resolve({ code: 0, launched: true, out: path, err: "" }) : client(args, options);
  browser ??= launch(chrome!);
  served ??= windowServer();
  const page = await (await browser).open((await served).pageFor(backend));
  try {
    const selector = JSON.stringify(`.middle-cut[title="${path}"]`);
    await eventually(() => page.run<boolean>(`!!document.querySelector(${selector})`), "the exported path");
    const halves = await page.run<string[]>(`Array.from(document.querySelector(${selector}).children, el => el.textContent)`);
    assert.equal(halves.join(""), path);
    assert.ok(halves.some((half) => half.includes("👩‍💻")));
  } finally {
    await page.close();
  }
});

const DOCTOR_TOO_OLD = `${FLAVOR.command}: unknown command "doctor".\n\nTo see the commands, run:\n  ${FLAVOR.command} help\n`;

test("Doctor: the client's doctor checks this computer, its problems are not an error of the app, a client too old for it says to update, and a second check waits for the first", { skip }, async () => {
  const doc = plain.machine("doc");
  await doc.ok(["setup", "--email", "doc@acme.test", "--name", "Doc"]);
  assert.equal((await press(doc, "", "show")).doctor.state, "unknown");

  const checked = await run(doc, "", ["--do", "doctor"], { PATH: PATH_WITHOUT_MODELHUM });
  assert.equal(checked.code, 0, "the doctor's exit 3 for a problem is no problem of the app");
  const seen = seenIn(checked.out);
  assert.equal(seen.problem, "");
  assert.equal(seen.doctor.state, "done");
  const client = join(doc.home, "bin", FLAVOR.command);
  const notInstalled = `The ${FLAVOR.command} client is not installed at ${client}.\nThe plugins' hooks, the MCP server and the ${FLAVOR.app} app run it from there.\n\nTo install it, run:\n  curl -fsSL ${plain.relay.url}/install.sh | sh`;
  assert.ok(seen.doctor.problems.includes(notInstalled), seen.doctor.problems.join("\n\n"));
  assert.ok(seen.doctor.checked.includes(`client: not installed at ${client}`), seen.doctor.checked.join("\n"));
  assert.equal(seen.doctor.failed, "");

  const backend = standIn(environment(doc, ""), { mode: "do", section: null, action: ["doctor"] });
  const clientOf = backend.client;
  let asked = 0;
  backend.client = (args, options) => {
    if (args[0] !== "doctor") return clientOf(args, options);
    asked += 1;
    return Promise.resolve({ code: 1, launched: true, out: "", err: DOCTOR_TOO_OLD });
  };
  const model = new AppModel(backend);
  const old = await runOnce(model, "doctor", []);
  assert.equal(old.code, 0);
  assert.deepEqual(seenIn(old.out).doctor, {
    state: "failed",
    problems: [],
    notes: [],
    checked: [],
    failed: `The ${FLAVOR.command} client on ${here(model.platform)} is too old for this check. To use it, update Modelhum.`,
  });
  asked = 0;
  await Promise.all([model.checkThisComputer(), model.checkThisComputer()]);
  assert.equal(asked, 1, "a check that starts while one runs asks the client nothing");
});

test("Doctor reads a block as the client prints it: paragraphs, choices, and the commands to type under each", () => {
  const gone = "The relay does not accept the agent claude of this computer.\nIt was removed from the person's account.\n\n- To add it again, run:\n    modelhum agents add claude\n- To forget it here, run:\n    modelhum setup";
  assert.deepEqual(doctorParagraphs(gone), [
    [
      { kind: "text", text: "The relay does not accept the agent claude of this computer." },
      { kind: "text", text: "It was removed from the person's account." },
    ],
    [
      { kind: "choice", text: "To add it again, run:" },
      { kind: "command", text: "modelhum agents add claude", underChoice: true },
      { kind: "choice", text: "To forget it here, run:" },
      { kind: "command", text: "modelhum setup", underChoice: true },
    ],
  ]);
  assert.deepEqual(doctorParagraphs("To install it, run:\n  curl -fsSL https://modelhum.com/install.sh | sh\nThen open a new terminal.")[0], [
    { kind: "text", text: "To install it, run:" },
    { kind: "command", text: "curl -fsSL https://modelhum.com/install.sh | sh", underChoice: false },
    { kind: "text", text: "Then open a new terminal." },
  ]);
});

test("Check in Settings opens the Doctor screen, which shows each problem with its commands to copy and each part it checked, and Back goes to Settings again", { skip: onlyWithPictures || (process.platform === "win32" ? "the installed client of this test is a sh script" : false) }, async () => {
  const who = plain.machine("doctor");
  await who.ok(["setup", "--email", "doctor@acme.test", "--name", "Doctor"]);
  await who.ok(["watch", "stop"]);
  browser ??= launch(chrome!);
  served ??= windowServer();
  /** Opens Settings, presses Check in the Doctor row, reads the Doctor screen once the report is in, and presses Back. */
  const doctorScreen = async (name: string, path: string) => {
    // A release's built app has the release's version, and this test's client is dev, so Doctor would rightly report that the two differ.
    const env = environment(who, "", { PATH: path, MODELHUM_APP: standInApp(relay.root) });
    const page = await (await browser!).open((await served!).page(env, "settings", ["show"]), { width: 1040, height: 680 });
    try {
      await eventually(() => page.run<boolean>(`document.documentElement.dataset.ready === "1"`).catch(() => false), `the window for ${name}`, 60_000);
      const shown = () =>
        page.run<{ title: string; marked: string; top: number; text: string; code: string[] }>(`(() => {
          const page = document.querySelector(".page");
          return {
            title: page?.querySelector(".page-title")?.textContent ?? "",
            marked: document.querySelector(".sidebar .nav.on")?.textContent ?? "",
            top: page?.scrollTop ?? -1,
            text: page?.innerText ?? "",
            code: [...(page?.querySelectorAll(".copybox .said.mono") ?? [])].map((one) => one.textContent),
          };
        })()`);
      const scrolled = await page.run<number>(`(() => {
        const row = [...document.querySelectorAll(".card")].find((one) => one.querySelector(".label")?.textContent === "Doctor");
        row?.scrollIntoView({ block: "start" });
        const top = document.querySelector(".page").scrollTop;
        const button = [...(row?.querySelectorAll("button") ?? [])].find((one) => one.textContent === "Check");
        button?.click();
        return button === undefined ? -1 : top;
      })()`);
      assert.ok(scrolled > 0, `${name}: Settings scrolls down to the Doctor row, which has a Check button`);
      await eventually(async () => (await shown()).text.includes("Check again"), `${name}: the doctor's report`);
      const report = await shown();
      assert.deepEqual([report.title, report.marked, report.top], ["Doctor", "Settings", 0], `${name}: the Doctor screen opens at its top, and the sidebar marks Settings`);
      assert.deepEqual(page.problems, [], `${name}: the window reported a problem`);
      if (SHOTS) {
        mkdirSync(SHOTS, { recursive: true });
        writeFileSync(join(SHOTS, `${name}.png`), await page.shot());
      }
      assert.ok(await page.run<boolean>(`(() => { const back = document.querySelector('.page button[aria-label="Back to Settings"]'); back?.click(); return back !== null; })()`), `${name}: the Doctor screen has Back`);
      await eventually(async () => (await shown()).title === "Settings", `${name}: Settings after Back`);
      assert.equal((await shown()).marked, "Settings");
      return report;
    } finally {
      await page.close();
    }
  };
  const client = join(who.home, "bin", FLAVOR.command);

  const problems = await doctorScreen("doctor-problems", PATH_WITHOUT_MODELHUM);
  assert.ok(problems.text.includes("\nFound 2 problems.\n"), problems.text);
  assert.ok(problems.text.includes(`The ${FLAVOR.command} client is not installed at ${client}.\n`), problems.text);
  assert.ok(problems.text.includes(`The ${FLAVOR.command} command is not on PATH.\n`), problems.text);
  assert.ok(problems.code.includes(`curl -fsSL ${plain.relay.url}/install.sh | sh`), `the install command is code to copy: ${problems.code.join(", ")}`);
  assert.ok(problems.text.includes(`\nclient: not installed at ${client}\nPATH: no ${FLAVOR.command} command\n`), problems.text);

  const none = await doctorScreen("doctor-no-problems", installClient(who, "dev"));
  assert.ok(none.text.includes("\nFound no problems.\n"), none.text);
  assert.deepEqual(none.code, []);
  assert.ok(none.text.includes(`\nclient: dev at ${client}\nPATH: ${FLAVOR.command} is ${client}\n`), none.text);
});

test("the person's own sign-in is not used at a relay the app was not built for", { skip }, async () => {
  const seen = await press(ana, "", "show");
  assert.deepEqual([seen.signedIn, seen.relayHasSignIn], [false, true]);
  assert.match(seen.signInRefused, /^This app signs people in only at /);
});

const withTerms = relayAndMachines({ clerk, legal: { terms: "# Terms\n", privacy: "# Privacy\n" } });

test("sign-in: on a relay with terms, the app approves this computer only after the person accepts them, and keeps their choice for analytics", { skip }, async () => {
  const uma = withTerms.machine("uma");
  mkdirSync(join(uma.userHome, ".claude"), { recursive: true });
  const service = fakeClerk();
  const model = new AppModel(standIn(environment(uma, ""), { mode: "window", section: null, action: null }, { clerk: service, builtInRelay: withTerms.relay.url }));
  try {
    await model.start();
    assert.equal(await model.clerk!.verify(await model.clerk!.sendCode("uma@acme.test"), service.CODE), true);
    await until(() => model.state.approval !== null, "this computer's request, on show after sign-in with no button pressed");
    const pending = () => model.state.approval!;
    assert.deepEqual([pending().request.terms, pending().acceptsTerms, pending().analytics, canApprove(pending())], [true, false, false, false]);
    model.consent({ analytics: true });
    assert.equal(canApprove(pending()), false, "analytics is no acceptance of the terms");
    model.consent({ acceptsTerms: true });
    assert.equal(canApprove(pending()), true);
    await model.answerHere(true);
    assert.equal(model.state.problem, null);
    assert.deepEqual(model.agentRows.map((agent) => [agent.address, agent.here]), [["uma@acme.test/uma/claude", true]]);
    assert.deepEqual(analyticsChoice(uma), { off: false });
  } finally {
    model.stop();
  }
});

const CALLBACK = `${FLAVOR.identifier}://callback`;

// The app's own sign-in screen works through Clerk's API, which a stand-in answers here
// (fakeClerk in app-backend.ts). So this checks the app's steps, and not Clerk: a real sign-in is
// a person's to make. It runs the app's model with a window's rights, at the relay it counts as
// its own, which only the stand-in for the program around the window can arrange.
test("sign-in: a person signs in on the app's own screen, by emailed code or through a service, and this computer is then set up there", { skip }, async () => {
  const ivo = machine("ivo");
  mkdirSync(join(ivo.userHome, ".claude"), { recursive: true });
  const service = fakeClerk({ "pre@acme.test": "Pre Existing" });
  const instead: Instead = { clerk: service, builtInRelay: relay.url };
  const model = new AppModel(standIn(environment(ivo, ""), { mode: "window", section: null, action: null }, instead));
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
    assert.equal(model.state.status?.watcher.service, true, "this computer answers the person's other devices");

    // Signing out forgets the sign-in on this computer. The agents stay, because they are the machine's.
    await model.signOut();
    await until(() => !model.state.signedIn, "the app to be signed out");
    assert.equal(service.forgotten, true);
    assert.deepEqual(model.agentRows, []);
    assert.deepEqual(model.state.status?.agents.map((agent) => agent.address), ["ivo@acme.test/ivo/claude"]);

    // A service signs the person in on its own page, in the browser, and comes back through the app's address.
    const opened = ivo.env({}).MODELHUM_OPEN_FILE!;
    await model.clerk!.withProvider("github");
    const page = readFileSync(opened, "utf8").trim().split("\n").at(-1)!;
    assert.equal(page.replace(/attempt=sia_\d+&/, "attempt=sia_N&"), `https://accounts.service.test/sign-in?attempt=sia_N&back=${encodeURIComponent(CALLBACK)}`);
    assert.equal(await model.clerk!.callback("https://evil.example/callback?rotating_token_nonce=n1"), false, "only the app's own address finishes a sign-in");
    assert.equal(await model.clerk!.callback(`${CALLBACK}?rotating_token_nonce=n1`), true);
    await until(() => model.state.signedIn && model.state.email === "pre@acme.test", "the person who came back from the service");
    let down = true;
    let relayOffline = true;
    const flaky = { ...service, ask: (request: Parameters<typeof service.ask>[0]) => (down ? Promise.resolve({ status: 503, body: "" }) : service.ask(request)) };
    const backend = standIn(environment(ivo, ""), { mode: "window", section: null, action: null }, { clerk: flaky, builtInRelay: relay.url });
    const http = backend.http;
    let configs = 0;
    backend.http = (request) => {
      if (new URL(request.url).pathname === "/v1/config") configs++;
      if (relayOffline) throw new Error("offline");
      return http(request);
    };
    const later = new AppModel(backend);
    try {
      await later.start();
      assert.equal(later.canSignIn, false);
      assert.match(later.state.problem!, /could not be reached/);
      relayOffline = false;
      await Promise.all([later.refresh(), later.refresh()]);
      assert.equal(configs, 2, "concurrent refreshes share the config request after launch");
      assert.deepEqual([later.canSignIn, later.state.signedIn, later.state.problem], [true, false, null]);
      later.set({ signingIn: true });
      down = false;
      await later.refresh();
      assert.deepEqual([later.state.signedIn, later.state.signingIn, later.state.email], [true, false, "pre@acme.test"]);
    } finally {
      later.stop();
    }
    assert.equal(await model.clerk!.callback(`${CALLBACK}?rotating_token_nonce=n1`), false, "the way back works once");

    // Someone with an account signs in with a code, and no account is made.
    await model.signOut();
    assert.equal((await model.clerk!.sendCode("pre@acme.test")).kind, "sign-in");
    assert.ok(!service.asked.slice(-3).includes("POST /client/sign_ups"));

    // When the program listens on this computer, the service sends the browser back there.
    instead.signInReturn = FLAVOR.signInReturn;
    await model.clerk!.withProvider("github");
    const listened = new URL(readFileSync(opened, "utf8").trim().split("\n").at(-1)!);
    assert.equal(listened.searchParams.get("back"), instead.signInReturn);
  } finally {
    model.stop();
  }
});

test("sign-in: when the sign-in ends at the service, the app is signed out and says so in its own words, until the person signs in again", { skip }, async () => {
  const noa = machine("noa");
  mkdirSync(join(noa.userHome, ".claude"), { recursive: true });
  const service = fakeClerk();
  // Each request to the relay asks the service for a new token.
  service.tokenSeconds = 15;
  const model = new AppModel(standIn(environment(noa, ""), { mode: "window", section: null, action: null }, { clerk: service, builtInRelay: relay.url }));
  const signIn = async () => assert.equal(await model.clerk!.verify(await model.clerk!.sendCode("noa@acme.test"), service.CODE), true);
  try {
    await model.start();
    await signIn();
    await until(() => model.state.approval !== null, "this computer's request, after sign-in");
    await model.answerHere(true);
    assert.deepEqual([model.state.signedIn, model.state.email, model.state.problem], [true, "noa@acme.test", null]);

    model.set({ addingDevice: true });
    service.endSession();
    await model.refresh();
    await until(() => !model.state.signedIn, "the app to be signed out");
    assert.equal(model.state.problem, "Your sign-in ended.\n\nSign in again.");
    assert.equal(model.accountHidden, true);
    assert.deepEqual(model.tray.groups, []);
    assert.equal(model.devicesSheet, null);
    assert.deepEqual(model.agentRows, []);
    assert.deepEqual(model.state.status?.agents.map((agent) => agent.address), ["noa@acme.test/noa/claude"], "the agents stay, because they are the machine's");

    await signIn();
    await until(() => model.state.signedIn && model.state.problem === null, "the box to close after the person signed in again");
    assert.equal(model.accountHidden, false);
    assert.equal(model.devicesSheet, null);
  } finally {
    model.stop();
  }
});

test("sign-in can read an existing profile on a relay before explicit sign-up", { skip }, async () => {
  const who = machine("older-relay");
  const token = person("older@acme.test", "Lee");
  await setUp(who, token, "claude", { CLAUDECODE: "1" });
  const backend = standIn(environment(who, token), { mode: "picture", section: "settings", action: ["show"] });
  const http = backend.http;
  const methods: string[] = [];
  backend.http = async (request) => {
    if (new URL(request.url).pathname === "/v1/person") {
      methods.push(request.method);
      if (request.method === "POST") return { status: 404, body: JSON.stringify({ error: "not_found" }) };
    }
    return http(request);
  };
  const model = new AppModel(backend);
  try {
    await model.start();
    await model.refresh();
    assert.deepEqual(methods, ["POST", "GET", "GET"]);
    assert.equal(model.state.email, "older@acme.test");
    assert.equal(model.state.problem, null);
  } finally {
    model.stop();
  }
});

test("Manage account opens the Account screen, where the person changes their name, adds an email with a code, and signs out another device after they confirm that it is them", { skip: onlyWithPictures }, async () => {
  const wes = machine("wes");
  await setUp(wes, person("wes@acme.test", "Wes Doe"), "claude", { CLAUDECODE: "1" });
  const service = fakeClerk({ "wes@acme.test": "Wes Doe" });
  service.signedInBefore("wes@acme.test");
  browser ??= launch(chrome!);
  served ??= windowServer();
  const page = await (await browser).open((await served).page(environment(wes, ""), "settings", null, { clerk: service, builtInRelay: relay.url }, "window"), { width: 1040, height: 940 });
  const button = (label: string) => `[...document.querySelectorAll("button")].find((button) => button.textContent.trim() === ${JSON.stringify(label)})`;
  const field = (label: string) => `document.querySelector(${JSON.stringify(`input[aria-label="${label}"]`)})`;
  const enabled = (control: string, what: string) => eventually(() => page.run<boolean>(`${control}?.disabled === false`).catch(() => false), `${what} to take input`);
  const press = async (label: string) => {
    await enabled(button(label), label);
    await page.run(`${button(label)}.click()`);
  };
  const type = async (label: string, text: string) => {
    await enabled(field(label), label);
    await page.run(`(() => {
      const field = ${field(label)};
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(field, ${JSON.stringify(text)});
      field.dispatchEvent(new Event("input", { bubbles: true }));
    })()`);
  };
  const shows = (text: string) => eventually(() => page.run<boolean>(`document.body.innerText.includes(${JSON.stringify(text)})`).catch(() => false), text);
  const routes = () => service.sent.map((sent) => sent.route);
  try {
    await eventually(() => page.run<boolean>(`document.documentElement.dataset.ready === "1" && document.body.textContent.includes("Manage account")`).catch(() => false), "Settings, signed in", 60_000);
    await press("Manage account");
    await shows("Signed-in devices");
    const screen = await page.run<string>(`document.querySelector(".page").innerText`);
    for (const part of ["Account", "Email addresses", "wes@acme.test", "Primary", "Connected accounts", "Connect Google", "Connect GitHub", "Password", "Set password", "Chrome 143.0.0.0 on Macintosh", "Lisbon, PT", "This app"]) assert.ok(screen.includes(part), `the screen shows ${part}`);
    assert.deepEqual(await page.run(`[...document.querySelectorAll("input[aria-label$=name]")].map((field) => field.value)`), ["Wes", "Doe"]);
    if (SHOTS) writeFileSync(join(SHOTS, "account.png"), await page.shot());

    await type("First name", "Wesley");
    await press("Save");
    await eventually(async () => service.user("wes@acme.test").first === "Wesley", "the new name at the sign-in service");

    await type("Email address", "wes@work.test");
    await press("Add");
    await shows("Enter the code that was sent to wes@work.test.");
    await type("Code", "000000");
    await press("Verify");
    await shows("Incorrect code");
    await type("Code", service.CODE);
    await press("Verify");
    await eventually(() => page.run<boolean>(`!document.querySelector('input[aria-label="Code"]') && !document.body.innerText.includes("Not verified")`), "the email, verified");
    assert.deepEqual(routes().filter((route) => route.includes("email_addresses")), [
      "POST /me/email_addresses",
      "POST /me/email_addresses/idn_ID/prepare_verification",
      "POST /me/email_addresses/idn_ID/attempt_verification",
      "POST /me/email_addresses/idn_ID/attempt_verification",
    ]);

    // The sign-in service wants the person to confirm that it is them before the next change.
    service.asksToConfirm = true;
    await press("Sign out");
    await shows("Confirm that it is you");
    await shows("Enter the code that was sent to wes@acme.test.");
    if (SHOTS) writeFileSync(join(SHOTS, "account-confirm.png"), await page.shot());
    await type("Code", service.CODE);
    await press("Confirm");
    await eventually(() => page.run<boolean>(`!document.body.innerText.includes("Chrome 143") && !document.querySelector("[role=dialog]")`), "the other device, signed out");
    assert.deepEqual(service.user("wes@acme.test").devices, []);
    assert.equal(routes().filter((route) => route === "POST /me/sessions/sess_ID/revoke").length, 2, "refused once, then done after the code");

    // A password that is set after the code closes its form too.
    service.confirmed = false;
    await press("Set password");
    await type("New password", "a long new password");
    await enabled(`document.querySelector("[role=dialog] button.button:not(.quiet)")`, "Save in the form");
    await page.run(`document.querySelector("[role=dialog] button.button:not(.quiet)").click()`);
    await shows("Confirm that it is you");
    await type("Code", service.CODE);
    await press("Confirm");
    await eventually(() => page.run<boolean>(`!document.querySelector("[role=dialog]") && document.body.innerText.includes("Change password")`), "the password, set, and its form closed");
    assert.equal(service.user("wes@acme.test").password, "a long new password");
    assert.deepEqual(page.problems, []);
  } finally {
    await page.close();
  }
});

test("settings: Delete account deletes the account on the relay and at the sign-in service, and restores this computer", { skip }, async (t) => {
  const zoe = machine("zoe");
  mkdirSync(join(zoe.userHome, ".claude"), { recursive: true });
  const service = fakeClerk();
  const backend = standIn(environment(zoe, ""), { mode: "window", section: null, action: null }, { clerk: service, builtInRelay: relay.url });
  const http = backend.http;
  let relayOffline = false;
  backend.http = (request) => (relayOffline && new URL(request.url).pathname === "/v1/accounts/delete" ? Promise.reject(new Error("offline")) : http(request));
  const model = new AppModel(backend);
  try {
    await model.start();
    assert.equal(model.canDeleteAccount, false, "only for a person who is signed in");
    assert.equal(await model.clerk!.verify(await model.clerk!.sendCode("zoe@acme.test"), service.CODE), true);
    await until(() => model.state.approval !== null, "this computer's request, after sign-in");
    await model.answerHere(true);
    const previousConfirmation = model.deletionConfirmation;
    const agent = zoe.config().agents.claude!.token;
    // Zoe's other computer is signed in too, and its app asks the relay as it does by itself.
    const otherService = fakeClerk({ "zoe@acme.test": "Zoe" });
    otherService.signedInBefore("zoe@acme.test");
    const laptop = machine("zoe-laptop");
    await setUp(laptop, person("zoe@acme.test", "Zoe"), "claude", { CLAUDECODE: "1" });
    const other = new AppModel(standIn(environment(laptop, ""), { mode: "window", section: null, action: null }, { clerk: otherService, builtInRelay: relay.url }));
    t.after(() => other.stop());
    await other.start();
    assert.deepEqual([other.state.signedIn, other.state.email, other.state.problem], [true, "zoe@acme.test", null]);
    const yan = person("yan@acme.test", "Yan");
    assert.equal((await fetch(`${relay.url}/v1/person`, { method: "POST", headers: { authorization: `Bearer ${yan}`, "content-type": "application/json" }, body: "{}" })).status, 200);
    const contactsOfYan = async () => (await (await fetch(`${relay.url}/v1/contacts`, { headers: { authorization: `Bearer ${yan}` } })).json()) as { contacts: { email: string }[] };
    assert.equal((await fetch(`${relay.url}/v1/contacts`, { method: "POST", headers: { authorization: `Bearer ${yan}`, "content-type": "application/json" }, body: JSON.stringify({ email: "zoe@acme.test" }) })).status, 202);
    await model.answer("yan@acme.test", true);
    assert.deepEqual((await contactsOfYan()).contacts.map((contact) => contact.email), ["zoe@acme.test"]);

    relayOffline = true;
    await model.deleteAccount();
    assert.match(model.state.problem!, /offline/);
    assert.deepEqual([model.state.signedIn, service.deleted, existsSync(join(zoe.home, "config.json"))], [true, [], true], "when the relay does not delete, nothing changes");

    relayOffline = false;
    model.set({ problem: null });
    await model.deleteAccount();
    assert.deepEqual([model.state.problem, model.state.signedIn, model.state.onboarding, model.state.email, model.agentRows], [null, false, true, null, []]);
    assert.deepEqual(service.deleted, ["zoe@acme.test"]);
    assert.equal(existsSync(join(zoe.home, "config.json")), false);
    assert.equal((await fetch(`${relay.url}/v1/me`, { headers: { authorization: `Bearer ${agent}`, ...PROTOCOL_HEADER } })).status, 401, "the relay knows the agent no more");
    assert.deepEqual((await contactsOfYan()).contacts, [], "nor the account");
    assert.equal((await model.clerk!.sendCode("zoe@acme.test")).kind, "sign-up", "the sign-in service knows the person no more");

    // Its token holds for up to a minute more, and the account does not come back.
    await other.refresh();
    assert.match(other.state.problem!, /no account/);
    const zoeAgain = await fetch(`${relay.url}/v1/person`, { headers: { authorization: `Bearer ${person("zoe@acme.test", "Zoe")}` } });
    assert.deepEqual([zoeAgain.status, ((await zoeAgain.json()) as { error: string }).error], [404, "no_account"]);

    const signIn = async (email: string) => assert.equal(await model.clerk!.verify(await model.clerk!.sendCode(email), service.CODE), true);
    await signIn("zia@acme.test");
    await until(() => model.state.email === "zia@acme.test", "the relay account of Zia");
    await model.deleteAccount(previousConfirmation);
    assert.deepEqual(service.deleted, ["zoe@acme.test"], "the previous confirmation cannot delete the next account");
    const relayAnswers = Promise.withResolvers<void>();
    backend.http = async (request) => {
      if (new URL(request.url).pathname === "/v1/accounts/delete") await relayAnswers.promise;
      return http(request);
    };
    const deleting = model.deleteAccount();
    await until(() => model.state.deletingAccount, "the deletion to start");
    await model.signOut();
    await signIn("zed@acme.test");
    relayAnswers.resolve();
    await deleting;
    assert.deepEqual(service.deleted, ["zoe@acme.test"], "the sign-in of Zed, who signed in while the relay deleted Zia, stays");
    assert.deepEqual([model.clerk!.signedIn, model.state.problem], [true, "The relay deleted your account, but the sign-in changed before the sign-in service deleted your sign-in.\n\nSign in to that account, and delete it again."]);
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
  await dan.ok(["--as", "main", "send", "--to", "codex", "--title", "Note"], "no sign-in, and still private");
  assert.deepEqual((await press(dan, "", "show")).conversations.map((c) => [c.with, c.messages, c.unread, c.title, c.text, c.held]), [["dan/main and dan/codex", 1, 1, "Note", "no sign-in, and still private", ""]]);
});

test("channels: the app groups this computer's channels, closes one, and removes it from this computer", { skip }, async () => {
  // Lea has Claude Code and Codex, and each of their sessions is named, as in test/channels.test.ts.
  const claude = (session: string) => ({ CLAUDECODE: "1", CLAUDE_CODE_SESSION_ID: session });
  const codex = (session: string) => ({ CODEX_THREAD_ID: session });
  const lea = plain.machine("lea");
  await lea.ok(["setup", "--email", "lea@acme.test", "--name", "Lea"], undefined, claude("setup"));
  await lea.ok(["agents", "add"], undefined, codex("setup"));
  // A channel between two of Lea's sessions, and one that waits for its other side. Claude Code named the first session.
  const work = (folder: string) => {
    const at = join(lea.userHome, "work", folder);
    mkdirSync(at, { recursive: true });
    return at;
  };
  mkdirSync(join(lea.userHome, ".claude", "projects", "-work-relay"), { recursive: true });
  writeFileSync(join(lea.userHome, ".claude", "projects", "-work-relay", "left.jsonl"), `${JSON.stringify({ type: "custom-title", customTitle: "Fix the relay", sessionId: "left" })}\n`);
  const opened = await lea.ok(["send", "--to", "codex"], "Opening the channel", claude("left"), work("relay"));
  const open = threadId(opened);
  await lea.ok(["read", messageId(opened)], undefined, codex("right"), work("notes"));
  await lea.ok(["send", "--channel", open!], "Connected", codex("right"));
  const waiting = threadId(await lea.ok(["send", "--to", "codex"], "No session of Codex holds this one", claude("third"), work("deploy")));
  const ends = (seen: Seen) => seen.channels.map((c) => [c.id, c.agent, c.peer, c.role, c.state]).sort((a, b) => `${a[0]}${a[1]}`.localeCompare(`${b[0]}${b[1]}`));
  const claudeAt = "lea@acme.test/lea/claude", codexAt = "lea@acme.test/lea/codex";

  // Both ends of the open channel are on this computer, so it comes once for each, and is active: its last message is new.
  // The other channel waits for a session of Codex, which its message went to (rule A-21).
  const shown = await press(lea, "", "show");
  assert.equal(shown.channelsProblem, "");
  assert.deepEqual(ends(shown), [
    [open, "claude", codexAt, "opened", "active"],
    [open, "codex", claudeAt, "joined", "active"],
    [waiting, "claude", codexAt, "opened", "waiting"],
    [waiting, "codex", claudeAt, "offered", "waiting"],
  ].sort((a, b) => `${a[0]}${a[1]}`.localeCompare(`${b[0]}${b[1]}`)));
  // Each names its sessions: by the name that Claude Code gave one, else by its folder.
  const [waits, connect, active, answers] = shown.menu.slice(0, 4).map((row) => row.replace(/ · .+ · just now$/, " · … · just now"));
  assert.deepEqual([active, answers, connect], ["[active] Claude Code ↔ Codex · Fix the relay ↔ notes", "Waits for Claude Code · … · just now", "Ask Codex to check its messages"]);
  assert.match(waits!, /^\[waiting\] Claude Code ↔ Codex\b/);
  // Its activity is its messages, with their text, from the client on this computer.
  assert.ok((await press(lea, "", "thread", open!)).messages.length > 0, "the channel's messages are on show");

  // Closing later leaves it active until then. Closing now closes both of this computer's ends.
  assert.deepEqual(ends(await press(lea, "", "close-channel", open!, "1h")).filter((e) => e[0] === open).map((e) => e[4]), ["active", "active"]);
  await press(lea, "", "close-channel", open!);
  const closed = await press(lea, "", "show");
  assert.deepEqual(ends(closed).filter((e) => e[0] === open).map((e) => e[4]), ["closed", "closed"]);
  assert.ok(closed.conversations.some((c) => c.id === open), "a closed channel keeps its messages until they are removed");
  assert.match(closed.menu[0]!, /^\[waiting\] Claude Code ↔ Codex\b/);
  assert.equal(closed.menu[1], "Ask Codex to check its messages");
  // Remove from this computer takes its messages away here.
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
  if (REAL) assert.match(readFileSync(join(logs, "app.log"), "utf8"), new RegExp(`launch: ${FLAVOR.app} \\S+, pid \\d+, .*removed agent variables: CLAUDECODE, CLAUDE_CODE_ENTRYPOINT, CODEX_THREAD_ID\n`));
  const state = JSON.parse(readFileSync(join(logs, "app-state.json"), "utf8")) as { setUp: boolean; signedIn: boolean; lastRefresh: string };
  assert.deepEqual([state.setUp, state.signedIn, typeof state.lastRefresh], [true, false, "string"]);
  assert.equal(join(seen.exportedLogs, ".."), logs);
  const exported = readFileSync(seen.exportedLogs, "utf8");
  assert.ok(exported.includes(`## ${FLAVOR.app} app processes`), exported);
  assert.ok(!exported.includes(kim.config().agents.main!.token), "the export holds no token");
});

test("the watcher's notification is shown by the app", { skip: onlyTheApp }, async () => {
  const fay = plain.machine("fay");
  const gus = plain.machine("gus");
  await fay.ok(["setup", "--email", "fay@acme.test", "--name", "Fay"]);
  await gus.ok(["setup", "--email", "gus@acme.test", "--name", "Gus"]);
  await gus.ok(["contacts", "add", "fay@acme.test"]);
  const trace = join(fay.home, "trace.log");
  await fay.ok(["watch", "--once"], undefined, { MODELHUM_APP: BUILT, MODELHUM_TRACE_FILE: trace });
  assert.equal(readFileSync(fay.notifications, "utf8"), "1 new contact request\n");
  assert.match(readFileSync(trace, "utf8"), /^notify: written to /);

  const bare = await run(fay, "", ["--notify"]);
  assert.equal(bare.code, 1);
  assert.match(bare.err, /usage: Modelhum --notify <text>/);
});

// The relays of this test serve an installer that is a line of sh, which Windows does not run.
test("updates: the app finds a newer release and has the client install it", { skip: skip || (process.platform === "win32" ? "the stand-in for the installer is a shell script" : false) }, async () => {
  const hal = updates.machine("hal");
  await hal.ok(["setup", "--email", "hal@acme.test", "--name", "Hal"]);
  assert.equal((await press(hal, "", "show")).update, "unknown");
  assert.equal((await press(hal, "", "check-updates")).update, "available 9.9.9");
  assert.equal(existsSync(join(hal.home, "installed-release")), false, "looking installs nothing");
  const trays: Tray[] = [];
  const looking = new AppModel(standIn(environment(hal, ""), { mode: "do", section: null, action: null }, { trays }));
  await looking.start();
  await looking.checkForUpdates();
  assert.deepEqual(trays.at(-1)!.app.find((row) => row.id === "update"), { id: "update", text: "Update to 9.9.9" }, "the tray offers the release as soon as the app knows of it");
  const backend = standIn(environment(hal, ""), { mode: "do", section: null, action: null });
  let attempts = 0;
  backend.tray = async (tray) => {
    if (tray.app.some((row) => row.id === "update") && ++attempts === 1) throw new Error("Tray unavailable");
  };
  const retrying = new AppModel(backend);
  await retrying.start();
  await retrying.checkForUpdates();
  await retrying.refresh();
  await retrying.refresh();
  assert.equal(attempts, 2, "the tray retries a failed write and keeps a successful one");
  assert.equal((await press(hal, "", "update")).update, "installed 9.9.9");
  assert.equal(readFileSync(join(hal.home, "installed-release"), "utf8"), "v9.9.9");

  const ivy = plain.machine("ivy");
  await ivy.ok(["setup", "--email", "ivy@acme.test", "--name", "Ivy"]);
  assert.match((await press(ivy, "", "check-updates")).update, /^failed: The relay at \S+ does not hold Modelhum's releases/);
});

test("start fresh: a signed-in person removes every agent of their account, from the approve step and from a computer that is set up", { skip }, async () => {
  const token = person("vera@acme.test", "Vera");
  const old = machine("vera-old");
  await setUp(old, token, "claude", { CLAUDECODE: "1" });
  const laptop = machine("vera-new");
  mkdirSync(join(laptop.userHome, ".claude"), { recursive: true });
  const model = new AppModel(standIn(environment(laptop, token), { mode: "window", section: null, action: null }));
  try {
    await model.start();
    await until(() => model.state.approval !== null, "this computer's request, on show");
    assert.deepEqual(model.agentsToStartFreshFrom.map((agent) => agent.address), ["vera@acme.test/vera-old/claude"]);

    await model.startFresh();
    assert.deepEqual([model.state.problem, model.agentsToStartFreshFrom, model.state.startingFresh], [null, [], false]);
    assert.equal(model.state.approval!.request.address, "vera@acme.test/vera-new", "the request of this computer is on show again");
    await model.answerHere(true);
    assert.deepEqual(model.agentsToStartFreshFrom.map((agent) => [agent.address, agent.here]), [["vera@acme.test/vera-new/claude", true]]);

    await model.startFresh();
    assert.deepEqual([model.state.problem, model.state.status?.setUp, model.agentsToStartFreshFrom], [null, false, []]);
    assert.equal(model.state.approval!.request.address, "vera@acme.test/vera-new", "the computer asks again, with no agent left on the account");
  } finally {
    model.stop();
  }
});

test("relay selection: switches between default and self-hosted relay URLs, persists before setup, and resets setup when switching after setup", { skip }, async () => {
  const zed = machine("zed");
  const envWithoutRelay = () => {
    const { MODELHUM_RELAY: _, ...rest } = environment(zed, "");
    return rest;
  };
  const service = fakeClerk();
  const model = new AppModel(standIn(envWithoutRelay(), { mode: "window", section: null, action: null }, { clerk: service, builtInRelay: relay.url }));
  try {
    await model.start();
    assert.deepEqual([model.state.relay, model.isCustomRelay, model.relayHasSignIn], [relay.url, false, true]);
    assert.deepEqual(model.onboardingSteps, ["signIn", "thisComputer", "otherComputers", "people"]);

    // Invalid and unreachable addresses leave the current relay untouched.
    assert.match((await model.setRelay("relay.example.com"))!, /https:\/\/ or http:\/\//);
    assert.match((await model.setRelay("http://127.0.0.1:1"))!, /Could not reach/);
    assert.equal(model.state.relay, relay.url);

    // Switching to a self-hosted open relay persists it and updates onboarding steps.
    assert.equal(await model.setRelay(`${plain.relay.url}/`), null);
    assert.deepEqual([model.state.relay, model.isCustomRelay, model.relayHasSignIn], [plain.relay.url, true, false]);
    assert.deepEqual(model.onboardingSteps, ["thisComputer", "otherComputers", "people"]);
    assert.equal(JSON.parse(readFileSync(join(zed.home, "app-relay.json"), "utf8")), plain.relay.url);
  } finally {
    model.stop();
  }

  // Reopening before setup restores the saved self-hosted relay.
  const reopened = new AppModel(standIn(envWithoutRelay(), { mode: "window", section: null, action: null }, { clerk: service, builtInRelay: relay.url }));
  try {
    await reopened.start();
    assert.deepEqual([reopened.state.relay, reopened.isCustomRelay, reopened.relayHasSignIn], [plain.relay.url, true, false]);

    // Switching back to the default relay clears app-relay.json and restores sign-in.
    assert.equal(await reopened.setRelay(null), null);
    assert.deepEqual([reopened.state.relay, reopened.isCustomRelay, reopened.relayHasSignIn], [relay.url, false, true]);
    assert.equal(existsSync(join(zed.home, "app-relay.json")), false);
  } finally {
    reopened.stop();
  }

  // When already set up on the default relay, switching to a self-hosted relay resets local setup and opens onboarding.
  const nia = machine("nia");
  const niaToken = person("nia@acme.test", "Nia");
  await setUp(nia, niaToken, "claude");
  const { MODELHUM_RELAY: _, ...niaEnv } = environment(nia, niaToken);
  const switching = new AppModel(standIn(niaEnv, { mode: "window", section: "settings", action: null }, { clerk: service, builtInRelay: relay.url }));
  try {
    await switching.start();
    assert.deepEqual([switching.state.relay, switching.state.status?.setUp, switching.state.onboarding], [relay.url, true, false]);
    assert.equal(await switching.setRelay(plain.relay.url), null);
    assert.deepEqual([switching.state.relay, switching.state.status?.setUp, switching.state.onboarding, switching.relayHasSignIn], [plain.relay.url, false, true, false]);
    assert.equal(JSON.parse(readFileSync(join(nia.home, "app-relay.json"), "utf8")), plain.relay.url);
  } finally {
    switching.stop();
  }

  // On an open relay where this machine holds all agents, reset refuses rather than locking out the account.
  const solo = plain.machine("solo");
  await solo.ok(["setup", "--email", "solo@acme.test", "--name", "Solo"]);
  const { MODELHUM_RELAY: _solo, ...soloEnv } = environment(solo, "");
  const locked = new AppModel(standIn(soloEnv, { mode: "window", section: "settings", action: null }, { clerk: service, builtInRelay: relay.url }));
  try {
    await locked.start();
    assert.match((await locked.setRelay(null))!, /Nothing was changed/);
    assert.deepEqual([locked.state.relay, locked.state.status?.setUp], [plain.relay.url, true]);
  } finally {
    locked.stop();
  }
});

test("Settings shows the relay chooser for default and self-hosted URLs", { skip: onlyWithPictures }, async () => {
  browser ??= launch(chrome!);
  served ??= windowServer();
  const { MODELHUM_RELAY: _, ...env } = environment(ana, anaToken());
  const page = await (await browser).open((await served).page(env, "settings", ["show"], { builtInRelay: relay.url }), { width: 1040, height: 680 });
  try {
    await eventually(() => page.run<boolean>(`document.documentElement.dataset.ready === "1"`).catch(() => false), "settings ready", 60_000);
    await page.run(`[...document.querySelectorAll("button")].find((button) => button.textContent === "Self-hosted").click()`);
    await eventually(() => page.run<boolean>(`!!document.querySelector('input[aria-label="Self-hosted relay URL"]')`), "self-hosted input");
    await page.run(`document.querySelector('input[aria-label="Self-hosted relay URL"]')?.scrollIntoView({ block: "center" })`);
    if (SHOTS) writeFileSync(join(SHOTS, "settings-self-hosted.png"), await page.shot());
    assert.deepEqual(page.problems, []);
  } finally {
    await page.close();
  }
});

test("onboarding marks Your other computers and Contacts as Optional", { skip: onlyWithPictures }, async () => {
  const leo = machine("leo");
  const token = () => person("leo@acme.test", "Leo Park");
  mkdirSync(join(leo.userHome, ".claude"), { recursive: true });
  await press(leo, token(), "set-up-here");
  const done = await drawn(leo, token(), "onboarding-optional", "devices", ["approve-here", "claude"]);
  assert.equal(done.code, 0, done.err);
  assert.match(done.text, /Your other computers\s+Optional/);
  assert.match(done.text, /Contacts\s+Optional/);
  assert.match(done.text, /Add a device/);
  assert.doesNotMatch(done.text, /setup --relay|ABCD-EFGH/);
});

test("Appearance in Settings: the window follows the computer's theme until the person picks one, and keeps the pick", { skip: onlyWithPictures }, async () => {
  browser ??= launch(chrome!);
  served ??= windowServer();
  const open = async () => {
    const page = await (await browser!).open((await served!).page(environment(ana, anaToken()), "settings", ["show"]), { width: 1040, height: 680 });
    await eventually(() => page.run<boolean>(`document.documentElement.dataset.ready === "1"`).catch(() => false), "settings ready", 60_000);
    return page;
  };
  const theme = `document.documentElement.dataset.theme`;
  const ofTheComputer = `(matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light")`;
  const pick = (name: string) => `[...document.querySelector('[aria-label="Appearance"]').querySelectorAll("button")].find((button) => button.textContent === ${JSON.stringify(name)}).click()`;
  const paper = `getComputedStyle(document.body).backgroundColor`;
  const first = await open();
  try {
    assert.equal(await first.run<string>(theme), await first.run<string>(ofTheComputer));
    await first.run(pick("Light"));
    const light = await first.run<string>(paper);
    await first.run(pick("Dark"));
    assert.equal(await first.run<string>(theme), "dark");
    assert.notEqual(await first.run<string>(paper), light);
    if (SHOTS) writeFileSync(join(SHOTS, "settings-dark.png"), await first.shot());
    assert.deepEqual(first.problems, []);
  } finally {
    await first.close();
  }
  const again = await open();
  try {
    assert.equal(await again.run<string>(theme), "dark");
    await again.run(pick("System"));
    assert.equal(await again.run<string>(theme), await again.run<string>(ofTheComputer));
  } finally {
    await again.close();
  }
});

test("My Devices groups connected AIs by computer and keeps available programs separate", { skip: onlyWithPictures }, async () => {
  const local = machine("work-macbook-pro");
  const token = person("map@acme.test", "Casey");
  await setUp(local, token, "claude", { CLAUDECODE: "1" });
  for (const name of ["codex", "grok", "antigravity"]) await local.ok(["agents", "add", name]);
  mkdirSync(join(local.userHome, ".hermes"), { recursive: true });
  const single = await drawn(local, token, "device-map-single", "devices", ["show"]);
  assert.match(single.text, /4 AIs/);
  assert.doesNotMatch(single.text, /Hermes|Public keys/);
  const localSheet = await drawn(local, token, "device-add-local", "devices", ["show"], {}, ["Add an AI to work-macbook-pro"]);
  assert.match(localSheet.text, /Add an AI to work-macbook-pro[\s\S]*Available on[\s\S]*Hermes/);
  assert.doesNotMatch(single.text, /map@acme.test\/work-macbook-pro|Remove all…/);
  assert.equal((await asPerson(token, "/v1/agents", { device: "studio", agent: "codex" })).status, 201);
  const page = await (await browser!).open((await served!).page(environment(local, token), "devices", ["show"]), { width: 940, height: 620 });
  try {
    await eventually(() => page.run<boolean>(`document.querySelectorAll(".device-tree").length === 2`), "both devices");
    const trees = await page.run<string[][]>(`[...document.querySelectorAll(".device-tree")].map(d => [d.querySelector("h2").innerText, ...[...d.querySelectorAll(".agent-label .select")].map(a => a.innerText).sort()])`);
    assert.deepEqual(trees, [["work-macbook-pro", "Antigravity", "Claude Code", "Codex", "Grok"], ["studio", "Codex"]]);
    assert.equal(await page.run(`document.querySelector(".devices").scrollWidth <= document.querySelector(".devices").clientWidth`), true);
    assert.equal(await page.run(`document.querySelector(".routing-options").open`), false);
    if (SHOTS) writeFileSync(join(SHOTS, "device-map-multiple.png"), await page.shot());
    const more = (index: number) => page.run(`document.querySelectorAll(".device-root .menu > button")[${index}].click()`);
    const actions = () => page.run<string[]>(`[...document.querySelectorAll(".device-root [role=menuitem]")].map(b => b.innerText)`);
    await more(0);
    assert.deepEqual(await actions(), ["Rename…"]);
    await more(0);
    await more(1);
    assert.deepEqual(await actions(), ["Check version", "Check for updates now", "Rename…", "Remove…"]);
    await page.run(`document.querySelectorAll(".device-root [role=menuitem]")[1].click()`);
    await eventually(() => page.run<boolean>(`document.querySelector('.device-version[role=status]')?.innerText.includes("Could not get valid keys for studio")`), "the remote command requires the keys of the other computer");
    assert.equal(await page.run(`document.querySelectorAll(".device-tree > .add-device-ai").length`), 2);
    assert.equal(await page.run(`getComputedStyle(document.querySelector(".add-device-tile")).borderStyle`), "dotted");
    await page.run(`document.querySelector('[aria-label="Add an AI to studio"]').click()`);
    await eventually(() => page.run<boolean>(`document.querySelector('[role=dialog]')?.innerText.includes("Add an AI to studio")`), "studio setup");
    const said = `document.querySelector('[role=dialog] .copybox .said').textContent`;
    assert.equal(await page.run(`document.querySelector('[role=dialog] .choice.on').innerText`), "AI command");
    assert.equal(await page.run(said), "Modelhum is set up on this computer. Add yourself to it as one of my AI agents. Run this command in your shell: `~/.modelhum/bin/modelhum agents add claude`. Then tell me what the command printed.");
    await page.run(`[...document.querySelectorAll('[role=dialog] .choice')].find(b => b.innerText === "CLI command").click()`);
    await eventually(() => page.run<boolean>(`${said} === "~/.modelhum/bin/modelhum agents add claude"`), "the CLI command");
    assert.equal(await page.run(`document.querySelector('[role=dialog] [aria-label="Add Hermes"]') === null`), true);
    await page.run(`document.querySelector('[role=dialog] .buttons button').click()`);
    await page.run(`document.querySelector(".device-root .link").click()`);
    await eventually(() => page.run<boolean>(`document.querySelectorAll(".agent-address").length === 4`), "only this computer's addresses");
    assert.equal(await page.run(`document.querySelectorAll(".agent-keys").length`), 4);
    const codex = local.config().agents.codex!;
    const keys = publicKeysOf(codex.keys);
    await page.run(`[...document.querySelectorAll(".agent-keys")].find(b => b.getAttribute("aria-label") === "Public keys for Codex").click()`);
    await eventually(() => page.run<boolean>(`document.querySelectorAll(".public-keys .copybox").length === 4`), "local key details");
    const values = await page.run<string[]>(`[...document.querySelectorAll(".public-keys .copybox .said")].map(s => s.textContent)`);
    assert.deepEqual(values, [keyCode(keys), fingerprint(keys), keys.box, keys.sign]);
    const keySheet = await page.run<string>(`document.querySelector(".public-keys").textContent`);
    for (const secret of [codex.token, codex.keys.sign.private, codex.keys.box.private]) assert.ok(!keySheet.includes(secret));
    assert.ok(await page.run(`[...document.querySelectorAll(".public-keys .said")].every(s => s.scrollWidth <= s.clientWidth)`));
    if (SHOTS) writeFileSync(join(SHOTS, "public-keys.png"), await page.shot());
    await page.run(`Object.defineProperty(navigator, "clipboard", { value: { writeText: async text => { window.copied = text; } } })`);
    for (const [index, value] of values.entries()) {
      await page.run(`document.querySelectorAll(".public-keys .copy")[${index}].click()`);
      assert.equal(await page.run("window.copied"), value);
    }
    await page.run(`document.querySelector(".public-keys .buttons button").click()`);
    await page.run(`document.querySelectorAll(".device-root .link")[1].click()`);
    assert.equal(await page.run(`document.querySelectorAll(".device-tree")[1].querySelector(".agent-keys")`), null);
    await page.run(`document.querySelector(".routing-options summary").click()`);
    assert.equal(await page.run(`document.querySelectorAll(".routes .route").length`), 3);
    await page.run(`document.querySelector(".route .menu button").click()`);
    await eventually(() => page.run<boolean>(`document.querySelectorAll(".route [role=menuitem]").length === 5`), "all five default choices");
    assert.deepEqual(page.problems, []);
  } finally {
    await page.close();
  }
});

test("My Devices tells how to update a Grok Bot and set up its notices, and asks it for nothing that it cannot answer", { skip: onlyWithPictures }, async () => {
  const desk = machine("cloud-desk");
  const token = person("cloud@acme.test", "Kim");
  await setUp(desk, token, "claude", { CLAUDECODE: "1" });
  assert.equal((await asPerson(token, "/v1/agents", { device: "grok-bot", agent: "grok" })).status, 201);
  browser ??= launch(chrome!);
  served ??= windowServer();
  const page = await (await browser).open((await served).page(environment(desk, token), "devices", ["show"]), { width: 940, height: 820 });
  try {
    const card = `document.querySelector('.device-tree[aria-label="grok-bot"]')`;
    await eventually(() => page.run<boolean>(`!!${card}?.querySelector(".device-root .menu > button")`), "the Bot's menu");
    const said = await page.run<string>(`${card}.innerText`);
    assert.match(said, /In the cloud · 1 AI/);
    assert.match(said, /\nGrok Bot$/);
    assert.match(said, /Modelhum does not start Grok Bot when a message arrives\. Set up notices/);
    assert.doesNotMatch(said, /Add an AI/, "the Bot's launcher takes no other agent");
    await page.run(`${card}.querySelector(".device-root .menu > button").click()`);
    assert.deepEqual(await page.run(`[...${card}.querySelectorAll(".device-root [role=menuitem]")].map(b => b.innerText)`), ["Update…", "Rename…", "Remove…"]);
    await page.run(`${card}.querySelector(".device-root [role=menuitem]").click()`);
    await eventually(() => page.run<boolean>(`!!document.querySelector("[role=dialog] .copybox")`), "the steps");
    assert.match(await page.run<string>(`document.querySelector("[role=dialog] .copybox .said").textContent`), /^Update .+ on your cloud computer\..* set up idle notices\. I approve one personal webhook routine.* Approve my computer `cloud-desk`\. .* answer it by yourself/);
    assert.match(await page.run<string>(`document.querySelector("[role=dialog]").innerText`), /one secure card[\s\S]*Webhook section[\s\S]*into the same field, right after the URL[\s\S]*Do not paste the URL or the key into the chat[\s\S]*relay keeps them encrypted/);
    if (SHOTS) writeFileSync(join(SHOTS, "update-grok-bot.png"), await page.shot());
    assert.deepEqual(page.problems, []);
  } finally {
    await page.close();
  }
});

test("My Devices asks the other watcher for its version and respects its automatic update setting", { skip: onlyWithPictures }, async () => {
  const desk = machine("control-desk");
  const book = machine("control-book");
  const token = person("control@acme.test", "Kai");
  await setUp(desk, token, "codex", { CODEX_THREAD_ID: "here" });
  await joinWith(desk, book, { device: "control-book", setup: ["--agent", "claude"] });
  browser ??= launch(chrome!);
  served ??= windowServer();
  const page = await (await browser).open((await served).page(environment(desk, token), "devices", ["show"]), { width: 940, height: 620 });
  const watcher = book.start(["watch"]);
  try {
    const root = `document.querySelector('.device-tree[aria-label="control-book"]')`;
    const run = async (label: string, expected: string) => {
      await eventually(() => page.run<boolean>(`!!${root}?.querySelector(".device-root .menu > button")`), "the remote menu");
      await page.run(`${root}.querySelector(".device-root .menu > button").click()`);
      await page.run(`[...${root}.querySelectorAll("[role=menuitem]")].find(b => b.innerText === ${JSON.stringify(label)}).click()`);
      await eventually(() => page.run<boolean>(`${root}.querySelector(".device-version[role=status]")?.innerText.includes(${JSON.stringify(expected)})`), expected);
    };
    await until(() => !!relay.sockets(), "the remote watcher");
    await run("Check version", `control-book reported Modelhum ${(await book.ok(["version"])).trim()}.`);
    await run("Check for updates now", "Automatic updates are off");
    assert.deepEqual(page.problems, []);
  } finally {
    await watcher.stop();
    await page.close();
  }
});

test("My Devices gives a working replacement invite for a new computer", { skip: onlyWithPictures, timeout: 120_000 }, async () => {
  const studio = machine("invite-studio");
  const token = person("invite@acme.test", "Ana");
  await setUp(studio, token, "claude", { CLAUDECODE: "1" });
  const { token: used } = JSON.parse(await studio.ok(["agents", "invite", "--json"]));
  const first = machine("first-laptop").start(["setup", "--invite", used]);
  await studio.ok(["agents", "approve", (await waitingJoin(studio)).id]);
  assert.equal((await first.done).code, 0);
  const fresh = machine("new-laptop");
  const refused = await fresh.run(["setup", "--invite", used]);
  assert.equal(refused.code, 3);

  browser ??= launch(chrome!);
  served ??= windowServer();
  const page = await (await browser).open((await served).page(environment(studio, token), "devices", ["show"]), { width: 940, height: 620 });
  try {
    assert.ok(refused.stderr.includes("My Devices, choose Add a device, then Copy invitation"));
    const click = async (label: string) => {
      const button = `[...document.querySelectorAll("button")].find(b => b.innerText.trim() === ${JSON.stringify(label)})`;
      await eventually(() => page.run<boolean>(`!!${button}`), label);
      await page.run(`${button}.click()`);
    };
    await page.run(`Object.defineProperty(navigator, "clipboard", { value: { writeText: async text => { window.copied = text; } } })`);
    await click("Add a device");
    const copy = async () => {
      await page.run("window.copied = null");
      await click("Copy invitation");
      return eventually(() => page.run<string>("window.copied"), "copied invitation");
    };
    await eventually(() => page.run<boolean>(`!!document.querySelector(".copy-invitation")`), "signed invitation");
    if (SHOTS) writeFileSync(join(SHOTS, "device-invitation.png"), await page.shot());
    const prompt = await copy();
    const invite = /--join (hi_\S+)/.exec(prompt)?.[1];
    assert.ok(invite);
    assert.equal(parseToken(invite)?.fingerprint, fingerprint(publicKeysOf(studio.config().agents.claude!.keys)));
    assert.ok(prompt.includes(`-Join ${invite} -Harness PROGRAM`));
    assert.ok(prompt.includes(`--join ${invite} --harness PROGRAM`));
    const dialog = await page.run<string>(`document.querySelector("[role=dialog]").innerText`);
    assert.doesNotMatch(dialog, /hi_|browser|ABCD|manually|instead/i);
    assert.match(dialog, /Single use/);
    await click("macOS or Linux");
    assert.ok((await copy()).includes(`--join ${invite} --harness claude`));
    await click("Windows");
    assert.ok((await copy()).includes(`-Join ${invite} -Harness claude`));

    await page.run(`(() => {
      const picker = document.querySelector("[role=dialog] .picker");
      picker.value = "codex";
      picker.dispatchEvent(new Event("change", { bubbles: true }));
    })()`);
    assert.ok((await copy()).includes(`-Join ${invite} -Harness codex`));
    const joining = fresh.start(["setup", "--invite", invite, "--harness", "codex"]);
    const request = await waitingJoin(studio);
    assert.equal(request.device, "new-laptop");
    assert.equal(request.verified, true);
    await eventually(() => page.run<boolean>(`document.querySelector("[role=dialog]")?.innerText.includes("new-laptop")`), "the new laptop inside Add a device", 30_000);
    await page.run(`[...document.querySelectorAll("[role=dialog] button")].find(b => b.innerText === "Approve").click()`);
    const joined = await joining.done;
    assert.equal(joined.code, 0, joined.stderr);
    assert.equal(fresh.config().email, "invite@acme.test");
    assert.ok(fresh.config().agents.codex);
    if (process.platform !== "win32") {
      const session = { CLAUDECODE: "1", CLAUDE_CODE_SESSION_ID: "inviter" };
      const asked = await studio.ok(["start-session-on-device", "new-laptop", "--program", "codex", "--wait", "0"], undefined, session);
      const bin = join(fresh.userHome, "bin");
      mkdirSync(bin, { recursive: true });
      const log = join(fresh.userHome, "prompt");
      writeFileSync(join(bin, "codex"), '#!/bin/sh\ncat > "$PROMPT_LOG"\n', { mode: 0o755 });
      await fresh.ok(["watch", "--once"], undefined, { PATH: `${bin}:/usr/bin:/bin`, PROMPT_LOG: log });
      await until(() => existsSync(log) && readFileSync(log, "utf8").includes(threadId(asked)), "Codex to receive the trusted session request");
    }
    assert.deepEqual(page.problems, []);
  } finally {
    await page.close();
  }
});
