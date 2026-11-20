import assert from "node:assert/strict";
import { test } from "node:test";
import { FIRST_AGENT, type Sql, type SqlValue } from "../relay/src/core.ts";
import { localRelay, sqliteSql } from "../relay/src/node.ts";
import { b64, keysBody, messageBody } from "./load.ts";

test("S-11: no request on a message's way reads a whole table", async () => {
  const sql = sqliteSql(":memory:");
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
  const relay = localRelay({ sql: recorded });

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
  const text = b64(1024);
  await relay.cleanup();

  recording = true;
  const first = messageBody(ana.address, bob.address, bob.box, text);
  await call("POST", "/v1/messages", ana.token, first.json, 201);
  await call("GET", "/v1/inbox?pages=1", bob.token, null, 200);
  await call("GET", `/v1/messages/${first.id}`, bob.token, null, 200);
  await call("POST", `/v1/messages/${first.id}/read`, bob.token, "{}", 200);
  await call("POST", "/v1/messages", bob.token, messageBody(bob.address, ana.address, ana.box, text, first.id, first.thread).json, 201);
  await call("GET", "/v1/sent", ana.token, null, 200);
  await call("GET", "/v1/inbox?all=1&pages=1", ana.token, null, 200);
  recording = false;

  const scans = [...seen].flatMap(([query, params]) =>
    sql.all<{ detail: string }>(`EXPLAIN QUERY PLAN ${query}`, ...params)
      .filter((step) => step.detail.startsWith("SCAN"))
      .map((step) => `${step.detail} <- ${query.replace(/\s+/g, " ").trim()}`),
  );
  assert.ok(seen.size > 10, "the relay ran its queries through the recorded database");
  const ran = (pattern: RegExp) => [...seen.keys()].some((query) => pattern.test(query));
  assert.deepEqual(
    [ran(/^INSERT INTO outbox/), ran(/^SELECT from_account FROM messages WHERE owner = \? AND id = \?/), ran(/^UPDATE messages SET delivered_at = COALESCE/), ran(/^DELETE FROM outbox/)],
    [true, true, true, true],
    "the queries of a delivery to the reader's mailbox and of the receipts back are among them",
  );
  assert.deepEqual(scans, []);
});
