// The part of RFC 6455 that a watcher's socket needs in the container, where Node has no
// WebSocket server: the handshake, text frames from the relay, and the client's masked text, ping,
// pong and close frames. https://www.rfc-editor.org/rfc/rfc6455

import { createHash } from "node:crypto";
import type { IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";
import { socketRefusal, type AccountId, type Watcher, type Watchers } from "./core.ts";

const ACCEPT_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";

/** The largest frame that the relay takes from a client, which sends "ping" and little else. */
export const LARGEST_FRAME = 4 * 1024;

const OPCODE = { continuation: 0x0, text: 0x1, binary: 0x2, close: 0x8, ping: 0x9, pong: 0xa } as const;

/** The close codes of RFC 6455, section 7.4.1, that the relay sends. */
export const CLOSE = { normal: 1000, protocol: 1002, unsupported: 1003, notText: 1007, tooLarge: 1009 } as const;

/** The codes that a close frame may hold (RFC 6455, section 7.4, and IANA's registry). 1004 is reserved, and 1005, 1006 and 1015 are never sent. */
const SENDABLE_CODE = (code: number) => (code >= 1000 && code <= 1003) || (code >= 1007 && code <= 1014) || (code >= 3000 && code <= 4999);

/** How much the relay holds for a client that does not read, beyond what the system buffers, before it closes the socket. */
const LARGEST_UNSENT = 64 * 1024;

/** How long the relay waits for the client's close frame after its own. */
const CLOSE_WAIT_MS = 5000;

/** The key of a WebSocket handshake, or null when the request is not one (RFC 6455, section 4.2.1). */
export function handshakeKey(req: IncomingMessage): string | null {
  const key = req.headers["sec-websocket-key"];
  const ok = req.method === "GET" && req.headers.upgrade?.toLowerCase() === "websocket" && req.headers["sec-websocket-version"] === "13" && typeof key === "string";
  return ok && Buffer.from(key, "base64").length === 16 ? key : null;
}

export interface ServerSocket {
  send(text: string): void;
  close(code: number, reason: string): void;
}

type Frame = { opcode: number; payload: Buffer; size: number } | { refuse: number; reason: string } | null;

/** The first frame in data, null while it has not all arrived. */
function readFrame(data: Buffer): Frame {
  if (data.length < 2) return null;
  const [first, second] = [data[0]!, data[1]!];
  const opcode = first & 0x0f;
  if ((first & 0x70) !== 0) return { refuse: CLOSE.protocol, reason: "no extension is agreed" };
  if ((second & 0x80) === 0) return { refuse: CLOSE.protocol, reason: "a client masks each frame" };
  if ((first & 0x80) === 0 || opcode === OPCODE.continuation) return { refuse: CLOSE.unsupported, reason: "the relay takes no fragmented frames" };
  let length = second & 0x7f;
  let offset = 2;
  if (length === 126) {
    if (data.length < 4) return null;
    length = data.readUInt16BE(2);
    offset = 4;
  } else if (length === 127) {
    if (data.length < 10) return null;
    length = data.readBigUInt64BE(2) > BigInt(LARGEST_FRAME) ? LARGEST_FRAME + 1 : Number(data.readBigUInt64BE(2));
    offset = 10;
  }
  if (length > LARGEST_FRAME) return { refuse: CLOSE.tooLarge, reason: "a frame holds at most 4 KiB" };
  if (opcode >= OPCODE.close && length > 125) return { refuse: CLOSE.protocol, reason: "a control frame holds at most 125 bytes" };
  if (data.length < offset + 4 + length) return null;
  const mask = data.subarray(offset, offset + 4);
  const payload = Buffer.alloc(length);
  for (let i = 0; i < length; i++) payload[i] = data[offset + 4 + i]! ^ mask[i & 3]!;
  return { opcode, payload, size: offset + 4 + length };
}

function frame(opcode: number, payload: Buffer): Buffer {
  const length = payload.length;
  if (length < 126) return Buffer.concat([Buffer.from([0x80 | opcode, length]), payload]);
  if (length < 65536) return Buffer.concat([Buffer.from([0x80 | opcode, 126, length >> 8, length & 0xff]), payload]);
  const header = Buffer.alloc(10);
  header[0] = 0x80 | opcode;
  header[1] = 127;
  header.writeBigUInt64BE(BigInt(length), 2);
  return Buffer.concat([header, payload]);
}

/**
 * Answers a handshake with 101 and runs the socket. A text frame "ping" is answered "pong", as
 * Cloudflare's auto response does, and any other text or binary frame is let go, as the mailbox
 * object does. ended runs once, when the socket is gone.
 */
export function openSocket(socket: Duplex, head: Buffer, key: string, ended: () => void): ServerSocket {
  const accept = createHash("sha1").update(key + ACCEPT_GUID).digest("base64");
  socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
  let closing = false;
  let gone = false;
  const end = () => {
    if (gone) return;
    gone = true;
    ended();
  };
  const write = (opcode: number, payload: Buffer) => {
    if (socket.destroyed || !socket.writable) return;
    // A client that reads nothing would get no close frame either.
    if (socket.writableLength > LARGEST_UNSENT) return void socket.destroy();
    socket.write(frame(opcode, payload));
  };
  // At most one frame that has not all arrived: a frame over LARGEST_FRAME is refused by its header.
  let pending: Buffer = Buffer.alloc(0);
  const close = (code: number, reason: string, echo?: Buffer) => {
    if (closing) return;
    closing = true;
    socket.pause();
    pending = Buffer.alloc(0);
    const body = echo ?? Buffer.concat([Buffer.from([code >> 8, code & 0xff]), Buffer.from(reason).subarray(0, 123)]);
    write(OPCODE.close, body);
    socket.end();
    setTimeout(() => socket.destroy(), CLOSE_WAIT_MS).unref();
    end();
  };
  const text = new TextDecoder("utf-8", { fatal: true });
  /** Answers the client's close frame with its code, or refuses a frame that RFC 6455, section 5.5.1, does not allow. */
  const answerClose = (payload: Buffer) => {
    if (payload.length === 0) return close(CLOSE.normal, "", payload);
    if (payload.length < 2 || !SENDABLE_CODE(payload.readUInt16BE(0))) return close(CLOSE.protocol, "a close frame starts with a code that may be sent");
    try {
      text.decode(payload.subarray(2));
    } catch {
      return close(CLOSE.notText, "a close reason is UTF-8");
    }
    close(CLOSE.normal, "", payload.subarray(0, 2));
  };

  socket.on("data", (chunk: Buffer) => {
    if (closing) return;
    pending = pending.length === 0 ? chunk : Buffer.concat([pending, chunk]);
    while (!closing) {
      const read = readFrame(pending);
      if (read === null) return;
      if ("refuse" in read) return close(read.refuse, read.reason);
      pending = pending.subarray(read.size);
      if (read.opcode === OPCODE.text) {
        let said: string;
        try {
          said = text.decode(read.payload);
        } catch {
          return close(CLOSE.notText, "a text frame is UTF-8");
        }
        if (said === "ping") write(OPCODE.text, Buffer.from("pong"));
      } else if (read.opcode === OPCODE.ping) {
        write(OPCODE.pong, read.payload);
      } else if (read.opcode === OPCODE.close) {
        return answerClose(read.payload);
      } else if (read.opcode !== OPCODE.pong && read.opcode !== OPCODE.binary) {
        return close(CLOSE.protocol, "the relay knows no such opcode");
      }
    }
  });
  // Node's HTTP server keeps a connection half open after the client's FIN, so a client that
  // went away without a close frame would hold its watcher until a write to it failed.
  socket.on("end", () => socket.destroy());
  socket.on("close", end);
  socket.on("error", () => socket.destroy());
  if (socket.destroyed) end();
  if (head.length > 0) socket.emit("data", head);
  return { send: (said) => write(OPCODE.text, Buffer.from(said)), close: (code, reason) => close(code, reason) };
}

/** The sockets of the watchers in the container, by account. */
export interface SocketWatchers extends Watchers {
  /** The socket request that a mailbox took with this response, which waits for its socket. */
  taken(response: Response): ((socket: Duplex, head: Buffer, key: string) => void) | undefined;
}

export function socketWatchers(): SocketWatchers {
  const byOwner = new Map<AccountId, Set<Watcher>>();
  const waiting = new WeakMap<Response, (socket: Duplex, head: Buffer, key: string) => void>();
  return {
    open(owner, _agent, tokenHash) {
      const set = byOwner.get(owner) ?? new Set<Watcher>();
      byOwner.set(owner, set);
      let open: ServerSocket | null = null;
      const beforeHandshake: ((socket: ServerSocket) => void)[] = [];
      const leave = () => {
        set.delete(watcher);
        if (set.size === 0 && byOwner.get(owner) === set) byOwner.delete(owner);
      };
      const watcher: Watcher = {
        tokenHash,
        sent: null,
        send: (text) => (open ? open.send(text) : beforeHandshake.push((socket) => socket.send(text))),
        close: (code, reason) => {
          leave();
          if (open) open.close(code, reason);
          else beforeHandshake.push((socket) => socket.close(code, reason));
        },
      };
      set.add(watcher);
      const response = new Response(null, { status: 204 });
      waiting.set(response, (socket, head, key) => {
        open = openSocket(socket, head, key, leave);
        for (const step of beforeHandshake.splice(0)) step(open);
      });
      return { response, watcher };
    },
    of: (owner) => byOwner.get(owner) ?? [],
    taken: (response) => waiting.get(response),
  };
}

/** Gives an upgrade request the relay's answer: the socket that its mailbox took, or a socket that closes at once with the refusal's code. */
export async function answerUpgrade(watchers: SocketWatchers, response: Response, socket: Duplex, head: Buffer, key: string): Promise<void> {
  const taken = watchers.taken(response);
  if (taken) return taken(socket, head, key);
  const { code, reason } = await socketRefusal(response);
  openSocket(socket, head, key, () => {}).close(code, reason);
}
