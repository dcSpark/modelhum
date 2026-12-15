import { openAsBlob } from "node:fs";
import { stat } from "node:fs/promises";
import { createServer, type IncomingMessage, type Server } from "node:http";
import { join } from "node:path";
import { DatabaseSync, type StatementSync } from "node:sqlite";
import { CLEANUP_INTERVAL_MS, LIMITS, pathOf, SOCKET_PATH, type RelayOptions, type Sql, type SqlValue } from "./core.ts";
import { serveDownload, type FileStore } from "./downloads.ts";
import { createEdge, type Edge } from "./edge.ts";
import { FILE_PATH, fileStorage } from "./files.ts";
import { latestKey } from "./flavor.ts";
import { createParts, type Parts } from "./parts.ts";
import { answerUpgrade, handshakeKey } from "./websocket.ts";

export function sqliteSql(path: string): Sql & { close(): void } {
  const db = new DatabaseSync(path);
  db.exec("PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;");
  const statements = new Map<string, StatementSync>();
  const prepare = (sql: string): StatementSync => {
    let statement = statements.get(sql);
    if (!statement) {
      statement = db.prepare(sql);
      statements.set(sql, statement);
    }
    return statement;
  };
  return {
    all: <T>(sql: string, ...params: SqlValue[]) => prepare(sql).all(...params) as T[],
    run: (sql: string, ...params: SqlValue[]) => {
      prepare(sql).run(...params);
    },
    tx<T>(fn: () => T): T {
      db.exec("BEGIN IMMEDIATE");
      try {
        const out = fn();
        db.exec("COMMIT");
        return out;
      } catch (e) {
        // SQLite rolls back by itself after some errors, such as a full disk: https://www.sqlite.org/lang_transaction.html#response_to_errors_within_a_transaction
        if (db.isTransaction) db.exec("ROLLBACK");
        throw e;
      }
    },
    close: () => db.close(),
  };
}

export function folderStore(folder: string): FileStore {
  return {
    async get(key, withBody) {
      const path = join(folder, key);
      try {
        const facts = await stat(path);
        if (!facts.isFile()) return null;
        return { body: withBody ? (await openAsBlob(path)).stream() : null, size: facts.size };
      } catch {
        return null;
      }
    },
  };
}

export type LocalRelay = Edge & Pick<Parts, "cleanup" | "waiting" | "watchers">;

export function localRelay(options: RelayOptions): LocalRelay {
  const parts = createParts(options);
  const files = options.attachments && fileStorage(options.attachments, options.flavor, options.now);
  return {
    ...createEdge(parts.directory, parts.mailboxes, parts.rooms, files),
    async cleanup() {
      await Promise.all([parts.cleanup(), files?.cleanup()]);
    },
    waiting: parts.waiting,
    watchers: parts.watchers,
  };
}

function requestOf(req: IncomingMessage, init: { body?: Uint8Array<ArrayBuffer>; signal?: AbortSignal } = {}): Request {
  const proto = req.headers["x-forwarded-proto"] === "https" ? "https" : "http";
  const url = new URL(req.url ?? "/", `${proto}://${req.headers.host ?? "relay"}`);
  const headers = new Headers();
  for (const [name, value] of Object.entries(req.headers)) {
    if (typeof value === "string") headers.set(name, value);
  }
  return new Request(url, { method: req.method, headers, ...init });
}

export function serve(options: RelayOptions, files?: FileStore): { server: Server; relay: LocalRelay } {
  const relay = localRelay({ ...options, downloads: options.downloads ?? files !== undefined });
  const server = createServer(async (req, res) => {
    const gone = new AbortController();
    res.on("close", () => gone.abort());
    try {
      const maxBytes = req.url === FILE_PATH ? LIMITS.uploadsPerDay * LIMITS.sealedFileBytes
        : (req.url ?? "").startsWith("/v1/rooms") ? LIMITS.roomRequestBytes : LIMITS.requestBytes;
      const chunks: Buffer[] = [];
      let size = 0;
      for await (const chunk of req) {
        size += (chunk as Buffer).length;
        if (size > maxBytes) {
          res.writeHead(413, { "content-type": "application/json" }).end(JSON.stringify({ error: "too_large" }));
          return;
        }
        chunks.push(chunk as Buffer);
      }
      const hasBody = req.method !== "GET" && req.method !== "HEAD";
      if (files) {
        const download = await serveDownload(requestOf(req), files, latestKey(options.flavor));
        if (download) {
          res.writeHead(download.status, Object.fromEntries(download.headers));
          if (download.body) for await (const piece of download.body) res.write(piece);
          res.end();
          return;
        }
      }
      const response = await relay.handle(
        requestOf(req, { body: hasBody ? Buffer.concat(chunks) : undefined, signal: gone.signal }),
        // Behind a proxy this is the proxy's address, and every caller shares its 5 places.
        req.socket.remoteAddress,
      );
      res.writeHead(response.status, Object.fromEntries(response.headers));
      res.end(Buffer.from(await response.arrayBuffer()));
    } catch (e) {
      console.error("relay: request failed:", e instanceof Error ? e.message : e);
      if (!res.headersSent) res.writeHead(500, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "internal" }));
    }
  });
  server.on("upgrade", async (req, socket, head) => {
    socket.on("error", () => socket.destroy());
    const request = requestOf(req);
    const key = handshakeKey(req);
    if (!key || pathOf(new URL(request.url)) !== SOCKET_PATH || options.beforeSocket) {
      socket.end(`HTTP/1.1 ${key ? "404 Not Found" : "400 Bad Request"}\r\nConnection: close\r\n\r\n`);
      return;
    }
    try {
      await answerUpgrade(relay.watchers, await relay.watch(request), socket, head, key);
    } catch (e) {
      console.error("relay: a socket request failed:", e instanceof Error ? e.message : e);
      socket.destroy();
    }
  });
  server.on("listening", () => {
    const sweep = async () => {
      try {
        await relay.cleanup();
      } catch (e) {
        console.error("relay: scheduled cleanup failed:", e instanceof Error ? e.message : e);
      }
    };
    sweep();
    const timer = setInterval(sweep, CLEANUP_INTERVAL_MS).unref();
    server.once("close", () => clearInterval(timer));
  });
  return { server, relay };
}
