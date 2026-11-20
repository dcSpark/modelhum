import { DurableObject, type DurableObjectNamespace, type DurableObjectState, type R2Bucket } from "cloudflare:workers";
import installScript from "../../install.sh";
import windowsInstallScript from "../../install.ps1";
import { clerkFromPublishableKey } from "./clerk.ts";
import { createRelay, type Core, type Outgoing, type Relay, type SqlValue } from "./core.ts";
import { serveDownload, type FileStore } from "./downloads.ts";
import { createEdge, type Edge } from "./edge.ts";

type CoreCalls = Omit<Core, "handle">;

interface Env {
  RELAY: DurableObjectNamespace<CoreCalls & { fetch(request: Request): Promise<Response> }>;
  DOWNLOADS?: R2Bucket;
  HANDOFF_JOIN_CODE?: string;
  HANDOFF_PUBLIC_URL?: string;
  HANDOFF_INSTALL_COMMAND?: string;
  HANDOFF_RELAY_VERSION?: string;
  HANDOFF_CLERK_PUBLISHABLE_KEY?: string;
  HANDOFF_CLERK_AUDIENCE?: string;
}

const set = (value: string | undefined) => (value === undefined || value === "" ? undefined : value);

export class RelayObject extends DurableObject<Env> implements CoreCalls {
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

  confirm(agentHash: string | null) {
    return this.relay.confirm(agentHash);
  }

  send(agentHash: string | null, outgoing: Outgoing) {
    return this.relay.send(agentHash, outgoing);
  }

  cleanup() {
    return this.relay.cleanup();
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

function coreIn(env: Env): Core {
  const object = () => env.RELAY.get(env.RELAY.idFromName("relay"));
  return {
    handle: (request) => object().fetch(request),
    confirm: (agentHash) => object().confirm(agentHash),
    send: (agentHash, outgoing) => object().send(agentHash, outgoing),
    cleanup: () => object().cleanup(),
  };
}

let edge: Edge | undefined;
const edgeOf = (env: Env): Edge => (edge ??= createEdge(coreIn(env)));

export default {
  async scheduled(_event: unknown, env: Env): Promise<void> {
    await edgeOf(env).cleanup();
  },
  async fetch(request: Request, env: Env): Promise<Response> {
    if (env.DOWNLOADS) {
      const download = await serveDownload(request, bucketStore(env.DOWNLOADS));
      if (download) return download;
    }
    return edgeOf(env).handle(request);
  },
};
