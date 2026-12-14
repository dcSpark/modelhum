import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { parseToken, requestOf, sealJoin } from "../client/src/join.ts";
import { newAgentKeys, publicKeysOf } from "../client/src/seal.ts";
import { relayAndMachines } from "./harness.ts";
import { lyingRelay } from "./lying-relay.ts";

const { relay, machine } = relayAndMachines();
const joinId = "join_" + "5".repeat(26);
const day = 86_400_000;

async function fixture(t: TestContext, name: string) {
  const desk = machine(name);
  const front = lyingRelay();
  await front.start(relay.url);
  t.after(() => front.stop());
  await desk.ok(["setup", "--relay", front.url, "--email", name + "@acme.test"]);
  const invites = join(desk.home, "invites.json");
  const answered = join(desk.home, "answered.json");
  const make = async (...args: string[]) => JSON.parse(await desk.ok(["agents", "invite", ...args, "--json"])) as {
    id: string; token: string; expires: number | null; email: string;
  };
  function offer(token: string, device: string) {
    const line = parseToken(token)!;
    const request = requestOf(line, { machine: "pair", device, agent: "main", program: null }, publicKeysOf(newAgentKeys()));
    const wire = sealJoin(line, publicKeysOf(desk.config().agents.main!.keys), request);
    const sent: unknown[] = [];
    front.lie({ pre(q) {
      if (q.path === "/v1/joins") return { joins: [{ ...wire, asked: Date.now(), expires: Date.now() + day, id: joinId }] };
      if (q.path === "/v1/joins/decline") return {};
      if (q.path === "/v1/joins/approve") {
        sent.push(q.body);
        return { address: name + "@acme.test/" + device + "/main" };
      }
    } });
    return sent;
  }
  return { desk, front, invites, answered, make, offer };
}

test("P-22: a relay cannot extend a finite invitation or name another inviter", async t => {
  const { front, make, invites } = await fixture(t, "deadline");
  front.lie({ post: (q, a) => q.path.endsWith("/invites/encrypted") ? { ...a, expires: null, email: "elsewhere@acme.test" } : a });
  for (const mins of [15, 1]) {
    const before = Date.now();
    const made = await make(...(mins === 15 ? [] : ["--expires", "1m"]));
    const held = JSON.parse(readFileSync(invites, "utf8"))[made.id];
    assert.ok(made.expires !== null && before + mins * 60000 <= made.expires && made.expires <= Date.now() + mins * 60000);
    assert.equal(held.expires, made.expires);
    assert.equal(made.email, "deadline@acme.test");
  }
});

test("P-22: an answered ID stays blocked for a non-expiring invitation", async t => {
  const { desk, make, offer, answered } = await fixture(t, "declined");
  const line = await make("--expires", "never");
  const sent = offer(line.token, "visitor");
  await desk.ok(["agents", "decline", joinId]);
  writeFileSync(answered, JSON.stringify({ [joinId]: Date.now() - 3 * day }));
  await desk.ok(["agents", "decline", "join_" + "7".repeat(26)]);
  const approval = await desk.run(["agents", "approve", joinId]);
  assert.equal(sent.length, 0);
  assert.equal(approval.code, 3);
  assert.deepEqual(JSON.parse(await desk.ok(["agents", "joins", "--json"])), { joins: [] });
});

test("A-13: a named invitation authorizes only the specified device", async t => {
  const { desk, make, offer } = await fixture(t, "named");
  const line = await make("studio");
  const sent = offer(line.token, "visitor");
  const approval = await desk.run(["agents", "approve", joinId]);
  assert.equal(sent.length, 0);
  assert.equal(approval.code, 3);
  const valid = offer(line.token, "studio");
  await desk.ok(["agents", "approve", joinId]);
  assert.equal(valid.length, 1);
});

test("A-13: replacing a named invitation also retires its local secret", async t => {
  const { desk, make, offer, invites } = await fixture(t, "replace");
  const old = await make("studio");
  const keep = await make();
  const next = await make("studio");
  const sent = offer(old.token, "studio");
  const approval = await desk.run(["agents", "approve", joinId]);
  assert.equal(sent.length, 0);
  assert.equal(approval.code, 3);
  assert.deepEqual(Object.keys(JSON.parse(readFileSync(invites, "utf8"))).sort(), [keep.id, next.id].sort());
});

test("P-22: cancelling on the inviting computer works when a relay hides the line", async t => {
  const { desk, front, make, invites } = await fixture(t, "withdraw");
  const line = await make();
  front.lie({ pre: q => q.path === "/v1/agents/invites" ? { invites: [] } : undefined });
  await desk.ok(["agents", "invites", "cancel", line.id.slice(0, 8)]);
  assert.equal(existsSync(invites), false);
});
