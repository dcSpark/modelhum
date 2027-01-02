import { randomBytes } from "node:crypto";
import { DAY, HttpError, json, LIMITS, PROTOCOL, sha256Base64Url } from "./core.ts";
import type { FlavorName } from "./flavor.ts";

export const FILE_PATH = "/v1/files";

type AttachmentData = ArrayBuffer | ReadableStream<Uint8Array>;

export interface AttachmentBucket {
  put(key: string, bytes: AttachmentData, options: { onlyIf: { etagDoesNotMatch: "*" } }): Promise<object | null>;
  get(key: string): Promise<{ body: ReadableStream<Uint8Array>; size: number } | null>;
  list(options: { prefix: string; limit: number }): Promise<{ objects: { key: string }[]; truncated: boolean }>;
  delete(keys: string[]): Promise<void>;
}

async function* encryptedFiles(request: Request, lengths: number[]) {
  if (!request.body) throw new HttpError(400, "bad_file");
  const declared = request.headers.get("content-length");
  if (declared !== null) {
    const total = lengths.reduce((sum, n) => sum + n, 0);
    if (Number(declared) > total) throw new HttpError(413, "too_large");
    if (Number(declared) !== total) throw new HttpError(400, "bad_file");
  }

  const reader = request.body.getReader();
  let chunk: Uint8Array = new Uint8Array();
  async function* readFile(remaining: number) {
    while (remaining > 0) {
      while (!chunk.length) {
        const { done, value } = await reader.read();
        if (done) throw new HttpError(400, "bad_file");
        chunk = value;
      }
      const part = chunk.subarray(0, remaining);
      chunk = chunk.subarray(part.length);
      remaining -= part.length;
      yield part;
    }
  }
  try {
    for (const length of lengths) yield { length, chunks: readFile(length) };
    if (chunk.length || !(await reader.read()).done) throw new HttpError(413, "too_large");
  } finally {
    reader.releaseLock();
  }
}

async function putFile(bucket: AttachmentBucket, key: string, length: number, chunks: AsyncIterable<Uint8Array>) {
  async function put(data: AttachmentData) {
    const stored = await bucket.put(key, data, { onlyIf: { etagDoesNotMatch: "*" } });
    if (!stored) throw new Error("file already exists");
  }

  if (typeof FixedLengthStream === "undefined") {
    const file = new Uint8Array(length);
    let offset = 0;
    for await (const part of chunks) {
      file.set(part, offset);
      offset += part.length;
    }
    return put(file.buffer);
  }

  // R2 needs a stream of known length. https://developers.cloudflare.com/r2/api/workers/workers-api-reference/#r2bucket
  const { readable, writable } = new FixedLengthStream(length);
  const writer = writable.getWriter();
  async function write() {
    for await (const part of chunks) await writer.write(part);
    await writer.close();
  }
  try {
    await Promise.all([put(readable), write()]);
  } catch (error) {
    void writer.abort(error).catch(() => {});
    throw error;
  }
}

export function fileStorage(bucket: AttachmentBucket, flavor: FlavorName = "production", now = Date.now, fileBytes: number = LIMITS.fileBytes) {
  if (!Number.isSafeInteger(fileBytes + 28) || fileBytes <= 0 || fileBytes % 4096 !== 0) {
    throw new Error("The file size limit must be a positive multiple of 4096 bytes.");
  }
  const prefix = `files-v1/${flavor}/`;
  const keyOf = async (expires: number, token: string) => `${prefix}${expires}/${await sha256Base64Url(token)}`;

  async function upload(request: Request): Promise<Response> {
    if (request.headers.get("content-type") !== "application/octet-stream") throw new HttpError(415, "bad_file");
    const sizes = (request.headers.get("modelhum-file-sizes") ?? "").split(",");
    if (sizes.some((s) => !/^[1-9]\d*$/.test(s))) throw new HttpError(400, "bad_file");
    const lengths = sizes.map(Number);
    if (lengths.some((n) => n > fileBytes + 28)) throw new HttpError(413, "too_large", "", { fileBytes });
    if (lengths.some((n) => n <= 28 || (n - 28) % 4096 !== 0)) throw new HttpError(400, "bad_file");
    const expires = now() + LIMITS.keepDays * DAY;
    const tokens: string[] = [];
    const written: string[] = [];
    try {
      for await (const { length, chunks } of encryptedFiles(request, lengths)) {
        const token = randomBytes(32).toString("base64url");
        const key = await keyOf(expires, token);
        await putFile(bucket, key, length, chunks);
        written.push(key);
        tokens.push(token);
      }
    } catch (error) {
      if (written.length) await bucket.delete(written);
      if (error instanceof HttpError) throw error;
      throw new HttpError(503, "file_unavailable");
    }
    return json(201, { tokens, expires });
  }

  async function download(request: Request): Promise<Response> {
    const match = /^(\d{13})\.([A-Za-z0-9_-]{43})$/.exec(request.headers.get("modelhum-file") ?? "");
    if (!match) throw new HttpError(400, "bad_file");
    const expires = Number(match[1]);
    if (expires <= now()) throw new HttpError(410, "expired");
    const found = await bucket.get(await keyOf(expires, match[2]!));
    if (!found) throw new HttpError(404, "no_such_file");
    return new Response(found.body, { headers: {
      "content-type": "application/octet-stream",
      "content-length": String(found.size),
      "cache-control": "private, no-store",
      "x-content-type-options": "nosniff",
      [PROTOCOL.header]: PROTOCOL.version,
    } });
  }

  async function cleanup(): Promise<void> {
    const cutoff = now();
    // R2 lists keys in lexical order. The first unexpired key ends the sweep.
    for (;;) {
      const page = await bucket.list({ prefix, limit: 1000 });
      const expired = page.objects.filter(({ key }) => Number(key.slice(prefix.length).split("/")[0]) <= cutoff);
      if (expired.length) await bucket.delete(expired.map(({ key }) => key));
      if (!page.truncated || expired.length < page.objects.length || !expired.length) return;
    }
  }

  return { upload, download, cleanup };
}

export type FileStorage = ReturnType<typeof fileStorage>;
