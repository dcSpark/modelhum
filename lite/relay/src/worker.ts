// Runs the lite relay on Cloudflare Workers. One Durable Object holds the SQLite database and
// the long-polls that are waiting, so a message can wake the request that waits for it.
//
// A single object serves every account. That is enough for a pilot, and it is the first thing
// to split, by account, if the relay ever carries real traffic.

import { DurableObject, type DurableObjectNamespace, type DurableObjectState } from "cloudflare:workers";
// The installer, as text, so that the relay can serve it. Wrangler bundles it (see wrangler.jsonc).
import installScript from "../../install.sh";
import { clerkFromPublishableKey } from "./clerk.ts";
import { createRelay, type Relay, type SqlValue } from "./core.ts";

interface Env {
  RELAY: DurableObjectNamespace;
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
      version: set(env.HANDOFF_RELAY_VERSION),
      clerk: set(env.HANDOFF_CLERK_PUBLISHABLE_KEY) ? clerkFromPublishableKey(env.HANDOFF_CLERK_PUBLISHABLE_KEY!, set(env.HANDOFF_CLERK_AUDIENCE)) : undefined,
    });
  }

  fetch(request: Request): Promise<Response> {
    return this.relay.handle(request);
  }
}

export default {
  fetch(request: Request, env: Env): Promise<Response> {
    return env.RELAY.get(env.RELAY.idFromName("relay")).fetch(request);
  },
};
