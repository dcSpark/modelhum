import assert from "node:assert/strict";
import { test } from "node:test";
import { admitBatch } from "../client/src/wake-bucket.ts";

const limit = { mode: "rolling", burst: 2, seconds: 15 } as const;

test("each batch consumes one wake, including when multiple inbox checks see the same messages", () => {
  const batch = admitBatch(limit, undefined, 10, 0, 1000);
  const repeated = admitBatch(limit, batch.bucket, 10, 0, 1100);
  const second = admitBatch(limit, repeated.bucket, 11, 0, 1200);
  assert.equal(second.retryAt, undefined);
  const paused = admitBatch(limit, second.bucket, 12, 0, 1300);
  assert.equal(paused.retryAt, 16000);
  assert.equal(admitBatch(limit, paused.bucket, 11, 0, 1400).retryAt, undefined);
  assert.equal(admitBatch(limit, paused.bucket, 14, 0, 15999).retryAt, 16000);
  const resumed = admitBatch(limit, paused.bucket, 14, 0, 16000);
  assert.equal(resumed.retryAt, undefined);
  assert.equal(admitBatch(limit, resumed.bucket, 15, 0, 16001).retryAt, 31000);
});

test("a human message resets the allowance once, also when it stays unread", () => {
  const one = { ...limit, burst: 1 };
  const first = admitBatch(one, undefined, 1, 0, 1000);
  const human = admitBatch(one, first.bucket, 3, 3, 1200);
  assert.equal(human.retryAt, undefined);
  const resumed = admitBatch(one, human.bucket, 4, 3, 1300);
  assert.equal(resumed.retryAt, undefined);
  assert.equal(admitBatch(one, resumed.bucket, 5, 3, 1400).retryAt, 16300);
});

test("a clock correction or new rate cannot leave a batch waiting on the old deadline", () => {
  const one = { ...limit, burst: 1 };
  const first = admitBatch(one, undefined, 1, 0, 90000);
  assert.equal(admitBatch(one, first.bucket, 2, 0, 3000).retryAt, undefined);
  assert.equal(admitBatch(limit, first.bucket, 2, 0, 91000).retryAt, undefined);
});
