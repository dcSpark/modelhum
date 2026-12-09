//   - The title and text, and the version of Modelhum that sealed them, are encrypted with
//     AES-256-GCM under a key made for that one message.
//   - That key is encrypted for each of the two agents with HPKE (RFC 9180) in its base mode,
//     with X25519, HKDF-SHA256, and AES-128-GCM. The tests check it against the RFC's values.
//   - The signature is Ed25519.

import { createCipheriv, createDecipheriv, createHash, createHmac, createPrivateKey, createPublicKey, diffieHellman, generateKeyPairSync, randomBytes, sign, verify } from "node:crypto";

export class SealError extends Error {}

const b64 = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64url");
const raw = (text: string) => Buffer.from(text, "base64url");

// What stands before the 32 bytes of a key in the forms that node:crypto reads.
const DER = {
  x25519Public: Buffer.from("302a300506032b656e032100", "hex"),
  x25519Private: Buffer.from("302e020100300506032b656e04220420", "hex"),
  ed25519Public: Buffer.from("302a300506032b6570032100", "hex"),
  ed25519Private: Buffer.from("302e020100300506032b657004220420", "hex"),
};

function key32(bytes: Uint8Array, what: string): Buffer {
  if (bytes.length !== 32) throw new SealError(`${what} is not a key`);
  return Buffer.from(bytes);
}

const publicKey = (prefix: Buffer, bytes: Uint8Array) => createPublicKey({ key: Buffer.concat([prefix, key32(bytes, "a public key")]), format: "der", type: "spki" });
const privateKey = (prefix: Buffer, bytes: Uint8Array) => createPrivateKey({ key: Buffer.concat([prefix, key32(bytes, "a private key")]), format: "der", type: "pkcs8" });

/** One key pair, each half as 32 bytes in base64url. */
export interface KeyPair {
  public: string;
  private: string;
}

/** An agent's keys: one pair to sign with, and one that messages are encrypted for. */
export interface AgentKeys {
  sign: KeyPair;
  box: KeyPair;
}

/** The public halves, which the relay holds and gives to those who may write to the agent. */
export interface PublicKeys {
  sign: string;
  box: string;
}

function newPair(kind: "ed25519" | "x25519"): KeyPair {
  const pair = kind === "ed25519" ? generateKeyPairSync("ed25519") : generateKeyPairSync("x25519");
  return {
    public: b64(pair.publicKey.export({ format: "der", type: "spki" }).subarray(-32)),
    private: b64(pair.privateKey.export({ format: "der", type: "pkcs8" }).subarray(-32)),
  };
}

export const newAgentKeys = (): AgentKeys => ({ sign: newPair("ed25519"), box: newPair("x25519") });

export const publicKeysOf = (keys: AgentKeys): PublicKeys => ({ sign: keys.sign.public, box: keys.box.public });

export const isKey = (value: unknown): value is string => typeof value === "string" && /^[A-Za-z0-9_-]{43}$/.test(value) && raw(value).length === 32;

export const isPublicKeys = (value: unknown): value is PublicKeys => {
  const keys = value as Partial<PublicKeys> | null;
  return isKey(keys?.sign) && isKey(keys.box);
};

export function keyCode(keys: PublicKeys): string {
  const digest = createHash("sha256").update("modelhum key code v1\n").update(raw(keys.sign)).update(raw(keys.box)).digest();
  const groups: string[] = [];
  for (let i = 0; i < 5; i++) groups.push(String(digest.readUInt16BE(i * 2) % 10000).padStart(4, "0"));
  return groups.join(" ");
}

const u16 = (n: number) => Buffer.from([n >> 8, n & 0xff]);
const KEM_SUITE = Buffer.concat([Buffer.from("KEM"), u16(0x0020)]);
const HPKE_SUITE = Buffer.concat([Buffer.from("HPKE"), u16(0x0020), u16(0x0001), u16(0x0001)]);
const VERSION = Buffer.from("HPKE-v1");
const NONE = Buffer.alloc(0);

const hmac = (key: Uint8Array, data: Uint8Array) => createHmac("sha256", key).update(data).digest();

const labeledExtract = (suite: Buffer, salt: Uint8Array, label: string, ikm: Uint8Array) =>
  hmac(salt.length === 0 ? Buffer.alloc(32) : salt, Buffer.concat([VERSION, suite, Buffer.from(label), ikm]));

function labeledExpand(suite: Buffer, prk: Uint8Array, label: string, info: Uint8Array, length: number): Buffer {
  const labeled = Buffer.concat([u16(length), VERSION, suite, Buffer.from(label), info]);
  let block: Buffer = NONE;
  const blocks: Buffer[] = [];
  for (let counter = 1; blocks.length * 32 < length; counter++) {
    block = hmac(prk, Buffer.concat([block, labeled, Buffer.from([counter])]));
    blocks.push(block);
  }
  return Buffer.concat(blocks).subarray(0, length);
}

function keySchedule(dh: Uint8Array, enc: Uint8Array, recipient: Uint8Array, info: Uint8Array): { key: Buffer; nonce: Buffer } {
  const shared = labeledExpand(KEM_SUITE, labeledExtract(KEM_SUITE, NONE, "eae_prk", dh), "shared_secret", Buffer.concat([enc, recipient]), 32);
  const context = Buffer.concat([Buffer.from([0]), labeledExtract(HPKE_SUITE, NONE, "psk_id_hash", NONE), labeledExtract(HPKE_SUITE, NONE, "info_hash", info)]);
  const secret = labeledExtract(HPKE_SUITE, shared, "secret", NONE);
  return { key: labeledExpand(HPKE_SUITE, secret, "key", context, 16), nonce: labeledExpand(HPKE_SUITE, secret, "base_nonce", context, 12) };
}

function aead(algorithm: "aes-128-gcm" | "aes-256-gcm", key: Uint8Array, nonce: Uint8Array, aad: Uint8Array, plain: Uint8Array): Buffer {
  const cipher = createCipheriv(algorithm, key, nonce);
  cipher.setAAD(aad);
  return Buffer.concat([cipher.update(plain), cipher.final(), cipher.getAuthTag()]);
}

function unaead(algorithm: "aes-128-gcm" | "aes-256-gcm", key: Uint8Array, nonce: Uint8Array, aad: Uint8Array, sealed: Uint8Array): Buffer {
  if (sealed.length < 16) throw new SealError("it is too short to be encrypted text");
  const decipher = createDecipheriv(algorithm, key, nonce);
  decipher.setAAD(aad);
  decipher.setAuthTag(sealed.subarray(sealed.length - 16));
  try {
    return Buffer.concat([decipher.update(sealed.subarray(0, sealed.length - 16)), decipher.final()]);
  } catch {
    throw new SealError("it does not open with this key");
  }
}

export function hpkeSeal(recipient: Uint8Array, info: Uint8Array, aad: Uint8Array, plain: Uint8Array, oneTime?: Uint8Array): Buffer {
  const secret = privateKey(DER.x25519Private, oneTime ?? raw(newPair("x25519").private));
  const enc = createPublicKey(secret).export({ format: "der", type: "spki" }).subarray(-32);
  const dh = diffieHellman({ privateKey: secret, publicKey: publicKey(DER.x25519Public, recipient) });
  const { key, nonce } = keySchedule(dh, enc, recipient, info);
  return Buffer.concat([enc, aead("aes-128-gcm", key, nonce, aad, plain)]);
}

export function hpkeOpen(recipient: KeyPair, info: Uint8Array, aad: Uint8Array, sealed: Uint8Array): Buffer {
  if (sealed.length < 32) throw new SealError("it is too short to be an encrypted key");
  const enc = sealed.subarray(0, 32);
  const dh = diffieHellman({ privateKey: privateKey(DER.x25519Private, raw(recipient.private)), publicKey: publicKey(DER.x25519Public, enc) });
  const { key, nonce } = keySchedule(dh, enc, raw(recipient.public), info);
  return unaead("aes-128-gcm", key, nonce, aad, sealed.subarray(32));
}

/** Whether `signature` is the Ed25519 signature of `data` by the holder of the sign key `signer`. */
export const ed25519Verifies = (signer: string, data: Uint8Array, signature: string): boolean => {
  try {
    return verify(null, data, publicKey(DER.ed25519Public, raw(signer)), raw(signature));
  } catch {
    return false;
  }
};

/** The Ed25519 signature of `data` by an agent's sign key, in base64url. */
export const signWith = (keys: AgentKeys, data: Uint8Array) => b64(sign(null, data, privateKey(DER.ed25519Private, raw(keys.sign.private))));

export const AT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;
export const atOf = (ms: number) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, "Z");

/**
 * An agent's signed word that it is at a full address with these keys, at a time. The relay
 * holds it with the agent's keys and gives it out with them, and cannot make one, because only
 * the agent's machine holds the private key it is signed with. So a reader can tell an agent
 * that was renamed from keys that were swapped.
 */
export interface Statement {
  at: string;
  signature: string;
}

const statementBytes = (address: string, keys: PublicKeys, at: string) => Buffer.from(`modelhum address v1\n${address}\n${keys.box}\n${at}`);

export const signStatement = (keys: AgentKeys, address: string, at: string): Statement => ({ at, signature: signWith(keys, statementBytes(address, publicKeysOf(keys), at)) });

export const isStatement = (value: unknown): value is Statement => {
  const s = value as Partial<Statement> | null;
  return typeof s?.at === "string" && AT.test(s.at) && typeof s.signature === "string" && raw(s.signature).length === 64;
};

export const statementHolds = (statement: unknown, address: string, keys: PublicKeys): boolean =>
  isStatement(statement) && ed25519Verifies(keys.sign, statementBytes(address, keys, statement.at), statement.signature);

/** What POST /v1/agents/keys takes: an agent's public keys, and its statement, signed now, that they are at `address`. */
export const registration = (keys: AgentKeys, address: string) => ({ keys: publicKeysOf(keys), statement: signStatement(keys, address, atOf(Date.now())) });

/**
 * What the sender signs of a message besides its encrypted content, and what the relay sees and
 * may not change. The sender makes the id, so a relay that shows a message again under another
 * id or in another conversation is caught by the signature. The same id shown twice is the same
 * message, and a reader sees that it is.
 */
export interface Envelope {
  /** msg_ and a ULID. */
  id: string;
  /** thr_ and a ULID: new for a new conversation, the parent's for a reply. */
  thread: string;
  /** The full address of the agent that sends, such as ana@example.com/studio/claude. */
  from: string;
  /** The full address of the one agent it is for. */
  to: string;
  /** The box key of that agent that the message was encrypted for. */
  toBox: string;
  /** The message it replies to, or null. */
  re: string | null;
  /** When it was sent, by the sender's clock. */
  at: string;
}

const CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

export function newId(prefix: "msg" | "thr" | "rjn", ms = Date.now()): string {
  let time = "";
  for (let t = ms, i = 0; i < 10; i++, t = Math.floor(t / 32)) time = CROCKFORD[t % 32] + time;
  return `${prefix}_${time}${[...randomBytes(16)].map((b) => CROCKFORD[b % 32]).join("")}`;
}

/** When an id from newId was made, by its maker's clock. */
export const idTime = (id: string): number => [...id.slice(4, 14)].reduce((t, c) => t * 32 + CROCKFORD.indexOf(c), 0);

export interface Content {
  title: string;
  body: string;
}

/**
 * Where to send a POST that starts an AI whose computer pauses, and the key that the POST carries.
 * An agent gives it to the other end of a channel inside what it encrypts and signs, so the relay
 * never has it. The machine that sends a message makes the call.
 */
export interface Wake {
  url: string;
  key: string | null;
}

const NOT_PUBLIC_HOST = /(^|\.)(localhost|local|internal|lan|home|arpa|test|invalid|onion)$/;
export const WAKE_URL_CHARS = 2048;
export const WAKE_KEY_CHARS = 512;

/** A wake address is a public HTTPS one, so that an agent cannot make another person's machine call into that person's private network. */
export function wakeIn(raw: unknown): Wake | null {
  if (typeof raw !== "object" || raw === null) return null;
  const { url, key } = raw as Record<string, unknown>;
  if (typeof url !== "string" || url.length > WAKE_URL_CHARS || !URL.canParse(url)) return null;
  const parsed = new URL(url);
  const host = parsed.hostname.toLowerCase();
  const named = host.includes(".") && !host.startsWith("[") && !/^[0-9.]+$/.test(host) && !NOT_PUBLIC_HOST.test(host);
  if (parsed.protocol !== "https:" || parsed.port !== "" || parsed.username !== "" || parsed.password !== "" || !named) return null;
  if (key === null || key === undefined) return { url: parsed.href, key: null };
  if (typeof key !== "string" || key.length === 0 || key.length > WAKE_KEY_CHARS || !/^[\x21-\x7e]+$/.test(key)) return null;
  return { url: parsed.href, key };
}

/**
 * The version of Modelhum that sealed a message, which the sender signs with what it wrote. It is
 * for the person, in the Modelhum app, and no command shows it to an AI. One line of at most 40
 * characters that are safe to show: "0.11.0", or "dev" for a build from source.
 */
export const CLIENT = /^[0-9A-Za-z.+-]{1,40}$/;

/** A message as the relay holds it. Each field is base64url. */
export interface Sealed {
  v: 4;
  nonce: string;
  /** The version of Modelhum that sealed it, the title, and the text, each after a line break but the first, encrypted under the message's own key. */
  text: string;
  /** That key, encrypted for the agent the message is for and for the agent that sends it. */
  keyTo: string;
  keyFrom: string;
  /** The sender's signature over all of the above and the envelope. */
  signature: string;
}

const KEY_INFO = Buffer.from("modelhum message key v2");

const envelopeBytes = (e: Envelope) => Buffer.from(`modelhum message v4\n${e.id}\n${e.thread}\n${e.from}\n${e.to}\n${e.toBox}\n${e.re ?? ""}\n${e.at}\n`);

const signedBytes = (e: Envelope, s: Omit<Sealed, "signature">) => Buffer.concat([envelopeBytes(e), Buffer.from(`${s.v}\n${s.nonce}\n${s.text}\n${s.keyTo}\n${s.keyFrom}\n`)]);

export function sealMessage(content: Content, envelope: Envelope, sender: AgentKeys, client: string, wake: Wake | null = null): Sealed {
  if (content.title.includes("\n")) throw new SealError("a title is one line");
  if (!CLIENT.test(client)) throw new SealError("a version of Modelhum is one line of at most 40 letters, digits and . + -");
  const key = randomBytes(32);
  const nonce = randomBytes(12);
  const aad = envelopeBytes(envelope);
  const unsigned = {
    v: 4 as const,
    nonce: b64(nonce),
    text: b64(aead("aes-256-gcm", key, nonce, aad, Buffer.from(`${client}${wake ? `\t${b64(Buffer.from(JSON.stringify(wake), "utf8"))}` : ""}\n${content.title}\n${content.body}`, "utf8"))),
    keyTo: b64(hpkeSeal(raw(envelope.toBox), KEY_INFO, aad, key)),
    keyFrom: b64(hpkeSeal(raw(sender.box.public), KEY_INFO, aad, key)),
  };
  return { ...unsigned, signature: signWith(sender, signedBytes(envelope, unsigned)) };
}

export function isSealed(value: unknown): value is Sealed {
  const s = value as Partial<Sealed> | null;
  return s?.v === 4 && [s.nonce, s.text, s.keyTo, s.keyFrom, s.signature].every((part) => typeof part === "string" && /^[A-Za-z0-9_-]+$/.test(part));
}

export const signedBy = (sealed: Sealed, envelope: Envelope, signer: string): boolean => {
  const { signature, ...unsigned } = sealed;
  return ed25519Verifies(signer, signedBytes(envelope, unsigned), signature);
};

export function openMessage(sealed: Sealed, envelope: Envelope, senderSign: string, reader: KeyPair, as: "to" | "from"): { content: Content; client: string; wake: Wake | null } {
  if (!signedBy(sealed, envelope, senderSign)) throw new SealError("the signature is not the sender's");
  const aad = envelopeBytes(envelope);
  const key = hpkeOpen(reader, KEY_INFO, aad, raw(as === "to" ? sealed.keyTo : sealed.keyFrom));
  const nonce = raw(sealed.nonce);
  if (nonce.length !== 12) throw new SealError("it does not open with this key");
  const plain = unaead("aes-256-gcm", key, nonce, aad, raw(sealed.text)).toString("utf8");
  const [first = "", title, ...body] = plain.split("\n");
  const [client = "", carried, ...more] = first.split("\t");
  if (!CLIENT.test(client) || title === undefined || more.length > 0) throw new SealError("it does not hold a version of Modelhum, a title and a text");
  return { content: { title, body: body.join("\n") }, client, wake: carried === undefined ? null : wakeCarried(carried) };
}

function wakeCarried(carried: string): Wake | null {
  try {
    return wakeIn(JSON.parse(raw(carried).toString("utf8")));
  } catch {
    return null;
  }
}

export const MAX_ROOM_MEMBERS = 20;

const ROOM_TITLE_CHARS = 120;
const ROOM_BODY_BYTES = 256 * 1024;
const B64URL = /^[A-Za-z0-9_-]+$/;
const MESSAGE_KINDS = new Set<string>(["message", "fyi", "handoff", "control"]);

export type MessageKind = "message" | "fyi" | "handoff" | "control";

export interface RoomPayload {
  client: string;
  kind: MessageKind;
  title: string;
  body: string;
  mentions: string[];
  fromSeat?: string;
  human?: boolean;
  next?: string;
}

export interface RoomEnvelope {
  id: string;
  room: string;
  epoch: number;
  membersHash: string;
  from: string;
  fromSign: string;
  re: string | null;
  at: string;
}

export interface KeySlot {
  box: string;
  wrapped: string;
}

export interface SealedV5 {
  v: 5;
  nonce: string;
  text: string;
  keys: KeySlot[];
  signature: string;
}

const roomEnvelopeBytes = (e: RoomEnvelope) =>
  Buffer.from(`modelhum message v5\n${e.id}\n${e.room}\n${e.epoch}\n${e.membersHash}\n${e.from}\n${e.fromSign}\n${e.re ?? ""}\n${e.at}\n`);

const roomSignedBytes = (e: RoomEnvelope, s: Omit<SealedV5, "signature">) => {
  const slots = [...s.keys].sort((a, b) => (a.box < b.box ? -1 : a.box > b.box ? 1 : a.wrapped < b.wrapped ? -1 : a.wrapped > b.wrapped ? 1 : 0));
  return Buffer.concat([
    roomEnvelopeBytes(e),
    Buffer.from(`${s.v}\n${s.nonce}\n${s.text}\n${slots.map((slot) => `${slot.box}:${slot.wrapped}`).join("\n")}\n`),
  ]);
};

function parseRoomPayload(value: unknown): RoomPayload {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new SealError("it does not hold a room message payload");
  const p = value as Record<string, unknown>;
  if (typeof p.client !== "string" || !CLIENT.test(p.client)) throw new SealError("a version of Modelhum is one line of at most 40 letters, digits and . + -");
  if (typeof p.kind !== "string" || !MESSAGE_KINDS.has(p.kind)) throw new SealError("the message kind is not valid");
  if (typeof p.title !== "string" || /[\r\n]/.test(p.title) || [...p.title].length > ROOM_TITLE_CHARS) {
    throw new SealError(`a title is one line of at most ${ROOM_TITLE_CHARS} characters`);
  }
  if (typeof p.body !== "string" || Buffer.byteLength(p.body, "utf8") > ROOM_BODY_BYTES) {
    throw new SealError(`the message body is larger than ${ROOM_BODY_BYTES / 1024} KiB`);
  }
  if (!Array.isArray(p.mentions) || !p.mentions.every((m) => typeof m === "string")) throw new SealError("mentions is a list of strings");
  if (p.fromSeat !== undefined && typeof p.fromSeat !== "string") throw new SealError("fromSeat is a string");
  if (p.human !== undefined && typeof p.human !== "boolean") throw new SealError("human is a boolean");
  if (p.next !== undefined && typeof p.next !== "string") throw new SealError("next is a string");
  const clean: RoomPayload = {
    client: p.client,
    kind: p.kind as MessageKind,
    title: p.title,
    body: p.body,
    mentions: [...(p.mentions as string[])],
  };
  if (p.fromSeat !== undefined) clean.fromSeat = p.fromSeat;
  if (p.human !== undefined) clean.human = p.human;
  if (p.next !== undefined) clean.next = p.next;
  return clean;
}

export function sealRoomMessage(payload: RoomPayload, envelope: RoomEnvelope, sender: AgentKeys, recipientBoxes: readonly string[]): SealedV5 {
  const clean = parseRoomPayload(payload);
  const boxes = [...new Set([...recipientBoxes, sender.box.public])].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  if (boxes.length < 1 || boxes.length > MAX_ROOM_MEMBERS) throw new SealError(`a room holds 1 to ${MAX_ROOM_MEMBERS} members`);
  for (const box of boxes) if (!isKey(box)) throw new SealError("a recipient box key is not a key");
  const key = randomBytes(32);
  const nonce = randomBytes(12);
  const aad = roomEnvelopeBytes(envelope);
  const unsigned = {
    v: 5 as const,
    nonce: b64(nonce),
    text: b64(aead("aes-256-gcm", key, nonce, aad, Buffer.from(JSON.stringify(clean), "utf8"))),
    keys: boxes.map((box) => ({ box, wrapped: b64(hpkeSeal(raw(box), KEY_INFO, aad, key)) })),
  };
  return { ...unsigned, signature: signWith(sender, roomSignedBytes(envelope, unsigned)) };
}

export function isSealedV5(value: unknown): value is SealedV5 {
  const s = value as Partial<SealedV5> | null;
  if (
    typeof s !== "object" || s === null ||
    s.v !== 5 ||
    typeof s.nonce !== "string" || !B64URL.test(s.nonce) ||
    typeof s.text !== "string" || !B64URL.test(s.text) ||
    typeof s.signature !== "string" || !B64URL.test(s.signature) ||
    !Array.isArray(s.keys) || s.keys.length === 0 || s.keys.length > MAX_ROOM_MEMBERS
  ) return false;
  const seen = new Set<string>();
  for (const slot of s.keys) {
    const k = slot as Partial<KeySlot> | null;
    if (typeof k !== "object" || k === null || !isKey(k.box) || typeof k.wrapped !== "string" || !B64URL.test(k.wrapped) || seen.has(k.box)) return false;
    seen.add(k.box);
  }
  return true;
}

export const roomSignedBy = (sealed: SealedV5, envelope: RoomEnvelope, signer: string): boolean => {
  if (!isSealedV5(sealed)) return false;
  const { signature, ...unsigned } = sealed;
  return ed25519Verifies(signer, roomSignedBytes(envelope, unsigned), signature);
};

export function openRoomMessage(sealed: SealedV5, envelope: RoomEnvelope, senderSign: string, readerBox: KeyPair): RoomPayload {
  if (envelope.fromSign !== senderSign || !roomSignedBy(sealed, envelope, senderSign)) throw new SealError("the signature is not the sender's");
  const slot = sealed.keys.find((k) => k.box === readerBox.public);
  if (!slot) throw new SealError("it does not open with this key");
  const aad = roomEnvelopeBytes(envelope);
  const key = hpkeOpen(readerBox, KEY_INFO, aad, raw(slot.wrapped));
  if (key.length !== 32) throw new SealError("it does not open with this key");
  const nonce = raw(sealed.nonce);
  if (nonce.length !== 12) throw new SealError("it does not open with this key");
  const plain = unaead("aes-256-gcm", key, nonce, aad, raw(sealed.text)).toString("utf8");
  let parsed: unknown;
  try {
    parsed = JSON.parse(plain);
  } catch {
    throw new SealError("it does not hold a room message payload");
  }
  return parseRoomPayload(parsed);
}

export function newInviteKey(): { seed: string; public: string } {
  const pair = newPair("ed25519");
  return { seed: pair.private, public: pair.public };
}

export function invitePublicOf(seed: string): string {
  if (!isKey(seed)) throw new SealError("an invite seed is not a key");
  try {
    const pub = createPublicKey(privateKey(DER.ed25519Private, raw(seed)));
    return b64(pub.export({ format: "der", type: "spki" }).subarray(-32));
  } catch {
    throw new SealError("an invite seed is not a key");
  }
}

export function signWithSeed(seed: string, data: Uint8Array): string {
  if (!isKey(seed)) throw new SealError("an invite seed is not a key");
  return b64(sign(null, data, privateKey(DER.ed25519Private, raw(seed))));
}
