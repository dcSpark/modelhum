// Wrangler turns an imported .sh or .ps1 file into its text (rules in wrangler.jsonc).
declare module "*.sh" {
  const text: string;
  export default text;
}

declare module "*.ps1" {
  const text: string;
  export default text;
}

// The globals of the Workers runtime that the relay uses, beside Node's.
declare class WebSocketPair {
  0: import("cloudflare:workers").HibernatableWebSocket;
  1: import("cloudflare:workers").HibernatableWebSocket;
}

declare class WebSocketRequestResponsePair {
  constructor(request: string, response: string);
}

interface ResponseInit {
  webSocket?: import("cloudflare:workers").HibernatableWebSocket;
}

declare module "cloudflare:workers" {
  export interface SqlStorageCursor {
    toArray(): Record<string, unknown>[];
  }

  /** A WebSocket of the Workers runtime, with what the hibernation API adds to it. */
  export interface HibernatableWebSocket {
    readonly readyState: number;
    accept(): void;
    send(message: string): void;
    close(code?: number, reason?: string): void;
    serializeAttachment(value: unknown): void;
    deserializeAttachment(): unknown;
  }

  export interface DurableObjectState {
    readonly id: DurableObjectId;
    readonly storage: {
      readonly sql: { exec(query: string, ...bindings: (string | number | null)[]): SqlStorageCursor };
      transactionSync<T>(closure: () => T): T;
      getAlarm(): Promise<number | null>;
      setAlarm(scheduledTime: number): Promise<void>;
    };
    waitUntil(work: Promise<unknown>): void;
    blockConcurrencyWhile<T>(work: () => Promise<T>): Promise<T>;
    acceptWebSocket(ws: HibernatableWebSocket, tags?: string[]): void;
    getWebSockets(tag?: string): HibernatableWebSocket[];
    setWebSocketAutoResponse(pair: WebSocketRequestResponsePair): void;
  }

  export abstract class DurableObject<Env = unknown> {
    protected readonly ctx: DurableObjectState;
    protected readonly env: Env;
    constructor(ctx: DurableObjectState, env: Env);
  }

  export interface DurableObjectId {
    /** The name that idFromName was given, also inside the object. */
    readonly name?: string;
    toString(): string;
  }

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
