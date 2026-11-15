// A relay that lies, in front of a real one: what a relay whose operator changed it could answer.
// Each request goes to the real relay unless `pre` answers it first, and `post` may change what
// the real relay answered. Tests point machines at `url`, so to them this is the relay.

import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { PROTOCOL_HEADER } from "./harness.ts";

/** One request, as the lying relay sees it. */
export interface Asked {
  method: string;
  /** The path with its query, such as /v1/keys?address=… */
  path: string;
  /** The bearer token, or "". */
  token: string;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  body: any;
}

export interface Lies {
  /** An answer of its own, with status 200, or undefined to ask the real relay. */
  pre?: (asked: Asked) => unknown;
  /** What to answer instead of the real relay's answer, when that was a success. */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  post?: (asked: Asked, answer: any) => unknown;
}

export function lyingRelay() {
  let lies: Lies = {};
  let real = "";
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const text = Buffer.concat(chunks).toString("utf8");
    const asked: Asked = { method: req.method!, path: req.url!, token: (req.headers.authorization ?? "").replace(/^Bearer /, ""), body: text ? JSON.parse(text) : undefined };
    let status = 200;
    let answer = lies.pre?.(asked);
    if (answer === undefined) {
      const headers: Record<string, string> = {};
      for (const [name, value] of Object.entries(req.headers)) if (typeof value === "string" && !["host", "content-length", "connection"].includes(name)) headers[name] = value;
      const up = await fetch(`${real}${req.url}`, { method: req.method, headers, body: text || undefined });
      status = up.status;
      answer = await up.json();
      if (up.ok && lies.post) answer = lies.post(asked, answer);
    }
    // A relay that lies still says that it speaks this version, as the real one does.
    res.writeHead(status, { "content-type": "application/json", ...PROTOCOL_HEADER });
    res.end(JSON.stringify(answer));
  });
  return {
    url: "",
    /** Starts in front of the relay at `target`. */
    async start(target: string): Promise<string> {
      real = target;
      await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
      this.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      return this.url;
    },
    /** From now on, until honest(), it tells these lies. */
    lie(next: Lies): void {
      lies = next;
    },
    honest(): void {
      lies = {};
    },
    stop(): void {
      server.closeAllConnections();
      server.close();
    },
  };
}
