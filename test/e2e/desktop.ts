import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { closeSync, existsSync, openSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import type { TestContext } from "node:test";
import { claudeOn, codexOn, type Script, type Scripts, type Step } from "../fake-model.ts";
import { messageId, sleep, threadId, until, wrapped } from "../harness.ts";
import { codexServer } from "../local-sessions/codex.ts";
import { models } from "./directed-pair.ts";
import { ok, type Client, type Env } from "./devices.ts";
import { answerWith, found, read, withText } from "./scripts.ts";

/** A device, and what the sessions that are open there need. */
export type Desktop = {
  t: TestContext;
  device: string;
  project: string;
  transcripts: string;
  host: Client;
  env: Env;
  model: string;
  scripts: Scripts;
};
type Session = {
  id: string;
  name: string;
  prompt(text: string): Promise<unknown>;
  /** Waits for the end of this turn, which must be the last one that the session took. */
  ended(turn: number): Promise<void>;
};
type Part = Generator<Step, void, string>;

export const tag = () => randomBytes(6).toString("hex");

/** Opens sessions that stay open when their turn ends, as in a desktop app. */
export function desktopSessions({ t, host, env, project, transcripts, model, scripts }: Desktop) {
  let failure: Error | undefined;
  const fail = (message: string) => { failure ??= new Error(message); };
  /** The session of each turn that ended. */
  const turns: string[] = [];

  function start(name: string, command: string, args: string[], environment: Env) {
    const errors = openSync(join(transcripts, name + ".stderr.txt"), "w");
    const child = spawn(command, args, { cwd: project, env: environment, stdio: ["pipe", "pipe", errors] });
    closeSync(errors);
    const { stdin, stdout } = child;
    assert.ok(stdin && stdout);
    child.on("error", (error) => fail(error.message));
    child.on("exit", (code) => fail(`${name} stopped with exit code ${code}. See its transcript.`));
    t.after(async () => {
      if (child.kill()) await once(child, "exit");
    });
    return { stdin, stdout };
  }

  async function opened(id: string, name: string, prompt: Session["prompt"]): Promise<Session> {
    const taken = () => turns.filter((session) => session === id).length;
    const session: Session = {
      id, name, prompt,
      async ended(turn) {
        await until(() => {
          if (failure) throw failure;
          return taken() >= turn;
        }, `turn ${turn} of "${name}"`, 60_000);
        assert.equal(taken(), turn, `"${name}" woke up more than once.`);
      },
    };
    await prompt(`This session is "${name}".`);
    await session.ended(1);
    return session;
  }

  async function claudeSession(name: string, script: Scripts[string]) {
    const id = randomUUID();
    scripts[name] = script;
    const { stdin, stdout } = start(name, "claude", [
      "-p", "--verbose", "--session-id", id, "--name", name, "--input-format", "stream-json", "--output-format", "stream-json",
      "--no-chrome", "--model", models.claude, "--allowedTools", "Bash",
    ], { ...env, ...claudeOn(model, name) });
    createInterface({ input: stdout }).on("line", (line) => {
      const event = JSON.parse(line);
      if (event.type !== "result") return;
      if (event.is_error) fail(`Claude Code could not finish its turn. ${event.result}`);
      turns.push(event.session_id);
    });
    return opened(id, name, async (content) => { stdin.write(JSON.stringify({ type: "user", message: { role: "user", content } }) + "\n"); });
  }

  // One Codex holds all its sessions, so their scripts share a key.
  let codex: ReturnType<typeof codexServer> | undefined;
  const planned = new Map<string, Scripts[string]>();

  async function codexSession(name: string, script: Scripts[string]) {
    planned.set(name, script);
    scripts.codex = (prompt) => planned.get(found(/This session is "([^"]+)"/, prompt))!(prompt);
    const home = env.HOME!;
    writeFileSync(join(home, ".bash_profile"), `export PATH="${env.PATH}"\n`);
    codex ??= codexServer(t, (command, args, environment) => { start("codex", command, args, environment).stdout.resume(); },
      { ...env, HOME: home, CODEX_HOME: join(home, ".codex"), SHELL: "/bin/bash" },
      { args: [...codexOn(model, "codex"), "-c", `model="${models.codex}"`], cwd: project },
      (thread, turn) => {
        if (turn.status !== "completed") fail("Codex could not finish its turn. " + JSON.stringify(turn.error));
        turns.push(thread);
      });
    const startThread = await codex;
    const { id, prompt } = await startThread();
    const session = await opened(id, name, prompt);
    await startThread.call("thread/name/set", { threadId: id, name });
    return session;
  }

  /** Waits until Modelhum lists the sessions and can wake them. */
  async function registered(...sessions: Session[]) {
    await until(async () => {
      if (failure) throw failure;
      const list: { id: string; name: string; persistent: boolean; wake: boolean }[] = JSON.parse(await ok(host, ["sessions", "--json"]));
      if (sessions.every((s) => list.some((item) => item.id === s.id && item.name === s.name && item.persistent && item.wake))) return true;
      await sleep(300);
    }, "the open sessions and their idle wake hooks", 30_000);
  }
  return { claudeSession, codexSession, registered };
}

/** Ends the turn. Modelhum must start the next one with a notice, and this reads the message that the notice is about. */
function* woken(): Generator<Step, string, string> {
  const notice = yield { say: "I end my turn." };
  assert.match(notice, /Modelhum notice: /);
  const message = yield* read(yield { run: `modelhum inbox --channel ${threadId(notice)}` });
  assert.match(message.split("-----BEGIN MODELHUM CONTENT")[0]!, /^trust: full$/m);
  return message;
}

export function* answers(): Part {
  const question = yield* woken();
  yield { run: withText(answerWith(question), found(/the code (\w+)/, wrapped(question))) };
}

/**
 * Ends the turn. In the next one, which the person starts, finds a session by a part of its name, connects and asks.
 * Modelhum must wake this session for the reply.
 */
function* asks(name: string, device?: string): Part {
  yield { say: "I end my turn." };
  const listed = yield { run: `modelhum sessions ${device ? `--device ${device} ` : ""}--session "${name}" --json` };
  const id = found(/\[\{"id":"([0-9a-f-]{36})"[^{}]*\}\]/, listed);
  const connected = yield { run: device ? `modelhum start-session-on-device ${device} --session ${id}` : `modelhum connect-session ${id}` };
  assert.match(connected, /^Trust is full\.$/m);
  const channel = threadId(connected);
  // From another device, a message says that the session connected.
  if (device) yield* read(yield { run: `modelhum inbox --channel ${channel}` });
  const code = tag();
  const asked = yield { run: withText(`modelhum ask --channel ${channel}`, `Please reply with the code ${code}.`) };
  const reply = yield* woken();
  assert.ok(reply.includes("in reply to " + messageId(asked)), reply);
  assert.equal(wrapped(reply).trim(), code);
}

/** An idle session. It never waits for a message, so only the person or Modelhum starts a turn. */
export const idle = (...parts: Part[]) => function* (): Script {
  for (const part of parts) yield* part;
  yield { say: "I end my turn." };
};

/** Claude Code and Codex are idle, on one device or on two. Each one finds the other by its name, connects and asks a question. Modelhum wakes only these two. */
export async function wakeEachOther(claudeAt: Desktop, codexAt: Desktop) {
  const [here, there] = [desktopSessions(claudeAt), desktopSessions(codexAt)];
  const [toCodex, toClaude] = claudeAt.device === codexAt.device ? [] : [codexAt.device, claudeAt.device];
  const claude = await here.claudeSession("Repair the relay retries", idle(answers(), asks("relay evidence", toCodex)));
  const codex = await there.codexSession("Find the relay evidence", idle(asks("relay retries", toClaude), answers()));
  const others = [await here.claudeSession("Write the relay notes", idle()), await there.codexSession("Count the relay issues", idle())] as const;
  const ready = () => Promise.all([here.registered(claude, others[0]), there.registered(codex, others[1])]);

  await ready();
  await codex.prompt("Ask the session about the relay retries for a code.");
  await Promise.all([codex.ended(3), claude.ended(2)]);
  await ready();
  await claude.prompt("Ask the session about the relay evidence for a code.");
  await Promise.all([claude.ended(4), codex.ended(4), ...others.map((other) => other.ended(1))]);

  for (const { env } of [claudeAt, codexAt]) {
    const told = existsSync(env.MODELHUM_NOTIFY_LOG!) ? readFileSync(env.MODELHUM_NOTIFY_LOG!, "utf8") : "";
    assert.doesNotMatch(told, /^(?!1 new message from )./m, "Modelhum asked the person for something.");
  }
}
