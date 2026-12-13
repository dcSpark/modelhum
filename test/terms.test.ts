import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { clerk, signedIn } from "./fake-clerk.ts";
import { relayAndMachines, until } from "./harness.ts";
import { startIngest, type Ingest } from "./ingest.ts";

const skip = process.env.MODELHUM_TEST_RELAY ? "needs the test's own relays" : false;
const legal = { terms: "# Terms of this relay\n", privacy: "# Privacy on this relay\n" };
const withTerms = relayAndMachines({ clerk, legal });
const withoutTerms = relayAndMachines({ clerk });
const withoutSignIn = relayAndMachines();

let ingest: Ingest;
before(async () => {
  ingest = await startIngest();
});
after(() => ingest.close());
const withAddress = () => ({ MODELHUM_SENTRY_DSN: ingest.dsn });

const CODE_SHOWN = /enter this code:\n  ([A-Z]{4}-[A-Z]{4})\n/;
const SENDS = "\nModelhum sends error reports, timings and log lines to its makers.\nTo turn this off, run:\n  modelhum analytics off\n";
const CAN_SEND =
  "\nAnalytics is off for this computer.\n" +
  "With analytics on, Modelhum sends error reports, timings and log lines to its makers. They hold no message text.\n\n" +
  "To turn it on, the person runs in a terminal:\n  modelhum analytics on\n";

type Machine = ReturnType<typeof withTerms.machine>;
const choice = (who: Machine) => (existsSync(join(who.home, "analytics.json")) ? readFileSync(join(who.home, "analytics.json"), "utf8") : null);

function person(relay: { url: string }, email: string) {
  const token = signedIn(Date.now, email, { name: "Person" });
  // The person signed in on the relay's page, which makes their account.
  const signedUp = fetch(`${relay.url}/v1/person`, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: "{}" });
  return async (path: string, body: object) => {
    await signedUp;
    const response = await fetch(`${relay.url}${path}`, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify(body) });
    return { status: response.status, body: (await response.json()) as { address: string; agents: { agent: string }[]; terms?: boolean; error?: string } };
  };
}

async function asking(who: Machine, extra: Record<string, string> = {}) {
  const setup = who.start(["setup"], undefined, { CLAUDECODE: "1", ...extra });
  const code = await until(() => CODE_SHOWN.exec(setup.output().stdout)?.[1] ?? (setup.ended() && assert.fail(`setup ended: ${setup.output().stderr}`)), "the code");
  return { setup, code };
}

test("a relay with terms approves a person's first machine only with their acceptance, once, and gives the machine their choice for analytics", { skip }, async () => {
  const { relay, machine } = withTerms;
  const ask = person(relay, "ana@acme.test");
  const laptop = machine("ana-laptop");
  const first = await asking(laptop, withAddress());
  const seen = (await ask("/v1/links/look", { code: first.code })).body;
  assert.equal(seen.terms, true);
  const approval = { code: first.code, approve: true, address: seen.address, agents: seen.agents.map((a) => a.agent) };

  for (const terms of [undefined, false, "yes"]) {
    const refused = await ask("/v1/links/answer", { ...approval, analytics: true, ...(terms === undefined ? {} : { terms }) });
    assert.deepEqual([refused.status, refused.body.error], [400, "terms_not_accepted"], String(terms));
  }
  assert.equal((await ask("/v1/links/look", { code: first.code })).body.terms, true, "a refused approval accepted nothing");
  assert.equal((await ask("/v1/links/answer", { ...approval, terms: true, analytics: "yes" })).status, 400);

  assert.equal((await ask("/v1/links/answer", { ...approval, terms: true, analytics: true })).status, 200);
  const done = await first.setup.done;
  assert.equal(done.code, 0, done.stderr);
  assert.equal(choice(laptop), '{"off":false}\n');
  assert.ok(done.stdout.endsWith(SENDS), done.stdout);

  const studio = machine("ana-studio");
  const second = await asking(studio, withAddress());
  const again = (await ask("/v1/links/look", { code: second.code })).body;
  assert.equal(again.terms, undefined, "the account accepted already");
  assert.equal((await ask("/v1/links/answer", { code: second.code, approve: true, address: again.address, agents: again.agents.map((a) => a.agent), analytics: false })).status, 200);
  const next = await second.setup.done;
  assert.equal(next.code, 0, next.stderr);
  assert.equal(choice(studio), '{"off":true}\n');
  assert.doesNotMatch(next.stdout, /[Aa]nalytics/, "the person chose on the page, so setup says nothing more");
});

test("a relay with terms serves them, and a relay without terms asks for none", { skip }, async () => {
  for (const [path, text] of [["/terms", legal.terms], ["/privacy", legal.privacy]] as const) {
    const served = await fetch(`${withTerms.relay.url}${path}`);
    assert.deepEqual([served.status, served.headers.get("content-type"), await served.text()], [200, "text/markdown; charset=utf-8", text]);
    assert.equal((await fetch(`${withoutTerms.relay.url}${path}`)).status, 404);
  }

  const ask = person(withoutTerms.relay, "bea@acme.test");
  const bea = withoutTerms.machine("bea");
  const { setup, code } = await asking(bea, withAddress());
  const seen = (await ask("/v1/links/look", { code })).body;
  assert.equal(seen.terms, undefined);
  assert.equal((await ask("/v1/links/answer", { code, approve: true, address: seen.address, agents: seen.agents.map((a) => a.agent) })).status, 200);
  const done = await setup.done;
  assert.equal(done.code, 0, done.stderr);
  assert.equal(choice(bea), null, "an approval that says nothing about analytics leaves no choice");
  assert.ok(done.stdout.endsWith(CAN_SEND), done.stdout);
});

test("setup with no page asks a person at a terminal about analytics, and tells an AI how the person turns it on", { skip: skip || (process.platform === "win32" ? "needs a pseudo-terminal" : false) }, async () => {
  const { machine } = withoutSignIn;
  const setupOf = (name: string) => ["setup", "--email", `${name}@acme.test`, "--name", name];
  const atTerminal = (name: string, typed: string, extra: Record<string, string> = withAddress()) => machine(name).start(setupOf(name), typed, extra, { terminal: true }).done;
  const QUESTION = "Send them from this computer? This is optional. [y/N] ";

  const yes = await atTerminal("cid", "y\n");
  assert.equal(yes.code, 0, yes.stderr + yes.stdout);
  assert.ok(yes.stdout.includes(QUESTION), yes.stdout);
  assert.match(yes.stdout, /Analytics is on for this computer\.\r?\nTo turn it off, run:\r?\n {2}modelhum analytics off\r?\n$/);
  assert.equal(choice(machine("cid")), '{"off":false}\n');

  for (const [name, typed] of [["dee", "\n"], ["eli", "n\n"], ["fay", "maybe\n"]] as const) {
    const no = await atTerminal(name, typed);
    assert.equal(no.code, 0, no.stderr + no.stdout);
    assert.match(no.stdout, /Analytics is off for this computer\.\r?\n$/, name);
    assert.equal(choice(machine(name)), '{"off":true}\n', name);
  }

  const noAddress = await atTerminal("gus", "y\n", {});
  assert.doesNotMatch(noAddress.stdout, /[Aa]nalytics|Send them/, "a build that sends nothing asks nothing");
  assert.equal(choice(machine("gus")), null);

  const hal = machine("hal");
  const byAnAi = await hal.ok(setupOf("hal"), undefined, { CLAUDECODE: "1", ...withAddress() });
  assert.ok(byAnAi.endsWith(CAN_SEND), byAnAi);
  assert.equal(choice(hal), null, "an AI makes no choice for the person");

  const ivy = machine("ivy");
  await ivy.ok(["analytics", "off"]);
  assert.doesNotMatch(await ivy.ok(setupOf("ivy"), undefined, withAddress()), /[Aa]nalytics/, "a choice made before setup stands");
});
