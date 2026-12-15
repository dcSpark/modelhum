import { randomBytes } from "node:crypto";
import { DAY, HttpError, json, LIMITS, PROTOCOL, readBlob, sha256Base64Url, type Mailbox } from "./core.ts";
import type { FlavorName } from "./flavor.ts";

export const FILE_PATH = "/v1/files";

export interface AttachmentBucket {
  put(key: string, bytes: ArrayBuffer, options: { onlyIf: { etagDoesNotMatch: "*" } }): Promise<object | null>;
  get(key: string): Promise<{ body: ReadableStream<Uint8Array>; size: number } | null>;
  list(options: { prefix: string; limit: number }): Promise<{ objects: { key: string }[]; truncated: boolean }>;
  delete(keys: string[]): Promise<void>;
}

export function fileStorage(bucket: AttachmentBucket, flavor: FlavorName = "production", now = Date.now) {
  const prefix = `files-v1/${flavor}/`;
  const keyOf = async (expires: number, token: string) => `${prefix}${expires}/${await sha256Base64Url(token)}`;

  async function upload(request: Request, mailbox: Pick<Mailbox, "reserveUpload" | "refundUpload">, agent: string): Promise<Response> {
    if (request.headers.get("content-type") !== "application/octet-stream") throw new HttpError(415, "bad_file");
    const bytes = await readBlob(request, LIMITS.sealedFileBytes);
    if (bytes.size <= 28 || (bytes.size - 28) % 4096 !== 0) throw new HttpError(400, "bad_file");
    const token = randomBytes(32).toString("base64url");
    const expires = now() + LIMITS.keepDays * DAY;
    const key = await keyOf(expires, token);
    const day = await mailbox.reserveUpload(agent);
    if (day === null) throw new HttpError(429, "too_many_files", `this account reached the limit of ${LIMITS.uploadsPerDay} files today.\nTry again after midnight UTC.`);
    try {
      const stored = await bucket.put(key, await bytes.arrayBuffer(), { onlyIf: { etagDoesNotMatch: "*" } });
      if (!stored) throw new HttpError(503, "file_unavailable");
    } catch {
      await mailbox.refundUpload(day);
      throw new HttpError(503, "file_unavailable");
    }
    return json(201, { token, expires });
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
