import assert from "node:assert/strict";
import { test } from "node:test";
import { reportInternalErrorsTo, type AccountId, type SqlValue } from "../relay/src/core.ts";
import { moveSome, type StoredRows } from "../relay/src/move.ts";
import { localRelay, sqliteSql } from "../relay/src/node.ts";

const FAULT = "the disk is full";

async function relayWithBrokenStore(fault: () => Error = () => new Error(FAULT)) {
  const sql = sqliteSql(":memory:");
  let broken = false;
  const relay = localRelay({
    sql: {
      ...sql,
      all: <T>(query: string, ...params: SqlValue[]): T[] => {
        if (broken) throw fault();
        return sql.all<T>(query, ...params);
      },
    },
  });
  await new Promise((resolve) => setTimeout(resolve, 10));
  broken = true;
  return relay;
}

const askMe = () => new Request("https://relay.test/v1/me", { headers: { "modelhum-protocol": "5", authorization: `Bearer hk_${"a".repeat(43)}` } });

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

const RESET = "Durable Object reset because its code was updated.";

/** An error as Cloudflare gives it for a call to a Durable Object: https://developers.cloudflare.com/durable-objects/best-practices/error-handling/ */
const cloudflareError = (message: string, marks: { retryable?: boolean; overloaded?: boolean }) => Object.assign(new Error(message), marks);

test("a call that Cloudflare marks as retryable gets 503 and a request to try again, is printed, and is not reported", async (t) => {
  const printed = t.mock.method(console, "error", () => {});
  const reported: { error: unknown; where: string }[] = [];
  reportInternalErrorsTo((error, where) => reported.push({ error, where }));
  t.after(() => reportInternalErrorsTo(() => {}));
  const relay = await relayWithBrokenStore(() => cloudflareError(RESET, { retryable: true }));

  const response = await relay.handle(askMe());

  assert.equal(response.status, 503);
  assert.equal(((await response.json()) as { error: string }).error, "unavailable");
  assert.deepEqual(reported, []);
  assert.deepEqual(printed.mock.calls.map((call) => call.arguments), [["relay: a call was interrupted:", RESET]]);
});

test("a call that Cloudflare marks as overloaded is still an internal error, and is reported", async (t) => {
  t.mock.method(console, "error", () => {});
  const reported: { error: unknown; where: string }[] = [];
  reportInternalErrorsTo((error, where) => reported.push({ error, where }));
  t.after(() => reportInternalErrorsTo(() => {}));
  const relay = await relayWithBrokenStore(() => cloudflareError("Durable Object is overloaded. Too many requests queued.", { retryable: true, overloaded: true }));

  const response = await relay.handle(askMe());

  assert.equal(response.status, 500);
  assert.deepEqual(reported.map(({ where }) => where), ["internal error"]);
});

test("work that the relay drops because of a retryable call is printed, and is not reported", async (t) => {
  const printed = t.mock.method(console, "error", () => {});
  const reported: { error: unknown; where: string }[] = [];
  reportInternalErrorsTo((error, where) => reported.push({ error, where }));
  t.after(() => reportInternalErrorsTo(() => {}));
  const account = "acc_01JDQ8Z3V5W6X7Y8Z9A0B1C2D3" as AccountId;
  const stored = { unmoved: () => [account] } as Partial<StoredRows> as StoredRows;

  await moveSome(stored, () => Promise.reject(cloudflareError("Network connection lost.", { retryable: true })));

  assert.deepEqual(reported, []);
  assert.deepEqual(printed.mock.calls.map((call) => call.arguments), [[`relay: the mailbox of ${account} did not move:`, "Network connection lost."]]);
});

const OUTBOX_TARGETS = "SELECT DISTINCT target FROM outbox WHERE owner = ?";

/** A relay whose first send of copies fails, as it starts, because the store cannot list the outbox. */
function relayWhoseCopiesFail(waitUntil?: (work: Promise<unknown>) => void) {
  const sql = sqliteSql(":memory:");
  const all = <T>(query: string, ...params: SqlValue[]): T[] => {
    if (query === OUTBOX_TARGETS) throw new Error(FAULT);
    return sql.all<T>(query, ...params);
  };
  return localRelay({ sql: { ...sql, all }, ...(waitUntil ? { waitUntil } : {}) });
}

test("on the Worker, a failed send of copies after an answer is reported, and the work that the host keeps still rejects with it", async (t) => {
  const printed = t.mock.method(console, "error", () => {});
  const reported: { error: unknown; where: string }[] = [];
  reportInternalErrorsTo((error, where) => reported.push({ error, where }));
  t.after(() => reportInternalErrorsTo(() => {}));
  const kept: Promise<unknown>[] = [];

  relayWhoseCopiesFail((work) => void kept.push(work));

  assert.equal(kept.length, 1);
  await assert.rejects(kept[0]!, (e: unknown) => e === reported[0]?.error && (e as Error).message === FAULT);
  assert.deepEqual(reported.map(({ where }) => where), ["the copies that go after an answer were not sent"]);
  assert.deepEqual(printed.mock.calls.map((call) => call.arguments), [["relay: the copies that go after an answer were not sent:", FAULT]]);
});

test("on Node, a failed send of copies after an answer is printed, and nothing rejects", async (t) => {
  const printed = t.mock.method(console, "error", () => {});
  const unhandled: unknown[] = [];
  const onUnhandled = (reason: unknown) => void unhandled.push(reason);
  process.on("unhandledRejection", onUnhandled);
  t.after(() => process.off("unhandledRejection", onUnhandled));

  relayWhoseCopiesFail();
  await new Promise((resolve) => setTimeout(resolve, 20));

  assert.deepEqual(unhandled, []);
  assert.deepEqual(printed.mock.calls.map((call) => call.arguments), [["relay: the copies that go after an answer were not sent:", FAULT]]);
});
