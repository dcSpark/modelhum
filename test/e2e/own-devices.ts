import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { TestContext } from "node:test";
import { signedIn } from "../fake-clerk.ts";
import type { Scripts } from "../fake-model.ts";
import { sleep, threadId, until } from "../harness.ts";
import { ok, type Client, type Env } from "./devices.ts";
import { answersUntilClosed, askForCode } from "./projects.ts";
import { found } from "./scripts.ts";

const EMAIL = "e2e@modelhum.test";
const KEY_CODE = /\d{4}(?: \d{4}){9}/;

export type Device = { name: string; env: Env; run: Client; watch(log: string): { stop(): Promise<void> } };

/** Sets a device up as a person does with the page in a browser: the device shows a code, and the person signs in and approves it. */
async function signIn(relay: string, device: Client, name: string, agent: string) {
  const setup = device(["setup", "--relay", relay, "--device", name, "--agent", agent, "--no-browser"]);
  const code = await Promise.race([
    until(async () => {
      const { asking } = JSON.parse((await device(["status", "--json"])).stdout || "{}");
      if (!asking) await sleep(200);
      return asking?.code as string | undefined;
    }, "the code of " + name, 30_000),
    setup.then((end) => assert.fail(`Setup ended before the approval. ${end.stdout}${end.stderr}`)),
  ]);
  const post = async (path: string, body: object) => {
    const headers = { authorization: "Bearer " + signedIn(Date.now, EMAIL, { name: "Modelhum e2e" }), "content-type": "application/json" };
    const response = await fetch(relay + path, { method: "POST", headers, body: JSON.stringify(body) });
    assert.equal(response.status, 200, `${path}: ${await response.clone().text()}`);
    return await response.json() as { address: string; agents: { agent: string }[] };
  };
  await post("/v1/person", {});
  const request = await post("/v1/links/look", { code });
  await post("/v1/links/answer", { code, approve: true, address: request.address, agents: request.agents.map((a) => a.agent) });
  const end = await setup;
  assert.equal(end.code, 0, end.stderr);
}

/** Two computers of one person, which approved each other, and Grok Bot as their new device. Then one of the computers is reset. */
export async function ownDevices({ t, relay, e2e, away, bot, scripts }: { t: TestContext; relay: string; e2e: Device; away: Device; bot: Client; scripts: Scripts }) {
  scripts.started = answersUntilClosed;
  const list = ({ name }: Device) => ["sessions", "--device", name, "--project", "example", "--json"];
  const start = ({ name }: Device) => ["start-session-on-device", name, "--project", "example", "--wait", "90"];
  const approve = (on: Device, ...device: string[]) => ok(on.run, ["devices", "approve", ...device]);
  const setUp = async (device: Device, log: string) => {
    await signIn(relay, device.run, device.name, "claude");
    assert.match(await ok(device.run, ["status"]), /^Watcher: .*starts at login\.$/m);
    return device.watch(log);
  };

  /** Checks a session that Grok Bot started in the project that only Claude Code knows, and stops it. */
  const talk = async (device: Device, connected: string) => {
    assert.match(connected, /Started Claude Code/);
    assert.match(connected, /Trust is full/);
    const channel = threadId(connected);
    const ask = () => askForCode(bot, channel, `${EMAIL}/${device.name}/claude`);
    await ask();
    const { sessions } = JSON.parse(await ok(bot, list(device)));
    assert.equal(sessions.length, 1);
    const reused = await ok(bot, [...start(device), "--session", sessions[0].id]);
    assert.match(reused, /Reused Claude Code session/);
    assert.equal(threadId(reused), channel);
    await ask();
    await ok(device.run, ["remote-sessions", "stop", channel]);
  };

  for (const { env } of [e2e, away]) {
    const folder = join(env.HOME!, "work", "example");
    mkdirSync(folder, { recursive: true });
    const file = join(env.HOME!, ".claude.json");
    const known = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {};
    writeFileSync(file, JSON.stringify({ ...known, projects: { ...known.projects, [folder]: { hasTrustDialogAccepted: false } } }));
  }
  const first = await setUp(e2e, "watch");
  await setUp(away, "watch-away");
  await approve(e2e, "away");
  await approve(away, "e2e");

  await signIn(relay, bot, "grok-bot", "grok");
  await until(async () => {
    const refused = await bot(list(e2e));
    if (refused.stderr.includes("No reply")) return false;
    assert.equal(refused.code, 3, refused.stderr);
    assert.match(refused.stderr, /^modelhum: e2e has not approved this computer, grok-bot\.\n/);
    return true;
  }, "the watcher to answer", 60_000);
  let ended = false;
  const waiting = bot(start(e2e)).finally(() => { ended = true; });
  await sleep(4000);
  assert.equal(ended, false, "The command did not wait for the approval.");
  const thePersonApprovesTheNewDevice = () => approve(e2e, "grok-bot");
  await thePersonApprovesTheNewDevice();
  const connected = await waiting;
  assert.equal(connected.code, 0, connected.stderr);
  await talk(e2e, connected.stdout);
  await talk(away, await ok(bot, start(away)));
  const told = ({ env }: Device) => readFileSync(env.MODELHUM_NOTIFY_LOG!, "utf8").split("\n").filter((line) => line.includes("computer"));
  assert.deepEqual(told(e2e), ["grok-bot asks to use this computer. Approve it in Modelhum, under My Devices."]);
  assert.deepEqual(told(away), ["grok-bot is now approved on this computer, because you approved it on e2e."]);
  t.diagnostic("One approval on one computer let Grok Bot start a session on both, in a project that only Claude Code knows.");

  await first.stop();
  await ok(e2e.run, ["reset", "--yes"]);
  await setUp(e2e, "watch-again");
  const address = `${EMAIL}/e2e/claude`;
  const keyCode = found(KEY_CODE, await ok(e2e.run, ["status", "--key"]));
  const version = ["devices", "command", "e2e", "version"];
  const asked = await away.run([...version, "--json"]);
  assert.equal(asked.code, 3, asked.stderr);
  assert.deepEqual(JSON.parse(asked.stdout).newKeys, [{ address, keyCode }]);
  // As in the app, where the person sees the code of the new keys and accepts it.
  await approve(away, "e2e", "--key-code", keyCode);
  assert.match(await approve(e2e, "away"), /^grok-bot is now approved too, because you approved it on away\.$/m);
  assert.match(await ok(away.run, version), /^e2e reported Modelhum /);
  for (const args of [list(e2e), start(e2e)]) {
    const refused = await bot(args);
    assert.equal(refused.code, 3, refused.stderr);
    assert.ok(refused.stderr.startsWith(`modelhum: The relay now gives other keys for ${address} than this computer remembers.\n`), refused.stderr);
    assert.ok(refused.stderr.endsWith(`\n  modelhum contacts trust ${address}\n`), refused.stderr);
  }
  assert.equal(found(KEY_CODE, await ok(bot, ["contacts", "trust", address])), keyCode, "The devices have different keys for the same agent.");
  await talk(e2e, await ok(bot, start(e2e)));
  t.diagnostic("After a reset, both other devices named the new keys, and Grok Bot started a session when they were accepted.");
}
