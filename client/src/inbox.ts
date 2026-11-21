import type { WebSocket as UndiciWebSocket } from "undici-types";
import { accountOf, api, Exit, EXIT, relayHeaders, RelayError, type MessageInfo } from "./lib.ts";

export interface InboxListing {
  messages: MessageInfo[];
  requests: number;
  revision?: string;
}

interface InboxPage extends InboxListing {
  next?: string;
}

/** What a caller knows of an agent's inbox from its last listing. */
export interface InboxSeen {
  unread: number;
  requests: number;
  revision?: string;
}

/** Fetches every page before session visibility and notification rules count the messages. */
export function listInbox(relay: string, token: string, options: { all?: boolean; timeoutMs?: number } = {}): Promise<InboxListing> {
  return fetchInbox(relay, token, options);
}

/** listInbox, or with `wait` the long-poll, whose first page the relay holds until the inbox differs from what the caller saw. */
async function fetchInbox(relay: string, token: string, options: { all?: boolean; wait?: InboxSeen & { seconds: number }; timeoutMs?: number }): Promise<InboxListing> {
  const query = new URLSearchParams({ pages: "1" });
  if (options.all) query.set("all", "1");
  const params = new URLSearchParams(query);
  const wait = options.wait;
  if (wait) {
    params.set("wait", String(wait.seconds));
    params.set("unread", String(wait.unread));
    params.set("requests", String(wait.requests));
    if (wait.revision) params.set("revision", wait.revision);
  }
  const deadline = Date.now() + (options.timeoutMs ?? ((wait?.seconds ?? 5) + 15) * 1000);
  const page = (q: URLSearchParams) => api<InboxPage>(relay, "GET", `/v1/inbox?${q}`, { token, timeoutMs: Math.max(1, deadline - Date.now()) });
  const first = await page(params);
  const pages = [first.messages];
  const visited = new Set<string>();
  let next = first.next;
  while (next) {
    if (visited.has(next) || Date.now() >= deadline) throw new Exit(EXIT.network, "the relay did not finish listing this inbox");
    visited.add(next);
    query.set("before", next);
    const older = await page(query);
    pages.push(older.messages);
    next = older.next;
  }
  return { messages: pages.reverse().flat(), requests: first.requests, revision: first.revision };
}

/** The relay waits 30 seconds at most, so one long-poll asks for less. */
const LONG_POLL_SECONDS = 25;
const PING_EVERY_MS = 30_000;
const SILENT_MS = 75_000;
/**
 * How long the relay has to end the connection after it sent its close frame. RFC 6455, section
 * 7.1.1, lets a client drop it after that. On the local Workers runtime the relay's close of a
 * hibernated socket does not end the connection, and the socket stays closing with no close event.
 */
const CLOSING_MS = 2000;
const TICK_MS = 1000;
const FIRST_BACKOFF_MS = 1000;
const LAST_BACKOFF_MS = 60_000;

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, Math.max(0, ms)));

/** Whether a listing differs from what the caller saw, as the relay's long-poll compares them. */
const differs = (listing: InboxListing, seen: InboxSeen) =>
  listing.requests !== seen.requests || (listing.revision !== undefined && seen.revision !== undefined ? listing.revision !== seen.revision : listing.messages.length !== seen.unread);

async function longPoll(relay: string, token: string, seen: InboxSeen, until: number): Promise<InboxListing> {
  const started = Date.now();
  const seconds = Math.min(LONG_POLL_SECONDS, Math.max(1, Math.ceil((until - started) / 1000)));
  const listing = await fetchInbox(relay, token, { wait: { ...seen, seconds } });
  // An old relay answers at once with nothing new, and would be asked again at once.
  if (!differs(listing, seen) && Date.now() - started < 1000) await sleep(Math.min(5000, until - Date.now()));
  return listing;
}

/** What the relay's socket sends: the revision of the agent's unread mail and how many contact requests wait (rule S-12). */
interface InboxState {
  revision: string;
  requests: number;
}

function stateOf(frame: unknown): InboxState | null {
  try {
    const parsed = JSON.parse(String(frame)) as { revision?: unknown; requests?: unknown };
    return typeof parsed.revision === "string" && Number.isInteger(parsed.requests) ? { revision: parsed.revision, requests: parsed.requests as number } : null;
  } catch {
    return null;
  }
}

/** The close code of a socket whose token the relay does not know, of a removed agent, or without the protocol header. */
const SOCKET_REFUSED = 4001;

/** An agent's socket to its mailbox. `fresh` says that no listing has answered `latest` yet. */
interface InboxSocket {
  readonly latest: InboxState | null;
  fresh: boolean;
  readonly ended: boolean;
  /** Whether the relay closed the socket. */
  readonly byRelay: boolean;
  /** The code that the relay closed the socket with, null when it is not known. */
  readonly code: number | null;
  /** Resolves once `ready` holds, which is checked at each frame and at the end, or at the time `until`. */
  until(ready: () => boolean, until: number): Promise<void>;
  close(): void;
}

function openSocket(relay: string, token: string): InboxSocket {
  // TypeScript's DOM library types the browser's WebSocket, whose constructor takes no headers. Node's is undici's, and Bun's takes them too.
  const ws = new (WebSocket as unknown as typeof UndiciWebSocket)(`${relay.replace(/^http/, "ws")}/v1/inbox/socket`, { headers: relayHeaders(token, accountOf(relay, token)) });
  let wake = () => {};
  let heardAt = Date.now();
  let pingedAt = Date.now();
  let closingSince: number | null = null;
  const socket = {
    latest: null as InboxState | null,
    fresh: false,
    ended: false,
    byRelay: false,
    code: null as number | null,
    until(ready: () => boolean, until: number) {
      return new Promise<void>((resolve) => {
        const done = () => {
          clearTimeout(timer);
          wake = () => {};
          resolve();
        };
        const timer = setTimeout(done, Math.max(0, until - Date.now()));
        wake = () => void (ready() && done());
        wake();
      });
    },
    close: () => end(),
  };
  const end = () => {
    if (socket.ended) return;
    socket.ended = true;
    clearInterval(tick);
    ws.close();
    wake();
  };
  const tick = setInterval(() => {
    const now = Date.now();
    if (ws.readyState === ws.CLOSING) closingSince ??= now;
    if (closingSince !== null && now - closingSince >= CLOSING_MS) {
      socket.byRelay = true;
      return end();
    }
    if (now - heardAt >= SILENT_MS) return end();
    if (ws.readyState === ws.OPEN && now - pingedAt >= PING_EVERY_MS) {
      pingedAt = now;
      ws.send("ping");
    }
  }, TICK_MS).unref();
  ws.onmessage = (event) => {
    heardAt = Date.now();
    const state = stateOf(event.data);
    if (!state) return;
    socket.latest = state;
    socket.fresh = true;
    wake();
  };
  ws.onclose = (event) => {
    if (socket.ended) return;
    socket.byRelay = true;
    socket.code = event.code;
    end();
  };
  return socket;
}

export interface InboxWatch {
  /**
   * Waits until the relay says that the inbox differs from `seen`, or until the time `until`, and
   * gives the inbox then. Gives null when the time came and the relay said nothing changed. A
   * long-poll can give the inbox sooner, also when nothing changed.
   */
  next(seen: InboxSeen, until: number): Promise<InboxListing | null>;
  close(): void;
}

/**
 * How a caller waits for an agent's mail. On a relay whose config offers it, the watch keeps one
 * socket open and lists the inbox when a frame shows a change. A socket that closes is opened
 * again after 1 second, and after each further close twice as long, up to a minute, until one
 * gets a state from the relay. Its first frame shows what arrived in between. A relay without the
 * socket, or one that refuses the upgrade, gets the long-poll.
 */
export function watchInbox(relay: string, token: string): InboxWatch {
  let offered: boolean | null = null;
  let socket: InboxSocket | null = null;
  /** Whether the last socket ended before the relay sent it a state: the relay refused the upgrade, or was not reached. */
  let refused = false;
  let reopenAt = 0;
  let backoff = FIRST_BACKOFF_MS;
  return {
    async next(seen, until) {
      offered ??= await api<{ inboxSocket?: unknown }>(relay, "GET", "/v1/config").then(
        (config) => config.inboxSocket === true,
        (e: unknown) => (e instanceof RelayError && e.status < 500 ? false : null),
      );
      for (;;) {
        if (!offered) return longPoll(relay, token, seen, until);
        if (Date.now() < reopenAt) {
          if (refused) return longPoll(relay, token, seen, Math.min(until, reopenAt));
          await sleep(Math.min(until, reopenAt) - Date.now());
          if (Date.now() < reopenAt) return null;
        }
        const open = (socket ??= openSocket(relay, token));
        const news = () => open.fresh && open.latest !== null && (open.latest.revision !== seen.revision || open.latest.requests !== seen.requests);
        await open.until(() => open.ended || news(), until);
        if (news()) {
          const frame = open.latest;
          open.fresh = false;
          try {
            return await listInbox(relay, token);
          } catch (e) {
            if (open.latest === frame) open.fresh = true;
            throw e;
          }
        }
        if (!open.ended) return null;
        socket = null;
        refused = open.latest === null;
        if (!refused) backoff = FIRST_BACKOFF_MS;
        reopenAt = Date.now() + backoff;
        backoff = Math.min(backoff * 2, LAST_BACKOFF_MS);
        // A listing gets the relay's whole answer, which for a token that it does not know is a 401.
        if (open.byRelay && (open.code === SOCKET_REFUSED || open.code === null)) return listInbox(relay, token);
      }
    },
    close: () => socket?.close(),
  };
}
