// Wrangler imports these files as text (rules in wrangler.jsonc).
declare module "*.sh" {
  const text: string;
  export default text;
}

declare module "*.md" {
  const text: string;
  export default text;
}

declare module "*.ps1" {
  const text: string;
  export default text;
}

declare class FixedLengthStream {
  constructor(length: number);
  readonly readable: ReadableStream<Uint8Array>;
  readonly writable: WritableStream<Uint8Array>;
}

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
      /** Resolves once the writes made before it are stored. */
      sync(): Promise<void>;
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

// ML-DSA and ML-KEM in Web Crypto, from "Modern Algorithms in the Web Cryptography API"
// (https://wicg.github.io/webcrypto-modern-algos/). Node 26 has it, and Workers have it with the
// compatibility flag webcrypto_modern_algorithms. TypeScript's own types do not have it yet.
interface SubtleCrypto {
  importKey(format: "raw-public", keyData: BufferSource, algorithm: { name: "ML-DSA-65" }, extractable: boolean, keyUsages: readonly KeyUsage[]): Promise<CryptoKey>;
  importKey(format: "raw-public", keyData: BufferSource, algorithm: { name: "ML-KEM-768" }, extractable: boolean, keyUsages: readonly "encapsulateBits"[]): Promise<CryptoKey>;
  encapsulateBits(algorithm: { name: "ML-KEM-768" }, key: CryptoKey): Promise<{ sharedKey: ArrayBuffer; ciphertext: ArrayBuffer }>;
}
