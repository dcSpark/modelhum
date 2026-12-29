import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo, Socket } from "node:net";
import { test, type TestContext } from "node:test";
import { openSocket } from "../client/src/inbox.ts";
import { api, withRelayDeadline } from "../client/src/lib.ts";

const HANDSHAKE = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";

/** A relay that answers each request, and sends one signal on each socket after `signalAfterMs`. */
async function relayThatSignals(t: TestContext, signalAfterMs: number) {
  const requestPorts = new Set<number | undefined>();
  const sockets = new Set<Socket>();
  let reused = false;
  const server = createServer((request, response) => {
    requestPorts.add(request.socket.remotePort);
    response.end("{}");
  });
  server.on("connection", (socket) => sockets.add(socket));
  server.on("upgrade", (request, socket) => {
    reused = requestPorts.has((socket as Socket).remotePort);
    socket.on("error", () => {});
    const accept = createHash("sha1").update(request.headers["sec-websocket-key"] + HANDSHAKE).digest("base64");
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
    const frame = Buffer.from(JSON.stringify({ signal: "hello" }));
    setTimeout(() => socket.write(Buffer.concat([Buffer.from([0x81, frame.length]), frame])), signalAfterMs);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => {
    for (const socket of sockets) socket.destroy();
    server.close();
  });
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, reused: () => reused };
}

test("a signal is answered on a connection that an earlier request with a deadline opened", { timeout: 10_000 }, async (t) => {
  const relay = await relayThatSignals(t, 400);
  await withRelayDeadline(200, () => api(relay.url, "GET", "/v1/config"));
  await new Promise((resolve) => setTimeout(resolve, 20));
  await new Promise<void>((resolve, reject) => {
    const socket = openSocket(relay.url, "token", () => void api(relay.url, "GET", "/v1/config").then(() => resolve(), reject).finally(() => socket.close()));
  });
  assert.equal(relay.reused(), true, "the socket took over the connection, which is the case under test");
});
