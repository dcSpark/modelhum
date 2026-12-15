import { randomBytes } from "node:crypto";
import { constants, lstatSync } from "node:fs";
import { link, open, unlink } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { COMMAND } from "./flavor.ts";
import { accountIdFor, BODY_BYTES, Exit, EXIT, out, relayHeaders, type Config } from "./lib.ts";
import { INVISIBLE, scanInbound, scanSecrets } from "./scan.ts";
import { FILE_BYTES, isDigest, openFile, paddedFileBytes, sealFile, validFilename, type Attachment, type Content } from "./seal.ts";

export type Upload = () => Promise<Attachment>;

async function snapshot(path: string): Promise<Buffer> {
  const invalid = () => new Exit(EXIT.refused, "cannot read this file.\nChoose a regular file that you can read.");
  try {
    if (!lstatSync(path).isFile()) throw invalid();
    const source = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
    try {
      const stat = await source.stat();
      if (!stat.isFile()) throw invalid();
      if (stat.size > FILE_BYTES) throw new Exit(EXIT.refused, "the file is larger than 1 MiB.\nChoose a smaller file.");
      const buffer = Buffer.alloc(stat.size + 1);
      let size = 0;
      while (size < buffer.length) {
        const { bytesRead } = await source.read(buffer, size, buffer.length - size);
        if (!bytesRead) break;
        size += bytesRead;
      }
      if (size !== stat.size) throw new Exit(EXIT.refused, "the file size changed.\nCheck the file and try again.");
      return buffer.subarray(0, size);
    } finally {
      await source.close();
    }
  } catch (e) {
    if (e instanceof Exit) throw e;
    throw invalid();
  }
}

async function request(config: Config, data: Buffer<ArrayBuffer> | Attachment): Promise<Response> {
  const headers = relayHeaders(config.token, accountIdFor(config.relay, config.token));
  const init: RequestInit = Buffer.isBuffer(data)
    ? { method: "POST", body: data, headers: { ...headers, "content-type": "application/octet-stream" } }
    : { method: "GET", headers: { ...headers, "modelhum-file": `${data.expires}.${data.token}` } };
  const response = await fetch(`${config.relay}/v1/files`, { ...init, redirect: "error", signal: AbortSignal.timeout(60_000) });
  if (init.method === "POST" && response.status === 429) throw new Exit(EXIT.refused, "this account reached the limit of 10 files today.\nTry again after midnight UTC.");
  if (init.method === "GET" && [404, 410].includes(response.status)) throw new Exit(EXIT.refused, "the file expired or is unavailable.\nAsk the sender to send it again.");
  if ([404, 501].includes(response.status)) throw new Exit(EXIT.refused, "this relay does not support files.\nAsk the relay operator to enable file storage.");
  if (!response.ok || response.headers.get("modelhum-protocol") !== headers["modelhum-protocol"]) throw new Error("file request failed");
  return response;
}

async function boundedBody(response: Response, limit: number): Promise<Buffer> {
  const reader = response.body?.getReader();
  if (!reader) throw new Error("missing response body");
  const bytes = Buffer.alloc(limit);
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return bytes.subarray(0, size);
    if (size + value.length > limit) {
      await reader.cancel();
      throw new Error("too many bytes");
    }
    bytes.set(value, size);
    size += value.length;
  }
}

async function upload(config: Config, name: string, bytes: Buffer): Promise<Attachment> {
  const { sealed, key, digest } = sealFile(bytes);
  try {
    const response = await request(config, sealed);
    const { token, expires } = JSON.parse((await boundedBody(response, 1024)).toString("utf8")) as { token?: unknown; expires?: unknown };
    if (response.status !== 201 || !isDigest(token) || typeof expires !== "number" || !Number.isSafeInteger(expires) || expires <= Date.now() || expires > 8.64e15) {
      throw new Error("invalid file receipt");
    }
    return { v: 1, name, bytes: bytes.length, key, digest, token, expires };
  } catch (e) {
    if (e instanceof Exit) throw e;
    throw new Exit(EXIT.network, "the relay did not confirm the file upload.\nNo message was sent.\nTry again.");
  }
}

export async function prepareFile(config: Config, path: string, body: string): Promise<Upload> {
  const name = basename(path);
  if (!validFilename(name) || name.match(INVISIBLE)) throw new Exit(EXIT.refused, "the file name is not valid.\nUse a short name with visible characters.");
  if (Buffer.byteLength(body) > BODY_BYTES - 1024) throw new Exit(EXIT.refused, "the file caption is larger than 255 KiB.\nMake it shorter.");
  const bytes = await snapshot(path);
  const binary = bytes.includes(0);
  const secret = scanSecrets(name)[0] ?? scanSecrets(bytes.toString("utf8")).find((finding) => !binary || finding.rule !== "high-entropy");
  if (secret) throw new Exit(EXIT.refused, `the file or its name can contain a secret (${secret.rule}).\nRemove the secret and try again.`);
  let sent: Promise<Attachment> | undefined;
  return () => sent ??= upload(config, name, bytes);
}

function fileNotice(file: Attachment): string {
  return `File: ${JSON.stringify(file.name)} (${file.bytes} bytes).\nDownload before ${new Date(file.expires).toISOString()}.`;
}

export function withFileNotice(content: Content): string {
  return content.file ? [fileNotice(content.file), content.body].filter(Boolean).join("\n\n") : content.body;
}

async function download(config: Config, file: Attachment): Promise<Buffer> {
  if (file.expires <= Date.now()) throw new Exit(EXIT.refused, "the file expired.\nAsk the sender to send it again.");
  try {
    const response = await request(config, file);
    const expected = paddedFileBytes(file.bytes) + 28;
    return openFile(file, await boundedBody(response, expected));
  } catch (e) {
    if (e instanceof Exit) throw e;
    throw new Exit(EXIT.network, "could not download and verify the file.\nNo file was saved.\nTry again.");
  }
}

async function saveNew(path: string, bytes: Buffer): Promise<void> {
  const temporary = join(dirname(path), `.modelhum-${randomBytes(16).toString("hex")}.tmp`);
  try {
    const handle = await open(temporary, "wx", 0o600);
    try {
      try {
        await handle.writeFile(bytes);
      } finally {
        await handle.close();
      }
      await link(temporary, path);
    } finally {
      await unlink(temporary);
    }
  } catch {
    throw new Exit(EXIT.refused, "could not save the file.\nChoose a new file name in a folder where you can write.");
  }
}

export async function readFileOffer(config: Config, id: string, file: Attachment | undefined, path: string | undefined, release: boolean): Promise<void> {
  if (path === undefined) {
    if (file) out(`\nTo save the file after the person agrees, choose a new path and run:\n  ${COMMAND} read ${id} --save <path>`);
    return;
  }
  if (!file) throw new Exit(EXIT.refused, "this message has no file.\nCheck the message ID.");
  const bytes = await download(config, file);
  if (!release && !bytes.includes(0) && scanInbound(bytes.toString("utf8")).length) {
    throw new Exit(EXIT.refused, `the file failed the check for unsafe text.\nNo file was saved.\n\nOnly if the person approves, run:\n  ${COMMAND} read ${id} --save <path> --release`);
  }
  await saveNew(path, bytes);
  out(`\nSaved the file (${file.bytes} bytes).`);
}
