import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { analyticsOn } from "../client/src/telemetry.ts";
import { relayAndMachines } from "./harness.ts";

const ON =
  "Analytics is on for this computer.\n" +
  "Handoff sends error reports, timings and log lines to its makers, through Sentry in the United States.\n" +
  "They do not contain message text, titles, file contents, email addresses or the path of your home folder.\n\n" +
  "To turn it off, run:\n  handoff analytics off\n";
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

test("handoff analytics says the state, and on and off change it, the same way each time", async () => {
  const ana = machine("ana");
  assert.equal(await ana.ok(["analytics"]), ON);
  assert.equal(existsSync(join(ana.home, "analytics.json")), false, "alone, it changes nothing");

  for (const _ of [1, 2]) {
    assert.equal(await ana.ok(["analytics", "off"]), OFF);
    assert.equal(choice(ana.home), '{"off":true}\n');
  }
  if (process.platform !== "win32") assert.equal(statSync(join(ana.home, "analytics.json")).mode & 0o777, 0o600);
  assert.equal(await ana.ok(["analytics"]), OFF);

  for (const _ of [1, 2]) {
    assert.equal(await ana.ok(["analytics", "on"]), ON);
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
  assert.equal(await bea.ok(["analytics", "on"], undefined, { HANDOFF_HARNESS: "none" }), ON);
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

test("a successful handoff setup ends with the notice while analytics is on, and a failed one does not", async () => {
  const fay = machine("fay");
  const failed = await fay.run(["setup", "--email", "not an email"]);
  assert.notEqual(failed.code, 0);
  assert.doesNotMatch(failed.stdout + failed.stderr, /analytics/);

  assert.match(await fay.ok(["setup", "--email", "fay@acme.test", "--name", "Fay"]), /\n\nHandoff sends error reports, timings and log lines to its makers\.\nTo turn this off, run:\n {2}handoff analytics off\n$/);

  const gil = machine("gil");
  await gil.ok(["analytics", "off"]);
  assert.doesNotMatch(await gil.ok(["setup", "--email", "gil@acme.test", "--name", "Gil"]), /analytics/);
});

test("handoff status and handoff logs show the choice", async () => {
  const dee = machine("dee");
  await dee.ok(["setup", "--email", "dee@acme.test", "--name", "Dee"]);
  const status = async () => (JSON.parse(await dee.ok(["status", "--json"])) as { analytics: unknown }).analytics;
  assert.deepEqual(await status(), { on: true });
  assert.match(await dee.ok(["status"]), /\nWatcher: [^\n]*\nAnalytics: on\.\n/);
  assert.match(await dee.ok(["logs"]), /\nupdates: [^\n]*\nanalytics: on\n/);

  await dee.ok(["analytics", "off"]);
  assert.deepEqual(await status(), { on: false });
  assert.match(await dee.ok(["status"]), /\nAnalytics: off\.\n/);
  assert.match(await dee.ok(["logs"]), /\nanalytics: off\n/);
});

test("handoff reset keeps the choice", async () => {
  const eli = machine("eli");
  await eli.ok(["analytics", "off"]);
  await eli.ok(["reset", "--yes"], undefined, { HANDOFF_SERVICE_DRY_RUN: "1" });
  assert.equal(choice(eli.home), '{"off":true}\n');
});
