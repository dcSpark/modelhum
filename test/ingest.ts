// A stand-in for Sentry's ingest on 127.0.0.1, so that no test sends to Sentry. It keeps each
// envelope that is posted to /api/<project>/envelope/ and answers as the test says.
//
//   startIngest()                         from a test: the DSN to give the program under test,
//                                         and what it posted
//   node test/ingest.ts --port-file <file> --out <file>
//                                         as a program, for a program that a workflow starts:
//                                         writes the port, then one JSON line for each post: the
//                                         envelope, or { "problem": <why it is not one> }

import { appendFileSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { brotliDecompressSync, gunzipSync, inflateSync } from "node:zlib";

export interface Item {
  header: Record<string, unknown>;
  /** The payload as JSON, or as text when it is not JSON. */
  payload: unknown;
}

export interface Envelope {
  header: Record<string, unknown>;
  items: Item[];
}

/** Reads an envelope as Sentry's ingest does: https://develop.sentry.dev/sdk/data-model/envelopes/. It throws on one that is not. */
export function parseEnvelope(body: Uint8Array | string): Envelope {
  const bytes = typeof body === "string" ? Buffer.from(body, "utf8") : Buffer.from(body);
  let at = 0;
  const line = () => {
    const found = bytes.indexOf(10, at);
    const end = found === -1 ? bytes.length : found;
    const part = bytes.subarray(at, end);
    at = end + 1;
    return part.toString("utf8");
  };
  const object = (text: string, what: string) => {
    const parsed = JSON.parse(text) as unknown;
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) throw new Error(`the ${what} is not a JSON object: ${text}`);
    return parsed as Record<string, unknown>;
  };
  const header = object(line(), "envelope header");
  const items: Item[] = [];
  while (at < bytes.length) {
    const itemHeader = object(line(), "item header");
    let text: string;
    if (typeof itemHeader.length === "number") {
      if (at + itemHeader.length > bytes.length) throw new Error(`an item's length, ${itemHeader.length}, goes past the end of the envelope`);
      text = bytes.subarray(at, at + itemHeader.length).toString("utf8");
      at += itemHeader.length;
      if (bytes[at] === 10) at++;
    } else {
      text = line();
    }
    let payload: unknown = text;
    try {
      payload = JSON.parse(text);
    } catch {}
    items.push({ header: itemHeader, payload });
  }
  return { header, items };
}

const ENVELOPE_PATH = /^\/api\/(\d+)\/envelope\/?$/;

function decoded(request: IncomingMessage, body: Buffer): Buffer {
  switch (request.headers["content-encoding"]) {
    case "gzip": return gunzipSync(body);
    case "deflate": return inflateSync(body);
    case "br": return brotliDecompressSync(body);
    default: return body;
  }
}

/** What the ingest got in one post: an envelope, or why it could not read one. */
export type Post = Envelope | { problem: string };

export interface Ingest {
  /** A DSN for this ingest, which HANDOFF_SENTRY_DSN takes. */
  dsn: string;
  envelopes(): Envelope[];
  /** The items of every envelope, in the order they came. */
  items(): Item[];
  /** Why each post that was not an envelope could not be read. The ingest answered it 400. */
  problems(): string[];
  close(): Promise<void>;
}

/**
 * Starts an ingest. `answer` is the status it answers each envelope with, or "never" for one that
 * takes the connection and never answers.
 */
export async function startIngest({ answer = 200, kept }: { answer?: number | "never"; kept?: (post: Post) => void } = {}): Promise<Ingest> {
  const got: Post[] = [];
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      if (request.method !== "POST" || !ENVELOPE_PATH.test(new URL(request.url ?? "/", "http://ingest").pathname)) return void response.writeHead(404).end();
      let post: Post;
      try {
        post = parseEnvelope(decoded(request, Buffer.concat(chunks)));
      } catch (e) {
        post = { problem: e instanceof Error ? e.message : String(e) };
      }
      got.push(post);
      kept?.(post);
      if ("problem" in post) return void response.writeHead(400, { "content-type": "text/plain" }).end(post.problem);
      if (answer !== "never") response.writeHead(answer, { "content-type": "application/json" }).end("{}");
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  const envelopes = () => got.filter((post): post is Envelope => !("problem" in post));
  return {
    dsn: `http://public@127.0.0.1:${port}/1`,
    envelopes,
    items: () => envelopes().flatMap((envelope) => envelope.items),
    problems: () => got.flatMap((post) => ("problem" in post ? [post.problem] : [])),
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

async function main(): Promise<void> {
  const { values } = parseArgs({ options: { "port-file": { type: "string" }, out: { type: "string" } } });
  if (!values["port-file"] || !values.out) throw new Error("usage: node test/ingest.ts --port-file <file> --out <file>");
  const out = values.out;
  writeFileSync(out, "");
  const ingest = await startIngest({ kept: (post) => appendFileSync(out, `${JSON.stringify(post)}\n`) });
  writeFileSync(values["port-file"], `${new URL(ingest.dsn).port}\n`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((e: unknown) => {
    console.error(e instanceof Error ? e.message : e);
    process.exit(1);
  });
}
