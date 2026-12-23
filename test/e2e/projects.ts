import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { messageId, threadId, wrapped } from "../harness.ts";
import { desktopSessions, tag, type Desktop } from "./desktop.ts";
import { ok, type Client } from "./devices.ts";

/** Asks a session on the other device and returns its answer, which must have full trust. */
export async function answerTo(bot: Client, channel: string, sender: string, request: string) {
  const question = messageId(await ok(bot, ["ask", "--channel", channel], request));
  const followed = await ok(bot, ["follow", question, "--wait", "90"]);
  assert.match(followed, /^Reply msg_/);
  const notice = await ok(bot, ["notice", "hook"], "{}");
  const reply = await ok(bot, ["read", messageId(followed), "--channel", channel, "--save-trusted"]);
  assert.ok(reply.includes("in reply to " + question));
  assert.ok(reply.includes("from: " + sender));
  assert.ok(reply.includes("trust: full"));
  const answer = wrapped(reply).trim();
  assert.ok(notice.includes(channel) && !notice.includes(answer), "Expected a notice without message text.");
  return { question, answer };
}

async function question(bot: Client, channel: string, word?: string) {
  const nonce = tag();
  const request = "Please reply with exactly " + nonce + (word ? " followed by a space and your own test word." : ".");
  const { question, answer } = await answerTo(bot, channel, "e2e@modelhum.test/e2e/writer", request);
  assert.equal(answer, word ? nonce + " " + word : nonce);
  return question;
}

export async function projectSessions(context: Desktop, bot: Client) {
  const { host, project, t } = context;
  const { claudeSession, registered } = desktopSessions(context);
  const list = async (name: string): Promise<{ canStart: boolean; sessions: object[] }> => {
    const { canStart, sessions } = JSON.parse(await ok(bot, ["sessions", "--device", "e2e", "--project", name, "--json"]));
    return { canStart, sessions: sessions.map(({ id, persistent, wake }: ReturnType<typeof live>) => ({ id, persistent, wake })) };
  };
  const route = (name: string) => ["start-session-on-device", "e2e", "--project", name, "--wait", "45"];
  const live = (id: string) => ({ id, persistent: true, wake: true });
  const name = basename(project);
  const first = await claudeSession("first");
  await registered(first);
  assert.deepEqual(await list(name), { canStart: true, sessions: [live(first.id)] });
  const normal = await ok(bot, [...route(name), "--normal-trust"]);
  assert.ok(normal.includes("Reused Claude Code session " + first.id));
  assert.match(normal, /Trust is normal/);

  const other = await claudeSession("other");
  await registered(first, other);
  const ambiguous = await bot(route(name));
  assert.notEqual(ambiguous.code, 0);
  for (const id of [first.id, other.id]) assert.ok(ambiguous.stderr.includes(id), ambiguous.stderr);
  const stale = await bot([...route(name), "--session", randomUUID()]);
  assert.match(stale.stderr, /No matching session/);
  const full = await ok(bot, [...route(name), "--session", first.id]);
  assert.match(full, /Trust is full/);
  assert.notEqual(threadId(normal), threadId(full));
  const asked = await question(bot, threadId(full), first.word);
  assert.ok((await first.wait(2)).includes("modelhum reply " + asked));
  assert.equal(other.turns.length, 1, "The unselected session woke up.");
  t.diagnostic("Grok Bot selected one of two open sessions and read its answer.");

  const folder = join(context.claude.HOME!, "registered");
  mkdirSync(folder);
  const start = route("example");
  assert.match((await bot(start)).stderr, /No matching session/);
  await ok(host, ["projects", "add", "example", folder]);
  assert.deepEqual(await list("example"), { canStart: true, sessions: [] });
  assert.match((await bot([...start, "--session", randomUUID()])).stderr, /No matching session/);
  const connected = await ok(bot, start);
  assert.match(connected, /Started Claude Code/);
  assert.match(connected, /Trust is full/);
  const channel = threadId(connected);
  t.after(async () => { await host(["remote-sessions", "stop", channel]); });
  const file = join(context.claude.MODELHUM_HOME!, "started-sessions.json");
  const launches = () => JSON.parse(readFileSync(file, "utf8")).started;
  const [child] = launches();
  assert.equal(child.channel, channel);
  assert.equal(child.folder, folder);
  const id = child.autoJoin.session;
  assert.deepEqual((await list("example")).sessions, [live(id)]);
  await question(bot, channel);
  const reused = await ok(bot, [...start, "--session", id]);
  assert.ok(reused.includes("Reused Claude Code session " + id));
  assert.equal(threadId(reused), channel);
  assert.equal(launches().length, 1);
  await ok(host, ["projects", "remove", "example"]);
  assert.deepEqual((await list("example")).sessions, []);
  for (const end of [normal, full, connected]) await ok(bot, ["close-channel", threadId(end)]);
  t.diagnostic("Grok Bot started one session in the registered folder and reused its channel.");
}
