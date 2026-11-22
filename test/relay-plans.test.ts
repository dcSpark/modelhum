import assert from "node:assert/strict";
import { DatabaseSync, type StatementSync } from "node:sqlite";
import { test } from "node:test";
import { DAY, FIRST_AGENT, LIMITS, type Sql, type SqlValue } from "../relay/src/core.ts";
import { localRelay, sqliteSql } from "../relay/src/node.ts";
import { b64, keysBody, messageBody } from "./load.ts";

/** Node 26 gives SQLite's count of the steps that a statement ran. @types/node 24 does not declare it yet. */
type CountedStatement = StatementSync & { stat(counter: "vmStep"): number; resetStats(): void };

/** A database that adds up the steps of each statement that it runs. */
function steppedSql(): Sql & { steps(): number } {
  const db = new DatabaseSync(":memory:");
  const statements = new Map<string, CountedStatement>();
  let steps = 0;
  const counted = <T>(query: string, run: (statement: CountedStatement) => T): T => {
    let statement = statements.get(query);
    if (!statement) {
      statement = db.prepare(query) as CountedStatement;
      statements.set(query, statement);
    }
    statement.resetStats();
    try {
      return run(statement);
    } finally {
      steps += statement.stat("vmStep");
    }
  };
  return {
    all: <T>(query: string, ...params: SqlValue[]) => counted(query, (statement) => statement.all(...params) as T[]),
    run: (query, ...params) => void counted(query, (statement) => statement.run(...params)),
    tx<T>(fn: () => T): T {
      db.exec("BEGIN IMMEDIATE");
      try {
        const out = fn();
        db.exec("COMMIT");
        return out;
      } catch (e) {
        if (db.isTransaction) db.exec("ROLLBACK");
        throw e;
      }
    },
    steps: () => steps,
  };
}

async function recordedRelay({ sql = sqliteSql(":memory:") as Sql, now = Date.now } = {}) {
  const seen = new Map<string, SqlValue[]>();
  let recording = false;
  const note = (query: string, params: SqlValue[]) => {
    if (recording && !seen.has(query)) seen.set(query, params);
  };
  const recorded: Sql = {
    all: (query, ...params) => (note(query, params), sql.all(query, ...params)),
    run: (query, ...params) => (note(query, params), sql.run(query, ...params)),
    tx: (fn) => sql.tx(fn),
  };
  const relay = localRelay({ sql: recorded, now });

  const call = async (method: string, path: string, token: string | null, body: string | null, want: number): Promise<Record<string, unknown>> => {
    const response = await relay.handle(
      new Request(`https://relay.test${path}`, { method, headers: { "handoff-protocol": "4", ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: body ?? undefined }),
    );
    const text = await response.text();
    assert.equal(response.status, want, `${method} ${path}: ${text}`);
    return JSON.parse(text) as Record<string, unknown>;
  };
  const join = async (email: string) => {
    const made = await call("POST", "/v1/accounts", null, JSON.stringify({ email, device: "studio", machine: `machine-of-${email.split("@")[0]}` }), 201);
    const token = String(made.token);
    const keys = keysBody();
    await call("POST", "/v1/agents/keys", token, keys.json, 200);
    return { token, address: `${email}/studio/${FIRST_AGENT}`, box: keys.box };
  };
  const ana = await join("ana@acme.test");
  const bob = await join("bob@acme.test");
  await call("POST", "/v1/contacts", ana.token, JSON.stringify({ email: "bob@acme.test" }), 202);
  await call("POST", "/v1/contacts/accept", bob.token, JSON.stringify({ email: "ana@acme.test" }), 200);
  await relay.cleanup();
  const watch = async (token: string) => {
    const response = await relay.watch(new Request("https://relay.test/v1/inbox/socket", { headers: { "handoff-protocol": "4", authorization: `Bearer ${token}` } }));
    assert.equal(response.status, 204, "the mailbox opened the socket");
  };
  const record = async (steps: () => Promise<void>) => {
    recording = true;
    await steps();
    recording = false;
    assert.ok(seen.size > 10, "the relay ran its queries through the recorded database");
    return seen;
  };
  return { relay, sql, call, ana, bob, record, watch };
}

test("S-11: reading a message costs the same whatever unread mail the account's other agents hold", async () => {
  let clock = Date.UTC(2026, 10, 11, 12);
  const sql = steppedSql();
  const { relay, call, ana, bob } = await recordedRelay({ sql, now: () => clock });
  const codex = await call("POST", "/v1/agents", bob.token, JSON.stringify({ device: "studio", agent: "codex", machine: "machine-of-bob" }), 201);
  const codexKeys = keysBody();
  await call("POST", "/v1/agents/keys", String(codex.token), codexKeys.json, 200);
  const text = b64(1024);
  const toMain = async () => {
    const sent = messageBody(ana.address, bob.address, bob.box, text);
    await call("POST", "/v1/messages", ana.token, sent.json, 201);
    return sent.id;
  };
  const toCodex = async (count: number) => {
    for (let i = 0; i < count; i++) {
      if (i > 0 && i % LIMITS.messagesPerDay === 0) clock += DAY;
      await call("POST", "/v1/messages", ana.token, messageBody(ana.address, "bob@acme.test/studio/codex", codexKeys.box, text).json, 201);
    }
  };
  const ids = [await toMain(), await toMain(), await toMain()];
  await toCodex(1);
  await call("GET", "/v1/inbox", bob.token, null, 200);
  await relay.cleanup();
  const read = async (id: string) => {
    const before = sql.steps();
    await call("GET", `/v1/messages/${id}`, bob.token, null, 200);
    await call("POST", `/v1/messages/${id}/read`, bob.token, "{}", 200);
    return sql.steps() - before;
  };
  await read(ids[0]!);

  const withOne = await read(ids[1]!);
  clock += DAY;
  await toCodex(999);
  await relay.cleanup();
  const withThousand = await read(ids[2]!);
  assert.equal(withThousand, withOne, `steps with 1 unread message for another agent: ${withOne}, with 1,000: ${withThousand}`);
});

test("S-11: no request on a message's way reads a whole table", async () => {
  const { sql, call, ana, bob, record, watch } = await recordedRelay();
  const text = b64(1024);
  await watch(bob.token);
  await watch(ana.token);
  const seen = await record(async () => {
    const first = messageBody(ana.address, bob.address, bob.box, text);
    await call("POST", "/v1/messages", ana.token, first.json, 201);
    await call("GET", "/v1/inbox?pages=1", bob.token, null, 200);
    await call("GET", `/v1/messages/${first.id}`, bob.token, null, 200);
    await call("POST", `/v1/messages/${first.id}/read`, bob.token, "{}", 200);
    await call("POST", "/v1/messages", bob.token, messageBody(bob.address, ana.address, ana.box, text, first.id, first.thread).json, 201);
    await call("GET", "/v1/sent", ana.token, null, 200);
    await call("GET", "/v1/inbox?all=1&pages=1", ana.token, null, 200);
  });

  const scans = [...seen].flatMap(([query, params]) =>
    sql.all<{ detail: string }>(`EXPLAIN QUERY PLAN ${query}`, ...params)
      .filter((step) => step.detail.startsWith("SCAN"))
      .map((step) => `${step.detail} <- ${query.replace(/\s+/g, " ").trim()}`),
  );
  const ran = (pattern: RegExp) => [...seen.keys()].some((query) => pattern.test(query));
  assert.deepEqual(
    [ran(/^INSERT INTO outbox/), ran(/^SELECT from_account FROM messages WHERE owner = \? AND id = \?/), ran(/^UPDATE messages SET delivered_at = COALESCE/), ran(/^DELETE FROM outbox/)],
    [true, true, true, true],
    "the queries of a delivery to the reader's mailbox and of the receipts back are among them",
  );
  assert.deepEqual(scans, []);
});

test("S-9: each query on a mailbox's rows names the account whose rows they are", async () => {
  const { call, ana, bob, record, watch } = await recordedRelay();
  const text = b64(1024);
  const thread = `thr_${"1".repeat(26)}`;
  const seen = await record(async () => {
    await watch(bob.token);
    const first = messageBody(ana.address, bob.address, bob.box, text);
    await call("POST", "/v1/messages", ana.token, first.json, 201);
    await call("POST", "/v1/messages", ana.token, messageBody(ana.address, ana.address, ana.box, text).json, 201);
    await call("POST", "/v1/messages", bob.token, JSON.stringify({ ...JSON.parse(messageBody(bob.address, ana.address, ana.box, text, null, thread).json), channel: "join" }), 201);
    for (const path of ["/v1/inbox?pages=1", "/v1/inbox?all=1", "/v1/sent?all=1", "/v1/me", "/v1/agents", "/v1/contacts", "/v1/channels", `/v1/keys?address=${ana.address}`]) await call("GET", path, bob.token, null, 200);
    await call("GET", `/v1/messages/${first.id}`, bob.token, null, 200);
    await call("POST", `/v1/messages/${first.id}/read`, bob.token, "{}", 200);
    await call("POST", "/v1/channels/close", ana.token, JSON.stringify({ thread }), 200);
    await call("GET", "/v1/sent", ana.token, null, 200);
  });

  const mailboxTables = /\b(?:messages|channel_routes|copies|outbox)\b/;
  const unnamed = [...seen.keys()].filter((query) => mailboxTables.test(query) && !(/^INSERT/.test(query) ? /\(owner, /.test(query) : /\bowner = \?/.test(query)));
  assert.ok([...seen.keys()].filter((query) => mailboxTables.test(query)).length > 20);
  assert.deepEqual(unnamed, []);
});
