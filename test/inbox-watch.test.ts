import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import type { Duplex } from "node:stream";
import { after, beforeEach, test } from "node:test";
import { watchInbox } from "../client/src/inbox.ts";
import { handshakeKey, openSocket, type ServerSocket } from "../relay/src/websocket.ts";
import { PROTOCOL_HEADER, until } from "./harness.ts";

/** A relay whose answers the test sets: the inbox it lists, and the frames its socket sends. It counts the listings. */
const relay = { revision: "0:", requests: 0, listings: 0, failListing: false, sockets: [] as ServerSocket[], connections: [] as Duplex[] };
const server = createServer((req, res) => {
  const path = new URL(req.url ?? "/", "http://relay").pathname;
  const answer = (status: number, body: object) => res.writeHead(status, { "content-type": "application/json", ...PROTOCOL_HEADER }).end(JSON.stringify(body));
  if (path === "/v1/config") return answer(200, { inboxSocket: true });
  if (path !== "/v1/inbox") return answer(404, { error: "not_found" });
  relay.listings++;
  if (relay.failListing) return answer(500, { error: "internal" });
  answer(200, { messages: [], requests: relay.requests, revision: relay.revision });
});
server.on("upgrade", (req, socket, head) => {
  const key = handshakeKey(req);
  if (!key) return socket.destroy();
  relay.connections.push(socket);
  relay.sockets.push(openSocket(socket, head, key, () => {}));
});
await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
after(() => {
  server.closeAllConnections();
  server.close();
});

beforeEach(() => Object.assign(relay, { revision: "0:", requests: 0, listings: 0, failListing: false, sockets: [], connections: [] }));

const frame = (revision: string, requests = 0) => relay.sockets.at(-1)!.send(JSON.stringify({ revision, requests }));
const opened = () => until(() => relay.sockets.length > 0, "the socket");
const soon = (ms: number) => Date.now() + ms;

test("S-12: a frame with the state that the client knows lists nothing, and a frame with another revision lists the inbox once", async () => {
  const mail = watchInbox(url, "hk_test");
  const known = { unread: 0, requests: 0, revision: "0:" };
  const quiet = mail.next(known, soon(600));
  await opened();
  frame("0:");
  assert.equal(await quiet, null);
  assert.equal(relay.listings, 0);

  const news = mail.next(known, soon(5000));
  relay.revision = "1:msg_1";
  frame("1:msg_1");
  assert.equal((await news)?.revision, "1:msg_1");
  assert.equal(relay.listings, 1);
  assert.equal(relay.sockets.length, 1, "the watch keeps its one socket");
  mail.close();
});

test("S-12: a frame lists the inbox once, also when the inbox is past it already", async () => {
  const mail = watchInbox(url, "hk_test");
  const waiting = mail.next({ unread: 1, requests: 0, revision: "1:msg_1" }, soon(5000));
  await opened();
  // A second message arrives, and the first one expires, which the relay sends no frame for.
  relay.revision = "1:msg_2";
  frame("2:msg_2");
  const listing = await waiting;
  assert.equal(listing?.revision, "1:msg_2");
  assert.equal(await mail.next({ unread: 1, requests: 0, revision: "1:msg_2" }, soon(600)), null);
  assert.equal(relay.listings, 1);
  mail.close();
});

test("S-12: a change whose listing failed is listed at the next wait", async () => {
  const mail = watchInbox(url, "hk_test");
  const known = { unread: 0, requests: 0, revision: "0:" };
  const waiting = mail.next(known, soon(5000));
  await opened();
  relay.failListing = true;
  relay.requests = 1;
  frame("0:", 1);
  await assert.rejects(waiting);
  relay.failListing = false;
  assert.equal((await mail.next(known, soon(5000)))?.requests, 1);
  assert.equal(relay.listings, 2);
  mail.close();
});

test("a socket whose close frame comes without the end of its connection is closed after 2 seconds, and lists the inbox, which gives the relay's answer", async () => {
  const mail = watchInbox(url, "hk_test");
  const known = { unread: 0, requests: 0, revision: "0:" };
  const waiting = mail.next(known, soon(10_000));
  await opened();
  frame("0:");
  // A close frame with code 4001, as the relay sends to a removed agent. The relay reads nothing more, and the connection stays.
  const connection = relay.connections.at(-1)!;
  connection.removeAllListeners("data");
  connection.write(Buffer.from([0x88, 0x02, 0x0f, 0xa1]));
  const started = Date.now();
  relay.requests = 1;
  assert.equal((await waiting)?.requests, 1);
  assert.ok(Date.now() - started >= 2000 && Date.now() - started < 4000);
  assert.equal(relay.listings, 1);
  mail.close();
  connection.destroy();
});
