import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { sentryAddress } from "../client/src/telemetry.ts";
import { standIn } from "./app-backend.ts";
import { relayAndMachines } from "./harness.ts";

interface Case {
  name: string;
  variable: string | null;
  builtIn: string | null;
  dsn: string | null;
}

const cases = JSON.parse(readFileSync(join(import.meta.dirname, "sentry-dsn-cases.json"), "utf8")) as Case[];

for (const c of cases) {
  test(`HANDOFF_SENTRY_DSN: ${c.name}`, () => {
    assert.equal(sentryAddress(c.variable === null ? {} : { HANDOFF_SENTRY_DSN: c.variable }, c.builtIn).dsn, c.dsn);
  });
}

test("the cases with no HANDOFF_SENTRY_DSN do not read the test runner's own HANDOFF_SENTRY_DSN", () => {
  const runner = process.env.HANDOFF_SENTRY_DSN;
  process.env.HANDOFF_SENTRY_DSN = "off";
  try {
    for (const c of cases.filter((c) => c.variable === null)) {
      assert.equal(sentryAddress({}, c.builtIn).dsn, c.dsn, c.name);
    }
  } finally {
    if (runner === undefined) delete process.env.HANDOFF_SENTRY_DSN;
    else process.env.HANDOFF_SENTRY_DSN = runner;
  }
});

const BUILT_IN = "https://faked@sentry.example.test/7";
const defines = `globalThis.HANDOFF_CLIENT_SENTRY_DSN = ${JSON.stringify(BUILT_IN)};`;
const release: [string, string[]] = [process.execPath, ["--import", `data:text/javascript,${encodeURIComponent(defines)}`, join(import.meta.dirname, "../client/src/handoff.ts")]];
const { machine } = relayAndMachines({}, undefined, release);
const address = (logs: string) => /\nSentry address: (.*)\n/.exec(logs)?.[1];

test("a client with Sentry's address built in has none when the test harness or the app's stand-in starts it", async () => {
  const ana = machine("ana");
  const { HANDOFF_SENTRY_DSN: _, ...bare } = ana.env({});
  const unset = spawnSync(release[0], [...release[1], "logs"], { env: bare, encoding: "utf8" });
  assert.equal(address(unset.stdout), "sentry.example.test, built in", "without the variable, the client takes the built-in address");

  assert.equal(address(await ana.ok(["logs"])), "none, because HANDOFF_SENTRY_DSN is off");
  const app = standIn({ ...bare, HANDOFF_BIN: [release[0], ...release[1]].join("\n") }, { mode: "do", section: null, action: null });
  assert.equal(address((await app.client(["logs"])).out), "none, because HANDOFF_SENTRY_DSN is off");

  assert.equal(address(await ana.ok(["logs"], undefined, { HANDOFF_SENTRY_DSN: "http://public@127.0.0.1:9/1" })), "127.0.0.1:9, from HANDOFF_SENTRY_DSN");
  assert.equal(address(await ana.ok(["logs"], undefined, { HANDOFF_SENTRY_DSN: "https://other@sentry.example.test/8" })), "none, because HANDOFF_SENTRY_DSN is not off or a local address");
});
