import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { TestContext } from "node:test";
import { signedIn } from "../fake-clerk.ts";
import { sleep, threadId, until } from "../harness.ts";
import { tag } from "./desktop.ts";
import { ok, type Client, type Env } from "./devices.ts";
import { answerTo } from "./projects.ts";

const EMAIL = "e2e@modelhum.test";
const CLAUDE = `${EMAIL}/e2e/claude`;
const KEY_CODE = /\d{4}(?: \d{4}){9}/;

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

/** Two devices of one person, from the sign-in to a session, and again after one of them was reset. */
export async function ownDevices({ t, relay, host, bot, env, watch }: {
  t: TestContext;
  relay: string;
  host: Client;
  bot: Client;
  env: Env;
  watch: (name: string) => { stop(): Promise<void> };
}) {
  const folder = join(env.HOME!, "work", "example");
  mkdirSync(folder, { recursive: true });
  const claudeFile = join(env.HOME!, ".claude.json");
  const known = existsSync(claudeFile) ? JSON.parse(readFileSync(claudeFile, "utf8")) : {};
  writeFileSync(claudeFile, JSON.stringify({ ...known, projects: { ...known.projects, [folder]: { hasTrustDialogAccepted: false } } }));

  const list = ["sessions", "--device", "e2e", "--project", "example", "--json"];
  const start = ["start-session-on-device", "e2e", "--project", "example", "--wait", "90"];
  const setUpHost = async (watcher: string) => {
    await signIn(relay, host, "e2e", "claude");
    assert.match(await ok(host, ["status"]), /^Watcher: .*starts at login\.$/m);
    return watch(watcher);
  };

  const talk = async (connected: string) => {
    assert.match(connected, /Started Claude Code/);
    assert.match(connected, /Trust is full/);
    const channel = threadId(connected);
    const nonce = tag();
    assert.equal((await answerTo(bot, channel, CLAUDE, `Please reply with exactly ${nonce}.`)).answer, nonce);
    const { answer } = await answerTo(bot, channel, CLAUDE, "Which code did I ask you to reply with before this message? Reply with exactly that code.");
    assert.equal(answer, nonce, "The second question did not reach the same session.");
    const { sessions } = JSON.parse(await ok(bot, list));
    assert.equal(sessions.length, 1);
    const reused = await ok(bot, [...start, "--session", sessions[0].id]);
    assert.match(reused, /Reused Claude Code session/);
    assert.equal(threadId(reused), channel);
    await ok(host, ["remote-sessions", "stop", channel]);
  };

  const first = await setUpHost("watch");
  await signIn(relay, bot, "grok-bot", "grok");
  await until(async () => {
    const refused = await bot(list);
    if (refused.stderr.includes("No reply")) return false;
    assert.equal(refused.code, 3, refused.stderr);
    assert.match(refused.stderr, /^modelhum: e2e has not approved this computer, grok-bot\.\n/);
    return true;
  }, "the watcher to answer", 60_000);
  let ended = false;
  const waiting = bot(start).finally(() => { ended = true; });
  await sleep(4000);
  assert.equal(ended, false, "The command did not wait for the approval.");
  await ok(host, ["devices", "approve", "grok-bot"]);
  const connected = await waiting;
  assert.equal(connected.code, 0, connected.stderr);
  await talk(connected.stdout);
  t.diagnostic("One approval let Grok Bot start a session in a project that only Claude Code knows.");

  await first.stop();
  await ok(host, ["reset", "--yes"]);
  await setUpHost("watch-again");
  await ok(host, ["devices", "approve", "grok-bot"]);
  for (const args of [list, start]) {
    const refused = await bot(args);
    assert.equal(refused.code, 3, refused.stderr);
    assert.ok(refused.stderr.startsWith(`modelhum: The relay now gives other keys for ${CLAUDE} than this computer remembers.\n`), refused.stderr);
    assert.ok(refused.stderr.endsWith(`\n  modelhum contacts trust ${CLAUDE}\n`), refused.stderr);
  }
  const accepted = KEY_CODE.exec(await ok(bot, ["contacts", "trust", CLAUDE]))?.[0];
  assert.ok(accepted);
  assert.equal(KEY_CODE.exec(await ok(host, ["status", "--key"]))?.[0], accepted, "The devices have different keys for the same agent.");
  await talk(await ok(bot, start));
  t.diagnostic("After a reset, Grok Bot named the new keys and started a session when they were accepted.");
}
