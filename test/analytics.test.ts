import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { analyticsOn } from "../client/src/telemetry.ts";
import { relayAndMachines, waitingJoin } from "./harness.ts";
import { startIngest, type Ingest } from "./ingest.ts";

const SENDS =
  "Analytics is on for this computer.\n" +
  "Handoff sends error reports, timings and log lines to its makers, through Sentry in the United States.\n" +
  "They do not contain message text, titles, file contents, email addresses or the path of your home folder.\n\n" +
  "To turn it off, run:\n  handoff analytics off\n";
const NO_ADDRESS = "Analytics is on for this computer.\nThis build of Handoff has no address for Sentry, so it sends nothing.\n\nTo turn it off, run:\n  handoff analytics off\n";
const OFF = "Analytics is off for this computer.\nHandoff sends no error reports, timings or log lines from this computer.\n\nTo turn it on, run:\n  handoff analytics on\n";
const REFUSED = "handoff: an AI cannot turn analytics on.\nOnly the person can turn it on, in the Handoff app or in a terminal.\n";

interface Case {
  name: string;
  content?: string | null;
  folder?: boolean;
  on: boolean;
}

const cases = JSON.parse(readFileSync(join(import.meta.dirname, "analytics-cases.json"), "utf8")) as Case[];
const scratch = mkdtempSync(join(tmpdir(), "handoff-analytics-"));
after(() => rmSync(scratch, { recursive: true, force: true }));

for (const [i, c] of cases.entries()) {
  test(`analytics.json: ${c.name} means ${c.on ? "on" : "off"}`, () => {
    const home = join(scratch, String(i));
    mkdirSync(home);
    if (c.folder) mkdirSync(join(home, "analytics.json"));
    else if (typeof c.content === "string") writeFileSync(join(home, "analytics.json"), c.content);
    assert.equal(analyticsOn(home), c.on);
  });
}

test("analytics.json: a home folder that does not exist yet means on", () => {
  assert.equal(analyticsOn(join(scratch, "not-made")), true);
});

const { machine } = relayAndMachines();
const choice = (home: string) => readFileSync(join(home, "analytics.json"), "utf8");

// The harness gives each client no Sentry address. A client given this local one has an address, as a release build has.
let ingest: Ingest;
before(async () => {
  ingest = await startIngest();
});
after(() => ingest.close());
const withAddress = () => ({ HANDOFF_SENTRY_DSN: ingest.dsn });

const NOTICE = "\nHandoff sends error reports, timings and log lines to its makers.\nTo turn this off, run:\n  handoff analytics off\n";
const tokenIn = (printed: string) => /--invite (hi_[A-Za-z0-9_-]{22}\.[0-9A-HJKMNP-TV-Z]{16})/.exec(printed)![1]!;

test("handoff analytics says the state, and on and off change it, the same way each time", async () => {
  const ana = machine("ana");
  assert.equal(await ana.ok(["analytics"]), NO_ADDRESS);
  assert.equal(existsSync(join(ana.home, "analytics.json")), false, "alone, it changes nothing");

  for (const _ of [1, 2]) {
    assert.equal(await ana.ok(["analytics", "off"]), OFF);
    assert.equal(choice(ana.home), '{"off":true}\n');
  }
  if (process.platform !== "win32") assert.equal(statSync(join(ana.home, "analytics.json")).mode & 0o777, 0o600);
  assert.equal(await ana.ok(["analytics"]), OFF);

  for (const _ of [1, 2]) {
    assert.equal(await ana.ok(["analytics", "on"]), NO_ADDRESS);
    assert.equal(choice(ana.home), '{"off":false}\n');
  }
});

test("an AI can turn analytics off and see it, and only the person can turn it on", async () => {
  const bea = machine("bea");
  const sessions: Record<string, string>[] = [{ CLAUDECODE: "1" }, { CODEX_THREAD_ID: "t" }, { HANDOFF_HARNESS: "hermes" }];
  for (const ai of sessions) {
    assert.equal(await bea.ok(["analytics", "off"], undefined, ai), OFF);
    assert.equal(await bea.ok(["analytics"], undefined, ai), OFF);
    const refused = await bea.run(["analytics", "on"], undefined, ai);
    assert.deepEqual(refused, { code: 3, stdout: "", stderr: REFUSED }, JSON.stringify(ai));
    assert.equal(choice(bea.home), '{"off":true}\n');
  }
  const named = await bea.run(["--harness", "codex", "analytics", "on"]);
  assert.equal(named.code, 3);
  assert.equal(choice(bea.home), '{"off":true}\n');

  // The Handoff app runs the client as HANDOFF_HARNESS=none, with no AI program's variables.
  assert.equal(await bea.ok(["analytics", "on"], undefined, { HANDOFF_HARNESS: "none" }), NO_ADDRESS);
});

test("handoff analytics takes on, off or nothing", async () => {
  const cid = machine("cid");
  for (const args of [["maybe"], ["on", "off"], ["--json"]]) {
    const wrong = await cid.run(["analytics", ...args]);
    assert.equal(wrong.code, 1, args.join(" "));
    assert.equal(wrong.stdout, "");
  }
  assert.equal(existsSync(join(cid.home, "analytics.json")), false);
});

test("handoff setup ends with the notice only when it made this computer ready and this run sends analytics", async () => {
  const fay = machine("fay");
  const failed = await fay.run(["setup", "--email", "not an email"], undefined, withAddress());
  assert.notEqual(failed.code, 0);
  assert.doesNotMatch(failed.stdout + failed.stderr, /analytics/);

  const made = await fay.ok(["setup", "--email", "fay@acme.test", "--name", "Fay"], undefined, withAddress());
  assert.match(made, /^Ready\. You are fay@acme\.test\//);
  assert.ok(made.endsWith(`\n${NOTICE}`), made);

  const again = await fay.ok(["setup"], undefined, withAddress());
  assert.match(again, /^Already set up\. /);
  assert.doesNotMatch(again, /analytics/);

  const added = await fay.ok(["setup", "--invite", tokenIn(await fay.ok(["agents", "invite"]))], undefined, { CODEX_THREAD_ID: "t", ...withAddress() });
  assert.match(added, /^Added the agent fay@acme\.test\/fay\/codex\.\n[\s\S]*\nCancelled the invite, because this machine did not need it\.\n$/);

  // A computer that joins with a line is made ready too.
  const kim = machine("kim");
  const asking = kim.start(["setup", "--invite", tokenIn(await fay.ok(["agents", "invite"])), "--harness", "grok"], undefined, withAddress());
  await fay.ok(["agents", "approve", (await waitingJoin(fay)).id]);
  const joined = await asking.done;
  assert.equal(joined.code, 0, joined.stderr);
  assert.match(joined.stdout, /\nReady\. You are fay@acme\.test\/kim\/grok /);
  assert.ok(joined.stdout.endsWith(`\n${NOTICE}`), joined.stdout);

  const gil = machine("gil");
  assert.doesNotMatch(await gil.ok(["setup", "--email", "gil@acme.test", "--name", "Gil"]), /analytics/, "with no Sentry address, it sends nothing to tell of");

  const hap = machine("hap");
  await hap.ok(["analytics", "off"]);
  assert.doesNotMatch(await hap.ok(["setup", "--email", "hap@acme.test", "--name", "Hap"], undefined, withAddress()), /analytics/);
});

test("handoff analytics, handoff status and handoff logs say each of the three states", async () => {
  const dee = machine("dee");
  await dee.ok(["setup", "--email", "dee@acme.test", "--name", "Dee"]);
  const states = [
    { extra: withAddress(), said: SENDS, json: { on: true, sends: true }, status: "on", logs: "on" },
    { extra: {}, said: NO_ADDRESS, json: { on: true, sends: false }, status: "on, but this build of Handoff sends nothing", logs: "on, but this build sends nothing" },
  ];
  for (const { extra, said, json, status, logs } of states) {
    assert.equal(await dee.ok(["analytics"], undefined, extra), said);
    assert.deepEqual((JSON.parse(await dee.ok(["status", "--json"], undefined, extra)) as { analytics: unknown }).analytics, json);
    assert.ok((await dee.ok(["status"], undefined, extra)).includes(`\nAnalytics: ${status}.\n`));
    assert.ok((await dee.ok(["logs"], undefined, extra)).includes(`\nanalytics: ${logs}\n`));
  }

  await dee.ok(["analytics", "off"]);
  for (const extra of [withAddress(), {}]) {
    assert.equal(await dee.ok(["analytics"], undefined, extra), OFF);
    assert.deepEqual((JSON.parse(await dee.ok(["status", "--json"], undefined, extra)) as { analytics: unknown }).analytics, { on: false, sends: false });
    assert.ok((await dee.ok(["status"], undefined, extra)).includes("\nAnalytics: off.\n"));
    assert.ok((await dee.ok(["logs"], undefined, extra)).includes("\nanalytics: off\n"));
  }
});

test("handoff reset keeps the choice", async () => {
  const eli = machine("eli");
  await eli.ok(["analytics", "off"]);
  await eli.ok(["reset", "--yes"], undefined, { HANDOFF_SERVICE_DRY_RUN: "1" });
  assert.equal(choice(eli.home), '{"off":true}\n');
});
