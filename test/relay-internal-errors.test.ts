import assert from "node:assert/strict";
import { test } from "node:test";
import { reportInternalErrorsTo, type AccountId, type SqlValue } from "../relay/src/core.ts";
import { moveSome, type StoredRows } from "../relay/src/move.ts";
import { localRelay, sqliteSql } from "../relay/src/node.ts";

const FAULT = "the disk is full";

async function relayWithBrokenStore() {
  const sql = sqliteSql(":memory:");
  let broken = false;
  const relay = localRelay({
    sql: {
      ...sql,
      all: <T>(query: string, ...params: SqlValue[]): T[] => {
        if (broken) throw new Error(FAULT);
        return sql.all<T>(query, ...params);
      },
    },
  });
  await new Promise((resolve) => setTimeout(resolve, 10));
  broken = true;
  return relay;
}

const askMe = () => new Request("https://relay.test/v1/me", { headers: { "handoff-protocol": "4", authorization: `Bearer hk_${"a".repeat(43)}` } });

test("with no reporter, the relay answers an internal error with 500 and prints its message, as a self-hosted relay always did", async (t) => {
  const printed = t.mock.method(console, "error", () => {});
  const relay = await relayWithBrokenStore();

  const response = await relay.handle(askMe());

  assert.equal(response.status, 500);
  assert.deepEqual(await response.json(), { error: "internal" });
  assert.deepEqual(printed.mock.calls.map((call) => call.arguments), [["relay: internal error:", FAULT]]);
});

test("with a reporter, the reporter gets the error itself, and the answer and the printed line stay the same", async (t) => {
  const printed = t.mock.method(console, "error", () => {});
  const reported: { error: unknown; where: string }[] = [];
  reportInternalErrorsTo((error, where) => reported.push({ error, where }));
  t.after(() => reportInternalErrorsTo(() => {}));
  const relay = await relayWithBrokenStore();

  const response = await relay.handle(askMe());

  assert.equal(response.status, 500);
  assert.deepEqual(await response.json(), { error: "internal" });
  assert.equal(reported.length, 1);
  assert.equal(reported[0]!.where, "internal error");
  assert.ok(reported[0]!.error instanceof Error);
  assert.equal(reported[0]!.error.message, FAULT);
  assert.match(reported[0]!.error.stack ?? "", /relay-internal-errors\.test\.ts/);
  assert.deepEqual(printed.mock.calls.map((call) => call.arguments), [["relay: internal error:", FAULT]]);
});

test("for an error about one mailbox, the printed line names the account and the reporter gets a fixed phrase without it", async (t) => {
  const printed = t.mock.method(console, "error", () => {});
  const reported: { error: unknown; where: string }[] = [];
  reportInternalErrorsTo((error, where) => reported.push({ error, where }));
  t.after(() => reportInternalErrorsTo(() => {}));
  const account = "acc_01JDQ8Z3V5W6X7Y8Z9A0B1C2D3" as AccountId;
  const stored = { unmoved: () => [account] } as Partial<StoredRows> as StoredRows;

  await moveSome(stored, () => Promise.reject(new Error(FAULT)));

  assert.deepEqual(printed.mock.calls.map((call) => call.arguments), [[`relay: the mailbox of ${account} did not move:`, FAULT]]);
  assert.deepEqual(reported.map(({ where }) => where), ["a mailbox did not move"]);
  assert.equal((reported[0]!.error as Error).message, FAULT);
});
