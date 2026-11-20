import { DurableObject, type DurableObjectNamespace, type DurableObjectState, type R2Bucket } from "cloudflare:workers";
import installScript from "../../install.sh";
import windowsInstallScript from "../../install.ps1";
import { clerkFromPublishableKey } from "./clerk.ts";
import type { AccountId, Directory, Outgoing, Reply, SqlValue } from "./core.ts";
import { serveDownload, type FileStore } from "./downloads.ts";
import { createEdge, type AgentMailboxes, type Edge } from "./edge.ts";
import { createParts, type Parts } from "./parts.ts";

/** What the Worker calls in the object: the directory, and an account's mailbox by its account, since every mailbox is in this one object for now. */
interface Calls {
  fetch(request: Request): Promise<Response>;
  whose(tokenHash: string): Promise<AccountId | null>;
  mailboxHandle(account: AccountId, request: Request, tokenHash: string): Promise<Response>;
  mailboxSend(account: AccountId, tokenHash: string, outgoing: Outgoing): Promise<Reply>;
  cleanup(): Promise<void>;
}

interface Env {
  RELAY: DurableObjectNamespace<Calls>;
  DOWNLOADS?: R2Bucket;
  HANDOFF_JOIN_CODE?: string;
  HANDOFF_PUBLIC_URL?: string;
  HANDOFF_INSTALL_COMMAND?: string;
  HANDOFF_RELAY_VERSION?: string;
  HANDOFF_CLERK_PUBLISHABLE_KEY?: string;
  HANDOFF_CLERK_AUDIENCE?: string;
}

const set = (value: string | undefined) => (value === undefined || value === "" ? undefined : value);

export class RelayObject extends DurableObject<Env> implements Calls {
  private readonly parts: Parts;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    const { storage } = ctx;
    this.parts = createParts({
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
    return this.parts.directory.handle(request, request.headers.get("cf-connecting-ip") ?? undefined);
  }

  whose(tokenHash: string) {
    return this.parts.directory.whose(tokenHash);
  }

  mailboxHandle(account: AccountId, request: Request, tokenHash: string) {
    return this.parts.mailboxes.of(account).handle(request, tokenHash);
  }

  mailboxSend(account: AccountId, tokenHash: string, outgoing: Outgoing) {
    return this.parts.mailboxes.of(account).send(tokenHash, outgoing);
  }

  cleanup() {
    return this.parts.cleanup();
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

const objectOf = (env: Env) => env.RELAY.get(env.RELAY.idFromName("relay"));

function partsIn(env: Env): { directory: Directory; mailboxes: AgentMailboxes } {
  return {
    directory: { whose: (tokenHash) => objectOf(env).whose(tokenHash), handle: (request) => objectOf(env).fetch(request) },
    mailboxes: {
      of: (account) => ({
        handle: (request, tokenHash) => objectOf(env).mailboxHandle(account, request, tokenHash),
        send: (tokenHash, outgoing) => objectOf(env).mailboxSend(account, tokenHash, outgoing),
      }),
    },
  };
}

let edge: Edge | undefined;
const edgeOf = (env: Env): Edge => {
  if (!edge) {
    const { directory, mailboxes } = partsIn(env);
    edge = createEdge(directory, mailboxes);
  }
  return edge;
};

export default {
  async scheduled(_event: unknown, env: Env): Promise<void> {
    await objectOf(env).cleanup();
  },
  async fetch(request: Request, env: Env): Promise<Response> {
    if (env.DOWNLOADS) {
      const download = await serveDownload(request, bucketStore(env.DOWNLOADS));
      if (download) return download;
    }
    return edgeOf(env).handle(request);
  },
};
