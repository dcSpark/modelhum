import assert from "node:assert/strict";
import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, test } from "node:test";
import { clerk, signedIn } from "./fake-clerk.ts";
import { joinWith, relayAndMachines, until } from "./harness.ts";

// A setup that waits for the person's approval polls the relay every second or two. A proxy in
// front of the test's relays fails some of those polls, as a network or a relay can for a moment.
const skip = process.env.MODELHUM_TEST_RELAY ? "needs the test's own relays, behind a proxy" : false;
const signIn = relayAndMachines({ clerk });
const plain = relayAndMachines();

type Failure = "closed" | "not JSON" | "relay error";
const ALL: Failure[] = ["closed", "not JSON", "relay error"];
const POLLS = new Set(["/v1/links/poll", "/v1/joins/poll"]);
const failing: Failure[] = [];
const failed: Failure[] = [];
let target = "";

const body = async (request: IncomingMessage) => {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks);
};
const proxy = createServer(async (request, response) => {
  const failure = POLLS.has(request.url ?? "") ? failing.shift() : undefined;
  if (failure) {
    failed.push(failure);
    if (failure === "closed") return request.socket.destroy();
    if (failure === "not JSON") {
      response.writeHead(502, { "content-type": "text/html" });
      return response.end("<html><body>502 Bad Gateway</body></html>");
    }
    response.writeHead(503, { "content-type": "application/json" });
    return response.end(JSON.stringify({ error: "unavailable", detail: "the relay is restarting" }));
  }
  const sent = await body(request);
  const headers = Object.fromEntries(Object.entries(request.headers).filter(([name]) => name !== "host" && name !== "connection").map(([name, value]) => [name, String(value)]));
  const answer = await fetch(target + request.url, { method: request.method, headers, body: sent.length > 0 ? sent : undefined });
  const kept = [...answer.headers].filter(([name]) => !["content-encoding", "content-length", "transfer-encoding", "connection"].includes(name));
  response.writeHead(answer.status, Object.fromEntries(kept));
  response.end(Buffer.from(await answer.arrayBuffer()));
});
let proxyUrl = "";
before(async () => {
  await new Promise<void>((resolve) => proxy.listen(0, "127.0.0.1", resolve));
  proxyUrl = `http://127.0.0.1:${(proxy.address() as AddressInfo).port}`;
});
after(() => new Promise((resolve) => proxy.close(resolve)));

const failNext = () => {
  failed.length = 0;
  failing.splice(0, failing.length, ...ALL);
};

test("a setup that waits for the person's approval in a browser goes on through polls that fail", { skip }, async () => {
  target = signIn.relay.url;
  const pia = signIn.machine("pia");
  const asking = pia.start(["setup"], undefined, { CLAUDECODE: "1", MODELHUM_RELAY: proxyUrl });
  const code = await until(() => /enter this code:\n {2}([A-Z]{4}-[A-Z]{4})\n/.exec(asking.output().stdout)?.[1] ?? (asking.ended() && assert.fail(`setup ended: ${asking.output().stderr}`)), "the code");
  failNext();
  await until(() => failed.length === ALL.length || (asking.ended() && assert.fail(`setup ended: ${asking.output().stderr}`)), "the failed polls", 20_000);

  const person = signedIn(Date.now, "pia@acme.test", { name: "Pia" });
  const ask = async (path: string, sent: object) => {
    const response = await fetch(`${signIn.relay.url}${path}`, { method: "POST", headers: { authorization: `Bearer ${person}`, "content-type": "application/json" }, body: JSON.stringify(sent) });
    assert.equal(response.status, 200, `${path}: ${await response.clone().text()}`);
    return (await response.json()) as { address: string; agents: { agent: string }[] };
  };
  await ask("/v1/person", {});
  const seen = await ask("/v1/links/look", { code });
  await ask("/v1/links/answer", { code, approve: true, address: seen.address, agents: seen.agents.map((a) => a.agent) });
  const done = await asking.done;
  assert.equal(done.code, 0, done.stderr);
  assert.match(done.stdout, /\nReady\. You are pia@acme\.test\/pia\/claude /);
  assert.deepEqual(failed, ALL);
});

test("a computer that joins with a line goes on waiting through polls that fail, until the person approves it", { skip }, async () => {
  target = plain.relay.url;
  const ray = plain.machine("ray");
  await ray.ok(["setup", "--email", "ray@acme.test", "--name", "Ray"]);
  failNext();
  await joinWith(ray, plain.machine("ray-laptop"), { extra: { MODELHUM_RELAY: proxyUrl } });
  assert.deepEqual(failed, ALL);
});
