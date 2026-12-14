import assert from "node:assert/strict";
import { test } from "node:test";
import { DIRECTORY, OUTBOX_SCHEMA, outboxOn, type AccountId } from "../relay/src/core.ts";
import { sqliteSql } from "../relay/src/node.ts";

for (const first of ["late", "new"] as const) {
  test("S-6: a reused copy number cannot answer for another mailbox (" + first + " first)", async t => {
    const db = sqliteSql(":memory:");
    t.after(() => db.close());
    for (const schema of OUTBOX_SCHEMA) db.run(schema);
    const a = "a" as AccountId;
    const b = "b" as AccountId;
    const begun = Promise.withResolvers<void>();
    const late = Promise.withResolvers<string>();
    const settled: string[] = [];
    const outbox = outboxOn<string>(db, {
      async carry(_owner, entry) {
        if (entry.target === a) {
          begun.resolve();
          return late.promise;
        }
        return entry.target;
      },
      settle(_owner, entry) {
        settled.push(entry.target);
      },
    });
    const entry = outbox.post(DIRECTORY, a, { copyVersion: 1 });
    const oldAnswer = outbox.answerTo(DIRECTORY, entry);
    await begun.promise;
    db.run("DELETE FROM outbox WHERE owner = ? AND target = ?", DIRECTORY, a);
    const other = outbox.post(DIRECTORY, b, { copyVersion: 1 });
    assert.equal(entry.seq, other.seq);
    if (first === "late") {
      late.resolve(a);
      await oldAnswer;
    }
    const current = await outbox.answerTo(DIRECTORY, other);
    late.resolve(a);
    assert.deepEqual(await oldAnswer, null);
    assert.deepEqual(current, { answer: b });
    assert.deepEqual(settled, [b]);
    assert.deepEqual(db.all("SELECT seq FROM outbox"), []);
  });
}
