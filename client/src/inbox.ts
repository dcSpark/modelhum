import { AsyncLocalStorage } from "node:async_hooks";
import type { WebSocket as UndiciWebSocket } from "undici-types";
import { accountIdFor, api, Exit, EXIT, relayHeaders, RelayError, type MessageInfo } from "./lib.ts";

export interface InboxListing {
  messages: MessageInfo[];
  requests: number;
  revision?: string;
}

interface InboxPage extends InboxListing {
  next?: string;
}

export interface InboxSeen {
  unread: number;
  requests: number;
  revision?: string;
}

const firstPageQuery = (all = false) => new URLSearchParams({ pages: "1", ...(all ? { all: "1" } : {}) });

/** Fetches every page before session visibility and notification rules count the messages. */
export function listInbox(relay: string, token: string, options: { all?: boolean; timeoutMs?: number } = {}): Promise<InboxListing> {
  const query = firstPageQuery(options.all);
  return allPages(relay, token, query, query, Date.now() + (options.timeoutMs ?? 20_000));
}

async function allPages(relay: string, token: string, first: URLSearchParams, older: URLSearchParams, deadline: number): Promise<InboxListing> {
  const page = (query: URLSearchParams) => api<InboxPage>(relay, "GET", `/v1/inbox?${query}`, { token, timeoutMs: Math.max(1, deadline - Date.now()) });
  const head = await page(first);
  const pages = [head.messages];
  const visited = new Set<string>();
  let next = head.next;
  while (next) {
    if (visited.has(next) || Date.now() >= deadline) throw new Exit(EXIT.network, "the relay did not finish listing this inbox");
    visited.add(next);
    const before = new URLSearchParams(older);
    before.set("before", next);
    const more = await page(before);
    pages.push(more.messages);
    next = more.next;
  }
  return { messages: pages.reverse().flat(), requests: head.requests, revision: head.revision };
}

/** The relay waits 30 seconds at most, so one long-poll asks for less. */
const LONG_POLL_SECONDS = 25;
const PING_EVERY_MS = 30_000;
const SILENT_MS = 75_000;
/**
 * How long the relay has to end the connection after it sent its close frame. RFC 6455, section
 * 7.1.1, lets a client drop it after that: https://www.rfc-editor.org/rfc/rfc6455#section-7.1.1
 * On the local Workers runtime the relay's close of a hibernated socket is slow to end the
 * connection, and the socket stays closing with no close event until then.
 */
const CLOSING_MS = 2000;
const TICK_MS = 1000;
const FIRST_BACKOFF_MS = 1000;
const LAST_BACKOFF_MS = 60_000;
const ASK_CONFIG_AGAIN_MS = 10 * 60_000;

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, Math.max(0, ms)));

/** Whether a listing differs from `seen` as the relay's long-poll counts a change: `nothingNewFor` in relay/src/mailbox.ts. */
export const changedSince = (listing: InboxListing, seen: InboxSeen): boolean =>
  listing.requests !== seen.requests || (listing.revision !== undefined && seen.revision !== undefined ? listing.revision !== seen.revision : listing.messages.length !== seen.unread);

async function longPoll(relay: string, token: string, seen: InboxSeen, until: number): Promise<InboxListing> {
  const started = Date.now();
  const seconds = Math.min(LONG_POLL_SECONDS, Math.max(1, Math.ceil((until - started) / 1000)));
  const query = firstPageQuery();
  const waiting = new URLSearchParams(query);
  waiting.set("wait", String(seconds));
  waiting.set("unread", String(seen.unread));
  waiting.set("requests", String(seen.requests));
  if (seen.revision) waiting.set("revision", seen.revision);
  const listing = await allPages(relay, token, waiting, query, started + (seconds + 15) * 1000);
  if (!changedSince(listing, seen)) await pauseIfTheRelayDidNotWait(started, until);
  return listing;
}

async function pauseIfTheRelayDidNotWait(started: number, until: number): Promise<void> {
  if (Date.now() - started < 1000) await sleep(Math.min(5000, until - Date.now()));
}

interface InboxState {
  revision: string;
  requests: number;
}

function stateOf(frame: unknown, onSignal?: (signal: unknown) => void): InboxState | null {
  try {
    const parsed = JSON.parse(String(frame)) as { revision?: unknown; requests?: unknown; signal?: unknown };
    if (parsed.signal !== undefined) {
      onSignal?.(parsed.signal);
      return null;
    }
    return typeof parsed.revision === "string" && Number.isInteger(parsed.requests) ? { revision: parsed.revision, requests: parsed.requests as number } : null;
  } catch {
    return null;
  }
}

const SOCKET_REFUSED = 4001;

/** RFC 6455, section 7.1.5: 1005 is a close frame with no code, and 1006 is a connection that ended with no close frame. */
const NO_CLOSE_CODE = [1005, 1006];

/**
 * How a socket ended. `dropped`: the watch closed it. `silent`: no frame came for SILENT_MS.
 * `unfinished`: the relay's close frame came, and its connection did not end.
 */
type SocketEnd = { kind: "dropped" } | { kind: "silent" } | { kind: "closed"; code: number } | { kind: "unfinished" };

/**
 * A close with 4001, or a close whose connection did not end, may carry the relay's refusal, such as a 401 for a
 * removed agent. A socket that had a state and ended with no close code may have missed a change whose frame did
 * not arrive (rule S-12). Each gets one listing. A socket that ended before its first frame is followed by a long-poll.
 */
const listsOnce = (end: SocketEnd, gotState: boolean) =>
  end.kind === "unfinished" ||
  (end.kind === "closed" && end.code === SOCKET_REFUSED) ||
  (gotState && (end.kind === "silent" || (end.kind === "closed" && NO_CLOSE_CODE.includes(end.code))));

interface InboxSocket {
  readonly latest: InboxState | null;
  latestUnlisted: boolean;
  readonly ended: SocketEnd | null;
  waitFor(ready: () => boolean, deadline: number): Promise<void>;
  close(): void;
}

export function openSocket(relay: string, token: string, onSignal?: (signal: unknown) => void, onOpen?: () => void): InboxSocket {
  // TypeScript's DOM library types the browser's WebSocket, whose constructor takes no headers. Node's is undici's, and Bun's takes them too.
  const ws = new (WebSocket as unknown as typeof UndiciWebSocket)(`${relay.replace(/^http/, "ws")}/v1/inbox/socket`, { headers: relayHeaders(token, accountIdFor(relay, token)) });
  let wake = () => {};
  let heardAt = Date.now();
  let pingedAt = Date.now();
  let closingSince: number | null = null;
  const socket = {
    latest: null as InboxState | null,
    latestUnlisted: false,
    ended: null as SocketEnd | null,
    waitFor(ready: () => boolean, deadline: number) {
      return new Promise<void>((resolve) => {
        const done = () => {
          clearTimeout(timer);
          wake = () => {};
          resolve();
        };
        const timer = setTimeout(done, Math.max(0, deadline - Date.now()));
        wake = () => void (ready() && done());
        wake();
      });
    },
    close: () => end({ kind: "dropped" }),
  };
  const end = (how: SocketEnd) => {
    if (socket.ended) return;
    socket.ended = how;
    clearInterval(tick);
    ws.close();
    wake();
  };
  const tick = setInterval(() => {
    const now = Date.now();
    if (ws.readyState === ws.CLOSING) closingSince ??= now;
    if (closingSince !== null && now - closingSince >= CLOSING_MS) return end({ kind: "unfinished" });
    if (now - heardAt >= SILENT_MS) return end({ kind: "silent" });
    if (ws.readyState === ws.OPEN && now - pingedAt >= PING_EVERY_MS) {
      pingedAt = now;
      ws.send("ping");
    }
  }, TICK_MS).unref();
  // A socket can take over the connection of an earlier request, and its events then come with that request's context, such as a relay deadline that is over.
  ws.onmessage = AsyncLocalStorage.bind((event: { data: unknown }) => {
    heardAt = Date.now();
    const state = stateOf(event.data, onSignal);
    if (state) {
      const opened = socket.latest === null;
      socket.latest = state;
      socket.latestUnlisted = true;
      if (opened) onOpen?.();
    }
    wake();
  });
  ws.onclose = AsyncLocalStorage.bind((event: { code: number }) => end({ kind: "closed", code: event.code }));
  return socket;
}

function reopenSchedule() {
  let at = 0;
  let delay = FIRST_BACKOFF_MS;
  return {
    get at() {
      return at;
    },
    ended(gotState: boolean) {
      if (gotState) delay = FIRST_BACKOFF_MS;
      at = Date.now() + delay;
      delay = Math.min(delay * 2, LAST_BACKOFF_MS);
    },
  };
}

/** A long-poll gives the inbox also when nothing changed. `quiet`: the time came, and nothing changed. */
export type InboxWaited = { kind: "listed"; listing: InboxListing } | { kind: "quiet" };

const listed = (listing: InboxListing): InboxWaited => ({ kind: "listed", listing });
const QUIET: InboxWaited = { kind: "quiet" };

export interface InboxWatch {
  next(seen: InboxSeen, until: number): Promise<InboxWaited>;
  close(): void;
}

/**
 * Whether the relay's config offers the socket. A relay gets the socket at a deploy, so an answer of
 * no is asked again after ASK_CONFIG_AGAIN_MS. null: the relay did not answer, and the next wait asks again.
 */
function socketOffer(relay: string): () => Promise<boolean | null> {
  let offered: boolean | null = null;
  let askedAt = 0;
  return async () => {
    if (offered === true || (offered === false && Date.now() - askedAt < ASK_CONFIG_AGAIN_MS)) return offered;
    askedAt = Date.now();
    offered = await api<{ inboxSocket?: unknown }>(relay, "GET", "/v1/config").then(
      (config) => config.inboxSocket === true,
      (e: unknown) => (e instanceof RelayError && e.status < 500 ? false : null),
    );
    return offered;
  };
}

/** `onOpen` runs each time a socket is ready: signals sent before that are lost. */
export function watchInbox(relay: string, token: string, onSignal?: (signal: unknown) => void, onOpen?: () => void): InboxWatch {
  const offersSocket = socketOffer(relay);
  let socket: InboxSocket | null = null;
  let endedWithoutState = false;
  const reopen = reopenSchedule();

  async function listTheLatest(open: InboxSocket): Promise<InboxListing> {
    const frame = open.latest;
    open.latestUnlisted = false;
    try {
      return await listInbox(relay, token);
    } catch (e) {
      if (open.latest === frame) open.latestUnlisted = true;
      throw e;
    }
  }

  return {
    async next(seen, until) {
      if (!(await offersSocket())) return listed(await longPoll(relay, token, seen, until));
      for (;;) {
        if (Date.now() < reopen.at) {
          if (endedWithoutState) return listed(await longPoll(relay, token, seen, Math.min(until, reopen.at)));
          await sleep(Math.min(until, reopen.at) - Date.now());
          if (Date.now() < reopen.at) return QUIET;
        }
        const open = (socket ??= openSocket(relay, token, onSignal, onOpen));
        const unlistedChange = () => open.latestUnlisted && open.latest !== null && (open.latest.revision !== seen.revision || open.latest.requests !== seen.requests);
        await open.waitFor(() => open.ended !== null || unlistedChange(), until);
        if (unlistedChange()) return listed(await listTheLatest(open));
        const end = open.ended;
        if (!end) return QUIET;
        socket = null;
        endedWithoutState = open.latest === null;
        reopen.ended(!endedWithoutState);
        if (listsOnce(end, !endedWithoutState)) return listed(await listInbox(relay, token));
      }
    },
    close: () => socket?.close(),
  };
}
