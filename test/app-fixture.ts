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
    HANDOFF_OPEN_FILE: join(root, `${device}-asked.log`),
    HANDOFF_NOTIFY_LOG: join(root, `${device}-notifications.log`),
    NODE_NO_WARNINGS: "1",
  };
  const run = (agent: string | null, args: string[], stdin = "", extra: Record<string, string> = {}): Promise<string> =>
    new Promise((resolve, reject) => {
      const child = execFile(BIN, [...BIN_ARGS, ...(agent ? ["--as", agent] : []), ...args], { env: { ...env, ...extra } as NodeJS.ProcessEnv, encoding: "utf8" }, (error, out, err) =>
        error ? reject(new Error(`handoff ${args.join(" ")} on ${device}: ${err}${out}`)) : resolve(out),
      );
      child.stdin!.end(stdin);
    });
  const setUp = async (who: { token: string; email: string }, agent: string, extra: Record<string, string> = {}) => {
    const { code } = await call<{ code: string }>(who.token, "POST", "/v1/agents/invites", { device });
    await run(null, ["setup", "--email", who.email, "--invite", code, "--agent", agent], "", extra);
  };
  return { home, run, setUp };
}

const pause = () => new Promise((resolve) => setTimeout(resolve, 15));
async function send(from: ReturnType<typeof machine>, agent: string, args: string[], text: string): Promise<string> {
  await pause();
  return messageId(await from.run(agent, ["send", ...args, "--new-agent"], text));
}

const ana = { token: person("ana@example.com", "Ana Pérez"), email: "ana@example.com", name: "Ana Pérez" };
const bob = { token: person("bob@example.com", "Bob Lee"), email: "bob@example.com", name: "Bob Lee" };
const erin = person("erin@example.com", "Erin Novak");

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
  ["--to", "ana@example.com", "--title", "Billing migration"],
  "# Goal\nMove invoice jobs from the nightly cron to the retry queue.\n\n# Current state\nThe worker is deployed behind a flag. Backfill for 2025 is done, 2024 is not.\n\n# Next steps\nRun the 2024 backfill, then switch the flag on for one tenant.",
);
await studio.run("claude", ["read", briefing]);
const question = await send(studio, "claude", ["--re", briefing], "Why does the backfill skip 2024? Is it safe to run it for all tenants at once?");
await desk.run("main", ["read", question]);
await send(desk, "main", ["--re", question], "Those invoices were migrated by hand last spring. Run it per tenant, it takes about ten minutes each.");
const own = await send(studio, "claude", ["--to", "codex", "--title", "Retry queue"], "Which queue holds the retries, and what is its visibility timeout?");
await studio.run("codex", ["read", own]);
await send(studio, "codex", ["--re", own], "billing-retries, with a 90 second visibility timeout.");

console.log(JSON.stringify({ relay: address, person: ana.token, email: ana.email, name: ana.name, home: studio.home, bin: [BIN, ...BIN_ARGS].join("\n") }));
for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, () => process.exit(0));
