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

async function replay(identity, result, scenario) {
  const email = identity === "other" ? "second@example.test" : localEmail;
  const relay = identity === "remote" ? "https://two.invalid" : localRelay;
  const profile = { email, name: "Example", agents: [agent(email)] };
  let signIns = 0;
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
        case "status --json":
          if (outcome !== "pending" && scenario === "status" && model.state.signedIn) {
            return { code: 1, launched: true, out: "", err: "Status unavailable" };
          }
          return ok(status(!reset));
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
        case "POST /v1/person":
          signIns++;
          assert.equal(outcome, "pending");
          assert.equal(model.state.signedIn, true);
          assert.deepEqual(JSON.parse(body), {});
          return reply(profile);
        case "GET /v1/person":
          assert.equal(signIns, 1, "one sign-in before the profile read");
          record(outcome === "pending" ? "loading" : "checking");
          if (outcome !== "pending") {
            if (scenario === "profile") return { status: 503, body: '{"detail":"Profile unavailable"}' };
            if (scenario === "during") await endSession("interrupted");
          }
          return reply(profile);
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

  async function endSession(phase) {
    expired = true;
    model.launch = { ...model.launch, personToken: null };
    const refreshing = model.sessionChanged();
    assert.equal(model.state.signedIn, false);
    record(phase);
    await refreshing;
  }

  try {
    await model.start();
    assert.equal(model.state.status.email, localEmail);
    assert.equal(model.state.email, null);
    assert.equal(model.accountHidden, true);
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
    // A mismatch takes the non-destructive "Sign out only" choice. The owner uses Settings.
    if (model.setUpForAnother !== null) {
      await model.signOut();
      record("preserved");
    } else {
      const confirmation = model.signOutConfirmation;
      assert.ok(confirmation);
      record("confirm");
      if (scenario === "before") {
        await endSession("expired");
        record("notice");
        model.set({ problem: null });
        record("stale");
      }
      await model.signOutHere(confirmation);
      record(reset ? "finished" : model.state.problem ? "blocked" : "preserved");
    }
    if (identity === "owner" && scenario === "live") {
      assert.ok(reset && removed, "Live owner sign-out must complete");
    }
    assert.equal(signIns, 1, "a refresh cannot create another account");
    assert.deepEqual(unexpected, []);
    const blocked = steps.at(-1).phase === "blocked";
    if (blocked) assert.match(model.state.problem, /Status unavailable|Profile unavailable/);
    else assert.equal(model.state.problem, null);
    assert.equal(model.state.signedIn, blocked);
    if (!blocked) {
      assert.equal(model.state.email, null);
      assert.equal(model.accountHidden, true);
      assert.deepEqual(model.devices, []);
      assert.deepEqual(model.tray.groups, []);
    }
    return steps;
  } finally {
    model.stop();
  }
}

export async function histories() {
  const runs = new Map();
  for (const identity of ["owner", "other", "remote"]) {
    for (const result of ["ok", "failed"]) {
      for (const scenario of ["live", "before", "during", "status", "profile"]) {
        const path = await replay(identity, result, scenario);
        runs.set(JSON.stringify(path), path);
      }
    }
  }
  return [...runs.values()];
}
