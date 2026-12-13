import assert from "node:assert/strict";
import { AppModel } from "../../../app/src/model.ts";

const localEmail = "owner@example.test";
const localRelay = "https://one.invalid";
const device = "studio";
const contacts = { contacts: [], incoming: [], outgoing: [] };
const noop = async () => {};
const ok = (value) => ({ code: 0, launched: true, out: JSON.stringify(value), err: "" });
const reply = (value) => ({ status: 200, body: JSON.stringify(value) });

function agent(email) {
  return { address: email + "/" + device + "/claude", device, agent: "claude", default: true, deviceDefault: true };
}

function status(configured) {
  return {
    ...contacts, version: "dev", setUp: configured, reachable: true, device, unread: 0,
    relay: configured ? localRelay : null, email: configured ? localEmail : null,
    agents: configured ? [{ ...agent(localEmail), name: "claude", program: "claude", here: true, unread: 0 }] : [],
    hooks: [], watcher: { running: false, service: false }, menu: { available: true, atLogin: false },
  };
}

async function replay(identity, result, expire) {
  const email = identity === "other" ? "second@example.test" : localEmail;
  const relay = identity === "remote" ? "https://two.invalid" : localRelay;
  const steps = [];
  let reset = false, removed = false, expired = false, outcome = "pending";
  const unexpected = [];
  function record(phase) {
    const displayed = model.state.email;
    const shown = displayed === localEmail ? "local" : displayed === null ? "none" : "other";
    steps.push({ phase, identity: phase === "local" ? "none" : identity, contacts: outcome, shown, expired, reset, removed });
  }

  // The stand-in observes both destructive calls. No client, account service or relay runs.
  const model = new AppModel({
    launch: async () => ({
      version: "dev", builtInRelay: relay, platform: "macos", mode: "do", section: "settings",
      action: ["show"], relay, personToken: null, canSendFeedback: false,
    }),
    listen() {}, log: noop, report: noop, tray: noop, saveState: noop, saveRelay: noop,
    told: async () => [], noticesOff: async () => false, loginItemOff: async () => false,
    async client(args) {
      const command = args.join(" ");
      switch (command) {
        case "status --json": return ok(status(!reset));
        case "channels --json": return ok({ conversations: [], channels: [], clients: [] });
        case "agents joins --json": return ok({ joins: [] });
        case "reset --yes --json":
          if (reset) unexpected.push("second reset");
          reset = true;
          record("reset");
          record("kept");
          return ok({ relay: "kept", devices: [device], kept: "Last device" });
        default: unexpected.push(command); throw new Error("Unexpected client command");
      }
    },
    async http({ url, method, body }) {
      const { origin, pathname } = new URL(url);
      if (origin !== relay) unexpected.push("unexpected relay " + origin);
      switch (method + " " + pathname) {
        case "GET /v1/config": return reply({ version: "dev", signUp: "sign-in" });
        case "GET /v1/person":
          record("loading");
          return reply({ email, name: "Example", agents: [agent(email)] });
        case "GET /v1/contacts":
          record("profile");
          return result === "failed" ? { status: 503, body: '{"detail":"Contacts unavailable"}' } : reply(contacts);
        case "POST /v1/devices/remove":
          if (JSON.parse(body).device !== device || removed) unexpected.push("wrong or duplicate removal");
          removed = true;
          return reply({});
        default: unexpected.push(method + " " + pathname); throw new Error("Unexpected request");
      }
    },
  });

  try {
    await model.start();
    assert.equal(model.state.email, localEmail);
    assert.equal(model.state.status.relay, localRelay);
    record("local");
    model.launch = { ...model.launch, personToken: "fixture" };
    await model.sessionChanged();
    assert.ok(model.state.signedIn && model.state.status.setUp);
    outcome = result;
    if (model.state.problem) {
      assert.equal(model.state.problem, "Contacts unavailable");
      record("error");
      model.set({ problem: null });
    }
    record("ready");
    // The two callbacks are from OtherAccountSheet and Settings, respectively.
    if (model.setUpForAnother !== null) {
      record("preserved");
      await model.signOut();
    } else {
      record("confirm");
      if (expire) {
        expired = true;
        model.launch = { ...model.launch, personToken: null };
        const refreshing = model.sessionChanged();
        assert.equal(model.state.signedIn, false);
        record("expired");
        await refreshing;
        record("notice");
        model.set({ problem: null });
        record("stale");
      }
      const before = steps.at(-1);
      await model.signOutHere();
      // Finish projects the request outcome before the final signed-out refresh.
      steps.push({ ...before, phase: reset ? "finished" : "preserved", reset, removed });
    }
    assert.deepEqual(unexpected, []);
    assert.equal(model.state.problem, null);
    assert.equal(model.state.signedIn, false);
    return steps;
  } finally {
    model.stop();
  }
}

export async function histories() {
  const runs = new Map();
  for (const identity of ["owner", "other", "remote"]) {
    for (const result of ["ok", "failed"]) {
      for (const expire of [false, true]) {
        const path = await replay(identity, result, expire);
        runs.set(JSON.stringify(path), path);
      }
    }
  }
  return [...runs.values()];
}
