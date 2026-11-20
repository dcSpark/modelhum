// Runs the relay on Cloudflare Workers. One Durable Object holds the SQLite database and
// the long-polls that are waiting, so a message can wake the request that waits for it.
//
// A single object serves every account. That is enough for a pilot, and it is the first thing
// to split, by account, if the relay ever carries real traffic.

import { DurableObject, type DurableObjectNamespace, type DurableObjectState, type R2Bucket } from "cloudflare:workers";
// The installer, as text, so that the relay can serve it. Wrangler bundles it (see wrangler.jsonc).
import installScript from "../../install.sh";
import windowsInstallScript from "../../install.ps1";
import { clerkFromPublishableKey } from "./clerk.ts";
import { createRelay, type Relay, type SqlValue } from "./core.ts";
import { serveDownload, type FileStore } from "./downloads.ts";

interface Env {
  RELAY: DurableObjectNamespace;
  /** The R2 bucket that holds the release files. When bound, the relay serves them at /download. */
  DOWNLOADS?: R2Bucket;
  HANDOFF_JOIN_CODE?: string;
  HANDOFF_PUBLIC_URL?: string;
  HANDOFF_INSTALL_COMMAND?: string;
  HANDOFF_RELAY_VERSION?: string;
  /** The Clerk application's publishable key. When set, people sign in with Clerk. It is public. */
  HANDOFF_CLERK_PUBLISHABLE_KEY?: string;
  HANDOFF_CLERK_AUDIENCE?: string;
}

const set = (value: string | undefined) => (value === undefined || value === "" ? undefined : value);

export class RelayObject extends DurableObject<Env> {
  private readonly relay: Relay;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    const { storage } = ctx;
    this.relay = createRelay({
      sql: {
        all: <T>(sql: string, ...params: SqlValue[]) => storage.sql.exec(sql, ...params).toArray() as T[],
        run: (sql: string, ...params: SqlValue[]) => {
          // Reading the cursor to its end makes sure the statement has run.
          storage.sql.exec(sql, ...params).toArray();
        },
        tx: <T>(fn: () => T) => storage.transactionSync(fn),
      },
      joinCode: set(env.HANDOFF_JOIN_CODE),
      publicUrl: set(env.HANDOFF_PUBLIC_URL),
      installCommand: set(env.HANDOFF_INSTALL_COMMAND),
      installScript,
      windowsInstallScript,
      downloads: env.DOWNLOADS !== undefined,
      version: set(env.HANDOFF_RELAY_VERSION),
      clerk: set(env.HANDOFF_CLERK_PUBLISHABLE_KEY) ? clerkFromPublishableKey(env.HANDOFF_CLERK_PUBLISHABLE_KEY!, set(env.HANDOFF_CLERK_AUDIENCE)) : undefined,
    });
  }

  fetch(request: Request): Promise<Response> {
    // Cloudflare sets this header itself, over whatever the caller sent.
    return this.relay.handle(request, request.headers.get("cf-connecting-ip") ?? undefined);
  }

  cleanup(): void {
    this.relay.cleanup();
  }
}

/** The release files, read from the R2 bucket. */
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

export default {
  async scheduled(_event: unknown, env: Env): Promise<void> {
    await env.RELAY.get(env.RELAY.idFromName("relay")).cleanup();
  },
  async fetch(request: Request, env: Env): Promise<Response> {
    // A release's file is answered here, so a large download does not pass through the object.
    if (env.DOWNLOADS) {
      const download = await serveDownload(request, bucketStore(env.DOWNLOADS));
      if (download) return download;
    }
    return env.RELAY.get(env.RELAY.idFromName("relay")).fetch(request);
  },
};
