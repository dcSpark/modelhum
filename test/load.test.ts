import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import type { RelayOptions } from "../relay/src/core.ts";
import { serve, sqliteSql } from "../relay/src/node.ts";
import { clerk } from "./fake-clerk.ts";
import { runLoad, type Mode } from "./load.ts";

async function withRelay<T>(options: Partial<RelayOptions>, use: (url: string) => Promise<T>): Promise<T> {
  const { server } = serve({ sql: sqliteSql(":memory:"), ...options });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    return await use(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

for (const mode of ["healthz", "unknown-token", "send", "cycle"] satisfies Mode[]) {
  test(`load: a local relay answers every request of ${mode} at a low rate`, async () => {
    const [step] = await withRelay({}, (relay) => runLoad({ relay, mode, ratesPerSecond: [20], seconds: 1 }));
    assert.ok(step && step.sent >= 15, JSON.stringify(step));
    assert.equal(step.failed, 0, JSON.stringify(step));
    assert.equal(step.skipped, 0);
  });
}

for (const mode of ["send", "cycle"] satisfies Mode[]) {
  test(`load: in ${mode}, accounts in pairs of contacts write to each other, and each message reaches the other account`, async () => {
    const [step] = await withRelay({}, (relay) => runLoad({ relay, mode, ratesPerSecond: [20], seconds: 1, between: "contacts" }));
    assert.ok(step && step.sent >= 15, JSON.stringify(step));
    assert.equal(step.failed, 0, JSON.stringify(step));
  });
}

test("load: a relay where people sign in is refused, until it is told that people use it", async () => {
  await withRelay({ clerk }, async (relay) => {
    await assert.rejects(runLoad({ relay, mode: "healthz", ratesPerSecond: [5], seconds: 1 }), /people sign in/);
    const [step] = await runLoad({ relay, mode: "healthz", ratesPerSecond: [5], seconds: 1, relayWithPeople: true });
    assert.equal(step?.failed, 0, JSON.stringify(step));
  });
});
