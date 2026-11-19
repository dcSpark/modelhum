// Runs the relay on node:http with a node:sqlite database.

import { openAsBlob } from "node:fs";
import { stat } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import { join } from "node:path";
import { DatabaseSync, type StatementSync } from "node:sqlite";
import { CLEANUP_INTERVAL_MS, createRelay, LIMITS, type Relay, type RelayOptions, type Sql, type SqlValue } from "./core.ts";
import { serveDownload, type FileStore } from "./downloads.ts";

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
        db.exec("ROLLBACK");
        throw e;
      }
    },
    close: () => db.close(),
  };
}

/**
 * The release files, read from a folder laid out as <folder>/<tag>/<file>, with the newest
 * release's tag in <folder>/latest. The keys it is asked for are checked before they get here.
 */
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

/** Serves the relay. With `files`, it also serves the release files at /download. */
export function serve(options: RelayOptions, files?: FileStore): { server: Server; relay: Relay } {
  const relay = createRelay({ ...options, downloads: options.downloads ?? files !== undefined });
  const server = createServer(async (req, res) => {
    // A long-poll ends when the client goes away.
    const gone = new AbortController();
    res.on("close", () => gone.abort());
    try {
      const chunks: Buffer[] = [];
      let size = 0;
      for await (const chunk of req) {
        size += (chunk as Buffer).length;
        if (size > LIMITS.requestBytes) {
          res.writeHead(413, { "content-type": "application/json" }).end(JSON.stringify({ error: "too_large" }));
          return;
        }
        chunks.push(chunk as Buffer);
      }
      const proto = req.headers["x-forwarded-proto"] === "https" ? "https" : "http";
      const url = new URL(req.url ?? "/", `${proto}://${req.headers.host ?? "relay"}`);
      const headers = new Headers();
      for (const [name, value] of Object.entries(req.headers)) {
        if (typeof value === "string") headers.set(name, value);
      }
      const hasBody = req.method !== "GET" && req.method !== "HEAD";
      if (files) {
        const download = await serveDownload(new Request(url, { method: req.method, headers }), files);
        if (download) {
          res.writeHead(download.status, Object.fromEntries(download.headers));
          // A release's file can be large, so it is passed on piece by piece.
          if (download.body) for await (const piece of download.body) res.write(piece);
          res.end();
          return;
        }
      }
      const response = await relay.handle(
        new Request(url, { method: req.method, headers, body: hasBody ? Buffer.concat(chunks) : undefined, signal: gone.signal }),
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
  server.on("listening", () => {
    const sweep = () => {
      try {
        relay.cleanup();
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
