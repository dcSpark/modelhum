import assert from "node:assert/strict";
import { copyFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { FIRST_AGENT, type AccountId, type Delivery, type Mailboxes, type Sql, type SqlValue } from "../relay/src/core.ts";
import { createDirectory, prepareDirectory } from "../relay/src/directory.ts";
import { createEdge } from "../relay/src/edge.ts";
import { createMailboxes, type MailboxStore } from "../relay/src/mailbox.ts";
import { eachMovedOnce, moveMailbox, movedFirst, moveSome, storedMailboxes, type StoredMailboxes } from "../relay/src/move.ts";
import { localRelay, sqliteSql } from "../relay/src/node.ts";
import { createParts } from "../relay/src/parts.ts";
import { socketWatchers } from "../relay/src/websocket.ts";
import { b64, keysBody, messageBody } from "./load.ts";

type Handle = (request: Request) => Promise<Response>;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const PROTOCOL = { "modelhum-protocol": "4" };

const caller = (handle: Handle) => async (method: string, path: string, token: string | null, body?: unknown): Promise<Record<string, unknown>> => {
  const response = await handle(
    new Request(`https://relay.test${path}`, {
      method,
      headers: { ...PROTOCOL, ...(token ? { authorization: `Bearer ${token}` } : {}) },
      body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body),
    }),
  );
  const answer = (await response.json()) as Record<string, unknown>;
  assert.ok(response.ok, `${method} ${path}: ${response.status} ${JSON.stringify(answer)}`);
  return answer;
};

function relayAsOnCloudflare(
  dir: Sql,
  { record, stored = storedMailboxes(dir), wakeNoLaterThan, reachMailboxes = (real) => real }: { record?: (sql: Sql) => Sql; stored?: StoredMailboxes; wakeNoLaterThan?: (owner: AccountId, at: number) => void; reachMailboxes?: (mailboxes: Mailboxes) => Mailboxes } = {},
) {
  prepareDirectory(dir);
  const dbs = new Map<AccountId, Sql>();
  const stores = new Map<AccountId, MailboxStore>();
  const storeOf = (account: AccountId): MailboxStore => {
    let store = stores.get(account);
    if (!store) {
      const sql = (record ?? ((plain: Sql) => plain))(sqliteSql(":memory:"));
      dbs.set(account, sql);
      store = createMailboxes({ sql, now: Date.now, maxWaitMs: 1000, peers: () => reachMailboxes(mailboxes), watchers: socketWatchers(), wakeNoLaterThan });
      stores.set(account, store);
    }
    return store;
  };
  const dbOf = (account: AccountId) => {
    storeOf(account);
    return dbs.get(account)!;
  };
  const moved = eachMovedOnce((account) => moveMailbox(dbOf(account), account, stored));
  const mailboxes: Mailboxes = movedFirst({ of: (account) => storeOf(account).mailboxes.of(account) }, moved);
  const directory = createDirectory({ sql: dir, now: Date.now }, mailboxes);
  const edge = createEdge(directory, mailboxes);
  return { watch: (request: Request) => edge.watch(request), call: caller((request) => edge.handle(request)), dbs, stores, mailboxes, moved };
}

const MOVED = {
  copies: "SELECT owner, version, copy FROM copies WHERE owner = ?",
  channel_routes: "SELECT * FROM channel_routes WHERE owner = ? ORDER BY thread",
  outbox: "SELECT * FROM outbox WHERE owner = ? ORDER BY seq",
  messages: "SELECT rowid, * FROM messages WHERE owner = ? ORDER BY id",
};
const rowsOf = (sql: Sql, account: string) => Object.fromEntries(Object.entries(MOVED).map(([table, query]) => [table, sql.all<Record<string, SqlValue>>(query, account)]));
const heldBy = (sql: Sql, account: string) => Object.values(rowsOf(sql, account)).reduce((n, rows) => n + rows.length, 0);

interface Agent {
  id: AccountId;
  email: string;
  token: string;
  address: string;
  box: string;
}

const AGENT_PATHS = ["/v1/inbox?all=1&pages=1", "/v1/inbox?pages=1", "/v1/sent?all=1", "/v1/channels", "/v1/me", "/v1/contacts"];

const folder = mkdtempSync(join(tmpdir(), "modelhum-move-"));
const stage2 = join(folder, "stage2.db");
const people: Record<"ana" | "bob" | "carol" | "dan", Agent> = {} as never;
let listed: Record<string, Record<string, unknown>[]> = {};

before(async () => {
  const sql = sqliteSql(stage2);
  const down = new Set<string>();
  const relay = localRelay({
    sql,
    reachMailboxes: (real) => ({
      of: (account) => {
        const box = real.of(account);
        const lost = (method: string) => down.has(`${method} ${account}`) && Promise.reject(new Error("the mailbox cannot be reached"));
        return { ...box, deliver: (d) => lost("deliver") || box.deliver(d), copy: (copy) => lost("copy") || box.copy(copy) };
      },
    }),
  });
  const call = caller((request) => relay.handle(request));
  for (const name of ["ana", "bob", "carol", "dan"] as const) {
    const email = `${name}@acme.test`;
    const { token } = (await call("POST", "/v1/accounts", null, { email, device: "studio", machine: `machine-of-${name}` })) as { token: string };
    const keys = keysBody();
    await call("POST", "/v1/agents/keys", token, keys.json);
    const { id } = (await call("GET", "/v1/me", token)) as { id: AccountId };
    people[name] = { id, email, token, address: `${email}/studio/${FIRST_AGENT}`, box: keys.box };
  }
  const { ana, bob, carol, dan } = people;
  for (const other of [bob, carol]) {
    await call("POST", "/v1/contacts", ana.token, { email: other.email });
    await call("POST", "/v1/contacts/accept", other.token, { email: ana.email });
  }
  const send = (from: Agent, to: Agent) => call("POST", "/v1/messages", from.token, JSON.parse(messageBody(from.address, to.address, to.box, b64(256)).json)) as Promise<{ id: string }>;
  const first = await send(bob, ana);
  for (let i = 0; i < 70; i++) await send(bob, ana);
  await send(ana, ana);
  await send(ana, bob);
  await call("GET", "/v1/inbox?pages=1", ana.token);
  await call("POST", `/v1/messages/${first.id}/read`, ana.token, "{}");
  down.add(`deliver ${carol.id}`);
  await send(ana, carol);
  down.add(`copy ${dan.id}`);
  await call("POST", "/v1/contacts", ana.token, { email: dan.email });

  for (const name of ["ana", "bob", "carol"] as const) for (const path of AGENT_PATHS) await call("GET", path, people[name].token);
  listed = Object.fromEntries(
    await Promise.all((["ana", "bob", "carol"] as const).map(async (name) => [name, await Promise.all(AGENT_PATHS.map((path) => call("GET", path, people[name].token)))])),
  );
  // Each thread is a channel, so each has its route (rule A-14).
  const held = rowsOf(sql, ana.id);
  assert.ok(held.messages!.length > 50 && held.outbox!.length === 1 && held.channel_routes!.length === new Set(held.messages!.map((m) => m.thread)).size);
  assert.equal(sql.all("SELECT seq FROM outbox WHERE owner = 'directory' AND target = ?", dan.id).length, 1);
  sql.close();
});

after(() => rmSync(folder, { recursive: true, force: true }));

const emptyMailbox = () => {
  const sql = sqliteSql(":memory:");
  createMailboxes({ sql, now: Date.now, maxWaitMs: 1000, peers: () => ({ of: () => assert.fail("a move calls no mailbox") }), watchers: socketWatchers() });
  return sql;
};

let copies = 0;
const copyOfStage2 = (): Sql & { close(): void } => {
  const path = join(folder, `copy-${++copies}.db`);
  copyFileSync(stage2, path);
  return sqliteSql(path);
};

test("stage 3: each row of a mailbox arrives once, also when its move stops at any step and runs again, and only then does the directory delete its rows", async () => {
  const { ana } = people;
  let steps = 0;
  for (let stop = 1; ; stop++) {
    const dir = copyOfStage2();
    const before = rowsOf(dir, ana.id);
    const others = Object.values(people).filter((p) => p !== ana).map((p) => heldBy(dir, p.id));
    const stored = storedMailboxes(dir, { releaseRows: 20 });
    const mailbox = sqliteSql(":memory:");
    createMailboxes({ sql: mailbox, now: Date.now, maxWaitMs: 1000, peers: () => ({ of: () => assert.fail("a move calls no mailbox") }), watchers: socketWatchers() });

    let step = 0;
    const halt = (where: string) => {
      if (++step === stop) throw new Error(`stopped ${where}`);
    };
    const halting: StoredMailboxes = {
      async page(account, from) {
        halt("before a page");
        const page = await stored.page(account, from);
        halt("after a page");
        return page;
      },
      async release(account) {
        halt("before the directory deletes");
        const done = await stored.release(account);
        halt("after the directory deleted");
        return done;
      },
    };
    const haltingSql: Sql = { all: (q, ...p) => mailbox.all(q, ...p), run: (q, ...p) => (/^(INSERT|UPDATE)/.test(q) && halt(q), mailbox.run(q, ...p)), tx: (fn) => (halt("before a page is stored"), mailbox.tx(fn)) };

    const stopped = await moveMailbox(haltingSql, ana.id, halting).then(() => false, (e: Error) => (assert.match(e.message, /^stopped /), true));
    if (stopped) {
      const deleted = heldBy(dir, ana.id) < Object.values(before).reduce((n, rows) => n + rows.length, 0);
      const confirmed = mailbox.all("SELECT state FROM moves WHERE owner = ?", ana.id).length === 1;
      assert.ok(!deleted || confirmed, `the directory deleted rows before the copy was confirmed, at step ${stop}`);
      await moveMailbox(mailbox, ana.id, stored);
    }
    assert.deepEqual(rowsOf(mailbox, ana.id), before, `at step ${stop}`);
    assert.equal(heldBy(dir, ana.id), 0);
    assert.deepEqual(Object.values(people).filter((p) => p !== ana).map((p) => heldBy(dir, p.id)), others, "the rows of the other accounts stay");
    assert.equal(dir.all("SELECT seq FROM outbox WHERE owner = 'directory'").length, 1, "and so do the directory's own calls");
    dir.close();
    if (!stopped) break;
    steps = stop;
  }
  assert.ok(steps >= 12, `the move had ${steps} steps: pages, their storing, the confirmation, and the deletes`);
});

test("stage 3: a directory from before the relay marked the channels opened with join moves its routes, each as opened so", async () => {
  const dir = copyOfStage2();
  const { ana } = people;
  const routes = rowsOf(dir, ana.id).channel_routes!.length;
  assert.ok(routes > 0);
  dir.run("ALTER TABLE channel_routes DROP COLUMN by_join");
  prepareDirectory(dir);
  const mailbox = emptyMailbox();
  await moveMailbox(mailbox, ana.id, storedMailboxes(dir));
  assert.deepEqual(mailbox.all<{ by_join: number }>("SELECT by_join FROM channel_routes WHERE owner = ?", ana.id).map((row) => row.by_join), Array(routes).fill(1));
  assert.equal(heldBy(dir, ana.id), 0);
  dir.close();
});

test("stage 3: a move that stops goes on from the page after the last one it stored, so a mailbox moves also when each attempt stores only some pages, and one that finds other counts pulls again from the first page", async () => {
  const dir = copyOfStage2();
  const { ana, bob } = people;
  const before = rowsOf(dir, ana.id);
  const stored = storedMailboxes(dir, { pageRows: 10 });
  const mailbox = emptyMailbox();
  const pulled: string[] = [];
  let pagesLeft = 0;
  const overloaded: StoredMailboxes = {
    async page(account, from) {
      if (pagesLeft-- === 0) throw new Error("Durable Object is overloaded");
      pulled.push(JSON.stringify(from));
      return stored.page(account, from);
    },
    release: (account) => stored.release(account),
  };
  const moved = eachMovedOnce((account) => moveMailbox(mailbox, account, overloaded));
  let attempts = 0;
  for (let done = false; !done && attempts < 20; attempts++) {
    pagesLeft = 2;
    done = await moved(ana.id).then(() => true, (e: Error) => (assert.match(e.message, /overloaded/), false));
  }
  assert.ok(attempts < 20, `the move did not end in ${attempts} attempts of two pages each, and pulled ${pulled.length} pages`);
  assert.deepEqual(pulled.filter((from, i) => pulled.indexOf(from) !== i), [], "no page is pulled twice");
  assert.deepEqual(rowsOf(mailbox, ana.id), before);
  assert.equal(heldBy(dir, ana.id), 0);

  const bobs = rowsOf(dir, bob.id);
  const bobsMailbox = emptyMailbox();
  let loseOne = true;
  const losing: StoredMailboxes = {
    async page(account, from) {
      const page = await stored.page(account, from);
      if (!loseOne || from !== null) return page;
      loseOne = false;
      return { ...page, pieces: page.pieces.map(({ table, rows }, i) => ({ table, rows: i === 0 ? rows.slice(1) : rows })) };
    },
    release: (account) => stored.release(account),
  };
  await assert.rejects(moveMailbox(bobsMailbox, bob.id, losing), /copied other rows than the directory holds/);
  assert.equal(heldBy(dir, bob.id), Object.values(bobs).reduce((n, rows) => n + rows.length, 0), "the directory deletes nothing");
  await moveMailbox(bobsMailbox, bob.id, losing);
  assert.deepEqual(rowsOf(bobsMailbox, bob.id), bobs);
  assert.equal(heldBy(dir, bob.id), 0);
  dir.close();
});

test("stage 3: each agent lists the same after its mailbox moved, a call that waited in an outbox is still carried, and the directory keeps no row of a mailbox that was used", async () => {
  const dir = copyOfStage2();
  const { call, stores } = relayAsOnCloudflare(dir);
  for (const name of ["ana", "bob", "carol"] as const) {
    assert.deepEqual(await Promise.all(AGENT_PATHS.map((path) => call("GET", path, people[name].token))), listed[name], name);
  }
  const { ana, carol, dan } = people;
  await stores.get(ana.id)!.mailboxes.of(ana.id).cleanup();
  assert.equal(((await call("GET", "/v1/inbox", carol.token)).messages as unknown[]).length, 1, "the delivery that waited in the outbox of ana");
  const incoming = (await call("GET", "/v1/contacts", dan.token)).incoming as { email: string }[];
  assert.deepEqual(incoming.map((request) => request.email), [ana.email], "the copy that waited in the directory's outbox");
  for (const person of Object.values(people)) assert.equal(heldBy(dir, person.id), 0, person.email);
  dir.close();
});

test("stage 3: the inbox's revision is the same after the mailbox moved, since each record keeps its rowid", async () => {
  const dir = copyOfStage2();
  const { call } = relayAsOnCloudflare(dir);
  const before = listed.ana![AGENT_PATHS.indexOf("/v1/inbox?pages=1")]!.revision as string;
  assert.match(before, /^\d+:msg_/, "ana has unread mail, so the revision names its newest arrival");
  assert.equal((await call("GET", "/v1/inbox?pages=1", people.ana.token)).revision, before);
  dir.close();
});

test("stage 3: a delivery to a mailbox that has not moved moves it first", async () => {
  const dir = copyOfStage2();
  const { call, dbs } = relayAsOnCloudflare(dir);
  const { ana, bob } = people;
  const held = heldBy(dir, ana.id);
  const { id } = (await call("POST", "/v1/messages", bob.token, messageBody(bob.address, ana.address, ana.box, b64(64)).json)) as { id: string };
  assert.equal(heldBy(dir, ana.id), 0, "the mailbox of ana moved, and she asked nothing");
  assert.equal(heldBy(dbs.get(ana.id)!, ana.id), held + 2, "the message, and the route of the channel that it opened");
  assert.equal(((await call("GET", "/v1/inbox?all=1", ana.token)).messages as { id: string }[]).at(-1)?.id, id);
  dir.close();
});

test("stage 3: after a deploy over a relay from before copies, an account's first request waits for its own mailbox's move and no other", async () => {
  const dir = copyOfStage2();
  dir.run("DROP TABLE copy_versions");
  dir.run("DELETE FROM copies");
  const stored = storedMailboxes(dir);
  const { ana } = people;
  let release!: () => void;
  const held = new Promise<void>((resolve) => (release = resolve));
  const holding: StoredMailboxes = { page: async (account, from) => (account !== ana.id && (await held), stored.page(account, from)), release: (account) => stored.release(account) };
  const { call } = relayAsOnCloudflare(dir, { stored: holding });
  const answered = await Promise.race([call("GET", "/v1/me", ana.token), sleep(2000).then(() => null)]);
  assert.equal(answered?.email, ana.email, "the moves of the other accounts wait, and the request does not");
  release();
  for (const deadline = Date.now() + 5000; Object.values(people).some((p) => heldBy(dir, p.id) > 0) && Date.now() < deadline; ) await sleep(10);
  assert.deepEqual(Object.values(people).map((p) => heldBy(dir, p.id)), [0, 0, 0, 0], "the copies of the deploy moved every account after the answer");
  dir.close();
});

test("stage 3: each hourly cleanup moves a bounded number of the mailboxes whose rows the directory still holds", async () => {
  const dir = copyOfStage2();
  const { moved } = relayAsOnCloudflare(dir);
  const stored = storedMailboxes(dir);
  const { dan } = people;
  for (const deadline = Date.now() + 2000; heldBy(dir, dan.id) > 0 && Date.now() < deadline; ) await sleep(10);
  const holding = () => Object.values(people).filter((p) => heldBy(dir, p.id) > 0).length;
  assert.equal(holding(), 3, "the copy that waited for dan moved his mailbox");
  const started: string[] = [];
  const move = (account: AccountId) => (started.push(account), moved(account));
  await moveSome(stored, move, 2);
  assert.equal(started.length, 2, "a cleanup starts two moves");
  for (let runs = 0; holding() > 0 && runs < 3; runs++) await moveSome(stored, move, 2);
  assert.equal(holding(), 0);
  assert.equal(dir.all("SELECT seq FROM outbox WHERE owner = 'directory'").length, 0, "and the directory's own calls are carried, not moved");
  dir.close();
});

test("S-2: to send, list, read and mark a message, a request touches the mailboxes of the two accounts, and not the directory", async () => {
  const dir = copyOfStage2();
  const asked: string[] = [];
  let watching = false;
  const watched: Sql = {
    all: (query, ...params) => (watching && asked.push(query), dir.all(query, ...params)),
    run: (query, ...params) => (watching && asked.push(query), dir.run(query, ...params)),
    tx: (fn) => dir.tx(fn),
  };
  const { call } = relayAsOnCloudflare(watched);
  const { ana, bob } = people;
  for (const person of [ana, bob]) await call("GET", "/v1/me", person.token);

  watching = true;
  const { id } = (await call("POST", "/v1/messages", ana.token, messageBody(ana.address, bob.address, bob.box, b64(64)).json)) as { id: string };
  await call("GET", "/v1/inbox?pages=1", bob.token);
  await call("GET", `/v1/messages/${id}`, bob.token);
  await call("POST", `/v1/messages/${id}/read`, bob.token, "{}");
  await call("GET", `/v1/messages/${id}`, ana.token);
  watching = false;
  assert.deepEqual(asked, []);
  dir.close();
});

test("stage 3: a mailbox's cleanup is due within the hour while calls wait in its outbox, else when its oldest record expires", async () => {
  const dir = copyOfStage2();
  const { call, dbs, stores } = relayAsOnCloudflare(dir);
  const { ana, carol } = people;
  await call("GET", "/v1/me", ana.token);
  const store = stores.get(ana.id)!;
  const due = store.cleanupDue(ana.id)!;
  assert.ok(due > Date.now() && due <= Date.now() + 60 * 60 * 1000, "the delivery to carol waits");
  await call("GET", "/v1/me", carol.token);
  await store.mailboxes.of(ana.id).cleanup();
  const oldest = dbs.get(ana.id)!.all<{ at: number }>("SELECT MIN(created_at) AS at FROM messages WHERE owner = ?", ana.id)[0]!.at;
  assert.equal(store.cleanupDue(ana.id), oldest + 30 * 24 * 60 * 60 * 1000);
  const empty = createMailboxes({ sql: sqliteSql(":memory:"), now: Date.now, maxWaitMs: 1000, peers: () => assert.fail("no call"), watchers: socketWatchers() });
  assert.equal(empty.cleanupDue(people.dan.id), null, "a mailbox that holds nothing sets no alarm");
  dir.close();
});

const HOUR = 60 * 60 * 1000;

test("stage 3: a call that starts to wait in an outbox asks for the mailbox's cleanup within the hour, before the call is made", async () => {
  const dir = copyOfStage2();
  const { ana, bob } = people;
  const events: string[] = [];
  const { call } = relayAsOnCloudflare(dir, {
    wakeNoLaterThan: (owner, at) => void (owner === ana.id && at <= Date.now() + HOUR && events.push("the cleanup of ana within the hour")),
    reachMailboxes: (real) => ({ of: (account) => ({ ...real.of(account), deliver: (d) => (events.push(`a delivery to ${account === bob.id ? "bob" : "another"}`), account === bob.id ? new Promise(() => {}) : real.of(account).deliver(d)) }) }),
  });
  await call("GET", "/v1/me", ana.token);
  events.length = 0;
  void call("POST", "/v1/messages", ana.token, messageBody(ana.address, bob.address, bob.box, b64(64)).json);
  for (const deadline = Date.now() + 2000; !events.includes("a delivery to bob") && Date.now() < deadline; ) await sleep(5);
  const [asked, made] = [events.indexOf("the cleanup of ana within the hour"), events.indexOf("a delivery to bob")];
  assert.ok(asked >= 0 && made > asked, `the alarm is asked for before the call that may never return: ${events.join(", ")}`);
  dir.close();
});

test("stage 3: a record that arrives late asks for the cleanup when it expires", async () => {
  const dir = copyOfStage2();
  const { ana, carol } = people;
  const dues: number[] = [];
  const { mailboxes } = relayAsOnCloudflare(dir, { wakeNoLaterThan: (owner, at) => void (owner === carol.id && dues.push(at)) });
  const waiting = (JSON.parse(dir.all<{ call: string }>("SELECT call FROM outbox WHERE owner = ? AND target = ?", ana.id, carol.id)[0]!.call) as { deliver: Delivery }).deliver;
  const late = { ...waiting, at: Date.now() - 10 * 24 * HOUR };
  assert.equal(await mailboxes.of(carol.id).deliver(late), null);
  assert.deepEqual(dues, [late.at + 30 * 24 * HOUR]);
  dir.close();
});

test("S-10, S-12: after a cleanup, a mailbox's next cleanup is due no later than its oldest record expires, also while a call waits in its outbox", async (t) => {
  t.mock.method(console, "error", () => {});
  const dir = copyOfStage2();
  const { ana, carol } = people;
  const { call, mailboxes, stores, dbs } = relayAsOnCloudflare(dir, {
    reachMailboxes: (real) => ({
      of: (account) => ({ ...real.of(account), receipts: (batch) => (account === ana.id ? Promise.reject(new Error("the mailbox cannot be reached")) : real.of(account).receipts(batch)) }),
    }),
  });
  const waiting = (JSON.parse(dir.all<{ call: string }>("SELECT call FROM outbox WHERE owner = ? AND target = ?", ana.id, carol.id)[0]!.call) as { deliver: Delivery }).deliver;
  const expires = Date.now() + 60_000;
  assert.equal(await mailboxes.of(carol.id).deliver({ ...waiting, at: expires - 30 * 24 * HOUR }), null);
  assert.equal(((await call("GET", "/v1/inbox", carol.token)).messages as unknown[]).length, 1, "carol has an unread message that expires in a minute");
  assert.equal(dbs.get(carol.id)!.all("SELECT seq FROM outbox WHERE owner = ?", carol.id).length, 1, "and its receipt to ana waits");

  const store = stores.get(carol.id)!;
  await store.mailboxes.of(carol.id).cleanup();
  const due = store.cleanupDue(carol.id)!;
  assert.ok(due <= expires, `the cleanup is due ${Math.round((due - expires) / 1000)} seconds after the message expires`);
  dir.close();
});

function recording() {
  const seen = new Map<string, { sql: Sql; params: SqlValue[] }>();
  const record = (sql: Sql): Sql => ({
    all: (query, ...params) => (seen.has(query) || seen.set(query, { sql, params }), sql.all(query, ...params)),
    run: (query, ...params) => (seen.has(query) || seen.set(query, { sql, params }), sql.run(query, ...params)),
    tx: (fn) => sql.tx(fn),
  });
  return { seen, record };
}

test("S-9, S-11: each query of a mailbox object names its account, and none reads a whole table, also in a move", async () => {
  const dir = copyOfStage2();
  const mailboxQueries = recording();
  const directoryQueries = recording();
  const { watch, call, stores } = relayAsOnCloudflare(dir, { record: mailboxQueries.record, stored: storedMailboxes(directoryQueries.record(dir)) });
  const { ana, bob } = people;
  const sent = (await call("POST", "/v1/messages", ana.token, messageBody(ana.address, bob.address, bob.box, b64(64)).json)) as { id: string; thread: string };
  for (const path of ["/v1/inbox?pages=1", `/v1/messages/${sent.id}`, "/v1/sent?all=1", "/v1/channels", "/v1/me", "/v1/contacts", `/v1/keys?address=${ana.address}`]) await call("GET", path, bob.token);
  await call("POST", `/v1/messages/${sent.id}/read`, bob.token, "{}");
  const watched = await watch(new Request("https://relay.test/v1/inbox/socket", { headers: { ...PROTOCOL, authorization: `Bearer ${bob.token}` } }));
  assert.equal(watched.status, 204, "the container's host took the socket");
  await call("POST", "/v1/messages", ana.token, messageBody(ana.address, bob.address, bob.box, b64(64)).json);
  for (const person of [ana, bob]) {
    const store = stores.get(person.id)!;
    await store.mailboxes.of(person.id).cleanup();
    store.cleanupDue(person.id);
  }

  // A probe of a table's columns, as an upgrade makes, reads no account's records.
  const probe = /^SELECT \w+ FROM \w+ LIMIT 1$/;
  const mailboxTables = /\b(?:messages|channel_routes|copies|outbox|moves|move_pages)\b/;
  const queries = [...mailboxQueries.seen.keys()].filter((query) => mailboxTables.test(query) && !/^CREATE /.test(query) && !probe.test(query));
  assert.ok(queries.length > 20);
  assert.deepEqual(queries.filter((query) => !(/^INSERT/.test(query) ? /\((?:seq, |rowid, )?owner, /.test(query) : /\bowner = \?/.test(query))), []);

  const scans = [...mailboxQueries.seen, ...directoryQueries.seen]
    .filter(([query]) => !/^(CREATE|PRAGMA|ALTER|DROP)/.test(query) && !probe.test(query))
    .flatMap(([query, { sql, params }]) => sql.all<{ detail: string }>(`EXPLAIN QUERY PLAN ${query}`, ...params).filter((step) => step.detail.startsWith("SCAN")).map((step) => `${step.detail} <- ${query}`));
  assert.ok([...directoryQueries.seen.keys()].some((query) => /^DELETE FROM messages/.test(query)), "the queries of the move are among them");
  assert.deepEqual(scans, []);
  dir.close();
});

const RECORD = "owner, id, thread, from_account, to_account, title, body, re, bytes, created_at, delivered_at, read_at, from_agent, to_agent, sealed, envelope, undelivered";
const recordsOf = (sql: Sql, account: string) => sql.all<Record<string, SqlValue>>(`SELECT ${RECORD} FROM messages WHERE owner = ? ORDER BY id`, account).map((row) => ({ ...row }));
const pagesInUse = (sql: Sql) => sql.all<{ n: number }>("SELECT (SELECT page_count FROM pragma_page_count) - (SELECT freelist_count FROM pragma_freelist_count) AS n")[0]!.n;
const roomOf = (sql: Sql, pages: number) => sql.run(`PRAGMA max_page_count = ${Math.ceil(pages)}`);

/** Only the messages of a relay from before records had owners. Three accounts write as many messages to themselves as to one other account each, and a fourth writes only to another account. */
function relayFromBeforeOwners(messages: number) {
  const sql = sqliteSql(":memory:");
  sql.run(`CREATE TABLE messages (
     id TEXT PRIMARY KEY, thread TEXT NOT NULL, from_account TEXT NOT NULL, to_account TEXT NOT NULL,
     title TEXT NOT NULL, body TEXT NOT NULL, re TEXT, bytes INTEGER NOT NULL,
     created_at INTEGER NOT NULL, delivered_at INTEGER, read_at INTEGER,
     from_agent TEXT, to_agent TEXT, sealed TEXT, envelope TEXT)`);
  const accounts = Array.from({ length: 8 }, (_, i) => `acc_${String(i).padStart(26, "0")}` as AccountId);
  const at = Date.now();
  sql.tx(() => {
    for (let i = 0; i < messages; i++) {
      const from = accounts[i % 4]!;
      const to = i % 8 < 4 && i % 4 !== 3 ? from : accounts[4 + (i % 4)]!;
      sql.run(
        "INSERT INTO messages VALUES (?, ?, ?, ?, '', '', NULL, 6000, ?, ?, ?, 'agt_from', 'agt_to', ?, ?)",
        `msg_${String(i).padStart(26, "0")}`, `thr_${String(i % 16).padStart(26, "0")}`, from, to, at - i, at - i, i % 3 === 0 ? at : null, b64(6000), JSON.stringify({ n: i }),
      );
    }
  });
  const rows = sql.all<Record<string, SqlValue>>(`SELECT ${RECORD.replace("owner, ", "").replace(", undelivered", "")} FROM messages ORDER BY id`);
  const recordsFor = (account: AccountId) => rows.filter((row) => row.to_account === account || row.from_account === account).map((row) => ({ owner: account, ...row, undelivered: null }));
  return { sql, accounts, pages: pagesInUse(sql), recordsFor, between: rows.filter((row) => row.from_account !== row.to_account).length };
}

test("upgrade: a relay from before records had owners gives them owners and second records in steps, needs little more room than it holds after, and goes on where it stopped", () => {
  const messages = 1200;
  const { sql, accounts, pages, recordsFor, between } = relayFromBeforeOwners(messages);
  const heldAfter = pages * (1 + between / messages);
  roomOf(sql, heldAfter * 1.15);
  let steps = 0;
  const stopping: Sql = { all: (q, ...p) => sql.all(q, ...p), run: (q, ...p) => sql.run(q, ...p), tx: (fn) => (++steps === 3 && assert.fail("the relay stopped"), sql.tx(fn)) };
  assert.throws(() => createParts({ sql: stopping }), /the relay stopped/);
  const waiting = sql.all<{ n: number }>("SELECT COUNT(*) AS n FROM messages_before_owners")[0]!.n;
  assert.ok(waiting > 0 && waiting < messages, `the steps before the stop are kept, and ${waiting} of ${messages} messages wait`);

  roomOf(sql, pages * 1.25);
  assert.throws(() => createParts({ sql }), /database or disk is full/, "the second records do not fit");
  const senders = sql.all<{ n: number }>("SELECT COUNT(*) AS n FROM sender_records")[0]!.n;
  assert.ok(senders > 0 && senders < between, `the steps before the disk was full are kept, and ${senders} of ${between} second records wait`);

  roomOf(sql, heldAfter * 1.15);
  createParts({ sql });
  for (const account of accounts) assert.deepEqual(recordsOf(sql, account), recordsFor(account), account);
  assert.equal(sql.all("SELECT name FROM sqlite_master WHERE name IN ('messages_before_owners', 'sender_records')").length, 0);
});

test("stage 3: over a relay from before records had owners, the directory keeps one record of each message, and a sender's mailbox makes its own at its move, so the directory needs little more room than the messages", async () => {
  const { sql: dir, accounts, pages, recordsFor } = relayFromBeforeOwners(1200);
  roomOf(dir, pages * 1.15);
  prepareDirectory(dir);
  const directoryQueries = recording();
  const stored = storedMailboxes(directoryQueries.record(dir));
  const fewer = storedMailboxes(dir, { pageRows: 10 });
  const mailboxes = new Map(accounts.map((account) => [account, emptyMailbox()]));
  const move = (account: AccountId, from: StoredMailboxes = stored) => moveMailbox(mailboxes.get(account)!, account, from);
  const [a0, a1, a2, a3, a4, a5, a6, a7] = accounts as [AccountId, AccountId, AccountId, AccountId, AccountId, AccountId, AccountId, AccountId];
  await move(a4);
  await move(a5);
  await move(a0);
  await move(a1);
  let pagesLeft = 2;
  const reset: StoredMailboxes = { page: async (account, from) => (pagesLeft-- === 0 && assert.fail("the mailbox object was reset"), fewer.page(account, from)), release: fewer.release };
  await assert.rejects(move(a2, reset), /reset/);
  await move(a6);
  await move(a2, fewer);
  assert.ok(fewer.unmoved(accounts.length).includes(a3), "the hourly cleanup finds an account whose only rows are its records as a sender");
  await move(a3);
  await move(a7);
  for (const account of accounts) assert.deepEqual(recordsOf(mailboxes.get(account)!, account), recordsFor(account), account);
  assert.deepEqual(["messages", "sender_records"].map((table) => dir.all<{ n: number }>(`SELECT COUNT(*) AS n FROM ${table}`)[0]!.n), [0, 0], "the directory holds no row");

  const ran = (pattern: RegExp) => [...directoryQueries.seen.keys()].some((query) => pattern.test(query));
  assert.deepEqual([ran(/FROM sender_records s JOIN messages m/), ran(/^UPDATE OR IGNORE messages SET owner/)], [true, true], "the queries that give a sender its records are among them");
  const probe = /^SELECT \w+ FROM \w+ LIMIT 1$/;
  const scans = [...directoryQueries.seen]
    .filter(([query]) => !probe.test(query))
    .flatMap(([query, { sql, params }]) => sql.all<{ detail: string }>(`EXPLAIN QUERY PLAN ${query}`, ...params).filter((step) => step.detail.startsWith("SCAN")).map((step) => `${step.detail} <- ${query}`));
  assert.deepEqual(scans, []);
});
