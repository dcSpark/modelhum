import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { connect, type AddressInfo, type Socket } from "node:net";
import { Duplex } from "node:stream";
import { after, test } from "node:test";
import type { WebSocket as UndiciWebSocket } from "undici-types";
import { DAY, FIRST_AGENT, LIMITS, type AccountId } from "../relay/src/core.ts";
import { serve, sqliteSql } from "../relay/src/node.ts";
import { openSocket } from "../relay/src/websocket.ts";
import { b64, keysBody, messageBody } from "./load.ts";

const PROTOCOL = { "modelhum-protocol": "5" };

// TypeScript's DOM library types the browser's WebSocket, whose constructor takes no headers. Node's WebSocket is undici's, which takes them.
const NodeWebSocket = WebSocket as unknown as typeof UndiciWebSocket;

let later = 0;
const { server, relay } = serve({ sql: sqliteSql(":memory:"), now: () => Date.now() + later });
await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
const port = (server.address() as AddressInfo).port;
const base = `http://127.0.0.1:${port}`;
const served: Socket[] = [];
server.on("upgrade", (_req, socket) => served.push(socket as Socket));
after(async () => {
  for (const socket of served) socket.destroy();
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

function watch(token: string | null, headers: Record<string, string> = PROTOCOL) {
  const socket = new NodeWebSocket(`${base.replace("http", "ws")}/v1/inbox/socket`, { headers: { ...headers, ...(token ? { authorization: `Bearer ${token}` } : {}) } });
  const frames: string[] = [];
  let closed: { code: number; reason: string } | null = null;
  socket.onmessage = (event) => frames.push(String(event.data));
  socket.onclose = (event) => (closed = { code: event.code, reason: event.reason });
  return {
    socket,
    states: () => frames.filter((frame) => frame !== "pong").map((frame) => JSON.parse(frame) as { revision: string; requests: number }),
    closed: () => until(() => closed, "the socket to close"),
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

test("S-12: a signal reaches only the other device's current agent sockets and leaves no mail or channel", async () => {
  const studio = await account();
  const add = async (agent: string) => {
    const { token, address } = await call("POST", "/v1/agents", studio.token, { device: "laptop", agent, machine: "laptop-machine" }) as { token: string; address: string };
    return withKeys(token, address);
  };
  const laptop = await add("claude");
  const other = await add("codex");
  const signal = () => messageBody(studio.address, laptop.address, laptop.box, b64(64)).json;
  const path = "/v1/inbox/signal";
  const initial = await revision(laptop);
  assert.deepEqual(await call("POST", path, studio.token, signal()), {});
  const sockets = [watch(laptop.token), watch(laptop.token), watch(other.token), watch(studio.token)];
  try {
    await Promise.all(sockets.map((s) => s.settled()));
    const live = signal();
    assert.deepEqual(await call("POST", path, studio.token, live), {});
    await Promise.all(sockets.map((s) => s.settled()));
    for (const target of sockets.slice(0, 2)) {
      assert.deepEqual(target.states(), [{ revision: initial, requests: 0 }, { signal: JSON.parse(live) }]);
    }
    for (const untouched of sockets.slice(2)) assert.equal(untouched.states().length, 1);
    assert.equal(await revision(laptop), initial);
    assert.deepEqual((await call("GET", "/v1/inbox", laptop.token)).messages, []);
    assert.deepEqual((await call("GET", "/v1/sent", studio.token)).messages, []);
    assert.deepEqual((await call("GET", "/v1/channels", studio.token)).channels, []);

    const contact = await account();
    await contacts(studio, contact);
    const refused = async (sender: Agent, body: string, status: number) => {
      const result = await fetch(base + path, { method: "POST", headers: { ...PROTOCOL, authorization: `Bearer ${sender.token}` }, body });
      assert.equal(result.status, status, await result.text());
    };
    await refused(other, live, 409);
    await refused(other, messageBody(other.address, laptop.address, laptop.box, b64(64)).json, 403);
    await refused(contact, messageBody(contact.address, laptop.address, laptop.box, b64(64)).json, 403);
    await refused(studio, "{}", 400);
    await refused(studio, live + " ".repeat(16 * 1024), 413);
    await sockets[0]!.settled();
    assert.equal(sockets[0]!.states().length, 2);
  } finally {
    for (const s of sockets) s.socket.close();
  }
});

test("S-12: a socket gets a frame when its agent's unread message expires", async () => {
  const [ana, bob] = [await account(), await account()];
  await contacts(ana, bob);
  await send(bob, ana);
  const watcher = watch(ana.token);
  await watcher.settled();
  const unread = watcher.states()[0]!.revision;
  later = LIMITS.keepDays * DAY;
  try {
    await relay.cleanup();
    await until(() => watcher.states().length === 2, "the frame of the expired message");
    assert.deepEqual(watcher.states()[1], { revision: await revision(ana), requests: 0 });
    assert.notEqual(watcher.states()[1]!.revision, unread);
  } finally {
    later = 0;
    watcher.socket.close();
  }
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

interface Raw {
  client: Socket;
  relaySide: Socket;
  frames(): { opcode: number; payload: Buffer }[];
  closed(): Promise<number>;
  send(finAndOpcode: number, payload: Buffer): void;
}

const masked = (finAndOpcode: number, payload: Buffer) => {
  const mask = randomBytes(4);
  return Buffer.concat([Buffer.from([finAndOpcode, 0x80 | payload.length]), mask, payload.map((byte, i) => byte ^ mask[i & 3]!)]);
};

async function raw(token: string | null, { halfOpen = false } = {}): Promise<Raw> {
  const before = served.length;
  const client = connect({ port, host: "127.0.0.1", allowHalfOpen: halfOpen });
  client.on("error", () => {});
  let got = Buffer.alloc(0);
  client.on("data", (chunk: Buffer) => (got = Buffer.concat([got, chunk])));
  client.write(
    `GET /v1/inbox/socket HTTP/1.1\r\nHost: relay\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Version: 13\r\n` +
      `Sec-WebSocket-Key: ${randomBytes(16).toString("base64")}\r\nmodelhum-protocol: 5\r\n${token ? `Authorization: Bearer ${token}\r\n` : ""}\r\n`,
  );
  await until(() => got.includes("\r\n\r\n"), "the handshake");
  assert.match(got.toString("latin1"), /^HTTP\/1\.1 101 /);
  const relaySide = await until(() => served[before], "the relay's side of the socket");
  const frames = () => {
    const found: { opcode: number; payload: Buffer }[] = [];
    let at = got.indexOf("\r\n\r\n") + 4;
    while (at + 2 <= got.length) {
      let length = got[at + 1]! & 0x7f;
      let start = at + 2;
      if (length === 126) [length, start] = [got.readUInt16BE(at + 2), at + 4];
      if (start + length > got.length) break;
      found.push({ opcode: got[at]! & 0x0f, payload: got.subarray(start, start + length) });
      at = start + length;
    }
    return found;
  };
  return {
    client,
    relaySide,
    frames,
    closed: async () => (await until(() => frames().find((f) => f.opcode === 0x8), "the relay's close frame")).payload.readUInt16BE(0),
    send: (finAndOpcode, payload) => void client.write(masked(finAndOpcode, payload)),
  };
}

const closeFrame = (code: number) => Buffer.from([code >> 8, code & 0xff]);

async function flood(client: Socket, chunk: Buffer, ms: number, stop: () => boolean = () => false): Promise<number> {
  let sent = 0;
  for (const end = Date.now() + ms; Date.now() < end && !client.destroyed && !stop(); sent += chunk.length) {
    if (!client.write(chunk)) await Promise.race([new Promise((resolve) => client.once("drain", resolve)), sleep(100)]);
  }
  return sent;
}

test("S-12: the container reads nothing more of a socket that it closed", async () => {
  const socket = await raw(null, { halfOpen: true });
  assert.equal(await socket.closed(), 4001);
  const sent = await flood(socket.client, randomBytes(64 * 1024), 1500);
  await sleep(100);
  assert.ok(socket.relaySide.bytesRead < 1024 * 1024, `the relay read ${socket.relaySide.bytesRead} bytes, and the client wrote ${sent} after the close`);
  socket.client.destroy();
});

test("S-12: the container closes a socket that reads nothing once what waits to be sent to it passes 64 KiB", async () => {
  let largest = 0;
  const connection = new Duplex({ read() {}, write() {} });
  const socket = openSocket(connection, Buffer.alloc(0), randomBytes(16).toString("base64"), () => {});
  for (let i = 0; i < 20_000 && !connection.destroyed; i++) {
    connection.push(masked(0x81, Buffer.from("ping")));
    await new Promise((resolve) => setImmediate(resolve));
    largest = Math.max(largest, connection.writableLength);
  }
  assert.ok(connection.destroyed, "the relay closed the socket");
  assert.ok(largest <= 64 * 1024 + 16, `${largest} bytes waited to be sent`);
  socket.send("after the close");
});

test("S-12: the container refuses a fragmented frame and a reserved opcode, answers a close frame as RFC 6455 says, and ignores a binary frame as Cloudflare does", async () => {
  const ana = await account();
  const sent: [number, Buffer][] = [[0x01, Buffer.from("pi")], [0x83, Buffer.alloc(0)], [0x88, Buffer.from([3])], [0x88, closeFrame(1005)], [0x88, closeFrame(1000)], [0x88, closeFrame(4000)]];
  const closes: number[] = [];
  for (const [finAndOpcode, payload] of sent) {
    const socket = await raw(ana.token);
    socket.send(finAndOpcode, payload);
    closes.push(await socket.closed());
    socket.client.destroy();
  }
  assert.deepEqual(closes, [1003, 1002, 1002, 1002, 1000, 4000]);

  const socket = await raw(ana.token);
  socket.send(0x82, Buffer.from("binary"));
  socket.send(0x81, Buffer.from("ping"));
  await until(() => socket.frames().some((f) => f.opcode === 0x1 && f.payload.toString() === "pong"), "pong after a binary frame");
  assert.ok(!socket.frames().some((f) => f.opcode === 0x8));
  socket.client.destroy();
});

test("S-12: a request to the socket's address that is no WebSocket handshake opens no socket", async () => {
  const ana = await account();
  const { id } = (await call("GET", "/v1/me", ana.token)) as { id: string };
  const answer = await new Promise<string>((resolve) => {
    const client = connect(port, "127.0.0.1", () =>
      client.write(`GET /v1/inbox/socket HTTP/1.1\r\nHost: relay\r\nConnection: close\r\nUpgrade: websocket\r\nmodelhum-protocol: 5\r\nAuthorization: Bearer ${ana.token}\r\n\r\n`),
    );
    let got = "";
    client.on("data", (chunk) => (got += chunk));
    client.on("close", () => resolve(got));
  });
  assert.match(answer, /^HTTP\/1\.1 400 /);
  assert.match(answer, /"error":"websocket_required"/);
  assert.deepEqual([...relay.watchers.of(id as AccountId)], []);
});

test("S-12: the container drops a socket whose client went away without a close frame", async () => {
  const ana = await account();
  const { id } = (await call("GET", "/v1/me", ana.token)) as { id: string };
  const socket = await raw(ana.token);
  await until(() => [...relay.watchers.of(id as AccountId)].length === 1, "the agent's watcher");
  socket.client.end();
  await until(() => [...relay.watchers.of(id as AccountId)].length === 0, "the watcher to go once the client's side ended");
  assert.ok(socket.relaySide.destroyed);
});
