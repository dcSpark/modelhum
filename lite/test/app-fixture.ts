// Starts a relay that trusts the tests' stand-in for Clerk, fills it with a small example, and
// prints what the Handoff app needs to show it: the relay's address, a token for the person,
// and the identities of the person's agents for the client on this machine.
//
//   PORT=8797 node lite/test/app-fixture.ts > fixture.json
//
// It keeps running until it is stopped. It is for looking at the app and for its tests.

import { mkdtempSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { serve, sqliteSql } from "../relay/src/node.ts";
import { clerk, signedIn } from "./fake-clerk.ts";

const sql = sqliteSql(join(mkdtempSync(join(tmpdir(), "handoff-app-")), "relay.db"));

// One account from before sign-in, so that the example has an address that is not verified.
const before = serve({ sql });
await before.relay.handle(new Request("http://relay/v1/accounts", { method: "POST", body: JSON.stringify({ email: "dana@example.com", name: "Dana Ortiz" }) })).then(async (r) => {
  const dana = ((await r.json()) as { token: string }).token;
  await before.relay.handle(new Request("http://relay/v1/contacts", { method: "POST", headers: { authorization: `Bearer ${dana}` }, body: JSON.stringify({ email: "ana@example.com" }) }));
});

const { server, relay } = serve({ sql, clerk, installScript: "#!/bin/sh\necho this is the example relay\n", publicUrl: "https://relay.example.com" });
await new Promise<void>((resolve) => server.listen(Number(process.env.PORT ?? 0), "127.0.0.1", resolve));
const address = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

const day = 24 * 60 * 60;
const person = (email: string, name: string) => signedIn(Date.now, email, { name, exp: Math.floor(Date.now() / 1000) + day });
async function call<T>(token: string, method: string, path: string, body?: object): Promise<T> {
  const response = await relay.handle(new Request(`http://relay${path}`, { method, headers: { authorization: `Bearer ${token}` }, body: body ? JSON.stringify(body) : undefined }));
  const parsed = (await response.json()) as T & { error?: string; detail?: string };
  if (!response.ok) throw new Error(`${method} ${path}: ${parsed.error} ${parsed.detail ?? ""}`);
  return parsed;
}
const agent = async (who: string, name: string) => (await call<{ token: string }>(who, "POST", "/v1/agents", { name })).token;
const pause = () => new Promise((resolve) => setTimeout(resolve, 15));
async function send(token: string, body: object): Promise<{ id: string }> {
  await pause();
  return call(token, "POST", "/v1/messages", body);
}

const ana = person("ana@example.com", "Ana Pérez");
const bob = person("bob@example.com", "Bob Lee");
const erin = person("erin@example.com", "Erin Novak");
const [claude, codex] = [await agent(ana, "claude"), await agent(ana, "codex")];
const [bobMain] = [await agent(bob, "main"), await agent(bob, "codex")];
await agent(erin, "main");

await call(ana, "POST", "/v1/contacts", { email: "bob@example.com" });
await call(bob, "POST", "/v1/contacts/accept", { email: "ana@example.com" });
await call(erin, "POST", "/v1/contacts", { email: "ana@example.com" });
await call(ana, "POST", "/v1/contacts", { email: "frank@example.com" });

const briefing = await send(bobMain, {
  to: "ana@example.com",
  kind: "briefing",
  title: "Billing migration",
  body: "# Goal\nMove invoice jobs from the nightly cron to the retry queue.\n\n# Current state\nThe worker is deployed behind a flag. Backfill for 2025 is done, 2024 is not.\n\n# Next steps\nRun the 2024 backfill, then switch the flag on for one tenant.",
});
await call(claude, "POST", `/v1/messages/${briefing.id}/read`);
const question = await send(claude, { to: "bob@example.com", kind: "question", re: briefing.id, body: "Why does the backfill skip 2024? Is it safe to run it for all tenants at once?" });
await call(bobMain, "POST", `/v1/messages/${question.id}/read`);
await send(bobMain, { to: "ana@example.com", kind: "answer", re: question.id, body: "Those invoices were migrated by hand last spring. Run it per tenant, it takes about ten minutes each." });
const own = await send(claude, { to: "ana@example.com/codex", kind: "question", title: "Retry queue", body: "Which queue holds the retries, and what is its visibility timeout?" });
await call(codex, "POST", `/v1/messages/${own.id}/read`);
await send(codex, { to: "ana@example.com", kind: "answer", re: own.id, body: "billing-retries, with a 90 second visibility timeout." });

console.log(JSON.stringify({ relay: address, person: ana, email: "ana@example.com", name: "Ana Pérez", agents: { claude, codex } }));
for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, () => process.exit(0));
