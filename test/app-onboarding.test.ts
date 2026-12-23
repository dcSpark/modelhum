import assert from "node:assert/strict";
import { test } from "node:test";
import type { Backend, HttpAnswer, Launch, Output } from "../app/src/backend.ts";
import { AppModel, stepOptional, type State } from "../app/src/model.ts";

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

function ok(out: string): Output {
  return { code: 0, out, err: "", launched: true };
}

function statusJson(overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({
    version: "0.31.0",
    setUp: false,
    reachable: true,
    problem: null,
    relay: null,
    email: null,
    name: null,
    device: "studio",
    you: null,
    unread: 0,
    agents: [],
    contacts: [],
    incoming: [],
    outgoing: [],
    hooks: [],
    pluginReview: null,
    programs: ["claude"],
    asking: null,
    watcher: { running: false, service: false },
    menu: { available: true, atLogin: false },
    analytics: { on: false, sends: false },
    ...overrides,
  });
}

function makeHarness(overrides: {
  client: (args: string[]) => Promise<Output>;
  http?: (path: string, method: string, body: string | undefined) => Promise<HttpAnswer | undefined>;
  launch?: Partial<Launch>;
}) {
  const relay = "https://relay.modelhum.com";
  const launch: Launch = {
    version: "0.31.0",
    builtInRelay: relay,
    platform: "macos",
    mode: "window",
    section: null,
    action: ["show"],
    relay,
    personToken: "tok",
    canSendFeedback: false,
    canUsePasskeys: false,
    ...overrides.launch,
  };
  const backend: Backend = {
    launch: async () => launch,
    client: overrides.client,
    http: async ({ url, method, body }) => {
      const path = new URL(url).pathname;
      const custom = await overrides.http?.(path, method, body);
      if (custom) return custom;
      if (path === "/v1/config") return { status: 200, body: JSON.stringify({ version: "dev", signUp: "sign-in", clerk: null, install: null }) };
      if (path === "/v1/person") return { status: 200, body: JSON.stringify({ email: "ana@acme.test", name: "Ana", agents: [] }) };
      if (path === "/v1/contacts") return { status: 200, body: JSON.stringify({ contacts: [], incoming: [], outgoing: [] }) };
      throw new Error(`unexpected request ${method} ${path}`);
    },
    clerk: async () => ({ status: 200, body: "{}" }),
    clerkForget: async () => {},
    signInReturn: async () => null,
    open: async () => {},
    reveal: async () => {},
    log: async () => {},
    report: async () => {},
    sendFeedback: async () => {},
    passkey: async () => null,
    saveState: async () => {},
    tray: async () => {},
    askForNotices: async () => {},
    noticesOff: async () => false,
    openNoticeSettings: async () => {},
    notify: async () => false,
    told: async () => [],
    keepTold: async () => {},
    loginItemOff: async () => false,
    openLoginItems: async () => {},
    reopen: async () => {},
    finish: async () => {},
    listen: () => {},
    savedRelay: async () => null,
    saveRelay: async () => {},
  };
  const model = new AppModel(backend);
  const snapshots: State[] = [];
  model.watch(() => snapshots.push(model.state));
  return { model, snapshots };
}

test("onboarding marks both otherComputers and people as optional", () => {
  assert.deepEqual(
    (["signIn", "thisComputer", "otherComputers", "people"] as const).map((step) => [step, stepOptional(step)]),
    [
      ["signIn", false],
      ["thisComputer", false],
      ["otherComputers", true],
      ["people", true],
    ],
  );
});

test("approving this computer keeps a loading phase until status confirms setup is done", async () => {
  let setUp = false;
  let statusGate = deferred<void>();
  const approveStatusEntered = deferred<void>();
  let waitOnStatus = false;
  statusGate.resolve();

  const { model, snapshots } = makeHarness({
    client: async (args) => {
      if (args[0] === "status") {
        if (waitOnStatus) approveStatusEntered.resolve();
        await statusGate.promise;
        return ok(
          statusJson(
            setUp
              ? { setUp: true, relay: "https://relay.modelhum.com", email: "ana@acme.test", name: "Ana", agents: [{ device: "studio", name: "claude", address: "ana@acme.test/studio/claude", here: true, program: "claude", unread: 0, default: true, deviceDefault: true }] }
              : { asking: { code: "ABCD-EFGH", page: "https://relay.modelhum.com/link", expires: Date.now() + 60_000 } },
          ),
        );
      }
      if (args[0] === "channels") return ok(JSON.stringify({ conversations: [], channels: [], clients: [] }));
      if (args[0] === "agents" && args[1] === "joins") return ok(JSON.stringify({ joins: [] }));
      return ok("");
    },
    http: async (path) => {
      if (path === "/v1/links/look") {
        return { status: 200, body: JSON.stringify({ device: "studio", asked: "studio", address: "ana@acme.test/studio", agents: [{ agent: "claude", program: "claude", address: "ana@acme.test/studio/claude" }], maxAgents: null, terms: false }) };
      }
      if (path === "/v1/links/answer") {
        setUp = true;
        waitOnStatus = true;
        statusGate = deferred<void>();
        return { status: 200, body: JSON.stringify({ ok: true }) };
      }
      return undefined;
    },
  });

  await model.start();
  await model.reviewWaitingRequest();
  assert.equal(model.state.approval?.thisComputer, true);

  snapshots.length = 0;
  const approving = model.answerHere(true);
  await approveStatusEntered.promise;
  assert.equal(model.state.approval, null, "approval form closes once the relay accepts it");
  assert.equal(model.state.settingUp, "finishing", "finishing spinner holds while status collects the approved setup");
  assert.equal(model.state.status?.setUp, false);

  statusGate.resolve();
  await approving;
  model.stop();

  assert.equal(model.state.status?.setUp, true);
  assert.equal(model.state.settingUp, null);
  const flashedIdleButton = snapshots.some((s) => s.status?.setUp !== true && s.approval === null && s.settingUp === null);
  assert.equal(flashedIdleButton, false, "never falls back to the idle setup button while finishing approval");
});

test("declining this computer keeps the approval state until status clears the waiting request", async () => {
  let asking: { code: string; page: string; expires: number } | null = { code: "ABCD-EFGH", page: "https://relay.modelhum.com/link", expires: Date.now() + 60_000 };
  let statusGate = deferred<void>();
  const declineStatusEntered = deferred<void>();
  let waitOnStatus = false;
  statusGate.resolve();

  const { model, snapshots } = makeHarness({
    client: async (args) => {
      if (args[0] === "status") {
        if (waitOnStatus) declineStatusEntered.resolve();
        await statusGate.promise;
        return ok(statusJson({ asking }));
      }
      return ok("");
    },
    http: async (path) => {
      if (path === "/v1/links/look") {
        return { status: 200, body: JSON.stringify({ device: "studio", asked: "studio", address: "ana@acme.test/studio", agents: [{ agent: "claude", program: "claude", address: "ana@acme.test/studio/claude" }], maxAgents: null, terms: false }) };
      }
      if (path === "/v1/links/answer") {
        asking = null;
        waitOnStatus = true;
        statusGate = deferred<void>();
        return { status: 200, body: JSON.stringify({ ok: true }) };
      }
      return undefined;
    },
  });

  await model.start();
  await model.reviewWaitingRequest();
  snapshots.length = 0;

  const declining = model.answerHere(false);
  await declineStatusEntered.promise;
  assert.notEqual(model.state.approval, null, "approval stays up while status clears the declined request");

  statusGate.resolve();
  await declining;
  model.stop();

  assert.equal(model.state.approval, null);
  assert.equal(model.state.status?.asking, null);
  const flashedReview = snapshots.some((s) => s.approval === null && s.status?.asking !== null);
  assert.equal(flashedReview, false, "never flashes Review and approve for a request that was already declined");
});

test("setUpHere and setUpInBrowser keep a loading phase through every async step", async () => {
  let setUp = false;
  let asking: { code: string; page: string; expires: number } | null = null;
  let setupGate = deferred<void>();
  let statusGate = deferred<void>();
  const browserStatusEntered = deferred<void>();
  let waitOnBrowserStatus = false;
  statusGate.resolve();

  const { model, snapshots } = makeHarness({
    client: async (args) => {
      if (args[0] === "setup") {
        await setupGate.promise;
        if (args.includes("--no-browser")) {
          asking = { code: "WXYZ-QRST", page: "https://relay.modelhum.com/link", expires: Date.now() + 60_000 };
        } else {
          setUp = true;
          asking = null;
          waitOnBrowserStatus = true;
          statusGate = deferred<void>();
        }
        return ok("");
      }
      if (args[0] === "status") {
        if (waitOnBrowserStatus) browserStatusEntered.resolve();
        await statusGate.promise;
        return ok(statusJson({ setUp, asking }));
      }
      if (args[0] === "channels") return ok(JSON.stringify({ conversations: [], channels: [], clients: [] }));
      if (args[0] === "agents" && args[1] === "joins") return ok(JSON.stringify({ joins: [] }));
      return ok("");
    },
    http: async (path) => {
      if (path === "/v1/links/look") {
        return { status: 200, body: JSON.stringify({ device: "studio", asked: "studio", address: "ana@acme.test/studio", agents: [{ agent: "claude", program: "claude", address: "ana@acme.test/studio/claude" }], maxAgents: null, terms: false }) };
      }
      return undefined;
    },
  });

  await model.start();
  snapshots.length = 0;

  const preparing = model.setUpHere();
  assert.equal(model.state.settingUp, "preparing", "setUpHere switches immediately into preparing");
  setupGate.resolve();
  await preparing;
  assert.equal(model.state.approval?.code, "WXYZ-QRST");
  assert.equal(model.state.settingUp, null);
  assert.equal(
    snapshots.some((s) => s.approval === null && s.settingUp === null),
    false,
    "setUpHere never returns to an idle button before approval is shown",
  );

  model.set({ approval: null });
  snapshots.length = 0;
  setupGate = deferred<void>();
  const browserSetup = model.setUpInBrowser();
  assert.equal(model.state.settingUp, "browser");
  setupGate.resolve();
  await browserStatusEntered.promise;
  assert.equal(model.state.settingUp, "finishing", "browser setup transitions into finishing while refresh runs");
  statusGate.resolve();
  await browserSetup;
  model.stop();

  assert.equal(model.state.status?.setUp, true);
  assert.equal(model.state.settingUp, null);
  assert.equal(
    snapshots.some((s) => s.status?.setUp !== true && s.settingUp === null),
    false,
    "setUpInBrowser never flashes the setup button before status confirms setup",
  );
});

test("opening signed in on an unconfigured computer shows preparing immediately before auto-setup resolves", async () => {
  let asking: { code: string; page: string; expires: number } | null = null;
  const setupGate = deferred<void>();
  const setupEntered = deferred<void>();
  const { model, snapshots } = makeHarness({
    launch: { action: null },
    client: async (args) => {
      if (args[0] === "setup") {
        setupEntered.resolve();
        await setupGate.promise;
        asking = { code: "MNOP-QRST", page: "https://relay.modelhum.com/link", expires: Date.now() + 60_000 };
        return ok("");
      }
      if (args[0] === "status") return ok(statusJson({ asking }));
      return ok("");
    },
    http: async (path) => {
      if (path === "/v1/links/look") {
        return { status: 200, body: JSON.stringify({ device: "studio", asked: "studio", address: "ana@acme.test/studio", agents: [{ agent: "claude", program: "claude", address: "ana@acme.test/studio/claude" }], maxAgents: null, terms: false }) };
      }
      return undefined;
    },
  });

  const starting = model.start();
  await setupEntered.promise;
  assert.equal(model.state.loaded, true);
  assert.equal(model.state.settingUp, "preparing");

  setupGate.resolve();
  await starting;
  model.stop();

  assert.equal(model.state.approval?.code, "MNOP-QRST");
  assert.equal(model.state.settingUp, null);
  const flashedIdleAfterLoad = snapshots.some((s) => s.loaded && s.approval === null && s.settingUp === null);
  assert.equal(flashedIdleAfterLoad, false, "never renders the idle setup button after load while auto-setup is preparing");
});

test("setting this computer up at a terminal takes the open app from its setup screen to My Devices", async () => {
  let setUp = false;
  const { model } = makeHarness({
    launch: { personToken: null },
    client: async ([command]) => ok(command === "status" ? statusJson({ setUp, email: setUp ? "ana@acme.test" : null }) : "{}"),
  });
  try {
    await model.start();
    await model.refresh();
    assert.equal(model.state.onboarding, true);
    setUp = true;
    await model.refresh();
    assert.deepEqual([model.state.signedIn, model.state.onboarding, model.state.section], [false, false, "devices"]);
    model.set({ onboarding: true });
    await model.refresh();
    assert.equal(model.state.onboarding, true, "only the setup itself leaves the screen");
  } finally {
    model.stop();
  }
});

test("Settings ties sign-out to the local account, relay and current sign-in even if contacts fail", async () => {
  const local = "ana@acme.test";
  const relay = "https://one.invalid";
  let profile = "bob@acme.test";
  let setupRelay: string | null = relay;
  let resets = 0;
  const { model } = makeHarness({
    launch: { relay, personToken: null },
    client: async ([command]) => {
      if (command === "status") return ok(statusJson({ setUp: true, relay: setupRelay, email: local }));
      if (command === "reset") resets++;
      return ok("{}");
    },
    http: async (path) => {
      if (path === "/v1/person") return { status: 200, body: JSON.stringify({ email: profile, name: "Test", agents: [] }) };
      if (path === "/v1/contacts") return { status: 503, body: '{"detail":"Contacts unavailable"}' };
    },
  });
  try {
    await model.start();
    assert.equal(model.state.status?.email, local);
    assert.equal(model.state.email, local, "the setup of the computer is enough until the person signs in");
    model.launch = { ...model.launch, personToken: "second" };
    await model.sessionChanged();
    assert.equal(model.state.email, profile);
    assert.equal(model.state.problem, "Contacts unavailable");
    assert.equal(model.setUpForAnother, local);
    assert.equal(model.signOutConfirmation, null);
    await model.signOutHere();
    assert.equal(model.state.signedIn, false);

    profile = local;
    model.launch = { ...model.launch, personToken: "first" };
    for (setupRelay of [null, "https://two.invalid"]) {
      await model.sessionChanged();
      assert.equal(model.signOutConfirmation, null);
      await model.setUpForSignedIn();
    }
    setupRelay = relay;
    await model.sessionChanged();
    const confirmation = model.signOutConfirmation;
    assert.ok(confirmation);
    await model.sessionChanged();
    await model.signOutHere(confirmation);
    assert.equal(model.state.signedIn, true);
    await model.signOut();
    await model.signOutHere(confirmation);
    assert.equal(resets, 0);
  } finally {
    model.stop();
  }
});

test("a sign-in that ends during the last account check cannot reset this computer", async () => {
  const entered = deferred<void>();
  const finish = deferred<void>();
  const relay = "https://one.invalid";
  let requests = 0;
  let resets = 0;
  const { model } = makeHarness({
    launch: { relay },
    client: async ([command]) => {
      if (command === "status") return ok(statusJson({ setUp: true, email: "ana@acme.test", relay }));
      if (command === "reset") resets++;
      return ok("{}");
    },
    http: async (path, method) => {
      if (path === "/v1/person" && method === "GET" && ++requests === 2) {
        entered.resolve();
        await finish.promise;
      }
      return undefined;
    },
  });
  try {
    await model.start();
    const pending = model.signOutHere();
    await entered.promise;
    await model.signOut();
    finish.resolve();
    await pending;
    assert.equal(resets, 0);
    assert.equal(model.state.signedIn, false);
  } finally {
    model.stop();
  }
});

test("a local reset cannot follow a different sign-in or erase a replacement setup", async () => {
  const relay = "https://one.invalid";
  let email = "old@acme.test";
  let resets = 0;
  const { model } = makeHarness({
    launch: { relay, personToken: null },
    client: async ([command]) => {
      if (command === "status") return ok(statusJson({ setUp: true, relay, email }));
      if (command === "reset") resets++;
      return ok("{}");
    },
  });
  try {
    await model.start();
    const signedOut = model.localResetConfirmation;
    assert.ok(signedOut);
    model.launch = { ...model.launch, personToken: "new" };
    await model.sessionChanged();
    await model.resetLocalAndSignOut(signedOut);
    const before = model.localResetConfirmation;
    assert.ok(before);
    email = "replacement@acme.test";
    await model.resetLocalAndSignOut(before);
    assert.equal(resets, 0);
    assert.equal(model.state.signedIn, true);
    assert.equal(model.state.status?.email, email);
  } finally {
    model.stop();
  }
});
