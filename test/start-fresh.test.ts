import assert from "node:assert/strict";
import { test } from "node:test";
import { clerk, signedIn } from "./fake-clerk.ts";
import { PROTOCOL_HEADER, relayAndMachines, until } from "./harness.ts";

const skip = process.env.MODELHUM_TEST_RELAY ? "needs the test's own relay, with sign-in" : false;
const { relay, machine } = relayAndMachines({ clerk, agentsPerAccount: 2 });
const CODE_SHOWN = /enter this code:\n {2}([A-Z]{4}-[A-Z]{4})\n/;

type Answer = { status: number; body: { address: string; agents: { agent: string; address: string }[]; maxAgents?: number; error?: string; state?: string; contacts?: { email: string }[] } };

function person(email: string) {
  const token = signedIn(Date.now, email, { name: "Person" });
  // The person signed in on the relay's page, which makes their account.
  const signedUp = fetch(`${relay.url}/v1/person`, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: "{}" });
  return async (path: string, body?: object): Promise<Answer> => {
    await signedUp;
    const response = await fetch(`${relay.url}${path}`, { method: body ? "POST" : "GET", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
    return { status: response.status, body: (await response.json()) as Answer["body"] };
  };
}

async function asking(who: ReturnType<typeof machine>, programs: Record<string, string>) {
  const setup = who.start(["setup"], undefined, programs);
  const code = await until(() => CODE_SHOWN.exec(setup.output().stdout)?.[1] ?? (setup.ended() && assert.fail(`setup ended: ${setup.output().stderr}`)), "the code");
  return { setup, code };
}

test("a signed-in person removes every agent of their account at once, and a machine that had no room is then set up", { skip }, async () => {
  const ask = person("gus@acme.test");
  const other = person("ida@acme.test");
  const old = machine("gus-old");
  const first = await asking(old, { CLAUDECODE: "1" });
  const seen = (await ask("/v1/links/look", { code: first.code })).body;
  assert.equal((await ask("/v1/links/answer", { code: first.code, approve: true, address: seen.address, agents: ["claude"] })).status, 200);
  assert.equal((await first.setup.done).code, 0);
  await old.ok(["agents", "add", "codex"], undefined, { CLAUDECODE: "1" });
  await old.ok(["contacts", "add", "ida@acme.test"], undefined, { CLAUDECODE: "1" });
  assert.equal((await other("/v1/contacts/accept", { email: "gus@acme.test" })).status, 200);

  const fresh = machine("gus-new");
  const second = await asking(fresh, { CLAUDECODE: "1" });
  assert.equal((await ask("/v1/links/look", { code: second.code })).body.error, "too_many_agents");

  const agent = old.config().agents.claude!.token;
  const refused = await fetch(`${relay.url}/v1/agents/remove-all`, { method: "POST", headers: { authorization: `Bearer ${agent}`, "content-type": "application/json", ...PROTOCOL_HEADER }, body: "{}" });
  assert.deepEqual([refused.status, ((await refused.json()) as { error: string }).error], [403, "person_only"], "an agent does not remove the account's agents");
  assert.equal((await other("/v1/agents/remove-all", {})).body.agents, 0, "another person's request removes nothing of this account");
  assert.equal((await ask("/v1/agents")).body.agents.length, 2);

  assert.deepEqual((await ask("/v1/agents/remove-all", {})).body, { state: "removed", agents: 2 });
  assert.deepEqual((await ask("/v1/agents")).body.agents, []);
  assert.equal((await fetch(`${relay.url}/v1/me`, { headers: { authorization: `Bearer ${agent}`, ...PROTOCOL_HEADER } })).status, 401, "a removed agent's token opens nothing");
  assert.deepEqual((await ask("/v1/contacts")).body.contacts?.map((contact) => contact.email), ["ida@acme.test"], "the contacts are the account's, and stay");

  const room = (await ask("/v1/links/look", { code: second.code })).body;
  assert.deepEqual([room.address, room.maxAgents], ["gus@acme.test/gus-new", undefined]);
  assert.equal((await ask("/v1/links/answer", { code: second.code, approve: true, address: room.address, agents: ["claude"] })).status, 200);
  assert.equal((await second.setup.done).code, 0);
  assert.deepEqual((await ask("/v1/agents")).body.agents.map((one) => one.address), ["gus@acme.test/gus-new/claude"]);
});
