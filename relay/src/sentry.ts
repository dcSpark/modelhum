import * as Sentry from "@sentry/cloudflare";
import type { DurableObject, DurableObjectState } from "cloudflare:workers";
import { scrub } from "../../client/src/scrub.ts";

export interface SentryEnv {
  MODELHUM_SENTRY_DSN?: string;
  MODELHUM_SENTRY_TRACES?: string;
  MODELHUM_RELAY_VERSION?: string;
}

const DEFAULT_TRACES = 0.05;

const COLLECT_NOTHING: Sentry.CloudflareOptions["dataCollection"] = {
  userInfo: false,
  cookies: false,
  httpHeaders: false,
  httpBodies: [],
  urlQueryParams: false,
  graphQL: { document: false, variables: false },
  genAI: { inputs: false, outputs: false },
  mcp: { inputs: false, outputs: false },
  databaseQueryData: false,
  queues: false,
  stackFrameVariables: false,
  frameContextLines: 0,
};

function tracesRate(value: string | undefined): number {
  const rate = value === undefined || value === "" ? Number.NaN : Number(value);
  return rate >= 0 && rate <= 1 ? rate : DEFAULT_TRACES;
}

const scrubbedFetch: typeof fetch = (input, init) => {
  const body = init?.body;
  const kept = typeof body === "string" || body instanceof Uint8Array ? scrub(body) : null;
  if (kept === null) return Promise.reject(new Error("the scrub let no part of this envelope leave"));
  return fetch(input, { ...init, body: kept });
};

function sentryOptions(env: SentryEnv): Sentry.CloudflareOptions {
  return {
    dsn: env.MODELHUM_SENTRY_DSN || undefined,
    release: env.MODELHUM_RELAY_VERSION ? `modelhum-relay@${env.MODELHUM_RELAY_VERSION}` : undefined,
    tracesSampleRate: tracesRate(env.MODELHUM_SENTRY_TRACES),
    beforeSendLog: () => null,
    maxBreadcrumbs: 0,
    dataCollection: COLLECT_NOTHING,
    // The SDK gives each RPC call on these bindings one more argument, the trace, and only an object that
    // withSentryObject wraps removes it: https://docs.sentry.io/platforms/javascript/guides/cloudflare/features/durableobject/
    rpcTracePropagationBindings: ["RELAY", "MAILBOX", "ROOM"],
    // With no list, the SDK adds sentry-trace and baggage to each fetch, also to Clerk. A Durable Object's fetch keeps them.
    tracePropagationTargets: [],
    transportOptions: { fetch: scrubbedFetch },
  };
}

/**
 * Reports an internal error, except one that a Durable Object threw: its own wrapper reported that one.
 * Cloudflare marks an error that comes out of a Durable Object's code with `remote`:
 * https://developers.cloudflare.com/durable-objects/best-practices/error-handling/
 */
export function captureInternal(error: unknown, where: string): void {
  if (error instanceof Error && (error as Error & { remote?: unknown }).remote === true) return;
  Sentry.captureException(error, { tags: { where } });
}

interface Handler<E> {
  fetch(request: Request, env: E): Promise<Response>;
  scheduled(event: unknown, env: E): Promise<void>;
}

export const withSentry = <E extends SentryEnv>(handler: Handler<E>): Handler<E> => Sentry.withSentry(sentryOptions, handler);

export const withSentryObject = <E extends SentryEnv, O extends DurableObject<E>>(Class: new (ctx: DurableObjectState, env: E) => O) =>
  Sentry.instrumentDurableObjectWithSentry(sentryOptions, Class);
