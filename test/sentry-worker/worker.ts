import { DurableObject, type DurableObjectNamespace } from "cloudflare:workers";
import { json, replyOf, reportInternalErrorsTo } from "../../relay/src/core.ts";
import { captureInternal, withSentry, withSentryObject, type SentryEnv } from "../../relay/src/sentry.ts";

reportInternalErrorsTo(captureInternal);

interface FaultCalls {
  fetch(request: Request): Promise<Response>;
  fail(): Promise<void>;
}

interface Env extends SentryEnv {
  RELAY: DurableObjectNamespace<FaultCalls>;
}

class FaultObjectBase extends DurableObject<Env> implements FaultCalls {
  async fetch(request: Request): Promise<Response> {
    const path = new URL(request.url).pathname;
    if (path === "/object-internal") {
      const reply = replyOf(new Error("an internal error in the object, for ana@acme.test"));
      return json(reply.status, reply.body);
    }
    throw new Error(`a throw in the object's fetch at ${path}, for ana@acme.test`);
  }

  async fail(): Promise<void> {
    throw new Error("a throw in the object's RPC method, for ana@acme.test");
  }
}

export const FaultObject = withSentryObject(FaultObjectBase);

const remoteOf = (e: unknown) => (e as { remote?: unknown } | null)?.remote ?? null;

/** Answers as the relay's edge does: an error is an internal error, which the Worker reports unless it came out of the object. */
async function answered(work: () => Promise<Response | void>, report = captureInternal): Promise<Response> {
  try {
    return (await work()) ?? json(200, {});
  } catch (e) {
    report(e, "worker");
    return json(500, { error: "internal", remote: remoteOf(e) });
  }
}

const withoutRemoteMark = (e: unknown, where: string) => {
  const copy = new Error(e instanceof Error ? e.message : String(e));
  copy.stack = e instanceof Error ? e.stack : undefined;
  captureInternal(copy, where);
};

export default withSentry<Env>({
  async scheduled(): Promise<void> {},
  async fetch(request, env) {
    const path = new URL(request.url).pathname;
    const object = env.RELAY.get(env.RELAY.idFromName("faults"));
    switch (path) {
      case "/ready":
        return json(200, { ready: true });
      case "/worker-throws":
        throw new Error("a throw in the Worker's fetch, for ana@acme.test");
      case "/object-internal":
        return answered(() => object.fetch(request));
      case "/object-throws":
        return answered(() => object.fetch(request));
      case "/object-throws-unmarked":
        return answered(() => object.fetch(request), withoutRemoteMark);
      case "/object-rpc-throws":
        return answered(() => object.fail());
      default:
        return json(404, { error: "not_found" });
    }
  },
});
