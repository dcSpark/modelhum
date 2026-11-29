import assert from "node:assert/strict";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { relayAndMachines } from "./harness.ts";

const { machine } = relayAndMachines();
const pia = machine("pia");
const logsOf = (home: string) => join(home, "logs");
const clientLog = () => readFileSync(join(logsOf(pia.home), "client.log"), "utf8");

test("a command that fails leaves a line in client.log, with nothing of the message", async () => {
  await pia.ok(["setup", "--email", "pia@acme.test", "--name", "Pia"]);
  const refused = await pia.run(["send", "--to", "nobody@acme.test", "--title", "TITLE-CANARY", "--new-agent"], "BODY-CANARY");
  assert.notEqual(refused.code, 0);
  const line = clientLog().trim().split("\n").at(-1)!;
  assert.match(line, /^\d{4}-\d\d-\d\dT[\d:.]+Z dev send harness=none exit=3 \S/);
  assert.doesNotMatch(clientLog(), /CANARY/);

  const hook = await pia.run(["notice", "hook"], '{"session_id": "s1", "prompt": PROMPT-CANARY}', { CLAUDECODE: "1" });
  assert.equal(hook.code, 0);
  assert.match(clientLog().trim().split("\n").at(-1)!, / dev notice hook harness=claude exit=0 unexpected SyntaxError /);
  assert.doesNotMatch(clientLog(), /CANARY|PROMPT-CAN/);
});

test("modelhum logs reports this machine and the app's logs, and never a token or a key", async () => {
  const { token, keys } = pia.config().agents.main!;
  mkdirSync(logsOf(pia.home), { recursive: true });
  writeFileSync(join(logsOf(pia.home), "app.log"), "2026-11-18T10:00:00Z launch: Modelhum dev, removed agent variables: CLAUDECODE\n");
  writeFileSync(join(logsOf(pia.home), "app-state.json"), '{ "section": "conversations" }\n');

  const report = await pia.ok(["logs"], undefined, { CLAUDECODE: "1" });
  for (const part of ["## This machine", "## Modelhum app processes", "## app-state.json", "## app.log", "## client.log", `MODELHUM_HOME: ${pia.home}`, "set up: yes"]) {
    assert.ok(report.includes(part), `the report has ${part}:\n${report}`);
  }
  assert.match(report, /removed agent variables: CLAUDECODE/);
  assert.match(report, /"section": "conversations"/);
  assert.match(report, / send harness=none exit=3 /);
  for (const secret of [token, keys.sign.private, keys.box.private]) assert.ok(!report.includes(secret), "the report holds no token and no private key");
});

test("modelhum logs --export writes the report to Downloads, or to the logs folder without one", async () => {
  const inLogs = (await pia.ok(["logs", "--export"])).trim();
  assert.equal(join(inLogs, ".."), logsOf(pia.home));
  assert.match(inLogs, /modelhum-logs-\d{8}-\d{6}\.txt$/);
  assert.match(readFileSync(inLogs, "utf8"), /## This machine/);

  mkdirSync(join(pia.userHome, "Downloads"));
  const downloaded = (await pia.ok(["logs", "--export"])).trim();
  assert.deepEqual(readdirSync(join(pia.userHome, "Downloads")), [downloaded.split("/").at(-1)]);

  const named = join(pia.userHome, "report.txt");
  assert.equal((await pia.ok(["logs", "--export", named])).trim(), named);
  assert.ok(existsSync(named));
  assert.equal((await pia.run(["logs", "extra"])).code, 1);
});
