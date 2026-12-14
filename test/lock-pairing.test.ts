import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { publicKeysOf, type PublicKeys } from "../client/src/seal.ts";
import { relayAndMachines, waitingJoin } from "./harness.ts";
import { lyingRelay } from "./lying-relay.ts";

const { relay, machine } = relayAndMachines();

test("P-22, P-24: concurrent approvers publish one approval, after saving both keys", async t => {
  const desk = machine("approval-desk");
  const laptop = machine("approval-laptop");
  const front = lyingRelay();
  await front.start(relay.url);
  t.after(() => front.stop());
  await desk.ok(["setup", "--relay", front.url, "--email", "locks@acme.test"]);
  const { token } = JSON.parse(await desk.ok(["agents", "invite", "--json"]));
  const asking = laptop.start(["setup", "--invite", token]);
  const { id } = await waitingJoin(desk);
  const approvals: { inviteGone: boolean; pins: { keys: PublicKeys; comparison: string }[] }[] = [];
  front.lie({
    pre(req) {
      if (req.path === "/v1/joins/approve") {
        const { pins } = JSON.parse(readFileSync(join(desk.home, "keys.json"), "utf8"));
        approvals.push({ inviteGone: !existsSync(join(desk.home, "invites.json")), pins });
      }
    },
  });
  const results = await Promise.all(Array.from({ length: 4 }, () => desk.run(["agents", "approve", id])));
  assert.deepEqual(results.map(r => r.code).sort(), [0, 3, 3, 3]);
  const joined = await asking.done;
  assert.equal(joined.code, 0, joined.stderr);
  assert.equal(approvals.length, 1);
  assert.equal(approvals[0]!.inviteGone, true);
  const pin = approvals[0]!.pins[0]!;
  assert.equal(pin.comparison, "matched");
  assert.deepEqual(pin.keys, publicKeysOf(laptop.config().agents.main!.keys));
});

test("A-22: an outstanding approval cannot set up a computer after a local reset", async () => {
  const desk = machine("pending-desk");
  const laptop = machine("pending-laptop");
  await desk.ok(["setup", "--email", "pending-reset@acme.test"]);
  const { token } = JSON.parse(await desk.ok(["agents", "invite", "--json"]));
  const asking = laptop.start(["setup", "--invite", token, "--wait", "20"]);
  const { id } = await waitingJoin(desk);
  assert.ok(existsSync(join(laptop.home, "join.json")));
  await laptop.ok(["reset", "--yes", "--local-only"]);
  await desk.ok(["agents", "approve", id]);
  const result = await asking.done;
  assert.equal(result.code, 3);
  for (const path of ["config.json", "keys.json", "join.json"]) {
    assert.equal(existsSync(join(laptop.home, path)), false, path);
  }
});
