import { randomBytes } from "node:crypto";
import { constants, lstatSync } from "node:fs";
import { link, mkdtemp, open, unlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { COMMAND } from "./flavor.ts";
import { accountIdFor, Exit, EXIT, out, relayHeaders, type Config } from "./lib.ts";
import { INVISIBLE, scanInbound, scanSecrets } from "./scan.ts";
import { isDigest, openFile, paddedFileBytes, sealFile, validFilename, type Attachment, type Content } from "./seal.ts";

export type Upload = () => Promise<Attachment[]>;
export type AttachmentInfo = Pick<Attachment, "name" | "bytes" | "expires">;
export type Save = "trusted" | { path: string; number?: number };

export function attachmentInfo(files: Attachment[] | undefined): AttachmentInfo[] | undefined {
  return files?.map(({ name, bytes, expires }) => ({ name, bytes, expires }));
}

async function snapshot(path: string): Promise<Buffer> {
  const invalid = () => new Exit(EXIT.refused, "cannot read this file.\nChoose a regular file that you can read.");
  try {
    if (!lstatSync(path).isFile()) throw invalid();
    const source = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
    try {
      const stat = await source.stat();
      if (!stat.isFile()) throw invalid();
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

async function request(config: Config, data: Buffer<ArrayBuffer>[] | Attachment): Promise<Response> {
  const headers = relayHeaders(config.token, accountIdFor(config.relay, config.token));
  const init: RequestInit = Array.isArray(data)
    ? {
        method: "POST",
        body: Buffer.concat(data),
        headers: { ...headers, "content-type": "application/octet-stream", "modelhum-file-sizes": data.map((file) => file.length).join(",") },
      }
    : { method: "GET", headers: { ...headers, "modelhum-file": `${data.expires}.${data.token}` } };
  const response = await fetch(`${config.relay}/v1/files`, { ...init, redirect: "error", signal: AbortSignal.timeout(60_000) });
  if (init.method === "POST" && (response.status === 413 || response.status === 429)) {
    throw await uploadRefusal(response);
  }
  if (init.method === "GET" && [404, 410].includes(response.status)) throw new Exit(EXIT.refused, "the file expired or is unavailable.\nAsk the sender to send it again.");
  if ([404, 501].includes(response.status)) throw new Exit(EXIT.refused, "this relay does not support files.\nAsk the relay operator to enable file storage.");
  if (!response.ok || response.headers.get("modelhum-protocol") !== headers["modelhum-protocol"]) throw new Error("file request failed");
  return response;
}

async function boundedBody(response: Response, limit: number): Promise<Buffer> {
  const reader = response.body?.getReader();
  if (!reader) throw new Error("missing response body");
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return Buffer.concat(chunks, size);
    if (size + value.length > limit) {
      await reader.cancel();
      throw new Error("too many bytes");
    }
    chunks.push(value);
    size += value.length;
  }
}

async function uploadRefusal(response: Response): Promise<Exit> {
  if (response.status === 429) return new Exit(EXIT.refused, "the relay refused the upload.\nTry again later.");
  let reason = "the upload is too large for this relay.";
  try {
    const { fileBytes } = JSON.parse((await boundedBody(response, 1024)).toString("utf8"));
    if (Number.isSafeInteger(fileBytes) && fileBytes > 0) {
      const mib = 1024 ** 2;
      const amount = fileBytes % mib === 0 ? `${fileBytes / mib} MiB` : `${fileBytes} bytes`;
      reason = `this relay accepts up to ${amount} per file.`;
    }
  } catch {
    // An HTTP proxy can refuse an upload before the relay replies.
  }
  return new Exit(EXIT.refused, `${reason}\nSend smaller files or fewer files.`);
}

interface PreparedFile {
  name: string;
  bytes: number;
  encrypted: ReturnType<typeof sealFile>;
}

async function upload(config: Config, files: PreparedFile[]): Promise<Attachment[]> {
  try {
    const response = await request(config, files.map((file) => file.encrypted.sealed));
    // Each receipt token uses 43 base64url characters, two quotes and a comma.
    const receipt = await boundedBody(response, 1024 + files.length * 46);
    const { tokens, expires } = JSON.parse(receipt.toString("utf8")) as { tokens?: unknown; expires?: unknown };
    if (response.status !== 201 || !Array.isArray(tokens) || tokens.length !== files.length || !tokens.every(isDigest) ||
        new Set(tokens).size !== files.length || typeof expires !== "number" || !Number.isSafeInteger(expires) || expires <= Date.now() || expires > 8.64e15) {
      throw new Error("invalid file receipt");
    }
    return files.map(({ name, bytes, encrypted: { key, digest } }, i) => ({ v: 1, name, bytes, key, digest, token: tokens[i]!, expires }));
  } catch (e) {
    if (e instanceof Exit) throw e;
    throw new Exit(EXIT.network, "the relay did not confirm the file upload.\nNo message was sent.\nTry again.");
  }
}

export async function prepareFiles(config: Config, paths: string[]): Promise<Upload> {
  const files: PreparedFile[] = [];
  for (const path of paths) {
    const name = basename(path);
    if (!validFilename(name) || name.match(INVISIBLE)) throw new Exit(EXIT.refused, "the file name is not valid.\nUse a short name with visible characters.");
    const bytes = await snapshot(path);
    const binary = bytes.includes(0);
    const secret = scanSecrets(name)[0] ?? scanSecrets(bytes.toString("utf8")).find((finding) => !binary || finding.rule !== "high-entropy");
    if (secret) throw new Exit(EXIT.refused, `file ${files.length + 1} or its name can contain a secret (${secret.rule}).\nRemove the secret and try again.`);
    files.push({ name, bytes: bytes.length, encrypted: sealFile(bytes) });
  }
  let sent: Promise<Attachment[]> | undefined;
  return () => sent ??= upload(config, files);
}

export function attachmentNotice(file: AttachmentInfo, index: number): string {
  return `Attachment ${index + 1}: ${JSON.stringify(file.name)} (${file.bytes} bytes).\nDownload before ${new Date(file.expires).toISOString()}.`;
}

export function withFileNotice(content: Content): string {
  return [content.body, ...(content.attachments ?? []).map(attachmentNotice)].filter(Boolean).join("\n\n");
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

async function checkedFile(config: Config, id: string, file: Attachment, number: number, release: boolean): Promise<Buffer> {
  const bytes = await download(config, file);
  if (!release && !bytes.includes(0) && scanInbound(bytes.toString("utf8")).length) {
    throw new Exit(EXIT.refused, `the file failed the check for unsafe text.\nNo file was saved.\n\nOnly if the person approves, run:\n  ${COMMAND} read ${id} --attachment ${number} --save <path> --release`);
  }
  return bytes;
}

async function attachmentFolder(): Promise<string> {
  try {
    return await mkdtemp(join(tmpdir(), "attachments-"));
  } catch {
    throw new Exit(EXIT.refused, "could not create a temporary folder.\nCheck the permissions for temporary files.");
  }
}

async function saveTrusted(config: Config, id: string, files: Attachment[]): Promise<void> {
  let folder: string | undefined;
  for (const [index, file] of files.entries()) {
    const number = index + 1;
    try {
      const bytes = await checkedFile(config, id, file, number, false);
      folder ??= await attachmentFolder();
      const path = join(folder, `attachment-${number}`);
      await saveNew(path, bytes);
      out(`\nSaved attachment ${number} to ${JSON.stringify(path)}.`);
    } catch (error) {
      if (!(error instanceof Exit)) throw error;
      out(`\nAttachment ${number} was not saved.\n${error.message.charAt(0).toUpperCase()}${error.message.slice(1)}`);
    }
  }
}

export async function readFileOffer(
  config: Config, id: string, files: Attachment[] | undefined, save: Save | undefined,
  { release, trusted }: { release: boolean; trusted: boolean },
): Promise<void> {
  const multiple = files && files.length > 1;
  const select = multiple ? " --attachment <number>" : "";
  if (!save || save === "trusted") {
    if (!files) return;
    if (trusted && save === "trusted") return saveTrusted(config, id, files);
    if (trusted) out(`\nTo save all attachments in a temporary folder, run:\n  ${COMMAND} read ${id} --save-trusted`);
    else out(`\nTo save an attachment after the person agrees, choose a new path and run:\n  ${COMMAND} read ${id}${select} --save <path>`);
    return;
  }
  if (!files) throw new Exit(EXIT.refused, "this message has no file.\nCheck the message ID.");
  if (multiple && save.number === undefined) {
    throw new Exit(EXIT.usage, `this message has ${files.length} attachments.\nChoose one by number:\n  ${COMMAND} read ${id}${select} --save <path>`);
  }
  const number = save.number ?? 1;
  const file = files[number - 1];
  if (!file) throw new Exit(EXIT.usage, "this attachment number is not in the message.\nCheck the list of attachments.");
  const bytes = await checkedFile(config, id, file, number, release);
  await saveNew(save.path, bytes);
  out(`\nSaved the file (${file.bytes} bytes).`);
}
