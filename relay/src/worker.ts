import { DurableObject, type DurableObjectNamespace, type DurableObjectState, type HibernatableWebSocket, type R2Bucket } from "cloudflare:workers";
import installScript from "../../install.sh";
import windowsInstallScript from "../../install.ps1";
import { clerkFromPublishableKey } from "./clerk.ts";
import {
  LIMITS, pathOf, SOCKET_PATH, socketRefusal, type AccountId, type ChannelChange, type Delivery, type Directory, type Identity, type Mailbox,
  type Mailboxes, type Outgoing, type Receipt, type Sql, type SqlValue, type Watcher, type Watchers,
} from "./core.ts";
import { createDirectory, prepareDirectory } from "./directory.ts";
import { serveDownload, type FileStore } from "./downloads.ts";
import { createEdge, type Edge } from "./edge.ts";
import { createMailboxes, type MailboxStore } from "./mailbox.ts";
import { moveMailbox, movedFirst, moveSome, storedMailboxes, type MoveCursor, type StoredMailboxes, type StoredRows } from "./move.ts";

interface DirectoryCalls extends StoredMailboxes {
  fetch(request: Request): Promise<Response>;
  whose(tokenHash: string): Promise<AccountId | null>;
  cleanup(): Promise<void>;
}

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

// A Durable Object is reached only through the Worker's binding, so a mailbox object may trust a
// header that the Worker sets over the client's. A socket's upgrade reaches the object only by fetch.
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

export class MailboxObject extends DurableObject<Env> implements MailboxCalls {
  private readonly account: AccountId;
  private readonly store: MailboxStore;
  private readonly mailbox: Mailbox;
  private alarmAt: number | null = null;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    if (!ctx.id.name) throw new Error("a mailbox object is reached by the name of its account");
    this.account = ctx.id.name as AccountId;
    const sql = sqlOf(ctx);
    this.store = createMailboxes({
      sql, now: Date.now, maxWaitMs: LIMITS.waitSeconds * 1000, peers: () => mailboxObjects(env), watchers: hibernating(ctx), due: (_owner, at) => this.due(at),
    });
    this.mailbox = movedFirst(this.store.mailboxes, async (account) => {
      await moveMailbox(sql, account, directoryOf(env));
      this.dueFromStore();
    }).of(this.account);
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong"));
    void ctx.blockConcurrencyWhile(async () => {
      this.alarmAt = await ctx.storage.getAlarm();
      this.dueFromStore();
    });
  }

  private due(at: number): void {
    if (this.alarmAt !== null && this.alarmAt <= at) return;
    this.alarmAt = at;
    queueMicrotask(() => void this.ctx.storage.setAlarm(at).catch((e: unknown) => console.error(`relay: the mailbox of ${this.account} set no alarm:`, e instanceof Error ? e.message : e)));
  }

  private dueFromStore(): void {
    const at = this.store.cleanupDue(this.account);
    if (at !== null) this.due(at);
  }

  identity(copy: Identity) {
    return this.mailbox.identity(copy);
  }

  deliver(delivery: Delivery) {
    return this.mailbox.deliver(delivery);
  }

  wouldRefuse(delivery: Delivery) {
    return this.mailbox.wouldRefuse(delivery);
  }

  receipts(batch: Receipt[]) {
    return this.mailbox.receipts(batch);
  }

  channel(change: ChannelChange) {
    return this.mailbox.channel(change);
  }

  handle(request: Request, tokenHash: string) {
    return this.mailbox.handle(request, tokenHash);
  }

  send(tokenHash: string, outgoing: Outgoing) {
    return this.mailbox.send(tokenHash, outgoing);
  }

  cleanup() {
    return this.mailbox.cleanup();
  }

  fetch(request: Request): Promise<Response> {
    return this.mailbox.handle(request, request.headers.get(TOKEN_HASH_HEADER) ?? "");
  }

  async alarm(): Promise<void> {
    this.alarmAt = null;
    try {
      await this.mailbox.cleanup();
    } finally {
      this.dueFromStore();
    }
  }

  /** Cloudflare's auto response answers "ping" without waking the object, and a watcher sends nothing else. */
  webSocketMessage(): void {}

  webSocketClose(ws: HibernatableWebSocket, code: number, reason: string): void {
    // Before compatibility date 2026-04-07 the Workers runtime does not answer a client's close frame itself:
    // https://developers.cloudflare.com/workers/configuration/compatibility-flags/#websocket-auto-reply-to-close
    // 1005 and 1006 cannot be sent, and 1006 had no close frame.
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
