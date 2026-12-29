import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { PROTOCOL_HEADER } from "./harness.ts";

export interface Asked {
  method: string;
  path: string;
  token: string;
  body: unknown;
}

/** Given in place of an answer, the connection breaks: from pre before the relay gets the request, and from post after. */
export const LOST = Symbol("lost");

export interface Lies {
  pre?: (asked: Asked) => unknown;
  post?: (asked: Asked, answer: Record<string, unknown>) => unknown;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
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
      if (up.ok && lies.post) {
        assert.ok(isRecord(answer));
        answer = await lies.post(asked, answer);
      }
    }
    if (answer === LOST) return void req.socket.destroy();
    res.writeHead(status, { "content-type": "application/json", ...PROTOCOL_HEADER });
    res.end(JSON.stringify(answer));
  });
  // It passes on no socket, as a network that blocks them.
  server.on("upgrade", (_req, socket) => socket.destroy());
  return {
    url: "",
    async start(target: string): Promise<string> {
      real = target;
      await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
      this.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      return this.url;
    },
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
