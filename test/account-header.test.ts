import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { after, test } from "node:test";
import { messageId, PROTOCOL_HEADER, relayAndMachines, until } from "./harness.ts";

const { relay, machine, server } = relayAndMachines();
const ACCOUNT_HEADER = "modelhum-account";
const WRONG = `acc_${"0".repeat(26)}`;

const bearer = (req: IncomingMessage) => /^Bearer (\S+)$/.exec(req.headers.authorization ?? "")?.[1] ?? null;

async function requestsDuring(during: () => Promise<void>): Promise<{ what: string; token: string | null; account: string | null }[]> {
  const seen: { what: string; token: string | null; account: string | null }[] = [];
  const note = (kind: string) => (req: IncomingMessage) => void seen.push({ what: `${kind}${req.method} ${req.url}`, token: bearer(req), account: (req.headers[ACCOUNT_HEADER] as string | undefined) ?? null });
  const [http, upgrade] = [note(""), note("upgrade ")];
  server.on("request", http);
  server.on("upgrade", upgrade);
  try {
    await during();
  } finally {
    server.off("request", http);
    server.off("upgrade", upgrade);
  }
  return seen;
}

const accountAt = async (url: string, token: string) => ((await (await fetch(`${url}/v1/me`, { headers: { authorization: `Bearer ${token}`, ...PROTOCOL_HEADER } })).json()) as { id: string }).id;

function setAccountId(home: string, accountId: string | undefined): void {
  const file = join(home, "config.json");
  const stored = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
  if (accountId === undefined) delete stored.accountId;
  else stored.accountId = accountId;
  writeFileSync(file, JSON.stringify(stored));
}

test("each request with an agent's token, and the socket's upgrade, names the agent's account", { skip: process.env.MODELHUM_TEST_RELAY !== undefined && "the test reads the requests that reach the relay in Node" }, async () => {
  const [ann, bo] = [machine("hann"), machine("hbo")];
  let waited = "";
  const seen = await requestsDuring(async () => {
    await ann.ok(["setup", "--email", "hann@acme.test"]);
    await bo.ok(["setup", "--email", "hbo@acme.test"]);
    await ann.ok(["contacts", "add", "hbo@acme.test"]);
    await bo.ok(["contacts", "accept", "hann@acme.test"]);
    const waiting = bo.start(["inbox", "--wait", "10"]);
    await until(() => relay.sockets() === 1, "the wait's socket");
    await ann.ok(["send", "--to", "hbo@acme.test", "--new-agent"], "hello");
    waited = (await waiting.done).stdout;
    await bo.ok(["read", messageId(waited)]);
    await bo.ok(["watch", "--once"]);
    await bo.ok(["agents", "add", "second"]);
  });
  const accounts = new Map<string, string>();
  for (const person of [ann, bo]) {
    const { agents, accountId } = person.config();
    for (const agent of Object.values(agents)) accounts.set(agent.token, await accountAt(relay.url, agent.token));
    assert.equal(accountId, accounts.get(agents.main!.token), "config.json keeps the account's id");
  }
  const withToken = seen.filter((r) => r.token !== null && accounts.has(r.token));
  assert.ok(withToken.some((r) => r.what.startsWith("upgrade ")), "the socket's upgrade is among them");
  assert.ok(withToken.length > 10);
  assert.deepEqual(withToken.filter((r) => r.account !== accounts.get(r.token!)).map((r) => r.what), []);
});

test("a config.json from before the account id asks GET /v1/me for it once, keeps it, and names no account until then", { skip: process.env.MODELHUM_TEST_RELAY !== undefined && "the test reads the requests that reach the relay in Node" }, async () => {
  const cy = machine("hcy");
  await cy.ok(["setup", "--email", "hcy@acme.test"]);
  const id = cy.config().accountId!;
  assert.match(id, /^acc_/);
  setAccountId(cy.home, undefined);

  const first = await requestsDuring(async () => void (await cy.ok(["inbox"])));
  assert.deepEqual(first.filter((r) => r.what === "GET /v1/me").map((r) => r.account), [null], "one GET /v1/me, which names no account");
  assert.deepEqual(first.slice(first.findIndex((r) => r.what === "GET /v1/me") + 1).filter((r) => r.account !== id).map((r) => r.what), [], "each request after it names the account");
  assert.equal(cy.config().accountId, id);

  const second = await requestsDuring(async () => void (await cy.ok(["inbox"])));
  assert.ok(second.length > 0);
  assert.deepEqual(second.filter((r) => r.what === "GET /v1/me" || r.account !== id).map((r) => r.what), []);
});

function relayRefusingWrongAccount(real: string) {
  const accounts = new Map<string, string>();
  let refused = 0;
  const proxy = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const token = bearer(req);
    const named = req.headers[ACCOUNT_HEADER];
    if (token && typeof named === "string") {
      if (!accounts.has(token)) accounts.set(token, await accountAt(real, token));
      if (accounts.get(token) !== named) {
        refused++;
        res.writeHead(401, { "content-type": "application/json", ...PROTOCOL_HEADER }).end(JSON.stringify({ error: "unauthorized" }));
        return;
      }
    }
    const headers: Record<string, string> = {};
    for (const [name, value] of Object.entries(req.headers)) if (typeof value === "string" && !["host", "content-length", "connection"].includes(name)) headers[name] = value;
    const body = chunks.length > 0 ? Buffer.concat(chunks) : undefined;
    const up = await fetch(`${real}${req.url}`, { method: req.method, headers, body });
    res.writeHead(up.status, { "content-type": up.headers.get("content-type") ?? "application/json", ...PROTOCOL_HEADER });
    res.end(Buffer.from(await up.arrayBuffer()));
  });
  after(() => {
    proxy.closeAllConnections();
    proxy.close();
  });
  return {
    refused: () => refused,
    url: () => new Promise<string>((resolve) => proxy.listen(0, "127.0.0.1", () => resolve(`http://127.0.0.1:${(proxy.address() as AddressInfo).port}`))),
  };
}

test("a request that names a wrong account gets its answer: the relay asks its directory then, and from a relay that refuses it, the client asks again without it, drops the id and keeps the right one", async () => {
  const dee = machine("hdee");
  await dee.ok(["setup", "--email", "hdee@acme.test"]);
  setAccountId(dee.home, WRONG);
  assert.equal(await dee.ok(["inbox"]), "No unread messages.\n");

  const strict = relayRefusingWrongAccount(relay.url);
  const eve = machine("heve");
  await eve.ok(["setup", "--email", "heve@acme.test", "--relay", await strict.url()]);
  const right = eve.config().accountId;
  assert.match(right ?? "", /^acc_/);
  setAccountId(eve.home, WRONG);
  assert.equal(await eve.ok(["inbox"]), "No unread messages.\n");
  assert.equal(strict.refused(), 1);
  assert.equal(eve.config().accountId, right);
  assert.equal(await eve.ok(["inbox"]), "No unread messages.\n");
  assert.equal(strict.refused(), 1, "the right id is not refused");
});

test("an id that a relay refuses while settle() holds the lock of config.json is replaced once the lock is free, and settle() does not write it back", async () => {
  const strict = relayRefusingWrongAccount(relay.url);
  const fay = machine("hfay");
  await fay.ok(["setup", "--email", "hfay@acme.test", "--relay", await strict.url()]);
  const right = fay.config().accountId;
  assert.match(right ?? "", /^acc_/);
  setAccountId(fay.home, WRONG);
  // An agent whose keys the relay has not confirmed makes settle() ask the relay under the lock.
  const file = join(fay.home, "config.json");
  const stored = JSON.parse(readFileSync(file, "utf8")) as { agents: Record<string, { registered?: boolean }> };
  stored.agents.main!.registered = false;
  writeFileSync(file, JSON.stringify(stored));

  assert.equal(await fay.ok(["inbox"]), "No unread messages.\n");
  assert.equal(strict.refused(), 1);
  assert.equal(fay.config().accountId, right);
  assert.equal(fay.config().agents.main!.registered, true);
});
