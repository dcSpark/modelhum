// Wrangler turns an imported .sh or .ps1 file into its text (rules in wrangler.jsonc).
declare module "*.sh" {
  const text: string;
  export default text;
}

declare module "*.ps1" {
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

  /** Stub is what get gives: the object's fetch, and its other public methods, each called over RPC. */
  export interface DurableObjectNamespace<Stub> {
    idFromName(name: string): DurableObjectId;
    get(id: DurableObjectId): Stub;
  }

  export interface R2Object {
    readonly size: number;
    /** The entity tag, quoted as an HTTP header wants it. */
    readonly httpEtag: string;
  }

  export interface R2ObjectBody extends R2Object {
    readonly body: ReadableStream<Uint8Array>;
  }

  export interface R2Bucket {
    head(key: string): Promise<R2Object | null>;
    get(key: string): Promise<R2ObjectBody | null>;
  }
}
