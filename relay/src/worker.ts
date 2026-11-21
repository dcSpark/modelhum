import { DurableObject, type DurableObjectNamespace, type DurableObjectState, type HibernatableWebSocket, type R2Bucket } from "cloudflare:workers";
import installScript from "../../install.sh";
import windowsInstallScript from "../../install.ps1";
import { clerkFromPublishableKey } from "./clerk.ts";
import {
  CLEANUP_INTERVAL_MS, LIMITS, pathOf, SOCKET_PATH, socketRefusal, type AccountId, type ChannelChange, type Delivery, type Directory, type Identity, type Mailbox,
  type Mailboxes, type Outgoing, type Receipt, type Sql, type SqlValue, type Watcher, type Watchers,
} from "./core.ts";
import { createDirectory, prepareDirectory } from "./directory.ts";
import { serveDownload, type FileStore } from "./downloads.ts";
import { createEdge, type Edge } from "./edge.ts";
import { createMailboxes, type MailboxStore } from "./mailbox.ts";
import { moveMailbox, movedFirst, moveSome, storedMailboxes, type MoveCursor, type StoredMailboxes, type StoredRows } from "./move.ts";

/** What the Worker and the mailboxes call in the directory's object. */
interface DirectoryCalls extends StoredMailboxes {
  fetch(request: Request): Promise<Response>;
  whose(tokenHash: string): Promise<AccountId | null>;
  cleanup(): Promise<void>;
}

/** What the Worker, the directory and the other mailboxes call in an account's object: its mailbox, and a watcher's socket by fetch. */
interface MailboxCalls extends Mailbox {
  fetch(request: Request): Promise<Response>;
}

interface Env {
  RELAY: DurableObjectNamespace<DirectoryCalls>;
  MAILBOX: DurableObjectNamespace<MailboxCalls>;
  DOWNLOADS?: R2Bucket;
  HANDOFF_JOIN_CODE?: string;
  HANDOFF_PUBLIC_URL?: string;
  HANDOFF_INSTALL_COMMAND?: string;
  HANDOFF_RELAY_VERSION?: string;
  HANDOFF_CLERK_PUBLISHABLE_KEY?: string;
  HANDOFF_CLERK_AUDIENCE?: string;
}

/** The header in which the Worker gives a mailbox object the hash of a socket's token. The Worker sets it over any that the caller sent. */
const TOKEN_HASH_HEADER = "handoff-token-hash";

const set = (value: string | undefined) => (value === undefined || value === "" ? undefined : value);

function sqlOf({ storage }: DurableObjectState): Sql {
  return {
    all: <T>(sql: string, ...params: SqlValue[]) => storage.sql.exec(sql, ...params).toArray() as T[],
    run: (sql: string, ...params: SqlValue[]) => {
      // Reading the cursor to its end makes sure the statement has run.
      storage.sql.exec(sql, ...params).toArray();
    },
    tx: <T>(fn: () => T) => storage.transactionSync(fn),
  };
}

const directoryOf = (env: Env) => env.RELAY.get(env.RELAY.idFromName("relay"));

/** Each account's mailbox, in its own object (stage 3). A watcher's socket reaches it by fetch, as Cloudflare passes a WebSocket only so. */
function mailboxObjects(env: Env): Mailboxes {
  return {
    of(account) {
      const stub = env.MAILBOX.get(env.MAILBOX.idFromName(account));
      return {
        identity: (copy: Identity) => stub.identity(copy),
        deliver: (delivery: Delivery) => stub.deliver(delivery),
        wouldRefuse: (delivery: Delivery) => stub.wouldRefuse(delivery),
        receipts: (batch: Receipt[]) => stub.receipts(batch),
        channel: (change: ChannelChange) => stub.channel(change),
        handle(request: Request, tokenHash: string) {
          if (pathOf(new URL(request.url)) !== SOCKET_PATH) return stub.handle(request, tokenHash);
          const headers = new Headers(request.headers);
          headers.set(TOKEN_HASH_HEADER, tokenHash);
          return stub.fetch(new Request(request, { headers }));
        },
        send: (tokenHash: string, outgoing: Outgoing) => stub.send(tokenHash, outgoing),
        cleanup: () => stub.cleanup(),
      };
    },
  };
}

/** The directory, and nothing else since stage 3. It still holds the mailboxes' rows of stage 2 until each mailbox has taken its own. */
export class RelayObject extends DurableObject<Env> implements DirectoryCalls {
  private readonly directory: ReturnType<typeof createDirectory>;
  private readonly stored: StoredRows;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    const sql = sqlOf(ctx);
    prepareDirectory(sql);
    this.stored = storedMailboxes(sql);
    this.directory = createDirectory(
      {
        sql,
        later: (work) => ctx.waitUntil(work),
        joinCode: set(env.HANDOFF_JOIN_CODE),
        publicUrl: set(env.HANDOFF_PUBLIC_URL),
        installCommand: set(env.HANDOFF_INSTALL_COMMAND),
        installScript,
        windowsInstallScript,
        downloads: env.DOWNLOADS !== undefined,
        version: set(env.HANDOFF_RELAY_VERSION),
        clerk: set(env.HANDOFF_CLERK_PUBLISHABLE_KEY) ? clerkFromPublishableKey(env.HANDOFF_CLERK_PUBLISHABLE_KEY!, set(env.HANDOFF_CLERK_AUDIENCE)) : undefined,
      },
      mailboxObjects(env),
    );
  }

  fetch(request: Request): Promise<Response> {
    // Cloudflare sets this header itself, over whatever the caller sent.
    return this.directory.handle(request, request.headers.get("cf-connecting-ip") ?? undefined);
  }

  whose(tokenHash: string) {
    return this.directory.whose(tokenHash);
  }

  /** Cleans the directory, carries its outbox, and starts the move of some mailboxes that have not moved. */
  async cleanup() {
    await this.directory.cleanup();
    await moveSome(this.stored, mailboxObjects(this.env));
  }

  page(account: AccountId, from: MoveCursor | null) {
    return this.stored.page(account, from);
  }

  release(account: AccountId) {
    return this.stored.release(account);
  }
}

/** The sockets of an object's watchers, taken with the hibernation API, so that the object can sleep while they wait (rule S-10). */
function hibernating(ctx: DurableObjectState): Watchers {
  const OPEN = 1;
  const watcherOf = (ws: HibernatableWebSocket): Watcher => {
    const kept = ws.deserializeAttachment() as { tokenHash: string; sent: string | null };
    return {
      tokenHash: kept.tokenHash,
      get sent() {
        return kept.sent;
      },
      set sent(text) {
        kept.sent = text;
        ws.serializeAttachment(kept);
      },
      send: (text) => ws.readyState === OPEN && ws.send(text),
      close: (code, reason) => ws.readyState === OPEN && ws.close(code, reason),
    };
  };
  return {
    open(_owner, agent, tokenHash) {
      const { 0: client, 1: server } = new WebSocketPair();
      ctx.acceptWebSocket(server, [agent]);
      server.serializeAttachment({ tokenHash, sent: null });
      return { response: new Response(null, { status: 101, webSocket: client }), watcher: watcherOf(server) };
    },
    of: () => ctx.getWebSockets().map(watcherOf),
  };
}

/** One account's mailbox, on a database of its own. It takes its account's rows from the directory before it answers anything. */
export class MailboxObject extends DurableObject<Env> implements MailboxCalls {
  private readonly account: AccountId;
  private readonly store: MailboxStore;
  private readonly mailbox: Mailbox;
  /** When the alarm is set, null for none, and undefined before the object asked. */
  private alarmAt: number | null | undefined;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    if (!ctx.id.name) throw new Error("a mailbox object is reached by the name of its account");
    this.account = ctx.id.name as AccountId;
    const sql = sqlOf(ctx);
    this.store = createMailboxes({ sql, now: Date.now, maxWaitMs: LIMITS.waitSeconds * 1000, peers: () => mailboxObjects(env), watchers: hibernating(ctx) });
    this.mailbox = movedFirst(this.store.mailboxes, (account) => moveMailbox(sql, account, directoryOf(env))).of(this.account);
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong"));
  }

  /** Keeps an alarm while the mailbox holds records or calls that wait: within the hour while calls wait, else when its oldest record expires. */
  private async schedule(): Promise<void> {
    if (this.alarmAt === undefined) this.alarmAt = await this.ctx.storage.getAlarm();
    if (this.alarmAt !== null && (this.alarmAt <= Date.now() + CLEANUP_INTERVAL_MS || !this.store.waits(this.account))) return;
    const due = this.store.cleanupDue(this.account);
    if (due === null || (this.alarmAt !== null && due >= this.alarmAt)) return;
    await this.ctx.storage.setAlarm(due);
    this.alarmAt = due;
  }

  private async after<T>(answer: Promise<T>): Promise<T> {
    try {
      return await answer;
    } finally {
      await this.schedule().catch((e: unknown) => console.error(`relay: the mailbox of ${this.account} set no alarm:`, e instanceof Error ? e.message : e));
    }
  }

  identity(copy: Identity) {
    return this.after(this.mailbox.identity(copy));
  }

  deliver(delivery: Delivery) {
    return this.after(this.mailbox.deliver(delivery));
  }

  wouldRefuse(delivery: Delivery) {
    return this.mailbox.wouldRefuse(delivery);
  }

  receipts(batch: Receipt[]) {
    return this.after(this.mailbox.receipts(batch));
  }

  channel(change: ChannelChange) {
    return this.after(this.mailbox.channel(change));
  }

  handle(request: Request, tokenHash: string) {
    return this.after(this.mailbox.handle(request, tokenHash));
  }

  send(tokenHash: string, outgoing: Outgoing) {
    return this.after(this.mailbox.send(tokenHash, outgoing));
  }

  cleanup() {
    return this.after(this.mailbox.cleanup());
  }

  /** A watcher's socket, which only the Worker sends, with the hash of the token in a header that it set. */
  fetch(request: Request): Promise<Response> {
    return this.mailbox.handle(request, request.headers.get(TOKEN_HASH_HEADER) ?? "");
  }

  async alarm(): Promise<void> {
    this.alarmAt = null;
    await this.cleanup();
  }

  /** A watcher sends nothing but "ping", which the auto response answers without waking the object. */
  webSocketMessage(): void {}

  webSocketClose(ws: HibernatableWebSocket, code: number, reason: string): void {
    // Before compatibility date 2026-04-07 the runtime does not answer a client's close frame itself. 1005 and 1006 cannot be sent, and 1006 had no close frame.
    if (code !== 1006 && ws.readyState === 1) ws.close(code === 1005 ? 1000 : code, reason);
  }
}

function bucketStore(bucket: R2Bucket): FileStore {
  return {
    async get(key, withBody) {
      if (withBody) {
        const found = await bucket.get(key);
        return found && { body: found.body, size: found.size, etag: found.httpEtag };
      }
      const found = await bucket.head(key);
      return found && { body: null, size: found.size, etag: found.httpEtag };
    },
  };
}

let edge: Edge | undefined;
const edgeOf = (env: Env): Edge => {
  if (!edge) {
    const directory: Directory = { whose: (tokenHash) => directoryOf(env).whose(tokenHash), handle: (request) => directoryOf(env).fetch(request) };
    edge = createEdge(directory, mailboxObjects(env));
  }
  return edge;
};

/** A socket that the relay refused opens and closes at once, so that the watcher reads why from its close code. */
async function refusedSocket(response: Response): Promise<Response> {
  const { code, reason } = await socketRefusal(response);
  const { 0: client, 1: server } = new WebSocketPair();
  server.accept();
  server.close(code, reason);
  return new Response(null, { status: 101, webSocket: client });
}

export default {
  async scheduled(_event: unknown, env: Env): Promise<void> {
    await directoryOf(env).cleanup();
  },
  async fetch(request: Request, env: Env): Promise<Response> {
    if (env.DOWNLOADS) {
      const download = await serveDownload(request, bucketStore(env.DOWNLOADS));
      if (download) return download;
    }
    const response = await edgeOf(env).handle(request);
    const socket = request.headers.get("upgrade")?.toLowerCase() === "websocket" && pathOf(new URL(request.url)) === SOCKET_PATH;
    return socket && response.status !== 101 ? refusedSocket(response) : response;
  },
};
