import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, request, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { after, test } from "node:test";
import type { RelayOptions } from "../relay/src/core.ts";
import { localRelay, serve, sqliteSql } from "../relay/src/node.ts";
import { clerk, signedIn } from "./fake-clerk.ts";
import { BIN, BIN_ARGS, messageId, PROTOCOL_HEADER } from "./harness.ts";

const BEFORE = "c94899e2e36a5e35e61382d6233a7e3e7c05e61a";

function oldTree(): string | null {
  const repo = join(import.meta.dirname, "..");
  if (spawnSync("git", ["cat-file", "-e", `${BEFORE}^{commit}`], { cwd: repo }).status !== 0) return null;
  const dir = mkdtempSync(join(tmpdir(), "modelhum-before-devices-"));
  const tar = spawnSync("git", ["archive", "--format=tar", BEFORE, "lite"], { cwd: repo, maxBuffer: 256 * 1024 * 1024 });
  assert.equal(tar.status, 0, tar.stderr?.toString());
  assert.equal(spawnSync("tar", ["-x", "-C", dir], { input: tar.stdout }).status, 0);
  writeFileSync(join(dir, "package.json"), '{ "type": "module" }\n');
  return dir;
}

const OLD = oldTree();
// The code from before devices had the product's earlier name, and reads its settings under it.
const namedAsBefore = (env: Record<string, string | undefined>) => Object.fromEntries(Object.entries(env).map(([name, value]) => [name.replace(/^MODELHUM_/, "HANDOFF_"), value]));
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

async function world(options: Partial<RelayOptions> = {}) {
  const root = mkdtempSync(join(tmpdir(), "modelhum-rollout-"));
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
    const host = which === "old" ? ((await import(pathToFileURL(join(OLD!, "lite/relay/src/node.ts")).href)) as { serve: typeof serve; sqliteSql: typeof sqliteSql }) : { serve, sqliteSql };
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

  function machine(name: string, computer: string) {
    const home = join(root, name);
    const userHome = join(root, `${name}-userhome`);
    mkdirSync(userHome, { recursive: true });
    const env = (extra: Record<string, string>) => ({
      PATH: process.env.PATH,
      HOME: userHome,
      MODELHUM_HOME: home,
      MODELHUM_DEVICE: computer,
      MODELHUM_RELAY: url,
      MODELHUM_NOTIFY_LOG: join(root, `${name}-notifications.log`),
      MODELHUM_OPEN_FILE: join(root, `${name}-asked.log`),
      MODELHUM_APP: join(root, "no-app"),
      MODELHUM_SERVICE_DRY_RUN: "1",
      NODE_NO_WARNINGS: "1",
      ...extra,
    });
    const run = (which: Which, args: string[], stdin = "", extra: Record<string, string> = {}) =>
      new Promise<{ code: number; stdout: string; stderr: string }>((resolve, reject) => {
        const [program, first] = which === "old" ? [process.execPath, [join(OLD!, "lite/client/src/handoff.ts")]] : [BIN, BIN_ARGS];
        const child = spawn(program, [...first, ...args], { env: which === "old" ? namedAsBefore(env(extra)) : env(extra), stdio: ["pipe", "pipe", "pipe"] });
        let [stdout, stderr] = ["", ""];
        child.stdout.setEncoding("utf8").on("data", (d) => (stdout += d));
        child.stderr.setEncoding("utf8").on("data", (d) => (stderr += d));
        child.on("error", reject);
        child.on("close", (code) => resolve({ code: code ?? -1, stdout, stderr }));
        child.stdin.end(stdin);
      });
    const ok = async (which: Which, args: string[], stdin?: string, extra?: Record<string, string>) => {
      const result = await run(which, args, stdin, extra);
      assert.equal(result.code, 0, `${which} modelhum ${args.join(" ")}: ${result.stderr}${result.stdout}`);
      return result.stdout;
    };
    const configText = () => readFileSync(join(home, "config.json"), "utf8");
    const config = () => JSON.parse(configText()) as { device?: string; agents: Record<string, unknown> };
    return { home, run, ok, configText, config };
  }
  return { url, use, machine, state };
}

const inviteCode = (printed: string) => /--invite (hi_[A-Za-z0-9_-]{22})/.exec(printed)![1]!;

async function devicesOf(who: { ok: (which: Which, args: string[]) => Promise<string> }) {
  const { agents } = JSON.parse(await who.ok("new", ["status", "--json"])) as { agents: { name: string; device: string }[] };
  const devices = [...new Set(agents.map((a) => a.device))];
  return Object.fromEntries(devices.map((device) => [device, agents.filter((a) => a.device === device).map((a) => a.name).join(", ")]));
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
  const asking = [
    ["whoami"], ["status"], ["status", "--json"], ["agents"], ["agents", "add", "grok"], ["agents", "invite", "laptop2"],
    ["agents", "rename", "claude", "claude2"], ["agents", "remove", "codex"], ["contacts"], ["connect", "carol@acme.test"],
    ["accept", "ana@acme.test"], ["decline", "ana@acme.test"], ["remove", "ana@acme.test"], ["send", "--to", "ana@acme.test"],
    ["send", "--to", "ana@acme.test/claude", "--re", id], ["inbox"], ["inbox", "--all"], ["wait", "--timeout", "1"], ["read", id],
    ["sent"], ["sent", "--all"], ["watch", "--once"], ["setup", "--email", "bob@acme.test"], ["--as", "codex", "inbox"],
  ];
  for (const args of asking) {
    const { stdout, stderr } = await bob.run("old", args, "some text\n");
    assert.match(stdout + stderr, /this copy of modelhum is from before that\. Run: modelhum update/, args.join(" "));
    assert.doesNotMatch(stdout + stderr, /\[object Object\]|undefined|sent before the relay/, args.join(" "));
  }
  for (const args of [["version"], ["help"], ["hooks", "status"], ["menu"], ["update", "--check"]]) {
    const { stdout, stderr } = await bob.run("old", args);
    assert.doesNotMatch(stdout + stderr, /\[object Object\]|undefined|update_required/, args.join(" "));
  }
  const hook = await bob.run("old", ["notice", "hook", "--harness", "claude"], JSON.stringify({ session_id: "s1", hook_event_name: "UserPromptSubmit" }));
  assert.deepEqual([hook.code, hook.stdout], [0, ""], "a hook in an open session neither fails it nor tells it anything");
  assert.equal(bob.configText(), file, "config.json is byte for byte as it was");

  assert.match(await bob.ok("new", ["--as", "claude", "inbox"]), new RegExp(`^1 unread message:\\n {2}${id} {2}from ana@acme\\.test/claude/claude `));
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
      await b.ok("new", ["agents", "add"], undefined, { CLAUDECODE: "1" });
      await a.ok("new", ["inbox"]);
    } else {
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
    assert.match(await a.ok("new", ["status"]), new RegExp(`^You are nico@acme\\.test/${aOn}/claude `), at);
  }
});

test("A-9: a device named like an agent from before devices is that agent's machine's, whether chosen or from the computer's name", { skip }, async () => {
  const w = await world();
  const [a, b] = [w.machine("a", "MacBook Pro"), w.machine("b", "MacBook Pro")];
  await w.use("old");
  await a.ok("old", ["setup", "--email", "nico@acme.test", "--agent", "claude"]);
  await b.ok("old", ["setup", "--email", "nico@acme.test", "--invite", inviteCode(await a.ok("old", ["agents", "invite", "codex"]))]);
  await b.ok("old", ["agents", "add", "macbook-pro"]);
  await w.use("new");

  const chosen = await a.run("new", ["setup", "--device", "macbook-pro"]);
  assert.equal(chosen.code, 3);
  assert.match(chosen.stderr, /another machine is already the device macbook-pro\.\n\nTo choose another name, run:\n {2}modelhum setup --device <name>\n$/);
  assert.equal(a.config().device, undefined);
  assert.match(await a.ok("new", ["status"]), /^You are nico@acme\.test\/macbook-pro-2\/claude /, "the computer's name is numbered instead");
  assert.match(await b.ok("new", ["--as", "codex", "status"]), /^You are nico@acme\.test\/macbook-pro\/codex /);
  assert.deepEqual(await devicesOf(b), { "macbook-pro-2": "claude", "macbook-pro": "codex, macbook-pro" });
});

test("the new client on a relay that has not been updated says so and changes nothing, and goes on once it is", { skip }, async () => {
  const w = await world();
  const [ana, cai] = [w.machine("ana", "studio"), w.machine("cai", "desk")];
  await w.use("old");
  await ana.ok("old", ["setup", "--email", "ana@acme.test", "--agent", "claude"]);
  const file = ana.configText();
  const notYet = `modelhum: the relay at ${w.url} is older than this version of modelhum.\nTry again when the relay is updated.\n`;
  for (const args of [["inbox"], ["status", "--key"], ["contacts"], ["send", "--to", "ana@acme.test", "--new-agent"]]) {
    const result = await ana.run("new", args, "some text\n");
    assert.deepEqual([result.code, result.stderr], [2, notYet], args.join(" "));
  }
  const status = JSON.parse(await ana.ok("new", ["status", "--json"])) as { setUp: boolean; problem: string };
  assert.deepEqual([status.setUp, status.problem], [true, notYet.slice("modelhum: ".length, -1)]);
  assert.equal(ana.configText(), file, "config.json is as the client from before left it");
  const fresh = await cai.run("new", ["setup", "--email", "cai@acme.test"]);
  assert.deepEqual([fresh.code, fresh.stderr], [2, notYet]);

  await w.use("new");
  assert.match(await ana.ok("new", ["status"]), /^You are ana@acme\.test\/studio\/claude /);
  assert.match(await cai.ok("new", ["status"]), /^You are cai@acme\.test\/desk\/main /);
});

test("upgrade: mail to the person from before devices stays with the agents that could read it, and what nobody read reaches the default agent, or the next agent of a person who had none", { skip }, async () => {
  const file = join(mkdtempSync(join(tmpdir(), "modelhum-rollout-")), "relay.db");
  let clock = Date.UTC(2026, 10, 1);
  const now = () => (clock += 1000);
  const caller = (relay: { handle(request: Request): Promise<Response> }) => async (method: string, path: string, token?: string, body?: object) => {
    const headers = { ...(token ? { authorization: `Bearer ${token}` } : {}), ...PROTOCOL_HEADER };
    const response = await relay.handle(new Request(`https://relay.test${path}`, { method, headers, body: body ? JSON.stringify(body) : undefined }));
    return { status: response.status, body: (await response.json()) as Record<string, unknown> };
  };
  const person = (email: string) => signedIn(() => clock, email);

  const old = (await import(pathToFileURL(join(OLD!, "lite/relay/src/node.ts")).href)) as { sqliteSql: typeof sqliteSql };
  const { createRelay: createOldRelay } = (await import(pathToFileURL(join(OLD!, "lite/relay/src/core.ts")).href)) as { createRelay: (options: RelayOptions) => { handle(request: Request): Promise<Response> } };
  const before = old.sqliteSql(file);
  const was = caller(createOldRelay({ sql: before, now, clerk }));
  const claude = (await was("POST", "/v1/agents", person("ana@acme.test"), { name: "claude" })).body.token as string;
  const codex = (await was("POST", "/v1/agents", person("ana@acme.test"), { name: "codex" })).body.token as string;
  const bob = (await was("POST", "/v1/agents", person("bob@acme.test"), { name: "main" })).body.token as string;
  await was("POST", "/v1/contacts", claude, { email: "bob@acme.test" });
  await was("POST", "/v1/contacts/accept", bob, { email: "ana@acme.test" });
  const read = (await was("POST", "/v1/messages", bob, { to: "ana@acme.test", title: "plan", body: "read before the upgrade" })).body.id as string;
  assert.equal((await was("POST", `/v1/messages/${read}/read`, codex)).status, 200);
  const unread = (await was("POST", "/v1/messages", bob, { to: "ana@acme.test", body: "nobody read this" })).body.id as string;
  const dan = (await was("POST", "/v1/agents", person("dan@acme.test"), { name: "claude" })).body.token as string;
  await was("POST", "/v1/contacts", dan, { email: "bob@acme.test" });
  await was("POST", "/v1/contacts/accept", bob, { email: "dan@acme.test" });
  const forDan = (await was("POST", "/v1/messages", bob, { to: "dan@acme.test", body: "for whichever agent Dan has" })).body.id as string;
  assert.equal((await was("POST", "/v1/agents/remove", person("dan@acme.test"), { name: "claude" })).status, 200);
  before.close();

  const sql = sqliteSql(file);
  cleanups.push(async () => sql.close());
  const call = caller(localRelay({ sql, now, clerk }));
  const listed = async (token: string, all = false) => ((await call("GET", `/v1/inbox${all ? "?all=1" : ""}`, token)).body.messages as { id: string }[]).map((m) => m.id);
  for (const agent of [claude, codex]) {
    const again = await call("GET", `/v1/messages/${read}`, agent);
    assert.deepEqual([again.status, again.body.state, again.body.body], [200, "read", "read before the upgrade"]);
    assert.ok((await listed(agent, true)).includes(read));
  }
  assert.deepEqual([await listed(claude), await listed(codex)], [[unread], []]);
  assert.equal((await call("GET", `/v1/messages/${unread}`, codex)).status, 404);
  const next = (await call("POST", "/v1/agents", person("dan@acme.test"), { device: "studio", agent: "codex" })).body.token as string;
  assert.deepEqual(await listed(next), [forDan]);
});

test("rollout: the code from before is there to test against, or these tests say why they skip", () => {
  if (OLD) assert.ok(existsSync(join(OLD, "lite/client/src/handoff.ts")) && existsSync(join(OLD, "lite/relay/src/core.ts")));
  else assert.ok(process.env.CI === undefined, `CI has to fetch ${BEFORE}, or the tests against the code from before devices do not run`);
});
