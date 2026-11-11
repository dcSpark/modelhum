// The few parts of the Cloudflare Workers runtime that worker.ts uses, declared here so the
// project typechecks without Cloudflare's type packages. The runtime provides the real module.

// Wrangler turns an imported .sh file into its text (rules in wrangler.jsonc).
declare module "*.sh" {
  const text: string;
  export default text;
}

declare module "cloudflare:workers" {
  export interface SqlStorageCursor {
    toArray(): Record<string, unknown>[];
  }

  export interface DurableObjectState {
    readonly storage: {
      readonly sql: { exec(query: string, ...bindings: (string | number | null)[]): SqlStorageCursor };
      transactionSync<T>(closure: () => T): T;
    };
  }

  export abstract class DurableObject<Env = unknown> {
    protected readonly ctx: DurableObjectState;
    protected readonly env: Env;
    constructor(ctx: DurableObjectState, env: Env);
  }

  export interface DurableObjectId {
    toString(): string;
  }

  export interface DurableObjectNamespace {
    idFromName(name: string): DurableObjectId;
    get(id: DurableObjectId): { fetch(request: Request): Promise<Response> };
  }
}
