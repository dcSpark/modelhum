import assert from "node:assert/strict";
import { after, test, type TestContext } from "node:test";
import type { AppEvent, Backend } from "../app/src/backend.ts";
import type { AppModel } from "../app/src/model.ts";
import { fakeClerk, windowBuilt, windowServer, type WindowServer } from "./app-backend.ts";
import { deferred, makeHarness, ok, statusJson } from "./app-model.ts";
import { eventually, findChrome, launch, type Browser, type Page } from "./browser.ts";

const chrome = findChrome();
const onlyWithPictures = chrome === null ? "no Chrome on this machine" : !windowBuilt() ? "the window is not built: (cd app && npm ci && npm run build)" : false;
let browser: Promise<Browser> | null = null;
let served: Promise<WindowServer> | null = null;
after(async () => {
  try {
    await (await browser)?.close();
  } finally {
    await (await served)?.close();
  }
});

async function windowWith(backend: Backend): Promise<Page> {
  browser ??= launch(chrome!);
  served ??= windowServer();
  const page = await (await browser).open((await served).pageFor(backend), { width: 1040, height: 680 });
  await eventually(() => page.run<boolean>(`document.documentElement.dataset.ready === "1"`).catch(() => false), "the window", 60_000);
  return page;
}

const shows = (page: Page, words: string) => eventually(() => page.run<boolean>(`document.body.innerText.includes(${JSON.stringify(words)})`), words);
const press = (page: Page, label: string) => page.run(`[...document.querySelectorAll("button")].find((button) => button.textContent.includes(${JSON.stringify(label)})).click()`);

const agent = { name: "claude", program: "claude", device: "studio", address: "ana@acme.test/studio/claude", here: true, default: true, deviceDefault: true };
const setUp = (overrides: Record<string, unknown> = {}) => statusJson({ setUp: true, email: "ana@acme.test", relay: "https://relay.modelhum.com", agents: [agent], ...overrides });
const channelEnd = (id: string) => ({ id, agent: "claude", address: agent.address, peer: null, role: "opened", opened: 1, closesAt: null, closed: false, line: null, session: null, folder: null });
const FIRST = "thr_01J00000000000000000000001";
const SECOND = "thr_01J00000000000000000000002";
const twoChannels = JSON.stringify({ conversations: [], channels: [channelEnd(FIRST), channelEnd(SECOND)], clients: [] });

/** What the client of a computer that is set up answers, with the status that `status` gives. */
const client = (status: () => string | Promise<string>) => async ([command, sub]: string[]) => {
  if (command === "status") return ok(await status());
  if (command === "channels") return ok(twoChannels);
  if (command === "agents" && sub === "joins") return ok('{"joins":[]}');
  return ok("{}");
};

async function started(t: TestContext, model: AppModel): Promise<void> {
  t.after(() => model.stop());
  await model.start();
}

/** Picks the channel that does not open by itself, so that a lost pick shows. */
async function pickOther(model: AppModel): Promise<string> {
  const other = model.state.selectedThread === FIRST ? SECOND : FIRST;
  await model.select(other);
  return other;
}

const settled = async () => {
  for (let turn = 0; turn < 20; turn++) await new Promise((resolve) => setImmediate(resolve));
};

test("a slow refresh does not put an old state back over the one that a later refresh read", async (t) => {
  const held = deferred<void>();
  let reads = 0;
  let hold = false;
  const { model } = makeHarness({
    client: client(async () => {
      const unread = ++reads;
      if (hold) {
        hold = false;
        await held.promise;
      }
      return setUp({ unread });
    }),
  });
  await started(t, model);
  hold = true;
  const slow = model.refresh();
  const later = model.refresh();
  await settled();
  held.resolve();
  await Promise.all([slow, later]);
  assert.equal(model.state.status?.unread, reads, "the state is that of the last read");
});

test("refreshes that are asked for while one runs share one more refresh, which starts after them", async (t) => {
  let reads = 0;
  const { model } = makeHarness({ client: client(() => setUp({ unread: ++reads })) });
  await started(t, model);
  const before = reads;
  await Promise.all([model.refresh(), model.refresh(), model.refresh(), model.refresh()]);
  assert.equal(reads - before, 2);
});

test("a refresh that never ends does not stop the ones after it", async (t) => {
  let stuck = false;
  const { model } = makeHarness({ client: client(() => (stuck ? new Promise<string>(() => {}) : setUp({ unread: 7 }))) });
  await started(t, model);
  stuck = true;
  void model.refresh();
  await settled();
  stuck = false;
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() + 2 * 60_000 });
  await model.refresh();
  assert.equal(model.state.status?.unread, 7);
});

test("a relay that cannot be reached leaves the account, the channels and the pick on show", async (t) => {
  let online = true;
  const { model } = makeHarness({
    client: client(() => setUp()),
    http: async (path) => {
      if (!online && path === "/v1/person") throw new Error("The network connection was lost.");
      return undefined;
    },
  });
  await started(t, model);
  const picked = await pickOther(model);
  online = false;
  await model.refresh();
  assert.deepEqual([model.state.email, model.state.channels.length, model.state.selectedThread, model.state.problem], ["ana@acme.test", 2, picked, "The network connection was lost."]);
  online = true;
  await model.refresh();
  assert.deepEqual([model.state.selectedThread, model.state.problem], [picked, null]);
});

test("a relay that refuses the person's sign-in hides the account", async (t) => {
  let refuses = false;
  const { model } = makeHarness({
    client: client(() => setUp()),
    http: async (path) => (refuses && path === "/v1/person" ? { status: 401, body: '{"error":"unauthorized","detail":"Sign in again."}' } : undefined),
  });
  await started(t, model);
  refuses = true;
  await model.refresh();
  assert.deepEqual([model.state.email, model.state.channels.length, model.accountHidden], [null, 0, true]);
});

test("a client that fails one time leaves the person's pick", async (t) => {
  let fails = false;
  const answers = client(() => setUp());
  const { model } = makeHarness({ client: async (args) => (fails ? { code: 1, out: "", err: "modelhum: busy", launched: true } : answers(args)) });
  await started(t, model);
  const picked = await pickOther(model);
  fails = true;
  await model.refresh();
  assert.equal(model.state.clientProblem?.kind, "refused");
  fails = false;
  await model.refresh();
  assert.deepEqual([model.state.clientProblem, model.state.selectedThread], [null, picked]);
});

for (const event of [{ kind: "shown" }, { kind: "menu", id: "show:people:0" }, { kind: "menu", id: `show:thread:${SECOND}` }] as AppEvent[]) {
  test(`the window reads the state again after ${JSON.stringify(event)}`, async (t) => {
    let reads = 0;
    const { model, tell } = makeHarness({ client: client(() => setUp({ unread: ++reads })) });
    await started(t, model);
    const before = reads;
    tell(event);
    await settled();
    assert.ok(reads > before);
    assert.equal(model.state.status?.unread, reads);
  });
}

test("a section that the person opens reads its state again", async (t) => {
  let reads = 0;
  const { model } = makeHarness({ client: client(() => setUp({ unread: ++reads })) });
  await started(t, model);
  const before = reads;
  model.openSection("people");
  assert.equal(model.state.section, "people");
  await settled();
  assert.equal(reads, before + 1);
});

test("a start that fails part of the way still looks again every 20 seconds", async (t) => {
  let reads = 0;
  let broken = true;
  const { model } = makeHarness({
    client: client(() => setUp({ unread: ++reads })),
    backend: {
      told: async () => {
        if (broken) throw new Error("app-told-joins.json could not be read");
        return [];
      },
    },
  });
  t.mock.timers.enable({ apis: ["setInterval"] });
  await assert.rejects(started(t, model), /app-told-joins/);
  broken = false;
  const before = reads;
  t.mock.timers.tick(20_000);
  await settled();
  assert.equal(reads, before + 1);
});

test("invitations that wait stay current while Add an AI is open", async (t) => {
  const invite = (id: string) => ({ id, device: null, expires: null, made: 1 });
  let invites = [invite("inv_1"), invite("inv_2")];
  const { model } = makeHarness({
    client: client(() => setUp()),
    http: async (path) => (path === "/v1/agents/invites" ? { status: 200, body: JSON.stringify({ invites }) } : undefined),
  });
  await started(t, model);
  model.set({ addingAI: true });
  await model.loadWaitingCodes();
  assert.equal(model.state.waitingCodes.length, 2);
  invites = [invite("inv_2")];
  await model.refresh();
  assert.deepEqual(model.state.waitingCodes.map((code) => code.id), ["inv_2"]);
});

test("a list of invitations from before a new one was made does not take the new one off the screen", async (t) => {
  const held = deferred<void>();
  const { model } = makeHarness({
    client: client(() => setUp()),
    http: async (path) => {
      if (path !== "/v1/agents/invites") return undefined;
      await held.promise;
      return { status: 200, body: '{"invites":[]}' };
    },
  });
  await started(t, model);
  const listing = model.loadWaitingCodes();
  await settled();
  model.set({ aiCode: { id: "inv_new", token: "hi_new", expires: null } as unknown as AppModel["state"]["aiCode"] });
  held.resolve();
  await listing;
  assert.equal(model.state.aiCode?.id, "inv_new");
});

test("the form for a message that waits lists a session that opened after the form", { skip: onlyWithPictures }, async () => {
  const waits = { ...channelEnd(FIRST), role: "offered", peer: "bob@acme.test/desk/main", line: `modelhum connect-to-channel bob@acme.test/desk/main ${FIRST}` };
  const session = (name: string) => ({ id: name, name, folder: null, wake: true });
  let sessions = [session("Fix the login")];
  const { backend } = makeHarness({
    launch: { section: "channels", action: null },
    client: async (args) => {
      if (args[0] === "status") return ok(setUp());
      if (args[0] === "channels") return ok(JSON.stringify({ conversations: [], channels: [waits], clients: [] }));
      if (args[0] === "channel" && args[1] === "answer") return ok(JSON.stringify({ from: "bob@acme.test", program: "claude", contact: "bob@acme.test", compared: false, programs: [], sessions, folders: [] }));
      return ok('{"joins":[]}');
    },
  });
  const page = await windowWith(backend);
  await shows(page, "Fix the login");
  sessions = [...sessions, session("Write the report")];
  await press(page, "Channels");
  await shows(page, "Write the report");
  assert.deepEqual(page.problems, []);
  await page.close();
});

test("the Account screen that could not load tries again, and shows what changed when the person comes back to the window", { skip: onlyWithPictures }, async () => {
  const service = fakeClerk({ "ana@acme.test": "Ana Perez" });
  service.signedInBefore("ana@acme.test");
  let online = true;
  const { backend } = makeHarness({
    launch: { section: "settings", action: null, personToken: null },
    client: client(() => setUp()),
    http: async (path) => (path === "/v1/config" ? { status: 200, body: JSON.stringify({ version: "dev", signUp: "sign-in", clerk: { publishableKey: "pk_test_Y2xlcmsubW9kZWxodW0udGVzdCQ", issuer: "https://clerk.modelhum.test" }, install: null }) } : undefined),
    backend: {
      clerk: async (request) => {
        if (!online && request.path.startsWith("/me")) throw new Error("The network connection was lost.");
        return service.ask(request);
      },
    },
  });
  const page = await windowWith(backend);
  await shows(page, "Manage account");
  online = false;
  await press(page, "Manage account");
  await shows(page, "The network connection was lost.");
  online = true;
  await press(page, "Try again");
  await shows(page, "Signed-in devices");
  assert.equal(await page.run(`document.body.innerText.includes("The network connection was lost.")`), false);

  service.user("ana@acme.test").emails.push({ id: "idn_new", address: "ana.perez@gmail.com", verified: true, from: [] });
  await page.run(`window.dispatchEvent(new Event("focus"))`);
  await shows(page, "ana.perez@gmail.com");
  await page.close();
});
