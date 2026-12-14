import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { relayAndMachines } from "./harness.ts";
import { lyingRelay } from "./lying-relay.ts";

const { relay, machine } = relayAndMachines();

async function local(t: TestContext, device: string) {
  const desk = machine(device);
  const front = lyingRelay();
  await front.start(relay.url);
  t.after(() => front.stop());
  const email = device + "@acme.test";
  const args = ["setup", "--relay", front.url, "--email", email];
  const changes = (path: string, fields: object) => {
    const registrations: unknown[] = [];
    front.lie({
      pre(q) {
        if (q.path === "/v1/agents/keys") {
          registrations.push(q.body);
          return {};
        }
      },
      post(q,a) { return q.path === path ? { ...a, ...fields } : a; },
    });
    return registrations;
  };
  return { desk, args, changes, email, file: join(desk.home, "config.json") };
}

test("P-14: a changed email, machine or inconsistent address cannot solicit a signature", async t => {
  const { desk, args, changes, email, file } = await local(t, "relabel");
  await desk.ok(args);
  const before = readFileSync(file, "utf8");
  for (const change of [
    { email: "different@acme.test", address: "different@acme.test/relabel/main" },
    { machine: "different", statement: null },
    { address: email + "/unrequested/main" },
    { agent: "other", address: email + "/relabel/main", statement: null },
    { agent: "bad/name", address: email + "/relabel/bad/name" },
  ]) {
    const sent = changes("/v1/me", change);
    const result = await desk.run(["agents", "joins", "--json"]);
    assert.equal(sent.length, 0);
    assert.equal(result.code, 3);
    assert.equal(readFileSync(file, "utf8"), before);
  }
});

test("A-13: initial registration cannot bind keys to an unrequested agent", async t => {
  const { desk, args, changes, email, file } = await local(t, "first");
  const sent = changes("/v1/accounts", { agent: "other", address: email + "/first/other" });
  const res = await desk.run(args);
  assert.equal(res.code, 3);
  assert.equal(sent.length, 0);
  assert.equal(existsSync(file), false);
});

test("A-10: missing keys do not release a stored agent name on retry", async t => {
  const { desk, args, changes, email, file } = await local(t, "pending");
  await desk.ok(args);
  const saved = JSON.parse(readFileSync(file, "utf8"));
  delete saved.agents.main.keys;
  writeFileSync(file, JSON.stringify(saved));
  const sent = changes("/v1/me", { agent: "other", address: email + "/pending/other" });
  const result = await desk.run(["agents", "joins", "--json"]);
  assert.equal(sent.length, 0);
  assert.equal(result.code, 3);
  assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), saved);
});

test("A-12: an unrequested rename cannot rewrite the local device", async t => {
  const { desk, args, changes } = await local(t, "rename");
  await desk.ok(args);
  const sent = changes("/v1/devices/rename", { device: "surprise" });
  const result = await desk.run(["devices", "rename", "chosen"]);
  assert.equal(result.code, 3);
  assert.equal(sent.length, 0);
  assert.equal(desk.config().device, "rename");
});
