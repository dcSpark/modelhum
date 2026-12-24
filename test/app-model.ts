// The app's model with a program around it that a test writes by hand, for what the model does with
// answers that come late, fail, or change.

import type { AppEvent, Backend, HttpAnswer, Launch, Output } from "../app/src/backend.ts";
import { AppModel, type State } from "../app/src/model.ts";

export function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

export function ok(out: string): Output {
  return { code: 0, out, err: "", launched: true };
}

export function statusJson(overrides: Record<string, unknown> = {}): string {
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
    claudeChats: null,
    claudeExtension: null,
    programs: ["claude"],
    asking: null,
    watcher: { running: false, service: false },
    menu: { available: true, atLogin: false },
    analytics: { on: false, sends: false },
    ...overrides,
  });
}

export function makeHarness(overrides: {
  client: (args: string[]) => Promise<Output>;
  http?: (path: string, method: string, body: string | undefined) => Promise<HttpAnswer | undefined>;
  launch?: Partial<Launch>;
  backend?: Partial<Backend>;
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
  let tell: (event: AppEvent) => void = () => {};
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
    listen: (heard) => void (tell = heard),
    savedRelay: async () => null,
    saveRelay: async () => {},
    ...overrides.backend,
  };
  const model = new AppModel(backend);
  const snapshots: State[] = [];
  model.watch(() => snapshots.push(model.state));
  /** `tell` is what reaches the window from outside it, as the Rust side sends it. */
  return { model, snapshots, backend, tell: (event: AppEvent) => tell(event) };
}
