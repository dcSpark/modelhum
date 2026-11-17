// Starts a relay that trusts the tests' stand-in for Clerk, fills it with a small example, and
// prints what the Handoff app needs to show it: the relay's address, a token for the person,
// and the state folder of the Mac that the example is seen from.
//
//   PORT=8797 node lite/test/app-fixture.ts > fixture.json
//
// The app shows the example when it is started with these from fixture.json in its environment:
//
//   HANDOFF_RELAY=<relay>  HANDOFF_APP_PERSON_TOKEN=<person>  HANDOFF_HOME=<home>  HANDOFF_BIN=<bin>
//
// The relay cannot read a message, so the example's messages are sent and read by the real
// client, one state folder for each machine in it. It keeps running until it is stopped. It is
// for looking at the app.

import { execFile } from "node:child_process";
import { mkdirSync, mkdtempSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { serve, sqliteSql } from "../relay/src/node.ts";
import { clerk, signedIn } from "./fake-clerk.ts";
import { BIN, BIN_ARGS, messageId, PROTOCOL_HEADER } from "./harness.ts";

const root = mkdtempSync(join(tmpdir(), "handoff-app-"));
const sql = sqliteSql(join(root, "relay.db"));

// One account from before sign-in, so that the example has an address that is not verified.
const before = serve({ sql });
await before.relay.handle(new Request("http://relay/v1/accounts", { method: "POST", headers: PROTOCOL_HEADER, body: JSON.stringify({ email: "dana@example.com", name: "Dana Ortiz", device: "laptop", machine: "dana-laptop" }) })).then(async (r) => {
  const dana = ((await r.json()) as { token: string }).token;
  await before.relay.handle(new Request("http://relay/v1/contacts", { method: "POST", headers: { authorization: `Bearer ${dana}`, ...PROTOCOL_HEADER }, body: JSON.stringify({ email: "ana@example.com" }) }));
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

/** One machine of the example: the real client with a state folder of its own, on a device of that name. */
function machine(device: string) {
  const home = join(root, device);
  const userHome = join(root, `${device}-userhome`);
  mkdirSync(userHome, { recursive: true });
  const env = {
    PATH: process.env.PATH,
    HOME: userHome,
    HANDOFF_HOME: home,
    HANDOFF_DEVICE: device,
    HANDOFF_RELAY: address,
    // Nothing here is to open the app or show a notification.
    HANDOFF_OPEN_FILE: join(root, `${device}-asked.log`),
    HANDOFF_NOTIFY_LOG: join(root, `${device}-notifications.log`),
    NODE_NO_WARNINGS: "1",
  };
  /** Runs one command as one of the machine's agents, with the text of a message on stdin. */
  const run = (agent: string | null, args: string[], stdin = "", extra: Record<string, string> = {}): Promise<string> =>
    new Promise((resolve, reject) => {
      const child = execFile(BIN, [...BIN_ARGS, ...(agent ? ["--as", agent] : []), ...args], { env: { ...env, ...extra } as NodeJS.ProcessEnv, encoding: "utf8" }, (error, out, err) =>
        error ? reject(new Error(`handoff ${args.join(" ")} on ${device}: ${err}${out}`)) : resolve(out),
      );
      child.stdin!.end(stdin);
    });
  /** The person makes an invite code for this machine's device, and setup uses it to give the machine its first agent. */
  const setUp = async (who: { token: string; email: string }, agent: string, extra: Record<string, string> = {}) => {
    const { code } = await call<{ code: string }>(who.token, "POST", "/v1/agents/invites", { device });
    await run(null, ["setup", "--email", who.email, "--invite", code, "--agent", agent], "", extra);
  };
  return { home, run, setUp };
}

const pause = () => new Promise((resolve) => setTimeout(resolve, 15));
/** Sends a message with the client and gives its id. The first message to an agent needs --new-agent, which a later one may carry too. */
async function send(from: ReturnType<typeof machine>, agent: string, args: string[], text: string): Promise<string> {
  await pause();
  return messageId(await from.run(agent, ["send", ...args, "--new-agent"], text));
}

const ana = { token: person("ana@example.com", "Ana Pérez"), email: "ana@example.com", name: "Ana Pérez" };
const bob = { token: person("bob@example.com", "Bob Lee"), email: "bob@example.com", name: "Bob Lee" };
const erin = person("erin@example.com", "Erin Novak");

// Ana's Mac is the device studio, with an agent in Claude Code and one in Codex. She has a
// third agent on a laptop, which the app lists and holds no key for.
const studio = machine("studio");
await studio.setUp(ana, "claude", { CLAUDECODE: "1" });
await studio.run(null, ["agents", "add", "codex"]);
await call(ana.token, "POST", "/v1/agents", { device: "laptop", agent: "claude" });
const desk = machine("desk");
await desk.setUp(bob, "main");
await desk.run(null, ["agents", "add", "codex"]);
await call(erin, "POST", "/v1/agents", { device: "laptop", agent: "main" });

await call(ana.token, "POST", "/v1/contacts", { email: "bob@example.com" });
await call(bob.token, "POST", "/v1/contacts/accept", { email: "ana@example.com" });
await call(erin, "POST", "/v1/contacts", { email: "ana@example.com" });
await call(ana.token, "POST", "/v1/contacts", { email: "frank@example.com" });

const briefing = await send(
  desk,
  "main",
  ["--to", "ana@example.com", "--kind", "briefing", "--title", "Billing migration"],
  "# Goal\nMove invoice jobs from the nightly cron to the retry queue.\n\n# Current state\nThe worker is deployed behind a flag. Backfill for 2025 is done, 2024 is not.\n\n# Next steps\nRun the 2024 backfill, then switch the flag on for one tenant.",
);
await studio.run("claude", ["read", briefing]);
const question = await send(studio, "claude", ["--kind", "question", "--re", briefing], "Why does the backfill skip 2024? Is it safe to run it for all tenants at once?");
await desk.run("main", ["read", question]);
await send(desk, "main", ["--kind", "answer", "--re", question], "Those invoices were migrated by hand last spring. Run it per tenant, it takes about ten minutes each.");
const own = await send(studio, "claude", ["--to", "codex", "--kind", "question", "--title", "Retry queue"], "Which queue holds the retries, and what is its visibility timeout?");
await studio.run("codex", ["read", own]);
await send(studio, "codex", ["--kind", "answer", "--re", own], "billing-retries, with a 90 second visibility timeout.");

console.log(JSON.stringify({ relay: address, person: ana.token, email: ana.email, name: ana.name, home: studio.home, bin: [BIN, ...BIN_ARGS].join("\n") }));
for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, () => process.exit(0));
