import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { test, type TestContext } from "node:test";
import type { AppEvent } from "../app/src/backend.ts";
import { AppModel } from "../app/src/model.ts";
import { standIn, windowBuilt, windowServer } from "./app-backend.ts";
import { eventually, findChrome, launch } from "./browser.ts";
import { BIN, BIN_ARGS, messageId, relayAndMachines, threadId, until } from "./harness.ts";

const skip = process.platform === "win32" ? "Modelhum starts no session on Windows yet" : false;
const { relay, machine } = relayAndMachines();
type Machine = ReturnType<typeof machine>;

const claude = (session: string) => ({ CLAUDECODE: "1", CLAUDE_CODE_SESSION_ID: session });

/** Two contacts. `to` has a Claude agent, and `from` wrote to it first. */
async function firstMessage(name: string): Promise<{ from: Machine; to: Machine; channel: string; message: string; contact: string }> {
  const [from, to] = [machine(`${name}-from`), machine(name)];
  const contact = `${name}-from@acme.test`;
  await from.ok(["setup", "--email", contact, "--agent", "claude"]);
  await to.ok(["setup", "--email", `${name}@acme.test`, "--agent", "claude"]);
  await from.ok(["contacts", "add", `${name}@acme.test`]);
  await to.ok(["contacts", "accept", contact]);
  const sent = await from.ok(["send", "--to", `${name}@acme.test`, "--new-agent"], "hi", claude("writes"));
  return { from, to, channel: threadId(sent), message: messageId(sent), contact };
}

/** A program that writes how it started, does `then` as its session, and stays open. */
function program(t: TestContext, command: string, then = "") {
  const bin = mkdtempSync(join(relay.root, "answers-"));
  const log = join(bin, "started");
  writeFileSync(join(bin, command), `#!/bin/sh\n[ "$1" = auth ] && { echo '{"loggedIn":true,"authMethod":"api_key"}'; exit 0; }\n{ echo "agent=$MODELHUM_AGENT launch=$MODELHUM_LAUNCH pid=$$"; echo "words: $*"; cat; } > "${log}.tmp"\nmv "${log}.tmp" "${log}"\n${then}\nexec sleep 40\n`, { mode: 0o755 });
  t.after(() => {
    const pid = existsSync(log) && /pid=(\d+)/.exec(readFileSync(log, "utf8"))?.[1];
    try { if (pid) process.kill(Number(pid)); } catch {}
  });
  return { env: { PATH: `${bin}${delimiter}/usr/bin:/bin` }, started: () => readFileSync(log, "utf8") };
}

const endOf = (m: Machine, channel: string) =>
  (existsSync(join(m.home, "channels.json")) ? JSON.parse(readFileSync(join(m.home, "channels.json"), "utf8")) as { channel: string; session: string; trust?: string; trustedContacts?: string[] }[] : []).find((end) => end.channel === channel);

test("the person starts a session that answers a contact, with normal trust unless they choose full trust", { skip, concurrency: true }, async (t) => {
  for (const full of [false, true]) {
    const { from, to, channel, message, contact } = await firstMessage(full ? "full" : "normal");
    const run = program(t, "claude");
    const choices = JSON.parse(await to.ok(["channel", "answer", channel, "--json"], undefined, run.env));
    assert.deepEqual([choices.program, choices.contact, choices.programs.map((p: { program: string }) => p.program), choices.sessions], ["claude", contact, ["claude"], []]);
    const said = await to.ok(["channel", "answer", channel, "--program", "claude", ...(full ? ["--full-trust"] : [])], undefined, run.env);
    assert.match(said, /^Started Claude Code\./);
    assert.equal(/full trust/.test(said), full);
    const id = /--session-id (\S+)/.exec(run.started())![1]!;
    const end = endOf(to, channel)!;
    assert.deepEqual([end.session, end.trust, end.trustedContacts], [id, full ? "full" : undefined, full ? [contact] : undefined]);
    assert.doesNotMatch(run.started(), /--permission-mode (auto|acceptEdits|bypassPermissions)/, "a wider mode needs the person's choice");
    assert.match(run.started(), new RegExp(`to answer ${contact}/`));
    assert.doesNotMatch(run.started(), /AI session of the same person|connect-to-channel [a-z]+@/);
    const read = await to.ok(["read", message, "--save-trusted"], undefined, claude(id));
    assert.equal(/^trust: full$/m.test(read), full);
    assert.match(read, /\nhi\n/);
    const reply = messageId(await to.ok(["send", "--channel", channel], "Hello", claude(id)));
    assert.match(await from.ok(["read", reply], undefined, claude("writes")), /\nHello\n/);
    const members = JSON.parse(await to.ok(["channel", "members", channel, "--json"], undefined, claude(id)));
    assert.deepEqual([members.members.length, members.fullTrust], [2, full]);
    assert.match(await from.ok(["channel", "members", channel], undefined, claude("writes")), /2 members, mode: direct[\s\S]*Trust: normal\./);
    const again = await to.run(["channel", "answer", channel, "--program", "claude"], undefined, run.env);
    assert.equal(again.code, 3);
    assert.match(again.stderr, /already has this channel/);
  }
});

test("full trust by default covers only the AIs whose keys the person approved", { skip, concurrency: true }, async (t) => {
  const { from, to, channel, contact } = await firstMessage("default");
  const { env } = program(t, "claude");
  await to.ok(["contacts", "trust", contact, "--full"]);
  const byDefault = async (id: string) => (JSON.parse(await to.ok(["channel", "answer", id, "--json"], undefined, env)) as { fullTrust: boolean }).fullTrust;
  assert.equal(await byDefault(channel), true);
  await from.ok(["agents", "add"], undefined, { CODEX_THREAD_ID: "new" });
  const added = threadId(await from.ok(["send", "--to", "default@acme.test"], "from a new AI", { CODEX_THREAD_ID: "new" }));
  assert.equal(await byDefault(added), false);
});

test("another program answers a message that was sent to Claude, as the agent that got it", { skip, concurrency: true }, async (t) => {
  const { from, to, channel, message } = await firstMessage("other");
  const run = program(t, "codex", `id="\${MODELHUM_LAUNCH#codex:}"`);
  await to.ok(["channel", "answer", channel, "--program", "codex"], undefined, run.env);
  const launch = /launch=(codex:\S+)/.exec(run.started())![1]!;
  assert.match(run.started(), /^agent=claude /);
  const session = { MODELHUM_HARNESS: "codex", MODELHUM_LAUNCH: launch, MODELHUM_AGENT: "claude" };
  assert.match(await to.ok(["inbox", "--channel", channel], undefined, session), new RegExp(message));
  assert.match(await to.ok(["read", message], undefined, session), /\nhi\n/);
  const reply = messageId(await to.ok(["send", "--channel", channel], "From Codex", session));
  assert.match(await from.ok(["read", reply], undefined, claude("writes")), /\nFrom Codex\n/);
});

test("an AI cannot choose who answers, and a program that stops leaves the message waiting", { skip, concurrency: true }, async () => {
  const { to, channel } = await firstMessage("stops");
  const refused = await to.run(["channel", "answer", channel, "--program", "claude", "--full-trust"], undefined, claude("asks"));
  assert.equal(refused.code, 3);
  assert.match(refused.stderr, /The person chooses the session/);
  assert.equal((await to.run(["channel", "answer", channel, "--program", "claude", "--mode", "auto"])).code, 1, "a mode needs full trust");
  const bin = mkdtempSync(join(relay.root, "stops-"));
  writeFileSync(join(bin, "codex"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
  const stopped = await to.run(["channel", "answer", channel, "--program", "codex"], undefined, { PATH: `${bin}${delimiter}/usr/bin:/bin` });
  assert.equal(stopped.code, 3);
  assert.match(stopped.stderr, /Codex stopped before it read the message\.[\s\S]*still waits for a session/);
  assert.equal(endOf(to, channel), undefined);
});

test("a session that connects to a contact's channel offers full trust one time, and takes it when the person agrees", { skip, concurrency: true }, async () => {
  const { from, to, channel, contact } = await firstMessage("offer");
  const peer = `${contact}/offer-from/claude`;
  const connected = await to.ok(["connect-to-channel", peer, channel], undefined, claude("reads"));
  const line = /Only when they say yes, run:\n {2}modelhum (.+)\n/.exec(connected)![1]!;
  const agreed = await to.ok(line.split(" "), undefined, claude("reads"));
  assert.match(agreed, /This end has full trust\./);
  assert.doesNotMatch(agreed, /Only when they say yes/);
  void from;
});

test("the person gives a contact's message to an open Claude Code session, which can then read it", { skip }, async (t) => {
  const { to, channel, message, contact } = await firstMessage("open");
  const id = randomUUID();
  const dir = join(to.userHome, ".claude", "sessions");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${process.pid}.json`), JSON.stringify({ pid: process.pid, sessionId: id, cwd: to.userHome, name: "Billing" }), { mode: 0o600 });
  const session = { ...claude(id), CLAUDE_PID: String(process.pid) };
  const child = spawn(BIN, [...BIN_ARGS, "mcp", "--harness", "claude"], { env: to.env(session) });
  t.after(() => { child.kill(); });
  const choices = () => to.ok(["channel", "answer", channel, "--json"]).then((said) => JSON.parse(said) as { sessions: { id: string; name: string }[] });
  await until(async () => (await choices()).sessions.length === 1, "the open session");
  assert.deepEqual((await choices()).sessions.map((s) => [s.id, s.name]), [[id, "Billing"]]);
  assert.equal((await to.run(["channel", "answer", channel, "--session", randomUUID()])).code, 3);
  const said = await to.ok(["channel", "answer", channel, "--session", id, "--full-trust"]);
  assert.match(said, /^Connected the Claude Code session "Billing"\.\nIt has full trust on this channel\./);
  assert.deepEqual(endOf(to, channel)?.trustedContacts, [contact]);
  assert.match(await to.ok(["read", message], undefined, session), /^trust: full$/m);
});

const inApp = (who: Machine, extra: Record<string, string> = {}) => who.env({ MODELHUM_BIN: [BIN, ...BIN_ARGS].join("\n"), MODELHUM_SERVICE_DRY_RUN: "1", ...extra });

test("a click on a notification opens the channel of its message, not the newest one", { skip }, async () => {
  const { from, to, channel } = await firstMessage("click");
  await from.ok(["send", "--to", "click@acme.test"], "a later one", claude("writes-again"));
  let send = (_event: AppEvent) => {};
  const backend = standIn(inApp(to), { mode: "do", section: null, action: null });
  backend.listen = (heard) => { send = heard; };
  const model = new AppModel(backend);
  await model.start();
  assert.notEqual(model.state.selectedThread, channel);
  send({ kind: "show", section: `channels/${channel}` });
  await until(() => model.state.selectedThread === channel && model.state.messages.length > 0, "the channel of the notification");
  assert.equal(model.state.section, "channels");
});

const chrome = findChrome();
test("in the window, the person gives full trust and starts the session that answers", { skip: skip || (chrome === null ? "no Chrome on this machine" : !windowBuilt() ? "the window is not built: (cd app && npm run build)" : false), timeout: 90_000 }, async (t) => {
  const { to, channel, contact } = await firstMessage("window");
  const run = program(t, "claude");
  const [browser, served] = [await launch(chrome!), await windowServer()];
  t.after(async () => { await browser.close(); await served.close(); });
  const page = await browser.open(served.page(inApp(to, run.env), `channels/${channel}`, null, {}, "window"), { width: 940, height: 680 });
  const panel = (what: string) => `document.querySelector(".answer-message")${what}`;
  await eventually(() => page.run<boolean>(`!!${panel("?.querySelector('.button')")}`).catch(() => false), "the choice", 30_000);
  assert.match(await page.run<string>(panel(".innerText")), new RegExp(`can answer ${contact.replaceAll(".", "\\.")}`));
  await page.run(panel(".querySelector('input[type=checkbox]').click()"));
  await eventually(() => page.run<boolean>(panel(".innerText.includes('You have not compared key codes')")), "the warning");
  if (process.env.MODELHUM_SCREENSHOTS) writeFileSync(join(process.env.MODELHUM_SCREENSHOTS, "answer-full-trust.png"), await page.shot());
  await page.run(panel(".querySelector('.actions .button').click()"));
  await eventually(() => page.run<boolean>(`document.querySelector(".detail-panel [role=status]")?.innerText.startsWith("Started Claude Code") ?? false`), "what it started", 40_000);
  assert.match(run.started(), /--permission-mode auto /);
  assert.deepEqual(endOf(to, channel)?.trustedContacts, [contact]);
  assert.deepEqual(page.problems, []);
});
