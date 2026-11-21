import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { connect, type AddressInfo } from "node:net";
import { after, test } from "node:test";
import type { WebSocket as UndiciWebSocket } from "undici-types";
import { FIRST_AGENT } from "../relay/src/core.ts";
import { serve, sqliteSql } from "../relay/src/node.ts";
import { b64, keysBody, messageBody } from "./load.ts";

const PROTOCOL = { "handoff-protocol": "4" };

// TypeScript's DOM library types the browser's WebSocket, whose constructor takes no headers. Node's WebSocket is undici's, which takes them.
const NodeWebSocket = WebSocket as unknown as typeof UndiciWebSocket;

const { server } = serve({ sql: sqliteSql(":memory:") });
await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
after(async () => {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
});

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function until<T>(check: () => T | null | undefined | false, what: string): Promise<T> {
  for (const deadline = Date.now() + 5000; ; await sleep(10)) {
    const value = check();
    if (value) return value;
    if (Date.now() > deadline) assert.fail(`timed out waiting for ${what}`);
  }
}

async function call(method: string, path: string, token: string | null, body?: unknown): Promise<Record<string, unknown>> {
  const response = await fetch(`${base}${path}`, {
    method,
    headers: { ...PROTOCOL, ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body),
  });
  const answer = (await response.json()) as Record<string, unknown>;
  assert.ok(response.ok, `${method} ${path}: ${response.status} ${JSON.stringify(answer)}`);
  return answer;
}

interface Agent {
  token: string;
  address: string;
  box: string;
}

async function withKeys(token: string, address: string): Promise<Agent> {
  const keys = keysBody();
  await call("POST", "/v1/agents/keys", token, keys.json);
  return { token, address, box: keys.box };
}

let made = 0;
async function account(): Promise<Agent & { email: string }> {
  const name = `watcher-${++made}-${randomBytes(4).toString("hex")}`;
  const email = `${name}@acme.test`;
  const { token } = (await call("POST", "/v1/accounts", null, { email, device: "studio", machine: name })) as { token: string };
  return { email, ...(await withKeys(token, `${email}/studio/${FIRST_AGENT}`)) };
}

async function contacts(a: { token: string; email: string }, b: { token: string; email: string }): Promise<void> {
  await call("POST", "/v1/contacts", a.token, { email: b.email });
  await call("POST", "/v1/contacts/accept", b.token, { email: a.email });
}

const send = async (from: Agent, to: Agent) => (await call("POST", "/v1/messages", from.token, messageBody(from.address, to.address, to.box, b64(64)).json)) as { id: string };

const revision = async (agent: Agent) => (await call("GET", "/v1/inbox?pages=1", agent.token)).revision;

/** A socket that Node's own client opened to the relay, with the frames it got and how it closed. */
function watch(token: string | null, headers: Record<string, string> = PROTOCOL) {
  const socket = new NodeWebSocket(`${base.replace("http", "ws")}/v1/inbox/socket`, { headers: { ...headers, ...(token ? { authorization: `Bearer ${token}` } : {}) } });
  const frames: string[] = [];
  let closed: { code: number; reason: string } | null = null;
  socket.onmessage = (event) => frames.push(String(event.data));
  socket.onclose = (event) => (closed = { code: event.code, reason: event.reason });
  return {
    socket,
    /** The states that came, each parsed. */
    states: () => frames.filter((frame) => frame !== "pong").map((frame) => JSON.parse(frame) as { revision: string; requests: number }),
    closed: () => until(() => closed, "the socket to close"),
    /** Waits until each frame that the relay sent before now has come: "ping" is answered after them. */
    async settled() {
      await until(() => socket.readyState === WebSocket.OPEN, "the socket to open");
      const pongs = frames.filter((frame) => frame === "pong").length;
      socket.send("ping");
      await until(() => frames.filter((frame) => frame === "pong").length > pongs, "pong");
    },
  };
}

test("S-12: a socket gets its agent's state at once, and again when a message arrives, a contact request arrives, and the agent reads a message, and each agent only its own", async () => {
  assert.equal((await (await fetch(`${base}/v1/config`)).json() as { inboxSocket: boolean }).inboxSocket, true);
  const [ana, bob, carol] = [await account(), await account(), await account()];
  await contacts(ana, bob);
  const added = (await call("POST", "/v1/agents", ana.token, { device: "studio", agent: "codex", machine: ana.email.split("@")[0] })) as { token: string };
  const codex = await withKeys(added.token, `${ana.email}/studio/codex`);
  const [main, other] = [watch(ana.token), watch(codex.token)];
  await main.settled();
  await other.settled();
  assert.deepEqual([main.states(), other.states()], [[{ revision: await revision(ana), requests: 0 }], [{ revision: await revision(codex), requests: 0 }]]);

  const { id } = await send(bob, ana);
  await until(() => main.states().length === 2, "the frame of the message");
  await other.settled();
  assert.deepEqual(main.states()[1], { revision: await revision(ana), requests: 0 });
  assert.notEqual(main.states()[1]!.revision, main.states()[0]!.revision);
  assert.equal(other.states().length, 1, "the other agent gets no frame for mail that is not its own");

  await call("POST", "/v1/contacts", carol.token, { email: ana.email });
  await until(() => main.states().length === 3 && other.states().length === 2, "the frames of the contact request");
  assert.deepEqual([main.states()[2]!.requests, other.states()[1]!.requests], [1, 1]);

  await call("POST", `/v1/messages/${id}/read`, ana.token, "{}");
  await until(() => main.states().length === 4, "the frame of the read message");
  assert.deepEqual(main.states()[3], { revision: await revision(ana), requests: 1 });
  await send(bob, codex);
  await until(() => other.states().length === 3, "the frame of the message to the other agent");
  await main.settled();
  assert.equal(main.states().length, 4);
  main.socket.close();
  other.socket.close();
});

test("S-12: a socket with a token that the relay does not know, without one, without the protocol header, or of a removed agent closes with 4001", async () => {
  const ana = await account();
  const reasons = [];
  for (const [token, headers] of [[`hk_${"A".repeat(43)}`, PROTOCOL], [null, PROTOCOL], [ana.token, {}]] as const) {
    const refused = watch(token, headers);
    reasons.push(await refused.closed());
  }
  assert.deepEqual(reasons, [{ code: 4001, reason: "unauthorized" }, { code: 4001, reason: "unauthorized" }, { code: 4001, reason: "update_required" }]);

  const added = (await call("POST", "/v1/agents", ana.token, { device: "studio", agent: "codex", machine: ana.email.split("@")[0] })) as { token: string };
  const codex = watch(added.token);
  await codex.settled();
  await call("POST", "/v1/agents/remove", ana.token, { device: "studio", agent: "codex" });
  assert.deepEqual(await codex.closed(), { code: 4001, reason: "unauthorized" });
  assert.deepEqual(await watch(added.token).closed(), { code: 4001, reason: "unauthorized" }, "and a new socket for it closes at once");
});

test("S-12: \"ping\" is answered \"pong\", and a frame over 4 KiB closes the socket", async () => {
  const ana = await account();
  const watcher = watch(ana.token);
  await watcher.settled();
  assert.equal(watcher.states().length, 1, "a ping changes no state");
  watcher.socket.send("x".repeat(5 * 1024));
  assert.equal((await watcher.closed()).code, 1009);
});

test("S-12: the container refuses a fragmented frame from a client", async () => {
  const ana = await account();
  const socket = connect((server.address() as AddressInfo).port, "127.0.0.1");
  let got = Buffer.alloc(0);
  socket.on("data", (chunk: Buffer) => (got = Buffer.concat([got, chunk])));
  socket.write(
    `GET /v1/inbox/socket HTTP/1.1\r\nHost: relay\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Version: 13\r\n` +
      `Sec-WebSocket-Key: ${randomBytes(16).toString("base64")}\r\nAuthorization: Bearer ${ana.token}\r\nhandoff-protocol: 4\r\n\r\n`,
  );
  await until(() => got.includes("\r\n\r\n") && got.length > got.indexOf("\r\n\r\n") + 4, "the handshake and the first state");
  assert.match(got.toString("latin1"), /^HTTP\/1\.1 101 /);
  const mask = randomBytes(4);
  const payload = Buffer.from("pi").map((byte, i) => byte ^ mask[i & 3]!);
  socket.write(Buffer.concat([Buffer.from([0x01, 0x80 | payload.length]), mask, payload]));
  await until(() => socket.readableEnded || socket.destroyed, "the relay to end the connection");
  const frames = got.subarray(got.indexOf("\r\n\r\n") + 4);
  const close = frames.subarray(frames.lastIndexOf(0x88));
  assert.equal(close.readUInt16BE(2), 1003);
  socket.destroy();
});
