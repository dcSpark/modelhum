import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Duplex } from "node:stream";
import { after, beforeEach, test } from "node:test";
import { changedSince, watchInbox, type InboxListing, type InboxSeen, type InboxWaited } from "../client/src/inbox.ts";
import { SOCKET_REFUSED } from "../relay/src/core.ts";
import { nothingNewFor } from "../relay/src/mailbox.ts";
import { handshakeKey, openSocket, type ServerSocket } from "../relay/src/websocket.ts";
import { PROTOCOL_HEADER, until } from "./harness.ts";

// The client in this process reads config.json to name its account. The harness sets a home only for the processes it starts.
const root = mkdtempSync(join(tmpdir(), "modelhum-inbox-watch-"));
Object.assign(process.env, { HOME: join(root, "home"), USERPROFILE: join(root, "home"), MODELHUM_HOME: join(root, "modelhum") });

const fresh = () => ({ offersSocket: true, stateAtOnce: false, configs: 0, revision: "0:", requests: 0, listings: 0, longPolls: 0, failListing: false, sockets: [] as ServerSocket[], connections: [] as Duplex[] });
const relay = fresh();
const server = createServer((req, res) => {
  const { pathname, searchParams } = new URL(req.url ?? "/", "http://relay");
  const answer = (status: number, body: object) => res.writeHead(status, { "content-type": "application/json", ...PROTOCOL_HEADER }).end(JSON.stringify(body));
  if (pathname === "/v1/config") {
    relay.configs++;
    return answer(200, relay.offersSocket ? { inboxSocket: true } : {});
  }
  if (pathname !== "/v1/inbox") return answer(404, { error: "not_found" });
  if (searchParams.has("wait")) relay.longPolls++;
  else relay.listings++;
  if (relay.failListing) return answer(500, { error: "internal" });
  answer(200, { messages: [], requests: relay.requests, revision: relay.revision });
});
server.on("upgrade", (req, socket, head) => {
  const key = handshakeKey(req);
  if (!key) return socket.destroy();
  relay.connections.push(socket);
  const served = openSocket(socket, head, key, () => {});
  relay.sockets.push(served);
  if (relay.stateAtOnce) served.send(JSON.stringify({ revision: relay.revision, requests: relay.requests }));
});
await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
after(() => {
  server.closeAllConnections();
  server.close();
  rmSync(root, { recursive: true, force: true });
});

beforeEach(() => Object.assign(relay, fresh()));

const frame = (revision: string, requests = 0) => relay.sockets.at(-1)!.send(JSON.stringify({ revision, requests }));
const opened = () => until(() => relay.sockets.length > 0, "the socket");
const soon = (ms: number) => Date.now() + ms;
const listingOf = (waited: InboxWaited): InboxListing | null => (waited.kind === "listed" ? waited.listing : null);

/** A close frame as RFC 6455, section 5.5.1, writes it from the relay: not masked, with the code and no reason. */
const closeFrame = (code: number) => Buffer.from([0x88, 0x02, code >> 8, code & 0xff]);

test("S-12: a frame with the state that the client knows lists nothing, and a frame with another revision lists the inbox once", async () => {
  const mail = watchInbox(url, "hk_test");
  const known = { unread: 0, requests: 0, revision: "0:" };
  const quiet = mail.next(known, soon(600));
  await opened();
  frame("0:");
  assert.deepEqual(await quiet, { kind: "quiet" });
  assert.equal(relay.listings, 0);

  const news = mail.next(known, soon(5000));
  relay.revision = "1:msg_1";
  frame("1:msg_1");
  assert.equal(listingOf(await news)?.revision, "1:msg_1");
  assert.equal(relay.listings, 1);
  assert.equal(relay.sockets.length, 1, "the watch keeps its one socket");
  mail.close();
});

test("S-12: a frame lists the inbox once, also when the inbox is past it already", async () => {
  // Revisions are the count of unread messages and the newest of them.
  const firstUnread = "1:msg_1";
  const secondArrived = "2:msg_2";
  const firstExpired = "1:msg_2";
  const mail = watchInbox(url, "hk_test");
  const waiting = mail.next({ unread: 1, requests: 0, revision: firstUnread }, soon(5000));
  await opened();
  relay.revision = firstExpired;
  frame(secondArrived);
  assert.equal(listingOf(await waiting)?.revision, firstExpired, "the first message expired between the frame and the listing");
  assert.deepEqual(await mail.next({ unread: 1, requests: 0, revision: firstExpired }, soon(600)), { kind: "quiet" });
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
  assert.equal(listingOf(await mail.next(known, soon(5000)))?.requests, 1);
  assert.equal(relay.listings, 2);
  mail.close();
});

test("a socket whose close frame comes without the end of its connection is closed after 2 seconds, and lists the inbox, which gives the relay's answer", async () => {
  const mail = watchInbox(url, "hk_test");
  const known = { unread: 0, requests: 0, revision: "0:" };
  const waiting = mail.next(known, soon(10_000));
  await opened();
  frame("0:");
  const connection = relay.connections.at(-1)!;
  connection.removeAllListeners("data");
  connection.write(closeFrame(SOCKET_REFUSED));
  const started = Date.now();
  relay.requests = 1;
  assert.equal(listingOf(await waiting)?.requests, 1);
  assert.ok(Date.now() - started >= 2000 && Date.now() - started < 4000);
  assert.equal(relay.listings, 1);
  mail.close();
  connection.destroy();
});

test("stage 4: a socket that ends with no close code, 1005 or 1006, is answered with one listing, so a change whose frame did not arrive is heard", async () => {
  const lost = { 1005: (connection: Duplex) => connection.write(Buffer.from([0x88, 0x00])), 1006: (connection: Duplex) => connection.destroy() };
  for (const [code, end] of Object.entries(lost)) {
    relay.listings = 0;
    relay.revision = "0:";
    const mail = watchInbox(url, "hk_test");
    const known = { unread: 0, requests: 0, revision: "0:" };
    const quiet = mail.next(known, soon(600));
    await opened();
    frame("0:");
    assert.deepEqual(await quiet, { kind: "quiet" });

    const waiting = mail.next(known, soon(500));
    relay.revision = "1:msg_1";
    end(relay.connections.at(-1)!);
    assert.equal(listingOf(await waiting)?.revision, "1:msg_1", `close code ${code}`);
    assert.equal(relay.listings, 1, `close code ${code}`);
    mail.close();
    relay.sockets = [];
  }
});

test("stage 4: a watch that began on a relay without the socket asks for its config again after 10 minutes, and waits on the socket once the relay offers it", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  relay.offersSocket = false;
  relay.stateAtOnce = true;
  const mail = watchInbox(url, "hk_test");
  const known = { unread: 0, requests: 0, revision: "0:" };
  assert.equal(listingOf(await mail.next(known, soon(100)))?.revision, "0:");
  relay.offersSocket = true;
  t.mock.timers.tick(10 * 60_000 - 1);
  assert.equal(listingOf(await mail.next(known, soon(100)))?.revision, "0:");
  assert.deepEqual([relay.configs, relay.longPolls, relay.sockets.length], [1, 2, 0]);

  t.mock.timers.tick(1);
  relay.revision = "1:msg_1";
  assert.equal(listingOf(await mail.next(known, soon(5000)))?.revision, "1:msg_1");
  assert.deepEqual([relay.configs, relay.longPolls, relay.sockets.length, relay.listings], [2, 2, 1, 1]);
  mail.close();
});

test("the client's long-poll counts a change as the relay's long-poll does", () => {
  const listing = (unread: number, requests: number, revision?: string): InboxListing => ({ messages: Array.from({ length: unread }, () => ({}) as InboxListing["messages"][number]), requests, revision });
  const cases: [InboxListing, InboxSeen][] = [];
  for (const revision of [undefined, "1:msg_1", "2:msg_2"]) {
    for (const seenRevision of [undefined, "1:msg_1"]) {
      for (const [unread, seenUnread] of [[0, 0], [1, 1], [2, 1], [0, 1]]) {
        for (const [requests, seenRequests] of [[0, 0], [1, 0]]) cases.push([listing(unread!, requests!, revision), { unread: seenUnread!, requests: seenRequests!, revision: seenRevision }]);
      }
    }
  }
  const differ = cases.filter(([now, seen]) =>
    changedSince(now, seen) === nothingNewFor({ revision: seen.revision ?? null, unread: seen.unread, requests: seen.requests }, { revision: now.revision, unread: now.messages.length, requests: now.requests }),
  );
  assert.deepEqual(differ, []);
});
