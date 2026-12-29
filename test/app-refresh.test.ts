import assert from "node:assert/strict";
import { after, test, type TestContext } from "node:test";
import type { AppEvent, Backend } from "../app/src/backend.ts";
import type { AppModel } from "../app/src/model.ts";
import type { WaitingCode } from "../app/src/types.ts";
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

const shows = (page: Page, words: string) => eventually(() => page.call((wanted) => document.body.innerText.includes(wanted), words), words);
const press = (page: Page, label: string) => page.call((words) => [...document.querySelectorAll("button")].find((button) => button.textContent.includes(words))!.click(), label);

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

test("a refresh that never ends does not stop the ones after it, or the ones that already wait for it", async (t) => {
  let stuck = false;
  const { model } = makeHarness({ client: client(() => (stuck ? new Promise<string>(() => {}) : setUp({ unread: 7 }))) });
  await started(t, model);
  t.mock.timers.enable({ apis: ["setTimeout"] });
  stuck = true;
  void model.refresh();
  await settled();
  stuck = false;
  let ended = false;
  void model.refresh().then(() => (ended = true));
  await settled();
  t.mock.timers.tick(60_000);
  await settled();
  assert.deepEqual([ended, model.state.status?.unread], [true, 7]);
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

for (const event of [{ kind: "changed" }, { kind: "focused" }, { kind: "menu", id: "show:people:0" }, { kind: "menu", id: `show:thread:${SECOND}` }] satisfies AppEvent[]) {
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

const watching = { watcher: { running: true, service: true } };

async function readsWhileItWaits(t: TestContext, harness: ReturnType<typeof makeHarness>, reads: () => number, prepare: () => void = () => {}): Promise<{ soon: number; later: number }> {
  t.mock.timers.enable({ apis: ["setInterval", "Date"], now: Date.now() });
  await started(t, harness.model);
  prepare();
  const before = reads();
  const wait = async (seconds: number) => {
    for (let waited = 0; waited < seconds; waited += 20) {
      t.mock.timers.tick(20_000);
      await settled();
    }
    return reads() - before;
  };
  return { soon: await wait(60), later: await wait(240) };
}

test("a window that hears of each change on this computer looks by itself only every 5 minutes", async (t) => {
  let reads = 0;
  const harness = makeHarness({ client: client(() => (reads++, setUp(watching))) });
  assert.deepEqual(await readsWhileItWaits(t, harness, () => reads), { soon: 0, later: 1 });
});

test("the times on show stay current between two looks", async (t) => {
  let reads = 0;
  const harness = makeHarness({ client: client(() => (reads++, setUp(watching))) });
  let drawn = 0;
  await readsWhileItWaits(t, harness, () => reads, () => harness.model.watch(() => drawn++));
  assert.ok(drawn >= 15, `drawn ${drawn} times in 5 minutes`);
});

const inAnHour = () => Date.now() + 3_600_000;
for (const { name, status = watching, http, prepare } of [
  { name: "no watcher runs", status: {} },
  { name: "the client cannot reach the relay", status: { ...watching, reachable: false } },
  { name: "this computer waits for its approval", status: { ...watching, asking: { code: "ABCD-EFGH", page: "https://relay.modelhum.com/link", expires: inAnHour() } } },
  { name: "Add an AI is open", prepare: (model) => model.set({ addingAI: true }) },
  { name: "Add a device is open", prepare: (model) => model.set({ addingDevice: true }) },
  { name: "an invitation waits for its computer", prepare: (model) => model.set({ waitingCodes: [{ id: "inv_1", device: null, expires: inAnHour(), made: 1 }] }) },
  { name: "the app cannot reach the relay", http: (path) => path === "/v1/contacts" },
] as { name: string; status?: Record<string, unknown>; http?: (path: string) => boolean; prepare?: (model: AppModel) => void }[]) {
  test(`the window looks every 20 seconds while ${name}`, async (t) => {
    let reads = 0;
    const harness = makeHarness({
      client: client(() => (reads++, setUp(status))),
      http: async (path) => {
        if (http?.(path)) throw new Error("The network connection was lost.");
        return path === "/v1/agents/invites" ? { status: 200, body: JSON.stringify({ invites: harness.model.state.waitingCodes }) } : undefined;
      },
    });
    assert.equal((await readsWhileItWaits(t, harness, () => reads, () => prepare?.(harness.model))).soon, 3);
  });
}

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
  model.set({ aiCode: { id: "inv_new", token: "hi_new", expires: null } });
  held.resolve();
  await listing;
  assert.equal(model.state.aiCode?.id, "inv_new");
});

test("the reason that nothing could be loaded shows one time, and again only after a good load", async (t) => {
  let online = true;
  const { model } = makeHarness({
    client: client(() => setUp()),
    http: async (path) => {
      if (!online && path === "/v1/person") throw new Error("The network connection was lost.");
      return undefined;
    },
  });
  await started(t, model);
  const lose = async () => {
    online = false;
    await model.refresh();
    assert.equal(model.state.problem, "The network connection was lost.");
    model.set({ problem: null });
  };
  await lose();
  model.openSection("people");
  await model.refresh();
  assert.equal(model.state.problem, null);
  online = true;
  await model.refresh();
  await lose();
});

test("invitations that cannot be listed in the background leave the list and show no problem", async (t) => {
  const list: WaitingCode[] = [{ id: "inv_1", device: null, expires: Date.now() + 1e6, made: 1 }];
  let answers = true;
  const { model } = makeHarness({
    client: client(() => setUp()),
    http: async (path) => (path === "/v1/agents/invites" && !answers ? { status: 503, body: '{"error":"busy","detail":"The relay is busy."}' } : undefined),
  });
  await started(t, model);
  model.set({ addingAI: true, waitingCodes: list });
  answers = false;
  await model.refresh();
  assert.deepEqual([model.state.problem, model.state.waitingCodes], [null, list]);
});

const signInOffered = { status: 200, body: JSON.stringify({ version: "dev", signUp: "sign-in", clerk: { publishableKey: "pk_test_Y2xlcmsubW9kZWxodW0udGVzdCQ", issuer: "https://clerk.modelhum.test" }, install: null }) };
const asks = { asking: { code: "ABCD-EFGH", page: "https://relay.modelhum.com/link", expires: Date.now() + 1e6 } };

test("a refresh that runs while a new person signs in does not say that they have no account", async (t) => {
  const service = fakeClerk({ "new@acme.test": "New Person" });
  const made = deferred<void>();
  let hasAccount = false;
  let held: Promise<void> | null = null;
  const { model, snapshots, tell } = makeHarness({
    launch: { personToken: null, action: null },
    client: client(async () => {
      const until = held;
      held = null;
      await until;
      return statusJson(asks);
    }),
    http: async (path, method) => {
      if (path === "/v1/config") return signInOffered;
      if (path === "/v1/person" && method === "POST") {
        await made.promise;
        hasAccount = true;
        return { status: 200, body: "{}" };
      }
      if (path === "/v1/person" && !hasAccount) return { status: 404, body: '{"error":"no_account","detail":"This email has no account on this relay."}' };
      if (path === "/v1/links/look") return { status: 404, body: '{"error":"gone","detail":"The request is gone."}' };
      return undefined;
    },
    backend: { clerk: (request) => service.ask(request) },
  });
  await started(t, model);
  const slow = deferred<void>();
  held = slow.promise;
  tell({ kind: "focused" });
  await settled();
  const step = await model.clerk!.sendCode("new@acme.test");
  await model.clerk!.verify(step, service.CODE);
  await settled();
  slow.resolve();
  tell({ kind: "focused" });
  await settled();
  made.resolve();
  await settled();
  await model.refresh();
  assert.equal(snapshots.some(({ problem }) => problem?.includes("no account")), false);
  assert.equal(model.state.email, "ana@acme.test", "the account that the relay names");
});

test("a sign-in that a refresh restores sets the computer up in that refresh", async (t) => {
  const service = fakeClerk({});
  service.signedInBefore("ana@acme.test");
  let online = false;
  let asked = false;
  const { model } = makeHarness({
    launch: { personToken: null, action: null },
    client: async (args) => {
      if (args[0] === "setup") asked = true;
      return client(() => statusJson(asked ? asks : {}))(args);
    },
    http: async (path) => {
      if (!online) throw new Error("The network connection was lost.");
      return path === "/v1/config" ? signInOffered : undefined;
    },
    backend: {
      clerk: async (request) => {
        if (!online) throw new Error("The network connection was lost.");
        return service.ask(request);
      },
    },
  });
  await started(t, model);
  assert.equal(asked, false);
  online = true;
  await model.refresh();
  assert.equal(asked, true);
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

test("a refresh does not move the full trust of a message to a session that the person did not choose", { skip: onlyWithPictures }, async () => {
  const waits = { ...channelEnd(FIRST), role: "offered", peer: "bob@acme.test/desk/main", line: `modelhum connect-to-channel bob@acme.test/desk/main ${FIRST}` };
  const session = (name: string) => ({ id: name, name, folder: null, wake: true });
  const claude = { program: "claude", name: "Claude Code", can: "It reads files.", modes: [{ mode: "auto", can: "It runs commands." }] };
  const login = session("Fix the login");
  const deploy = session("Deploy");
  for (const { programs, first, then, stays } of [
    { programs: [claude], first: [login], then: [deploy], stays: false },
    { programs: [], first: [login, deploy], then: [deploy, login], stays: true },
  ]) {
    let sessions = first;
    const { backend } = makeHarness({
      launch: { section: "channels", action: null },
      client: async (args) => {
        if (args[0] === "status") return ok(setUp());
        if (args[0] === "channels") return ok(JSON.stringify({ conversations: [], channels: [waits], clients: [] }));
        if (args[0] === "channel" && args[1] === "answer") return ok(JSON.stringify({ from: "bob@acme.test", program: "claude", contact: "bob@acme.test", compared: false, programs, sessions, folders: [] }));
        return ok('{"joins":[]}');
      },
    });
    const page = await windowWith(backend);
    await shows(page, "Fix the login");
    await page.run(`(() => {
      const picker = document.querySelector(".answer-message select");
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value").set.call(picker, "Fix the login");
      picker.dispatchEvent(new Event("change", { bubbles: true }));
      document.querySelector(".answer-message input").click();
    })()`);
    const form = () =>
      page.run<{ session: string; trust: boolean; ready: boolean }>(`(() => {
        const form = document.querySelector(".answer-message");
        return { session: form.querySelector("select").value, trust: form.querySelector("input")?.checked ?? false, ready: !form.querySelector(".actions .button").disabled };
      })()`);
    await eventually(async () => (await form()).trust, "full trust");
    sessions = then;
    await press(page, "Channels");
    await eventually(() => page.run<boolean>(`document.querySelector(".answer-message option[value='Deploy']") !== null`), "the new list");
    await new Promise((resolve) => setTimeout(resolve, 300));
    if (stays) assert.deepEqual(await form(), { session: "Fix the login", trust: true, ready: true });
    else {
      assert.deepEqual(await form(), { session: "", trust: false, ready: false });
      await shows(page, "The session that you chose is not open now.");
    }
    await page.close();
  }
});

test("the Account screen that could not load tries again, and shows what changed when the person comes back to the window", { skip: onlyWithPictures }, async () => {
  const service = fakeClerk({ "ana@acme.test": "Ana Perez" });
  service.signedInBefore("ana@acme.test");
  let online = true;
  let held: Promise<void> | null = null;
  const { backend } = makeHarness({
    launch: { section: "settings", action: null, personToken: null },
    client: client(() => setUp()),
    http: async (path) => (path === "/v1/config" ? signInOffered : undefined),
    backend: {
      clerk: async (request) => {
        if (!online && request.path.startsWith("/me")) throw new Error("The network connection was lost.");
        const answer = await service.ask(request);
        if (held !== null && request.path === "/me") {
          const until = held;
          held = null;
          await until;
        }
        return answer;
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

  const slow = deferred<void>();
  held = slow.promise;
  await page.run(`window.dispatchEvent(new Event("focus"))`);
  await eventually(async () => held === null, "the slow read of the account");
  service.user("ana@acme.test").emails.push({ id: "idn_new", address: "ana.perez@gmail.com", verified: true, from: [] });
  await page.run(`window.dispatchEvent(new Event("focus"))`);
  await shows(page, "ana.perez@gmail.com");
  slow.resolve();
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.equal(await page.run(`document.body.innerText.includes("ana.perez@gmail.com")`), true, "an older read does not undo a newer one");
  await page.close();
});
