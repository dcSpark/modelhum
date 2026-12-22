import { DurableObject, type DurableObjectNamespace, type DurableObjectState, type HibernatableWebSocket, type R2Bucket } from "cloudflare:workers";
import installScript from "../../install.sh";
import windowsInstallScript from "../../install.ps1";
import privacy from "../../legal/privacy-policy.md";
import terms from "../../legal/terms-of-service.md";
import { clerkFromPublishableKey } from "./clerk.ts";
import {
  internalError, LIMITS, pathOf, reportInternalErrorsTo, SOCKET_PATH, socketRefusal, type AccountId, type ChannelChange, type Delivery, type Directory, type Copy,
  type Mailbox, type Mailboxes, type Outgoing, type Receipt, type Room, type RoomCaller, type Rooms, type RoomStore, type RoomWake,
  type Sql, type SqlValue, type Watcher, type Watchers,
} from "./core.ts";
import { createDirectory, prepareDirectory } from "./directory.ts";
import { serveDownload, type FileStore } from "./downloads.ts";
import { createEdge, type Edge } from "./edge.ts";
import { fileStorage, type AttachmentBucket } from "./files.ts";
import { latestKey, parseFlavor } from "./flavor.ts";
import { createMailboxes, type MailboxStore } from "./mailbox.ts";
import { eachMovedOnce, moveMailbox, movedFirst, moveSome, storedMailboxes, type MoveCursor, type StoredMailboxes, type StoredRows } from "./move.ts";
import { createRooms } from "./room.ts";
import { captureInternal, withSentry, withSentryObject, type SentryEnv } from "./sentry.ts";
import { browserToSite } from "./site.ts";

reportInternalErrorsTo(captureInternal);

interface DirectoryCalls extends StoredMailboxes {
  fetch(request: Request): Promise<Response>;
  whose(tokenHash: string): Promise<AccountId | null>;
  accountOfEmail(email: string): Promise<AccountId | null>;
  cleanup(): Promise<void>;
}

interface MailboxCalls extends Omit<Mailbox, "watch"> {
  fetch(request: Request): Promise<Response>;
  move(): Promise<void>;
}

interface RoomCalls extends Room {}

interface Env extends SentryEnv {
  RELAY: DurableObjectNamespace<DirectoryCalls>;
  MAILBOX: DurableObjectNamespace<MailboxCalls>;
  ROOM: DurableObjectNamespace<RoomCalls>;
  DOWNLOADS?: R2Bucket;
  ATTACHMENTS?: AttachmentBucket;
  MODELHUM_FILE_BYTES?: string;
  MODELHUM_JOIN_CODE?: string;
  MODELHUM_PUBLIC_URL?: string;
  /** The address of the web site, such as https://modelhum.com. See siteUrl in RelayOptions, and browserToSite. */
  MODELHUM_SITE_URL?: string;
  MODELHUM_INSTALL_COMMAND?: string;
  MODELHUM_CLERK_PUBLISHABLE_KEY?: string;
  MODELHUM_CLERK_AUDIENCE?: string;
  MODELHUM_MCP_CLIENT_ID?: string;
  MODELHUM_MCP_PLUGIN_CLIENT_ID?: string;
  MODELHUM_OPENAI_APPS_CHALLENGE?: string;
  MODELHUM_CLERK_WEBHOOK_SECRET?: string;
  MODELHUM_GROK_STORAGE_KEY?: string;
  /** "on" for the relay that Shinkai Foundation runs, whose Terms of Service and Privacy Policy the documents in legal/ are. */
  MODELHUM_TERMS?: string;
  /** The flavor of Modelhum in flavors.json that the relay is for. See flavor in RelayOptions. */
  MODELHUM_FLAVOR?: string;
}

// A Durable Object is reached only through the Worker's binding, so a mailbox object may trust a
// header that the Worker sets over the client's. A socket's upgrade reaches the object only by fetch.
const TOKEN_HASH_HEADER = "modelhum-token-hash";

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

const mailboxObject = (env: Env, account: AccountId) => env.MAILBOX.get(env.MAILBOX.idFromName(account));

const roomObject = (env: Env, roomId: string) => env.ROOM.get(env.ROOM.idFromName(roomId));

function mailboxObjects(env: Env): Mailboxes {
  return {
    of(account) {
      const stub = mailboxObject(env, account);
      return {
        copy: (copy: Copy) => stub.copy(copy),
        deliver: (delivery: Delivery) => stub.deliver(delivery),
        wouldRefuse: (delivery: Delivery) => stub.wouldRefuse(delivery),
        receipts: (batch: Receipt[]) => stub.receipts(batch),
        channel: (change: ChannelChange) => stub.channel(change),
        handle: (request: Request, tokenHash: string) => stub.handle(request, tokenHash),
        knows: (tokenHash: string) => stub.knows(tokenHash),
        callerOf: (tokenHash: string) => stub.callerOf(tokenHash),
        channelPeers: (thread: string, callerAgent: string) => stub.channelPeers(thread, callerAgent),
        roomWake: (wake: RoomWake) => stub.roomWake(wake),
        roomRead: (thread: string, agent: string, readSeq: number) => stub.roomRead(thread, agent, readSeq),
        watch(request: Request, tokenHash: string) {
          const headers = new Headers(request.headers);
          headers.set(TOKEN_HASH_HEADER, tokenHash);
          return stub.fetch(new Request(request, { headers }));
        },
        send: (tokenHash: string, outgoing: Outgoing) => stub.send(tokenHash, outgoing),
        cleanup: () => stub.cleanup(),
        forget: () => stub.forget(),
      };
    },
  };
}

function roomObjects(env: Env): Rooms {
  return {
    of(roomId) {
      const stub = roomObject(env, roomId);
      return {
        handle: (request: Request, caller: RoomCaller) => stub.handle(request, caller),
        cleanup: () => stub.cleanup(),
      };
    },
  };
}

class RelayObjectBase extends DurableObject<Env> implements DirectoryCalls {
  private directory!: ReturnType<typeof createDirectory>;
  private stored!: StoredRows;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    const sql = sqlOf(ctx);
    void ctx.blockConcurrencyWhile(async () => {
      // Writes with no await between them are one transaction: https://developers.cloudflare.com/durable-objects/best-practices/rules-of-durable-objects/
      // So each step is stored before the next, and a reset of the object, for its CPU time or for the 30 seconds of blockConcurrencyWhile, keeps the steps done.
      while (!prepareDirectory(sql, 1)) await ctx.storage.sync();
      this.stored = storedMailboxes(sql);
      this.directory = createDirectory(
        {
          sql,
          waitUntil: (work) => ctx.waitUntil(work),
          joinCode: set(env.MODELHUM_JOIN_CODE),
          publicUrl: set(env.MODELHUM_PUBLIC_URL),
          siteUrl: set(env.MODELHUM_SITE_URL),
          installCommand: set(env.MODELHUM_INSTALL_COMMAND),
          installScript,
          windowsInstallScript,
          downloads: env.DOWNLOADS !== undefined,
          flavor: parseFlavor(set(env.MODELHUM_FLAVOR)),
          legal: env.MODELHUM_TERMS === "on" ? { terms, privacy } : undefined,
          version: set(env.MODELHUM_RELAY_VERSION),
          clerk: set(env.MODELHUM_CLERK_PUBLISHABLE_KEY) ? clerkFromPublishableKey(env.MODELHUM_CLERK_PUBLISHABLE_KEY!, set(env.MODELHUM_CLERK_AUDIENCE)) : undefined,
          mcpClientId: set(env.MODELHUM_MCP_CLIENT_ID),
          mcpPluginClientId: set(env.MODELHUM_MCP_PLUGIN_CLIENT_ID),
          openaiAppsChallenge: set(env.MODELHUM_OPENAI_APPS_CHALLENGE),
          clerkWebhookSecret: set(env.MODELHUM_CLERK_WEBHOOK_SECRET),
        },
        mailboxObjects(env),
      );
    });
  }

  fetch(request: Request): Promise<Response> {
    // Cloudflare sets this header itself, over whatever the caller sent.
    return this.directory.handle(request, request.headers.get("cf-connecting-ip") ?? undefined);
  }

  whose(tokenHash: string) {
    return this.directory.whose(tokenHash);
  }

  accountOfEmail(email: string) {
    return this.directory.accountOfEmail(email);
  }

  async cleanup() {
    await this.directory.cleanup();
    await moveSome(this.stored, (account) => mailboxObject(this.env, account).move());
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

class MailboxObjectBase extends DurableObject<Env> implements MailboxCalls {
  private readonly account: AccountId;
  private readonly store: MailboxStore;
  private readonly mailbox: Mailbox;
  private readonly moved: (account: AccountId) => Promise<void>;
  private alarmAt: number | null = null;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    if (!ctx.id.name) throw new Error("a mailbox object is reached by the name of its account");
    this.account = ctx.id.name as AccountId;
    const sql = sqlOf(ctx);
    this.store = createMailboxes({
      grokStorageKey: set(env.MODELHUM_GROK_STORAGE_KEY), waitUntil: (work) => ctx.waitUntil(work),
      sql, now: Date.now, maxWaitMs: LIMITS.waitSeconds * 1000, peers: () => mailboxObjects(env), watchers: hibernating(ctx), wakeNoLaterThan: (_owner, at) => this.wakeNoLaterThan(at),
    });
    this.moved = eachMovedOnce(async (account) => {
      await moveMailbox(sql, account, directoryOf(env));
      this.wakeForWhatItHolds();
    });
    this.mailbox = movedFirst(this.store.mailboxes, this.moved).of(this.account);
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong"));
    void ctx.blockConcurrencyWhile(async () => {
      this.alarmAt = await ctx.storage.getAlarm();
      this.wakeForWhatItHolds();
    });
  }

  private wakeNoLaterThan(at: number): void {
    if (this.alarmAt !== null && this.alarmAt <= at) return;
    this.alarmAt = at;
    this.setAlarmAfterTransaction(at);
  }

  /**
   * The mailbox can learn a time inside transactionSync, where only synchronous storage calls may
   * run, and setAlarm is not one: https://developers.cloudflare.com/durable-objects/api/sqlite-storage-api/#transactionsync
   */
  private setAlarmAfterTransaction(at: number): void {
    queueMicrotask(() => void this.ctx.storage.setAlarm(at).catch((e: unknown) => internalError("a mailbox set no alarm", e, `the mailbox of ${this.account} set no alarm`)));
  }

  move() {
    return this.moved(this.account);
  }

  private wakeForWhatItHolds(): void {
    const at = this.store.cleanupDue(this.account);
    if (at !== null) this.wakeNoLaterThan(at);
  }

  copy(copy: Copy) {
    return this.mailbox.copy(copy);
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

  knows(tokenHash: string) {
    return this.mailbox.knows(tokenHash);
  }

  callerOf(tokenHash: string) {
    return this.mailbox.callerOf(tokenHash);
  }

  channelPeers(thread: string, callerAgent: string) {
    return this.mailbox.channelPeers(thread, callerAgent);
  }

  roomWake(wake: RoomWake) {
    return this.mailbox.roomWake(wake);
  }

  roomRead(thread: string, agent: string, readSeq: number) {
    return this.mailbox.roomRead(thread, agent, readSeq);
  }

  send(tokenHash: string, outgoing: Outgoing) {
    return this.mailbox.send(tokenHash, outgoing);
  }

  cleanup() {
    return this.mailbox.cleanup();
  }

  forget() {
    return this.mailbox.forget();
  }

  fetch(request: Request): Promise<Response> {
    return this.mailbox.watch(request, request.headers.get(TOKEN_HASH_HEADER) ?? "");
  }

  async alarm(): Promise<void> {
    this.alarmAt = null;
    try {
      await this.mailbox.cleanup();
    } finally {
      this.wakeForWhatItHolds();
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

class RoomObjectBase extends DurableObject<Env> implements RoomCalls {
  private readonly roomId: string;
  private readonly store: RoomStore;
  private readonly room: Room;
  private alarmAt: number | null = null;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    if (!ctx.id.name) throw new Error("a room object is reached by the name of its room");
    this.roomId = ctx.id.name;
    const sql = sqlOf(ctx);
    this.store = createRooms({
      sql,
      now: Date.now,
      mailboxes: mailboxObjects(env),
      accounts: { accountOfEmail: (email) => directoryOf(env).accountOfEmail(email) },
      wakeNoLaterThan: (_room, at) => this.wakeNoLaterThan(at),
    });
    this.room = this.store.rooms.of(this.roomId);
    void ctx.blockConcurrencyWhile(async () => {
      this.alarmAt = await ctx.storage.getAlarm();
      this.wakeForWhatItHolds();
    });
  }

  private wakeNoLaterThan(at: number): void {
    if (this.alarmAt !== null && this.alarmAt <= at) return;
    this.alarmAt = at;
    queueMicrotask(() => void this.ctx.storage.setAlarm(at).catch((e: unknown) => internalError("a room set no alarm", e, `room ${this.roomId} set no alarm`)));
  }

  private wakeForWhatItHolds(): void {
    const at = this.store.cleanupDue(this.roomId);
    if (at !== null) this.wakeNoLaterThan(at);
  }

  handle(request: Request, caller: RoomCaller) {
    return this.room.handle(request, caller);
  }

  cleanup() {
    return this.room.cleanup();
  }

  async alarm(): Promise<void> {
    this.alarmAt = null;
    try {
      await this.room.cleanup();
    } finally {
      this.wakeForWhatItHolds();
    }
  }
}

export const RelayObject = withSentryObject(RelayObjectBase);
export const MailboxObject = withSentryObject(MailboxObjectBase);
export const RoomObject = withSentryObject(RoomObjectBase);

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

const privateFiles = (env: Env) => env.ATTACHMENTS && fileStorage(
  env.ATTACHMENTS, parseFlavor(set(env.MODELHUM_FLAVOR)), Date.now, Number(set(env.MODELHUM_FILE_BYTES) ?? LIMITS.fileBytes),
);

let edge: Edge | undefined;
const edgeOf = (env: Env): Edge => {
  if (!edge) {
    const directory: Directory = { whose: (tokenHash) => directoryOf(env).whose(tokenHash), handle: (request) => directoryOf(env).fetch(request) };
    edge = createEdge(directory, mailboxObjects(env), roomObjects(env), privateFiles(env));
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

export default withSentry({
  async scheduled(_event: unknown, env: Env): Promise<void> {
    await Promise.all([directoryOf(env).cleanup(), privateFiles(env)?.cleanup()]);
  },
  async fetch(request: Request, env: Env): Promise<Response> {
    const toSite = browserToSite(request, set(env.MODELHUM_SITE_URL));
    if (toSite) return toSite;
    if (env.DOWNLOADS) {
      const download = await serveDownload(request, bucketStore(env.DOWNLOADS), latestKey(parseFlavor(set(env.MODELHUM_FLAVOR))));
      if (download) return download;
    }
    // The Workers runtime gives a Worker a WebSocket upgrade as a request with Upgrade: websocket.
    if (request.headers.get("upgrade")?.toLowerCase() !== "websocket" || pathOf(new URL(request.url)) !== SOCKET_PATH) return edgeOf(env).handle(request);
    const response = await edgeOf(env).watch(request);
    return response.status === 101 ? response : refusedSocket(response);
  },
});
