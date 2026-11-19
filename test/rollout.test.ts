// What people who used Handoff before devices and encryption see while the relay, and then each
// of their machines, update. These run the relay and the client as they were then against this
// code, on one database. That code is taken from git, from the commit that was origin/main when
// devices were built, so these skip on a checkout that does not have it.

import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, request, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { after, test } from "node:test";
import { createRelay, type RelayOptions } from "../relay/src/core.ts";
import { serve, sqliteSql } from "../relay/src/node.ts";
import { clerk, signedIn } from "./fake-clerk.ts";
import { BIN, BIN_ARGS, messageId, PROTOCOL_HEADER } from "./harness.ts";

/** origin/main when devices and encryption were built: the relay that was deployed, and the client that machines ran. */
const BEFORE = "c94899e2e36a5e35e61382d6233a7e3e7c05e61a";
const V06 = "3032ceb68cbafa116aee44962021caa76ee4e52b";

function oldTree(revision: string): string | null {
  const repo = join(import.meta.dirname, "..");
  if (spawnSync("git", ["cat-file", "-e", `${revision}^{commit}`], { cwd: repo }).status !== 0) return null;
  const dir = mkdtempSync(join(tmpdir(), "handoff-before-devices-"));
  const tar = spawnSync("git", ["archive", "--format=tar", revision, "lite/client/src", "lite/relay/src"], { cwd: repo, maxBuffer: 2 * 1024 * 1024 });
  assert.equal(tar.status, 0, tar.stderr?.toString());
  assert.equal(spawnSync("tar", ["-x", "-C", dir], { input: tar.stdout }).status, 0);
  // The old files are modules, as they are in the repository.
  writeFileSync(join(dir, "package.json"), '{ "type": "module" }\n');
  return dir;
}

const OLD = oldTree(BEFORE);
const encrypted = oldTree(V06);
const skip = OLD ? false : `needs commit ${BEFORE.slice(0, 7)}, the code from before devices: git fetch --depth=1 origin ${BEFORE}`;

type Which = "old" | "new";
type Hook = (req: IncomingMessage) => Promise<"pass" | number> | "pass" | number;
interface Hosted {
  server: Server;
  sql: { close(): void };
}

const cleanups: (() => Promise<void>)[] = [];
after(async () => {
  for (const cleanup of cleanups) await cleanup();
});

const listen = (server: Server) => new Promise<string>((resolve) => server.listen(0, "127.0.0.1", () => resolve(`http://127.0.0.1:${(server.address() as AddressInfo).port}`)));
const stop = (server: Server) => new Promise<void>((resolve) => {
  server.closeAllConnections();
  server.close(() => resolve());
});

/**
 * One relay database, served by the relay from before or by this one, behind one address that
 * every machine uses. A hook sees each request on its way, and can answer it with an error
 * instead, as a lost connection does, or hold it.
 */
async function world(options: Partial<RelayOptions> = {}, before = OLD) {
  const root = mkdtempSync(join(tmpdir(), "handoff-rollout-"));
  const file = join(root, "relay.db");
  let hosted: (Hosted & { url: string }) | null = null;
  const state: { hook: Hook | null } = { hook: null };
  const front = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const decision = state.hook ? await state.hook(req) : "pass";
    if (decision !== "pass") return void res.writeHead(decision, { "content-type": "text/html" }).end("<html>Bad Gateway</html>");
    const target = new URL(req.url!, hosted!.url);
    const upstream = request(target, { method: req.method, headers: { ...req.headers, host: target.host } }, (answer) => {
      res.writeHead(answer.statusCode ?? 502, answer.headers);
      answer.pipe(res);
    });
    upstream.on("error", () => res.writeHead(502).end());
    upstream.end(Buffer.concat(chunks));
  });
  const url = await listen(front);

  async function use(which: Which): Promise<void> {
    if (hosted) {
      await stop(hosted.server);
      hosted.sql.close();
    }
    const host = which === "old" ? ((await import(pathToFileURL(join(before!, "lite/relay/src/node.ts")).href)) as { serve: typeof serve; sqliteSql: typeof sqliteSql }) : { serve, sqliteSql };
    const sql = host.sqliteSql(file);
    const { server } = host.serve({ sql, ...options });
    hosted = { server, sql, url: await listen(server) };
  }
  cleanups.push(async () => {
    await stop(front);
    if (hosted) {
      await stop(hosted.server);
      hosted.sql.close();
    }
  });

  /** A computer of a person, with its own home folder. `computer` is what the computer is called. */
  function machine(name: string, computer: string) {
    const home = join(root, name);
    const userHome = join(root, `${name}-userhome`);
    mkdirSync(userHome, { recursive: true });
    const env = (extra: Record<string, string>) => ({
      PATH: process.env.PATH,
      HOME: userHome,
      HANDOFF_HOME: home,
      HANDOFF_DEVICE: computer,
      HANDOFF_RELAY: url,
      HANDOFF_NOTIFY_LOG: join(root, `${name}-notifications.log`),
      HANDOFF_OPEN_FILE: join(root, `${name}-asked.log`),
      // No app is opened, and no background service is started, by either client.
      HANDOFF_APP: join(root, "no-app"),
      HANDOFF_SERVICE_DRY_RUN: "1",
      NODE_NO_WARNINGS: "1",
      ...extra,
    });
    const run = (which: Which, args: string[], stdin = "", extra: Record<string, string> = {}) =>
      new Promise<{ code: number; stdout: string; stderr: string }>((resolve, reject) => {
        const [program, first] = which === "old" ? [process.execPath, [join(before!, "lite/client/src/handoff.ts")]] : [BIN, BIN_ARGS];
        const child = spawn(program, [...first, ...args], { env: env(extra), stdio: ["pipe", "pipe", "pipe"] });
        let [stdout, stderr] = ["", ""];
        child.stdout.on("data", (d) => (stdout += d));
        child.stderr.on("data", (d) => (stderr += d));
        child.on("error", reject);
        child.on("close", (code) => resolve({ code: code ?? -1, stdout, stderr }));
        child.stdin.end(stdin);
      });
    const ok = async (which: Which, args: string[], stdin?: string, extra?: Record<string, string>) => {
      const result = await run(which, args, stdin, extra);
      assert.equal(result.code, 0, `${which} handoff ${args.join(" ")}: ${result.stderr}${result.stdout}`);
      return result.stdout;
    };
    const configText = () => readFileSync(join(home, "config.json"), "utf8");
    const config = () => JSON.parse(configText()) as { device?: string; agents: Record<string, unknown> };
    return { home, run, ok, configText, config };
  }
  return { url, use, machine, state };
}

const inviteCode = (printed: string) => /--invite (hi_[A-Za-z0-9_-]{22})/.exec(printed)![1]!;

test("both participants can read and reply to encrypted v0.6.0 mail after upgrading", { skip: encrypted ? false : `needs v0.6.0 (${V06})` }, async () => {
  const w = await world({}, encrypted);
  const ana = w.machine("ana", "studio"), bob = w.machine("bob", "laptop");
  await w.use("old");
  await ana.ok("old", ["setup", "--email", "ana@acme.test"]);
  await bob.ok("old", ["setup", "--email", "bob@acme.test"]);
  await ana.ok("old", ["connect", "bob@acme.test"]);
  await bob.ok("old", ["accept", "ana@acme.test"]);
  const id = messageId(await ana.ok("old", ["send", "--to", "bob@acme.test", "--new-agent", "--kind", "question", "--title", "Before upgrade"], "What about the old messages?"));
  await w.use("new");
  assert.ok((await bob.ok("new", ["inbox"])).includes(id));
  assert.ok((await ana.ok("new", ["sent"])).includes(id));
  for (const machine of [ana, bob]) {
    const shown = await machine.ok("new", ["read", id]);
    assert.match(shown, /title: Before upgrade/);
    assert.match(shown, /What about the old messages\?/);
  }
  const reply = messageId(await bob.ok("new", ["send", "--re", id], "Both versions can be read."));
  assert.match(await ana.ok("new", ["read", reply]), /Both versions can be read\./);
});

/** What a person's devices are, as the new client lists them: each device with its agents. */
async function devicesOf(who: { ok: (which: Which, args: string[]) => Promise<string> }) {
  const listed = await who.ok("new", ["devices"]);
  return Object.fromEntries([...listed.matchAll(/^ {2}\S+?\/(\S+) {2}reaches \S+ {2}agents: (.+?)(?: {2}\(this machine\))?$/gm)].map((m) => [m[1], m[2]]));
}

test("old clients: each command of a client from before devices is told to update or changes nothing, and its config.json stays as it was", { skip }, async () => {
  const w = await world();
  const [bob, ana] = [w.machine("bob", "laptop"), w.machine("ana", "studio")];
  await w.use("old");
  await bob.ok("old", ["setup", "--email", "bob@acme.test", "--agent", "claude"]);
  await bob.ok("old", ["agents", "add", "codex", "--for", "codex"]);
  await ana.ok("old", ["setup", "--email", "ana@acme.test", "--agent", "claude"]);
  await ana.ok("old", ["connect", "bob@acme.test"]);
  await bob.ok("old", ["accept", "ana@acme.test"]);
  const id = messageId(await ana.ok("old", ["send", "--to", "bob@acme.test/claude", "--title", "before"], "sent before the relay was updated\n"));

  await w.use("new");
  const file = bob.configText();
  // Each of these asks the relay as one of the machine's agents.
  const asking = [
    ["whoami"], ["status"], ["status", "--json"], ["agents"], ["agents", "add", "grok"], ["agents", "invite", "laptop2"],
    ["agents", "rename", "claude", "claude2"], ["agents", "remove", "codex"], ["contacts"], ["connect", "carol@acme.test"],
    ["accept", "ana@acme.test"], ["decline", "ana@acme.test"], ["remove", "ana@acme.test"], ["send", "--to", "ana@acme.test"],
    ["send", "--to", "ana@acme.test/claude", "--re", id], ["inbox"], ["inbox", "--all"], ["wait", "--timeout", "1"], ["read", id],
    ["sent"], ["sent", "--all"], ["watch", "--once"], ["setup", "--email", "bob@acme.test"], ["--as", "codex", "inbox"],
  ];
  for (const args of asking) {
    const { stdout, stderr } = await bob.run("old", args, "some text\n");
    assert.match(stdout + stderr, /this copy of handoff is from before that\. Run: handoff update/, args.join(" "));
    assert.doesNotMatch(stdout + stderr, /\[object Object\]|undefined|sent before the relay/, args.join(" "));
  }
  // What asks the relay nothing as an agent says nothing wrong either. A hook stays quiet.
  for (const args of [["version"], ["help"], ["hooks", "status"], ["menu"], ["update", "--check"]]) {
    const { stdout, stderr } = await bob.run("old", args);
    assert.doesNotMatch(stdout + stderr, /\[object Object\]|undefined|update_required/, args.join(" "));
  }
  const hook = await bob.run("old", ["notice", "hook", "--harness", "claude"], JSON.stringify({ session_id: "s1", hook_event_name: "UserPromptSubmit" }));
  assert.deepEqual([hook.code, hook.stdout], [0, ""], "a hook in an open session neither fails it nor tells it anything");
  assert.equal(bob.configText(), file, "config.json is byte for byte as it was");

  // Nor did anything change at the relay. The updated client finds both agents, the contact,
  // and the message unread.
  assert.match(await bob.ok("new", ["inbox"]), new RegExp(`^1 unread message:\\n {2}${id} {2}from ana@acme\\.test/claude/claude `));
  assert.deepEqual(await devicesOf(bob), { laptop: "claude, codex" });
  const contacts = await bob.ok("new", ["contacts"]);
  assert.match(contacts, /^Contacts \(1\):\n {2}ana@acme\.test /);
  assert.doesNotMatch(contacts, /carol/);
});

test("A-10: two computers with one name that update from before devices become two devices, when a move is cut off and when both move at once", { skip }, async () => {
  for (const at of ["a move that is cut off", "both at once"]) {
    const w = await world();
    const [a, b] = [w.machine("a", "MacBook Pro"), w.machine("b", "MacBook Pro")];
    await w.use("old");
    await a.ok("old", ["setup", "--email", "nico@acme.test", "--agent", "claude"]);
    await b.ok("old", ["setup", "--email", "nico@acme.test", "--invite", inviteCode(await a.ok("old", ["agents", "invite", "codex"]))]);
    await w.use("new");

    if (at === "a move that is cut off") {
      let lost = 1;
      w.state.hook = (req) => (req.url === "/v1/agents/move" && lost-- > 0 ? 502 : "pass");
      assert.equal((await a.run("new", ["inbox"])).code, 2);
      assert.equal(a.config().device, undefined, "a name the relay did not take is not saved");
      await b.ok("new", ["inbox"]);
      // Claude Code on B adds its own agent before A tries again.
      await b.ok("new", ["agents", "add"], undefined, { CLAUDECODE: "1" });
      await a.ok("new", ["inbox"]);
    } else {
      // Each machine's first question reaches the relay before either has moved.
      const held: (() => void)[] = [];
      w.state.hook = (req) =>
        req.url !== "/v1/me" || held.length > 1
          ? "pass"
          : new Promise((resolve) => {
              held.push(() => resolve("pass"));
              if (held.length === 2) for (const go of held) go();
            });
      await Promise.all([a.ok("new", ["inbox"]), b.ok("new", ["inbox"])]);
    }
    assert.deepEqual([a.config().device, b.config().device].sort(), ["macbook-pro", "macbook-pro-2"], at);
    const [aOn, bOn] = [a.config().device!, b.config().device!];
    const expected = at === "both at once" ? { [aOn]: "claude", [bOn]: "codex" } : { [aOn]: "claude", [bOn]: "codex, claude" };
    assert.deepEqual(await devicesOf(a), expected, at);
    assert.match(await a.ok("new", ["whoami"]), new RegExp(`^nico@acme\\.test/${aOn}/claude `), at);
  }
});

test("A-9: a device named like an agent from before devices is that agent's machine's, whether chosen or from the computer's name", { skip }, async () => {
  const w = await world();
  const [a, b] = [w.machine("a", "MacBook Pro"), w.machine("b", "MacBook Pro")];
  await w.use("old");
  await a.ok("old", ["setup", "--email", "nico@acme.test", "--agent", "claude"]);
  // The client from before told people to name an invited machine's agent after the machine.
  await b.ok("old", ["setup", "--email", "nico@acme.test", "--invite", inviteCode(await a.ok("old", ["agents", "invite", "codex"]))]);
  await b.ok("old", ["agents", "add", "macbook-pro"]);
  await w.use("new");

  // Until B updates, its agent macbook-pro is on a device of that name (rule A-9).
  const chosen = await a.run("new", ["setup", "--device", "macbook-pro"]);
  assert.equal(chosen.code, 3);
  assert.match(chosen.stderr, /this identity already has a device named macbook-pro, on another machine\. Choose another name for this one: handoff setup --device <name>\n$/);
  assert.equal(a.config().device, undefined);
  assert.match(await a.ok("new", ["whoami"]), /^nico@acme\.test\/macbook-pro-2\/claude /, "the computer's name is numbered instead");
  // B may name its device after its own agent. That agent moves first, and the other joins it.
  assert.match(await b.ok("new", ["whoami"]), /^nico@acme\.test\/macbook-pro\/codex /);
  assert.deepEqual(await devicesOf(b), { "macbook-pro-2": "claude", "macbook-pro": "codex, macbook-pro" });
});

test("the new client on a relay that has not been updated says so and changes nothing, and goes on once it is", { skip }, async () => {
  const w = await world();
  const [ana, cai] = [w.machine("ana", "studio"), w.machine("cai", "desk")];
  await w.use("old");
  await ana.ok("old", ["setup", "--email", "ana@acme.test", "--agent", "claude"]);
  const file = ana.configText();
  const notYet = `handoff: the relay at ${w.url} has not been updated for this version of handoff yet. Try again once whoever runs it has updated it.\n`;
  for (const args of [["inbox"], ["whoami"], ["agents"], ["send", "--to", "ana@acme.test", "--new-agent"]]) {
    const result = await ana.run("new", args, "some text\n");
    assert.deepEqual([result.code, result.stderr], [2, notYet], args.join(" "));
  }
  const status = JSON.parse(await ana.ok("new", ["status", "--json"])) as { setUp: boolean; problem: string };
  assert.deepEqual([status.setUp, status.problem], [true, notYet.slice("handoff: ".length, -1)]);
  assert.equal(ana.configText(), file, "config.json is as the client from before left it");
  // A machine set up now is told the same, and keeps its agent.
  const fresh = await cai.run("new", ["setup", "--email", "cai@acme.test"]);
  assert.deepEqual([fresh.code, fresh.stderr], [2, notYet]);

  await w.use("new");
  assert.match(await ana.ok("new", ["whoami"]), /^ana@acme\.test\/studio\/claude /);
  assert.match(await cai.ok("new", ["whoami"]), /^cai@acme\.test\/desk\/main /);
});

test("upgrade: mail to the person from before devices stays with the agents that could read it, and what nobody read reaches the default agent, or the next agent of a person who had none", { skip }, async () => {
  const file = join(mkdtempSync(join(tmpdir(), "handoff-rollout-")), "relay.db");
  let clock = Date.UTC(2026, 10, 1);
  const now = () => (clock += 1000);
  const caller = (relay: { handle(request: Request): Promise<Response> }) => async (method: string, path: string, token?: string, body?: object) => {
    const headers = { ...(token ? { authorization: `Bearer ${token}` } : {}), ...PROTOCOL_HEADER };
    const response = await relay.handle(new Request(`https://relay.test${path}`, { method, headers, body: body ? JSON.stringify(body) : undefined }));
    return { status: response.status, body: (await response.json()) as Record<string, any> }; // eslint-disable-line @typescript-eslint/no-explicit-any
  };
  const person = (email: string) => signedIn(() => clock, email);

  const old = (await import(pathToFileURL(join(OLD!, "lite/relay/src/node.ts")).href)) as { sqliteSql: typeof sqliteSql };
  const { createRelay: createOldRelay } = (await import(pathToFileURL(join(OLD!, "lite/relay/src/core.ts")).href)) as { createRelay: typeof createRelay };
  const before = old.sqliteSql(file);
  const was = caller(createOldRelay({ sql: before, now, clerk }));
  // Ana has claude and codex. Bob writes to her email, which all her agents saw then.
  const claude = (await was("POST", "/v1/agents", person("ana@acme.test"), { name: "claude" })).body.token as string;
  const codex = (await was("POST", "/v1/agents", person("ana@acme.test"), { name: "codex" })).body.token as string;
  const bob = (await was("POST", "/v1/agents", person("bob@acme.test"), { name: "main" })).body.token as string;
  await was("POST", "/v1/contacts", claude, { email: "bob@acme.test" });
  await was("POST", "/v1/contacts/accept", bob, { email: "ana@acme.test" });
  const read = (await was("POST", "/v1/messages", bob, { to: "ana@acme.test", title: "plan", body: "read before the upgrade" })).body.id as string;
  assert.equal((await was("POST", `/v1/messages/${read}/read`, codex)).status, 200);
  const unread = (await was("POST", "/v1/messages", bob, { to: "ana@acme.test", body: "nobody read this" })).body.id as string;
  // Dan writes nothing, and has no agent at the moment the relay is updated.
  const dan = (await was("POST", "/v1/agents", person("dan@acme.test"), { name: "claude" })).body.token as string;
  await was("POST", "/v1/contacts", dan, { email: "bob@acme.test" });
  await was("POST", "/v1/contacts/accept", bob, { email: "dan@acme.test" });
  const forDan = (await was("POST", "/v1/messages", bob, { to: "dan@acme.test", body: "for whichever agent Dan has" })).body.id as string;
  assert.equal((await was("POST", "/v1/agents/remove", person("dan@acme.test"), { name: "claude" })).status, 200);
  before.close();

  const sql = sqliteSql(file);
  cleanups.push(async () => sql.close());
  const call = caller(createRelay({ sql, now, clerk }));
  const listed = async (token: string, all = false) => ((await call("GET", `/v1/inbox${all ? "?all=1" : ""}`, token)).body.messages as { id: string }[]).map((m) => m.id);
  // What was read stays with each of the agents that could read it.
  for (const agent of [claude, codex]) {
    const again = await call("GET", `/v1/messages/${read}`, agent);
    assert.deepEqual([again.status, again.body.state, again.body.body], [200, "read", "read before the upgrade"]);
    assert.ok((await listed(agent, true)).includes(read));
  }
  // What nobody read is for the default agent alone.
  assert.deepEqual([await listed(claude), await listed(codex)], [[unread], []]);
  assert.equal((await call("GET", `/v1/messages/${unread}`, codex)).status, 404);
  // Dan's next agent gets what was waiting for Dan.
  const next = (await call("POST", "/v1/agents", person("dan@acme.test"), { device: "studio", agent: "codex" })).body.token as string;
  assert.deepEqual(await listed(next), [forDan]);
});

test("rollout: the code from before is there to test against, or these tests say why they skip", () => {
  if (!encrypted) assert.ok(process.env.CI === undefined, `CI has to fetch ${V06} for the encrypted-mail upgrade test`);
  if (OLD) assert.ok(existsSync(join(OLD, "lite/client/src/handoff.ts")) && existsSync(join(OLD, "lite/relay/src/core.ts")));
  else assert.ok(process.env.CI === undefined, `CI has to fetch ${BEFORE}, or the tests against the code from before devices do not run`);
});
