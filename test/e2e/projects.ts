import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import type { Script } from "../fake-model.ts";
import { messageId, threadId, until, wrapped } from "../harness.ts";
import { answers, desktopSessions, idle, tag, type Desktop } from "./desktop.ts";
import { ok, type Client } from "./devices.ts";
import { answerWith, found, read, withText } from "./scripts.ts";

/** A session that Modelhum starts, as its prompt tells it: it answers each question on its channel until the channel closes. */
export function* answersUntilClosed(prompt: string): Script {
  const wait = found(/(modelhum inbox --wait \d+ --channel thr_[0-9A-Z]{26})$/m, prompt);
  let listed = yield { run: wait };
  for (; /^ {2}msg_/m.test(listed); listed = yield { run: wait }) {
    const message = yield* read(listed);
    if (/^ {2}modelhum reply /m.test(message)) yield { run: withText(answerWith(message), found(/the code (\w+)/, wrapped(message))) };
  }
  if (listed) yield { say: found(/the channel thr_[0-9A-Z]{26} was closed at/, listed) };
}

/** Asks a session on the other device for a code. The answer must have it, and full trust. */
export async function askForCode(bot: Client, channel: string, sender: string) {
  const code = tag();
  const question = messageId(await ok(bot, ["ask", "--channel", channel], `Please reply with the code ${code}.`));
  const followed = await ok(bot, ["follow", question, "--wait", "90"]);
  assert.match(followed, /^Reply msg_/);
  const notice = await ok(bot, ["notice", "hook"], "{}");
  const reply = await ok(bot, ["read", messageId(followed), "--channel", channel, "--save-trusted"]);
  assert.ok(reply.includes("in reply to " + question));
  assert.ok(reply.includes("from: " + sender));
  assert.ok(reply.includes("trust: full"));
  assert.equal(wrapped(reply).trim(), code);
  assert.ok(notice.includes(channel) && !notice.includes(code), "Expected a notice without message text.");
}

export async function projectSessions(context: Desktop, bot: Client) {
  const { host, project, env, scripts, t } = context;
  const { claudeSession, registered } = desktopSessions(context);
  const WRITER = "e2e@modelhum.test/e2e/writer";
  const list = async (name: string): Promise<{ canStart: boolean; sessions: object[] }> => {
    const { canStart, sessions } = JSON.parse(await ok(bot, ["sessions", "--device", "e2e", "--project", name, "--json"]));
    return { canStart, sessions: sessions.map(({ id, persistent, wake }: ReturnType<typeof live>) => ({ id, persistent, wake })) };
  };
  const route = (name: string) => ["start-session-on-device", "e2e", "--project", name, "--wait", "45"];
  const live = (id: string) => ({ id, persistent: true, wake: true });
  const name = basename(project);
  const first = await claudeSession("first", idle(answers()));
  await registered(first);
  assert.deepEqual(await list(name), { canStart: true, sessions: [live(first.id)] });
  const normal = await ok(bot, [...route(name), "--normal-trust"]);
  assert.ok(normal.includes("Reused Claude Code session " + first.id));
  assert.match(normal, /Trust is normal/);

  const other = await claudeSession("other", idle());
  await registered(first, other);
  const ambiguous = await bot(route(name));
  assert.notEqual(ambiguous.code, 0);
  for (const { id } of [first, other]) assert.ok(ambiguous.stderr.includes(id), ambiguous.stderr);
  const stale = await bot([...route(name), "--session", randomUUID()]);
  assert.match(stale.stderr, /No Claude Code or Codex session on e2e has this name or ID/);
  const full = await ok(bot, [...route(name), "--session", first.id]);
  assert.match(full, /Trust is full/);
  assert.notEqual(threadId(normal), threadId(full));
  await askForCode(bot, threadId(full), WRITER);
  await Promise.all([first.ended(2), other.ended(1)]);
  t.diagnostic("Grok Bot selected one of two open sessions and read its answer.");

  const folder = join(env.HOME!, "registered");
  mkdirSync(folder);
  const start = route("example");
  assert.match((await bot(start)).stderr, /No matching session/);
  await ok(host, ["projects", "add", "example", folder]);
  assert.deepEqual(await list("example"), { canStart: true, sessions: [] });
  assert.match((await bot([...start, "--session", randomUUID()])).stderr, /No Claude Code or Codex session on e2e has this name or ID/);
  scripts.started = answersUntilClosed;
  const connected = await ok(bot, start);
  assert.match(connected, /Started Claude Code/);
  assert.match(connected, /Trust is full/);
  const channel = threadId(connected);
  t.after(async () => { await host(["remote-sessions", "stop", channel]); });
  const file = join(env.MODELHUM_HOME!, "started-sessions.json");
  const launches = () => JSON.parse(readFileSync(file, "utf8")).started;
  const [child] = launches();
  assert.equal(child.channel, channel);
  assert.equal(child.folder, folder);
  const id = child.autoJoin.session;
  assert.deepEqual((await list("example")).sessions, [live(id)]);
  await askForCode(bot, channel, WRITER);
  const reused = await ok(bot, [...start, "--session", id]);
  assert.ok(reused.includes("Reused Claude Code session " + id));
  assert.equal(threadId(reused), channel);
  assert.equal(launches().length, 1);
  await ok(host, ["projects", "remove", "example"]);
  assert.deepEqual((await list("example")).sessions, []);
  for (const end of [normal, full, connected]) await ok(bot, ["close-channel", threadId(end)]);
  await until(async () => !(await ok(host, ["remote-sessions"])).includes(channel), "the started session to end", 30_000);
  t.diagnostic("Grok Bot started one session in the registered folder and reused its channel.");
}
