import { applySdkMetadata, captureException, createStackParser, createTransport, flush, generateTraceId, getCurrentScope, initAndBind, logger, setHttpStatus, SPAN_STATUS_ERROR, startInactiveSpan } from "@sentry/core";
import { nodeStackLineParser, ServerRuntimeClient, type ServerRuntimeClientOptions } from "@sentry/core/server";
import type { Delivered, Report, Trace } from "./telemetry.ts";

export interface Connection {
  report(said: Report): void;
  trace(trace: Trace): void;
  flush(ms: number): Promise<boolean>;
}

export interface Options {
  dsn: string;
  release: string;
  environment: string;
  rand: number;
  deliver: (url: string, body: string | Uint8Array) => Promise<Delivered>;
}

const seconds = (ms: number) => ms / 1000;

const parse = createStackParser(nodeStackLineParser());
// The source map that bun build --compile embeds names files relative to the build folder, and
// nodeStackLineParser takes a relative file for one outside the app.
const parseStack = (stack: string, skipFirstLines?: number, framesToPop?: number) => parse(stack, skipFirstLines, framesToPop).map((frame) => (frame.filename?.startsWith("client/src/") ? { ...frame, in_app: true } : frame));

export function connect(options: Options): Connection {
  let rate = 0;
  const client: ServerRuntimeClientOptions = {
    dsn: options.dsn,
    release: options.release,
    environment: options.environment,
    platform: "node",
    integrations: [],
    stackParser: parseStack,
    tracesSampler: () => rate,
    sendClientReports: false,
    dataCollection: { userInfo: false, cookies: false, httpHeaders: false, httpBodies: [], urlQueryParams: false, stackFrameVariables: false, frameContextLines: 0 },
    transport: (transport) => createTransport(transport, (request) => options.deliver(transport.url, request.body)),
  };
  applySdkMetadata(client, "core");
  initAndBind(ServerRuntimeClient, client);
  getCurrentScope().setPropagationContext({ traceId: generateTraceId(), sampleRand: options.rand });
  return {
    report(said) {
      if (said.error !== null) captureException(said.error.thrown, { tags: said.error.tags });
      logger[said.level](said.line, said.attributes);
    },
    trace(trace) {
      rate = trace.rate;
      const root = startInactiveSpan({ name: trace.name, op: "cli.command", startTime: seconds(trace.start) });
      for (const request of trace.requests) {
        const span = startInactiveSpan({ name: request.name, op: "http.client", startTime: seconds(request.start), parentSpan: root });
        if (request.status === null) span.setStatus({ code: SPAN_STATUS_ERROR, message: "internal_error" });
        else setHttpStatus(span, request.status);
        span.end(seconds(request.end));
      }
      root.end(seconds(trace.end));
    },
    flush: (ms) => flush(ms),
  };
}
