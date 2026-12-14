import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import type { IncomingMessage } from "node:http";
import { delimiter, join } from "node:path";
import { test } from "node:test";
import { atOf, keyHash, newId, sealMessage, type PublicKeys } from "../client/src/seal.ts";
import { joinWith, PROTOCOL_HEADER, relayAndMachines, sleep, threadId, until, waitingJoin } from "./harness.ts";

const skip = process.platform === "win32" ? "Modelhum starts no session on Windows yet" : false;

const { relay, machine, server } = relayAndMachines();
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
  for (const computer of [home, away]) {
    const { conversations } = JSON.parse(await computer.ok(["channels", "--json"]));
    assert.equal(conversations.length, 1);
    assert.equal(conversations[0].subject, undefined);
    assert.equal(conversations[0].last.sessionNotice, "Requested a new Codex session.");
  }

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

test("A-23: a watcher retries a message it could not fetch, without notifying twice", { skip: skip || !!process.env.MODELHUM_TEST_RELAY }, async () => {
  const { home, away, email } = await twoMachines("rose");
  const programs = standIns(away);
  await home.ok(["start-session-on-device", "rose-away", "--program", "codex", "--wait", "0"], undefined, claude("asks"));
  const target = Object.keys(away.config().agents)[0]!;
  const note = await home.sendRaw("claude", `${email}/rose-away/${target}`, { body: "hello" });
  const drop = (request: IncomingMessage) => {
    if (request.method === "GET" && request.url?.startsWith("/v1/messages/msg_") && !request.url.endsWith(note)) request.socket.destroy();
  };
  server.on("request", drop);
  try {
    await away.ok(["watch", "--once"], undefined, programs.env);
  } finally {
    server.off("request", drop);
  }
  assert.ok(!existsSync(programs.log));
  const notice = readFileSync(away.notifications, "utf8");
  assert.match(notice, /1 new message/);
  await away.ok(["watch", "--once"], undefined, programs.env);
  assert.match(await programs.started(), /^command: codex/m);
  await away.ok(["watch", "--once"], undefined, programs.env);
  assert.equal(readFileSync(away.notifications, "utf8"), notice);
  assert.deepEqual((await away.ok(["inbox"])).match(/msg_[0-9A-Z]{26}/g), [note]);
});

test("A-23: --here does not count toward the remote limit of 3 running sessions", { skip }, async () => {
  const { home, away } = await twoMachines("nova");
  const bin = mkdtempSync(join(relay.root, "programs-"));
  writeFileSync(join(bin, "codex"), "#!/bin/sh\nexec sleep 120\n", { mode: 0o755 });
  const env = { PATH: `${bin}${delimiter}${SYSTEM_PATH}` };
  const words = ["nova-away", "--program", "codex"];
  const channels: string[] = [];
  try {
    channels.push(threadId(await away.ok(["start-session-on-device", "--here", "--program", "codex"], undefined, { ...claude("local"), ...env })));
    for (let i = 0; i < 3; i++) {
      channels.push(threadId(await home.ok(["start-session-on-device", ...words, "--wait", "0"], undefined, claude("asks"))));
    }
    await away.ok(["watch", "--once"], undefined, env);
    const running = await away.ok(["remote-sessions"]);
    for (const channel of channels) assert.ok(running.includes(channel), running);

    const refused = await askAndAnswer(home, away, words, env);
    assert.equal(refused.code, 3);
    assert.match(refused.stderr, /already runs 3 sessions that other devices started/);
  } finally {
    for (const channel of channels) await away.run(["remote-sessions", "stop", channel]);
  }
});

test("A-23: --here does not count toward the remote limit of 10 starts per hour", { skip }, async () => {
  const { home, away } = await twoMachines("sirius");
  const programs = standIns(away);
  const words = ["sirius-away", "--program", "codex"];
  await away.ok(["start-session-on-device", "--here", "--program", "codex"], undefined, { ...claude("local"), ...programs.env });
  await programs.started();
  for (let i = 0; i < 10; i++) {
    rmSync(programs.log);
    const asked = await home.ok(["start-session-on-device", ...words, "--wait", "0"], undefined, claude("asks"));
    await away.ok(["watch", "--once"], undefined, programs.env);
    assert.ok((await programs.started()).includes(threadId(asked)));
  }
  const refused = await askAndAnswer(home, away, words, programs.env);
  assert.equal(refused.code, 3);
  assert.match(refused.stderr, /started 10 sessions in the last hour/);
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
  const allowed = await home.ok(["start-session-on-device", "luna-away", "--program", "claude", "--mode", "acceptEdits", "--wait", "0"], undefined, claude("asks"));
  assert.match(allowed, /acceptEdits.*change files/);
  assert.doesNotMatch(allowed, /refuses the rest/);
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

test("A-23: --here refuses a program without an agent before it starts", { skip }, async () => {
  const here = machine("orion");
  await here.ok(["setup", "--email", "orion@acme.test", "--agent", "claude"]);
  const programs = standIns(here);
  const result = await here.run(["start-session-on-device", "--here", "--program", "codex"], undefined, { ...claude("asks"), ...programs.env });
  assert.equal(result.code, 3);
  assert.match(result.stderr, /Codex has no agent of its own.*\nTo add one, run:\n  modelhum agents add codex/);
  assert.ok(!existsSync(programs.log));
  assert.ok(!existsSync(join(here.home, "channels.json")));
});

test("A-23: --here refuses two sessions of one agent without session ids", { skip }, async () => {
  const here = machine("crux");
  await here.ok(["setup", "--email", "crux@acme.test", "--agent", "antigravity"]);
  const programs = standIns(here);
  const result = await here.run(["start-session-on-device", "--here"], undefined, { MODELHUM_HARNESS: "antigravity", ...programs.env });
  assert.equal(result.code, 3);
  assert.match(result.stderr, /a channel between two sessions of one agent needs a session id from both programs/);
  assert.ok(!existsSync(programs.log));
  assert.ok(!existsSync(join(here.home, "channels.json")));
});

test("A-23: --here describes the mode it gives the program", { skip }, async () => {
  const here = machine("vela");
  await here.ok(["setup", "--email", "vela@acme.test", "--agent", "codex"]);
  const programs = standIns(here);
  const result = await here.ok(["start-session-on-device", "--here", "--mode", "danger-full-access"], undefined, { CODEX_THREAD_ID: "asks", ...programs.env });
  assert.match(result, /danger-full-access.*outside its folder/);
  assert.doesNotMatch(result, /change files in its folder/);
  assert.match(await programs.started(), /--sandbox danger-full-access/);
});

test("A-23: --here starts the session on this machine, in the folder of the session that asks", { skip }, async () => {
  const here = machine("lyra");
  await here.ok(["setup", "--email", "lyra@acme.test", "--agent", "claude"]);
  await here.ok(["agents", "add", "codex"]);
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

  const joined = await here.ok(["connect-to-channel", "lyra@acme.test/lyra/claude", channel, "--full-trust"], undefined, { CODEX_THREAD_ID: "joins" });
  assert.match(joined, /This end has full trust/);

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

  const plain = await home.ok(["agents", "joins"], undefined, anAi);
  const listed = JSON.parse(await home.ok(["agents", "joins", "--json"], undefined, anAi)) as {
    joins: { id: string; keyCode: string | null; verified: boolean }[];
  };
  const noCode = await home.run(["agents", "approve", id], undefined, anAi);
  assert.equal(noCode.code, 3);
  assert.match(noCode.stderr, /an AI approves a computer only with the key code that the computer itself printed when it asked to join\./);
  const wrongCode = await home.run(["agents", "approve", id, "--key-code", "0000 0000 0000 0000 0000 0000 0000 0000 0000 0000"], undefined, anAi);
  assert.equal(wrongCode.code, 3);
  assert.match(wrongCode.stderr, /The key code does not match request .*\.\nNothing was approved\./);

  const printed = await until(() => /The key code of this computer is (\d{4}(?: \d{4}){9})\./.exec(asking.output().stdout)?.[1], "the key code that the joining computer prints");
  assert.match(await home.ok(["agents", "approve", id, "--key-code", printed], undefined, anAi), /^Approved mira@acme\.test\/mira-away\//);
  assert.equal((await asking.done).code, 0);
  assert.equal(plain.includes(printed), false);
  assert.equal(wrongCode.stderr.includes(printed), false);
  assert.equal(listed.joins[0]?.id, id);
  assert.equal(listed.joins[0]?.verified, true);
  assert.equal(listed.joins[0]?.keyCode, null);
});

test("A-23: closing the channel cancels a request before the watcher starts the program", { skip }, async () => {
  const { home, away } = await twoMachines("iris");
  const programs = standIns(away);
  const session = claude("asks");
  const asked = await home.ok(["start-session-on-device", "iris-away", "--program", "codex", "--wait", "0"], undefined, session);
  await home.ok(["close-channel", threadId(asked)], undefined, session);
  await away.ok(["watch", "--once"], undefined, programs.env);
  assert.doesNotMatch(await away.ok(["inbox"]), /msg_/);
  assert.equal(existsSync(programs.log), false, "the watcher launched a program for a closed channel");
  assert.ok(!existsSync(away.notifications) || !/new message/.test(readFileSync(away.notifications, "utf8")));
});

const invalidated = ["disabled", "narrowed", "different", "expired", "forgotten", "reset"] as const;
for (const scenario of ["cancel", "claimed", "running", "hourly", ...invalidated] as const) {
  test(`A-23: ${scenario} while a remote launch is pending`, { skip: skip || !!process.env.MODELHUM_BIN }, async () => {
    const { home, away, email } = await twoMachines(scenario);
    const revoke = invalidated.some(condition => condition === scenario);
    if (scenario === "narrowed") await away.ok(["remote-sessions", "modes", "on"]);
    const bin = mkdtempSync(join(relay.root, "launch-"));
    const gate = join(bin, "paused");
    const program = join(bin, "codex");
    const trace = join(bin, "started");
    const pause = join(bin, "pause.cjs");
    writeFileSync(program, '#!/bin/sh\ncat >> "$TRACE"\n' + (scenario === "hourly" || revoke ? "" : "exec sleep 60\n"), { mode: 0o755 });
    writeFileSync(pause, `
      const cp = require("node:child_process");
      const fs = require("node:fs");
      function pause() {
        fs.writeFileSync(process.env.GATE, "");
        const deadline = Date.now() + 15000;
        while (!fs.existsSync(process.env.GATE + ".go")) {
          if (Date.now() >= deadline) throw Error("launch did not resume");
          Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
        }
      }
      if (process.env.PAUSE_AFTER_CLAIM === "yes") {
        const send = globalThis.fetch;
        globalThis.fetch = async (...args) => {
          const response = await send(...args);
          if (response.ok && response.url.endsWith("/v1/channels/close")) {
            pause();
            if (process.env.EXPIRE) {
              const now = Date.now;
              Date.now = () => now() + 360000;
            }
          }
          return response;
        };
      } else {
        const spawn = cp.spawn;
        cp.spawn = function(file, args, options) {
          if (file === process.env.PROGRAM || args.includes(process.env.PROGRAM)) pause();
          return spawn(file, args, options);
        };
        require("node:module").syncBuiltinESMExports();
      }
    `);
    const env = { PATH: bin + delimiter + SYSTEM_PATH, TRACE: trace };
    const session = claude("asks");
    const channels: string[] = [];
    const request = async () => {
      const mode = scenario === "narrowed" ? ["--mode", "danger-full-access"] : [];
      const asked = await home.ok(["start-session-on-device", scenario + "-away", "--program", "codex", ...mode, "--wait", "0"], undefined, session);
      const channel = threadId(asked);
      channels.push(channel);
      return channel;
    };
    const launched = (channel: string) => existsSync(trace) && readFileSync(trace, "utf8").includes(channel);
    const initial = scenario === "running" ? 2 : scenario === "hourly" ? 9 : 0;
    try {
      for (let i = 0; i < initial; i++) {
        const id = await request();
        await away.ok(["watch", "--once"], undefined, env);
        await until(() => launched(id), "the previous launch");
      }
      const first = await request();
      const watcher = away.start(["watch", "--once"], undefined, { ...env, GATE: gate, PROGRAM: program, PAUSE_AFTER_CLAIM: scenario === "claimed" || revoke ? "yes" : "no", EXPIRE: scenario === "expired" ? "yes" : "", NODE_OPTIONS: "--require=" + pause });
      await until(() => existsSync(gate), "the watcher to reach process creation");
      if (revoke) {
        if (scenario === "disabled") await away.ok(["remote-sessions", "off"]);
        if (scenario === "narrowed") await away.ok(["remote-sessions", "modes", "off"]);
        if (scenario === "different") {
          const result = await away.run(["contacts", "verify", email + "/" + scenario + "/claude", "--differ"]);
          assert.match(result.stdout, /Recorded that the key code/);
        }
        if (scenario === "forgotten") writeFileSync(join(away.home, "started-sessions.json"), JSON.stringify({ answered: [], started: [] }));
        if (scenario === "reset") await away.ok(["reset", "--local-only", "--yes"], undefined, { MODELHUM_SERVICE_DRY_RUN: "1" });
      } else if (scenario === "cancel") {
        await home.ok(["close-channel", first], undefined, session);
      } else if (scenario === "claimed") {
        const close = await home.run(["close-channel", first], undefined, session);
        assert.equal(close.code, 3);
        assert.match(close.stderr, /channel is still open/);
        assert.ok(!launched(first));
      } else {
        await request();
        await away.ok(["watch", "--once"], undefined, env);
      }
      writeFileSync(gate + ".go", "");
      const result = await watcher.done;
      if (revoke) {
        await sleep(180);
        assert.equal(launched(first), false, "an invalidated launch ran");
        const history = join(away.home, "started-sessions.json");
        if (scenario === "reset") {
          assert.equal(existsSync(history), false, "a stale worker recreated launch history");
          assert.equal(existsSync(join(away.home, "watch.json")), false, "a stale worker recreated the previous account's inbox snapshot");
        }
        if (existsSync(history)) assert.deepEqual(JSON.parse(readFileSync(history, "utf8")).started, []);
        return;
      }
      assert.equal(result.code, 0, result.stderr);
      if (scenario === "cancel") {
        assert.doesNotMatch(await away.ok(["remote-sessions"]), new RegExp(first));
        assert.ok(!launched(first), "the canceled program ran");
        for (let i = 0; i < 3; i++) await request();
        await away.ok(["watch", "--once"], undefined, env);
        await until(() => channels.filter(launched).length === 3, "three launches after cancellation");
        assert.ok(!launched(first));
      } else if (scenario === "claimed") {
        await until(() => launched(first), "the committed launch");
        assert.match(await home.ok(["close-channel", first], undefined, session), /Closed the channel/);
      } else {
        await until(() => launched(first), "the reserved launch");
        assert.equal(channels.filter(launched).length, initial + 1);
      }
    } finally {
      writeFileSync(gate + ".go", "");
      for (const channel of channels) await away.run(["remote-sessions", "stop", channel]);
    }
  });
}

for (const file of ["remote-sessions.json", "started-sessions.json"]) {
  test("A-23: unreadable " + file + " leaves the remote request unstarted", { skip }, async () => {
    const name = file === "remote-sessions.json" ? "badsettings" : "badrecords";
    const { home, away } = await twoMachines(name);
    const programs = standIns(away);
    await home.ok(["start-session-on-device", name + "-away", "--program", "codex", "--wait", "0"], undefined, claude("asks"));
    const state = join(away.home, file);
    writeFileSync(state, "{");
    await away.run(["watch", "--once"], undefined, programs.env);
    await sleep(180);
    assert.equal(existsSync(programs.log), false);
    assert.equal(readFileSync(state, "utf8"), "{");
    rmSync(state);
    if (file === "remote-sessions.json") {
      assert.match(await away.ok(["inbox"]), /msg_/);
      await home.ok(["start-session-on-device", name + "-away", "--program", "codex", "--wait", "0"], undefined, claude("new"));
    }
    await away.ok(["watch", "--once"], undefined, programs.env);
    assert.match(await programs.started(), /command: codex/);
  });
}
