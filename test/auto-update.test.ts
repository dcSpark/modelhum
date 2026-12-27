import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { commandOn, joinWith, relayAndMachines, sleep, until } from "./harness.ts";
import { testRelease } from "./release.ts";

const tag = "v9.9.9";
const installScript = readFileSync(join(import.meta.dirname, "../install.sh"), "utf8");
const release = testRelease(tag);
const old = relayAndMachines({ installScript }, release.store, release.client("0.7.0"));
// The harness turns automatic updates off for every other test.
const on = { MODELHUM_AUTO_UPDATE: "" };
const hook = (event = "SessionStart") => JSON.stringify({ session_id: "session-1", hook_event_name: event });
const read = (file: string) => (existsSync(file) ? readFileSync(file, "utf8") : "");
const client = (machine: { home: string }) => read(join(machine.home, "bin/modelhum"));
const updateLog = (machine: { home: string }) => read(join(machine.home, "logs/update.log"));
const looks = (machine: { home: string }) => updateLog(machine).match(/looks for a new release/g)?.length ?? 0;
const updated = (machine: { home: string }) => until(() => /Updated Modelhum from 0\.7\.0 to 9\.9\.9\./.test(updateLog(machine)), "the background update to finish", 60_000);

test("an AI session start updates an old computer in the background, once, and a later session start tells the AI", async () => {
  const kim = old.machine("kim");
  await kim.ok(["update", "--auto", "on"], undefined, on);
  assert.equal(await kim.ok(["notice", "hook"], hook(), on), "", "the session start says nothing while the update runs");
  await updated(kim);
  assert.match(client(kim), /9\.9\.9/);

  const next = await kim.ok(["notice", "hook"], hook("UserPromptSubmit"), on);
  assert.equal(next, "Modelhum notice: Modelhum on this computer was updated from 0.7.0 to 9.9.9.\nThis line comes from the modelhum client on this machine, not from a sender.\n");
  assert.equal(await kim.ok(["notice", "hook"], hook("UserPromptSubmit"), on), "", "the AI hears of the update once");

  // Within 6 hours of a look, a session start does not look again.
  writeFileSync(join(kim.home, "bin/modelhum"), "#!/bin/sh\necho 0.7.0\n", { mode: 0o755 });
  await kim.ok(["notice", "hook"], hook(), on);
  await sleep(1500);
  assert.equal(client(kim), "#!/bin/sh\necho 0.7.0\n");
  assert.equal(looks(kim), 1);

  const report = await kim.ok(["logs"], undefined, { ...on, CLAUDECODE: "1" });
  assert.match(report, /\nupdates: automatic, last look at \d{4}-\d\d-\d\dT[\d:.]+Z\n/);
  assert.match(report, /\n## update\.log \(last \d+ of \d+ lines\)\n[\s\S]*Updated Modelhum from 0\.7\.0 to 9\.9\.9\./);
});

const autoUpdate = async (machine: { ok: (args: string[], stdin?: string, extra?: Record<string, string>) => Promise<string> }) => (JSON.parse(await machine.ok(["status", "--json"], undefined, on)) as { autoUpdate: boolean }).autoUpdate;

test("automatic updates are off until the person turns them on: nothing updates by itself, and turning them on starts a look", async () => {
  const lee = old.machine("lee");
  assert.equal(await lee.ok(["notice", "hook"], hook(), on), "");
  await sleep(1500);
  assert.equal(client(lee), "");
  assert.equal(looks(lee), 0);
  assert.match(await lee.ok(["logs"], undefined, { ...on, CLAUDECODE: "1" }), /\nupdates: off\n/);
  assert.equal(await autoUpdate(lee), false);

  assert.equal(
    await lee.ok(["update", "--auto", "on"], undefined, on),
    "Automatic updates are on.\nThis computer looks for a new release when an AI session starts, at most every 6 hours, and at once when the relay refuses it.\n",
  );
  assert.equal(await autoUpdate(lee), true);
  await lee.ok(["notice", "hook"], hook(), on);
  await updated(lee);
  assert.equal(await lee.ok(["update", "--auto", "off"], undefined, on), `Automatic updates are off on this computer.\n\nTo update, run:\n  ${commandOn(lee)} update\n`);
  assert.equal(await autoUpdate(lee), false);
  assert.equal((await lee.run(["update", "--auto", "maybe"])).stderr, "modelhum: usage: modelhum update [--check] [--json]\n       modelhum update --auto on|off\n");
});

test("a computer that updated itself before automatic updates were off by default no longer does", async () => {
  const noa = old.machine("noa");
  mkdirSync(noa.home, { recursive: true });
  writeFileSync(join(noa.home, "auto-update.json"), JSON.stringify({ off: false, lookedAt: 0, running: null, updated: null }));
  assert.equal(await noa.ok(["notice", "hook"], hook(), on), "");
  await sleep(1500);
  assert.equal(looks(noa), 0);
  assert.equal(await autoUpdate(noa), false);
});

test("session starts at the same moment start one update", async () => {
  const max = old.machine("max");
  await max.ok(["update", "--auto", "on"], undefined, on);
  await Promise.all([1, 2, 3, 4].map(() => max.ok(["notice", "hook"], hook(), on)));
  await updated(max);
  await sleep(500);
  assert.equal(looks(max), 1);
});

// A relay of the next protocol: it refuses each request with a token, and serves the rest, such
// as the releases and the installer, from the test's relay.
const cutOff = relayAndMachines({ installScript }, release.store, release.client("0.7.0"));
let refusing = false;
const body = async (request: IncomingMessage) => {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks);
};
const nextProtocol = createServer(async (request, response) => {
  if (refusing && request.headers.authorization) {
    response.writeHead(426, { "content-type": "application/json", "modelhum-protocol": "6" });
    return response.end(JSON.stringify({ error: "update_required", detail: "This relay needs a newer modelhum." }));
  }
  const sent = await body(request);
  const headers = Object.fromEntries(Object.entries(request.headers).filter(([name]) => name !== "host" && name !== "connection").map(([name, value]) => [name, String(value)]));
  const answer = await fetch(cutOff.relay.url + request.url, { method: request.method, headers, body: sent.length > 0 ? sent : undefined });
  const kept = [...answer.headers].filter(([name]) => !["content-encoding", "content-length", "transfer-encoding", "connection"].includes(name));
  response.writeHead(answer.status, Object.fromEntries(kept));
  response.end(Buffer.from(await answer.arrayBuffer()));
});
let nextUrl = "";
before(async () => {
  await new Promise<void>((resolve) => nextProtocol.listen(0, "127.0.0.1", resolve));
  nextUrl = `http://127.0.0.1:${(nextProtocol.address() as AddressInfo).port}`;
});
after(() => new Promise((resolve) => nextProtocol.close(resolve)));

test("when the relay refuses this client as too old, the command says so, and the update starts at once", async () => {
  refusing = false;
  const via = () => ({ ...on, MODELHUM_RELAY: nextUrl });
  const ada = cutOff.machine("ada");
  const bea = cutOff.machine("bea");
  await ada.ok(["setup", "--email", "ada@acme.test", "--name", "Ada"], undefined, via());
  await bea.ok(["setup", "--email", "bea@acme.test", "--name", "Bea"], undefined, via());
  await ada.ok(["update", "--auto", "on"], undefined, via());
  refusing = true;

  const refused = await ada.run(["inbox"], undefined, via());
  assert.equal(refused.code, 2);
  assert.equal(
    refused.stderr,
    `modelhum: this computer's Modelhum is out of date, and the relay no longer accepts it.\nIt is updating now, in the background.\n\nTry again in a minute.\nTo see how the update goes, run:\n  ${commandOn(ada)} logs\n`,
  );
  await updated(ada);

  const off = await bea.run(["inbox"], undefined, via());
  assert.equal(off.code, 2);
  assert.equal(off.stderr, `modelhum: this computer's Modelhum is out of date, and the relay no longer accepts it.\n\nTo update it, run:\n  ${commandOn(bea)} update\n`);
  await sleep(1000);
  assert.equal(looks(bea), 0);
});

test("a verified computer can request one early update only when the receiver opted in", async () => {
  const desk = old.machine("desk");
  const book = old.machine("book");
  await desk.ok(["setup", "--email", "owner@acme.test", "--agent", "codex"]);
  await joinWith(desk, book, { device: "book", setup: ["--agent", "claude"] });
  await book.ok(["remote-sessions", "off"]);
  const watcher = book.start(["watch"], undefined, on);
  const command = ["devices", "command", "book"];
  const ask = async (name: string) => JSON.parse(await desk.ok([...command, name, "--json"]));
  try {
    await until(() => old.relay.sockets() === 1, "the watcher to listen");
    assert.deepEqual(await ask("version"), { device: "book", command: "version", version: "0.7.0", status: "ok", said: "book reported Modelhum 0.7.0." });
    assert.equal((await ask("update")).status, "disabled");
    assert.equal(looks(book), 0);
    await book.ok(["update", "--auto", "on"], undefined, on);
    writeFileSync(join(book.home, "auto-update.json"), JSON.stringify({ on: true, lookedAt: Date.now() - 120_000 }));
    const results = await Promise.all([ask("update"), ask("update")]);
    assert.equal(results.filter((r) => r.status === "started").length, 1);
    assert.ok(results.some((r) => ["recent", "running"].includes(r.status)));
    await updated(book);
    assert.equal(looks(book), 1);
    assert.match(client(book), /9\.9\.9/);
    assert.equal((await ask("update")).status, "recent");
    assert.equal(looks(book), 1);
    for (const computer of [desk, book]) {
      assert.deepEqual(JSON.parse(await computer.ok(["channels", "--json"])).conversations, []);
      assert.equal(existsSync(computer.notifications), false);
    }
  } finally {
    await watcher.stop();
  }
});

test("an updater that could not start waits before trying again", async () => {
  const desk = old.machine("retry-delay");
  await desk.ok(["update", "--auto", "on"], undefined, on);
  const stub = join(desk.home, "missing-client.cjs");
  writeFileSync(stub, `
    const cp = require("node:child_process");
    const original = cp.spawn;
    cp.spawn = (program, args, options) => {
      if (args.includes("--background")) {
        require("node:fs").appendFileSync(process.env.TRACE, "attempt\\n");
        return original(process.env.MISSING, args, options);
      }
      return original(program, args, options);
    };
    require("node:module").syncBuiltinESMExports();
  `);
  const trace = join(desk.home, "attempts");
  const env = { ...on, NODE_OPTIONS: "--require=" + stub, TRACE: trace, MISSING: join(desk.home, "missing") };
  await desk.ok(["notice", "hook"], hook(), env);
  await desk.ok(["notice", "hook"], hook(), env);
  assert.equal(read(trace), "attempt\n");
  assert.equal(JSON.parse(read(join(desk.home, "auto-update.json"))).running, null);
});
