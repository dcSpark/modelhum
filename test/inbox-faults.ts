import type { TestContext } from "node:test";
import type { IncomingMessage, Server, ServerResponse } from "node:http";
import { PROTOCOL_HEADER } from "./harness.ts";

export function interruptInbox(t: TestContext, server: Server, status: number, count: number | (() => number)) {
  const listeners = server.listeners("request") as ((req: IncomingMessage, res: ServerResponse) => void)[];
  let failures = 0;
  server.removeAllListeners("request");
  server.on("request", (req, res) => {
    if (!req.url?.startsWith("/v1/inbox?") || failures >= (typeof count === "number" ? count : count())) {
      for (const listener of listeners) listener.call(server, req, res);
      return;
    }
    failures++;
    if (status === 0) return req.socket.destroy();
    res.writeHead(status, { ...PROTOCOL_HEADER, "content-type": "application/json" });
    res.end(JSON.stringify({ error: "test_interruption" }));
  });
  t.after(() => {
    server.removeAllListeners("request");
    for (const listener of listeners) server.on("request", listener);
  });
  return () => failures;
}
