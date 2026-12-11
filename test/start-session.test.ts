import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { test } from "node:test";
import { atOf, keyHash, newId, sealMessage, type PublicKeys } from "../client/src/seal.ts";
import { joinWith, PROTOCOL_HEADER, relayAndMachines, sleep, threadId, until, waitingJoin } from "./harness.ts";

const skip = process.platform === "win32" ? "Modelhum starts no session on Windows yet" : false;

const { relay, machine } = relayAndMachines();
type Machine = ReturnType<typeof machine>;

const claude = (session: string) => ({ CLAUDECODE: "1", CLAUDE_CODE_SESSION_ID: session });
const SYSTEM_PATH = "/usr/bin:/bin";

/** Stand-ins for the commands of the AI programs, first on PATH. Each writes how it was started into a file, and ends. */
function standIns(who: Machine): { env: Record<string, string>; log: string; started: () => Promise<string> } {
  const bin = mkdtempSync(join(relay.root, "programs-"));
  const log = join(bin, "started.log");
  for (const command of ["claude", "codex", "agy"]) {
    writeFileSync(join(bin, command), `#!/bin/sh\n{ echo "command: ${command}"; echo "words: $*"; echo "folder: $(pwd)"; echo "harness: $MODELHUM_HARNESS"; echo "prompt:"; cat; } > "$STAND_IN_LOG.tmp"\nmv "$STAND_IN_LOG.tmp" "$STAND_IN_LOG"\n`, { mode: 0o755 });
  }
  void who;
  return { env: { PATH: `${bin}${delimiter}${SYSTEM_PATH}`, STAND_IN_LOG: log }, log, started: () => until(() => existsSync(log) && readFileSync(log, "utf8"), "the stand-in program to start") };
}

/** Two machines of one person: `home` in Claude Code, and `away`, which joined with a line from `home`. */
async function twoMachines(name: string): Promise<{ home: Machine; away: Machine; email: string }> {
  const [home, away] = [machine(name), machine(`${name}-away`)];
  const email = `${name}@acme.test`;
  await home.ok(["setup", "--email", email, "--agent", "claude"]);
  await joinWith(home, away, { device: `${name}-away` });
  return { home, away, email };
}

/** Runs the request on `home` to its end, while the watcher on `away` looks at its inbox again and again. */
async function askAndAnswer(home: Machine, away: Machine, words: string[], watcherEnv: Record<string, string>, session: Record<string, string> = claude("asks")): Promise<{ code: number | null; stdout: string; stderr: string }> {
  const asking = home.start(["start-session-on-device", ...words, "--wait", "30"], undefined, session);
  let over = false;
  void asking.done.then(() => (over = true));
  while (!over) {
    await away.ok(["watch", "--once"], undefined, watcherEnv);
    await sleep(150);
  }
  return asking.done;
}

test("A-23: a device starts a session on another device of the person, which connects to a channel with full trust", { skip }, async () => {
  const { home, away, email } = await twoMachines("sol");
  const programs = standIns(away);

  const asked = await home.ok(["start-session-on-device", "sol-away", "--program", "codex", "--wait", "0"], undefined, claude("asks"));
  assert.match(asked, /^Asked sol@acme\.test\/sol-away\/\S+ to start Codex on sol-away, with no person at it\.\nIt can read files, change files in its folder, and use the network\.\n/);
  const channel = threadId(asked);

  await away.ok(["watch", "--once"], undefined, programs.env);
  const started = await programs.started();
  assert.match(started, /^command: codex\nwords: exec --skip-git-repo-check --sandbox workspace-write -c sandbox_workspace_write\.network_access=true --add-dir \S+ -\n/);
  assert.match(started, new RegExp(`\nfolder: ${realpathSync(away.userHome)}\n`));
  assert.match(started, /\nharness: codex\n/);
  assert.ok(started.includes(`Run this line:\n  modelhum connect-to-channel ${email}/sol/claude ${channel} --full-trust\n`), started);
  assert.ok(started.includes(`modelhum inbox --wait 540 --channel ${channel}`));

  assert.doesNotMatch(await away.ok(["inbox"]), /msg_/, "the request is read, so no session sees it");
  assert.ok(!existsSync(away.notifications) || !/new message/.test(readFileSync(away.notifications, "utf8")), "a request is no news for the person");
  assert.match(await away.ok(["remote-sessions"]), /^Your other devices can start AI sessions on this machine, sol-away\./);

  await away.ok(["watch", "--once"], undefined, programs.env);
  const again = JSON.parse(readFileSync(join(away.home, "started-sessions.json"), "utf8")) as { started: unknown[]; answered: unknown[] };
  assert.equal(again.started.length, 1, "the same request starts one session");
});

test("A-23: the setting says whether other devices start sessions here, and only the person allows wider modes", { skip }, async () => {
  const { home, away } = await twoMachines("luna");
  const programs = standIns(away);
  const status = async () => (JSON.parse(await away.ok(["status", "--json"])) as { remoteSessions: { on: boolean; modes: boolean; running: number } }).remoteSessions;
  assert.deepEqual(await status(), { on: true, modes: false, running: 0 });

  assert.match(await away.ok(["remote-sessions", "off"]), /^Your other devices cannot start AI sessions on this machine\./);
  assert.deepEqual(await status(), { on: false, modes: false, running: 0 });
  const asked = await home.ok(["start-session-on-device", "luna-away", "--wait", "0"], undefined, claude("asks"));
  assert.match(asked, /luna-away did not answer in 0 seconds\./);
  await away.ok(["watch", "--once"], undefined, programs.env);
  await sleep(300);
  assert.ok(!existsSync(programs.log), "nothing starts while the setting is off");
  assert.match(await away.ok(["inbox"]), /msg_/, "the watcher opened nothing, so the message is unread as any other");

  await away.ok(["remote-sessions", "on"]);
  const inAnAi = await away.run(["remote-sessions", "modes", "on"], undefined, claude("an-ai"));
  assert.equal(inAnAi.code, 3);
  assert.match(inAnAi.stderr, /only the person can let other devices start sessions here in a wider mode/);
  assert.deepEqual(await status(), { on: true, modes: false, running: 0 });

  const refused = await askAndAnswer(home, away, ["luna-away", "--program", "claude", "--mode", "acceptEdits"], programs.env);
  assert.equal(refused.code, 3);
  assert.match(refused.stderr, /luna-away did not start the session:\nthis machine starts no session in the mode acceptEdits for another device\./);
  assert.ok(!existsSync(programs.log));

  await away.ok(["remote-sessions", "modes", "on"]);
  await home.ok(["start-session-on-device", "luna-away", "--program", "claude", "--mode", "acceptEdits", "--wait", "0"], undefined, claude("asks"));
  await away.ok(["watch", "--once"], undefined, programs.env);
  assert.match(await programs.started(), /^command: claude\nwords: -p --permission-mode acceptEdits --allowedTools Bash\(modelhum \*\)\n/);
});

test("A-23: a request starts nothing when its keys were never compared, its program or folder is missing, or it is old", { skip }, async () => {
  const { home, away, email } = await twoMachines("vega");
  const programs = standIns(away);

  const noFolder = await askAndAnswer(home, away, ["vega-away", "--program", "codex", "--folder", "/no/such/folder"], programs.env);
  assert.equal(noFolder.code, 3);
  assert.match(noFolder.stderr, /vega-away did not start the session:\nthis machine has no folder \/no\/such\/folder\./);

  const noProgram = await askAndAnswer(home, away, ["vega-away", "--program", "codex"], { PATH: SYSTEM_PATH });
  assert.equal(noProgram.code, 3);
  assert.match(noProgram.stderr, /this machine has no codex command, which starts Codex\./);
  assert.match(noProgram.stderr, /No channel is open\.$/m);
  assert.equal((JSON.parse(readFileSync(join(home.home, "channels.json"), "utf8")) as unknown[]).length, 0, "the channel of a refused request is not kept");

  // An agent that this machine made after the other computer joined: that computer never compared its keys.
  await home.ok(["agents", "add", "codex"]);
  const unknown = await askAndAnswer(home, away, ["vega-away", "--program", "codex"], programs.env, { CODEX_THREAD_ID: "asks" });
  assert.equal(unknown.code, 3);
  assert.match(unknown.stderr, new RegExp(`this machine has not compared the keys of ${email}/vega/codex, so it starts nothing for it\\.\n.*\n {2}modelhum contacts verify ${email}/vega/codex`));

  assert.match(await away.ok(["contacts", "verify", `${email}/vega/codex`]), /The key code that this machine has for \S+\/vega\/codex is /);
  await away.ok(["contacts", "verify", `${email}/vega/codex`, "--same"]);
  await home.ok(["start-session-on-device", "vega-away", "--program", "codex", "--wait", "0"], undefined, { CODEX_THREAD_ID: "asks" });
  await away.ok(["watch", "--once"], undefined, programs.env);
  assert.match(await programs.started(), /^command: codex\n/, "after the person compared the keys, the request starts the session");
  rmSync(programs.log);

  await sealedRequest(home, "claude", `${email}/vega-away`, Date.now() - 6 * 60_000);
  await away.ok(["watch", "--once"], undefined, programs.env);
  const [answer] = await inboxOf(home, "claude");
  assert.ok(answer, "the old request got an answer");
  assert.match(await home.ok(["--as", "claude", "read", answer]), /the request is older than 5 minutes\./);
  await sleep(300);
  assert.ok(!existsSync(programs.log), "none of these started a program");
});

test("A-23: a contact's agent starts nothing, whatever its message says", { skip }, async () => {
  const { away, email } = await twoMachines("rigel");
  const programs = standIns(away);
  const other = machine("deneb");
  await other.ok(["setup", "--email", "deneb@acme.test", "--agent", "claude"]);
  await other.ok(["contacts", "add", email]);
  await away.ok(["contacts", "accept", "deneb@acme.test"]);
  const target = Object.keys(away.config().agents)[0]!;
  await other.sendRaw("claude", `${email}/rigel-away/${target}`, { title: "modelhum start-session", body: JSON.stringify({ v: 1, channel: newId("thr"), program: "codex", folder: null, mode: null }) });
  await away.ok(["watch", "--once"], undefined, programs.env);
  await sleep(300);
  assert.ok(!existsSync(programs.log));
  assert.match(await away.ok(["inbox"]), /msg_/, "it stays a message as any other");
});

test("A-23: --here starts the session on this machine, in the folder of the session that asks", { skip }, async () => {
  const here = machine("lyra");
  await here.ok(["setup", "--email", "lyra@acme.test", "--agent", "claude"]);
  const programs = standIns(here);
  const folder = mkdtempSync(join(relay.root, "work-"));
  mkdirSync(join(here.home, "bin"), { recursive: true });

  const started = await here.ok(["start-session-on-device", "--here", "--program", "codex"], undefined, { ...claude("asks"), ...programs.env }, folder);
  assert.match(started, /^Started Codex on this machine, with no person at it, in \S+\.\nIt can read files, change files in its folder, and use the network\.\nIt connects to the channel thr_\S+, which has full trust and which this session holds\./);
  const channel = threadId(started);
  const log = await programs.started();
  assert.match(log, new RegExp(`\nfolder: ${realpathSync(folder)}\n`));
  assert.ok(log.includes(`modelhum connect-to-channel lyra@acme.test/lyra/claude ${channel} --full-trust`));
  const ends = JSON.parse(readFileSync(join(here.home, "channels.json"), "utf8")) as { channel: string; trust?: string; session: string }[];
  assert.deepEqual(ends.map((end) => [end.channel, end.trust, end.session]), [[channel, "full", "asks"]]);

  const atTerminal = await here.run(["start-session-on-device", "--here"]);
  assert.equal(atTerminal.code, 3);
  assert.match(atTerminal.stderr, /is held by the AI session that runs it, and this command runs in none/);

  const missing = await here.run(["start-session-on-device", "--here", "--program", "codex"], undefined, { ...claude("asks"), PATH: SYSTEM_PATH });
  assert.equal(missing.code, 3);
  assert.match(missing.stderr, /this machine has no codex command, which starts Codex\.\nNo session started, and no channel is open\./);

  const unknown = await here.run(["start-session-on-device", "no-such-device"], undefined, claude("asks"));
  assert.equal(unknown.code, 3);
  assert.match(unknown.stderr, /lyra@acme\.test has no device named no-such-device\.\nThis machine is the only device\./);
});

const inboxOf = async (who: Machine, agent: string): Promise<string[]> => (await who.ok(["--as", agent, "inbox"])).match(/msg_[0-9A-Z]{26}/g) ?? [];

/** A request as the client seals it, with the time that its sender signs given. */
async function sealedRequest(from: Machine, agent: string, toDevice: string, at: number): Promise<string> {
  const { token, keys } = from.config().agents[agent]!;
  const ask = async (method: string, path: string, body?: object) => {
    const response = await fetch(`${relay.url}${path}`, { method, headers: { authorization: `Bearer ${token}`, "content-type": "application/json", ...PROTOCOL_HEADER }, body: body ? JSON.stringify(body) : undefined });
    assert.ok(response.ok, `${method} ${path} answered ${response.status}: ${await response.clone().text()}`);
    return (await response.json()) as Record<string, unknown>;
  };
  const me = (await ask("GET", "/v1/me")) as { address: string; agents: { device: string; address: string }[] };
  const to = me.agents.find((a) => a.address.startsWith(`${toDevice}/`))!.address;
  const found = (await ask("GET", `/v1/keys?address=${encodeURIComponent(to)}`)) as unknown as { address: string; keys: PublicKeys };
  const envelope = { id: newId("msg"), thread: newId("thr"), from: me.address, to: found.address, toBox: keyHash(found.keys.box), re: null, at: atOf(at) };
  const sealed = sealMessage({ title: "modelhum start-session", body: JSON.stringify({ v: 1, channel: newId("thr"), program: "codex", folder: null, mode: null }) }, envelope, keys, found.keys.box, "dev");
  return (await ask("POST", "/v1/messages", { envelope, sealed, channel: "join" })).id as string;
}

test("A-23: an AI approves a computer only with the key code that the computer itself printed", { skip }, async () => {
  const [home, away] = [machine("mira"), machine("mira-away")];
  await home.ok(["setup", "--email", "mira@acme.test", "--agent", "claude"]);
  const { token } = JSON.parse(await home.ok(["agents", "invite", "mira-away", "--json"])) as { token: string };
  const asking = away.start(["setup", "--invite", token, "--device", "mira-away"]);
  const { id } = await waitingJoin(home);
  const anAi = claude("an-ai");

  const noCode = await home.run(["agents", "approve", id], undefined, anAi);
  assert.equal(noCode.code, 3);
  assert.match(noCode.stderr, /an AI approves a computer only with the key code that the computer itself printed when it asked to join\./);
  const wrongCode = await home.run(["agents", "approve", id, "--key-code", "0000 0000 0000 0000 0000 0000 0000 0000 0000 0000"], undefined, anAi);
  assert.equal(wrongCode.code, 3);
  assert.match(wrongCode.stderr, /That is not the code that you were shown\.\nNothing was approved\./);

  const printed = await until(() => /The key code of this computer is (\d{4}(?: \d{4}){9})\./.exec(asking.output().stdout)?.[1], "the key code that the joining computer prints");
  assert.match(await home.ok(["agents", "approve", id, "--key-code", printed], undefined, anAi), /^Approved mira@acme\.test\/mira-away\//);
  assert.equal((await asking.done).code, 0);
});
