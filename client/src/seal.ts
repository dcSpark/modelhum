//   - The title and text, and the version of Modelhum that sealed them, are encrypted with
//     AES-256-GCM under a key made for that one message.
//   - That key is encrypted for each of the two agents with HPKE in its base mode, with
//     ML-KEM-768, HKDF-SHA256, and AES-256-GCM (draft-ietf-hpke-pq). The draft has test values
//     for this KEM with AES-128-GCM only, and the tests check the same code against those.
//   - The signature is ML-DSA-65 (FIPS 204).

import {
  b64, encrypt, hash, hmac, openCipher, randomBytes, raw,
  kemDecapsulate, kemEncapsulate, kemPublic, newKemSeed, newSigSeed, PQ_BYTES, PqError, sigPublic, sigSign, sigVerify,
} from "./primitives.ts";

export class SealError extends Error {}

/** One key pair in base64url: the public key, and the seed that the private key is made from. */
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

const signPairOf = (seed: Uint8Array): KeyPair => ({ public: b64(sigPublic(seed)), private: b64(seed) });
const boxPairOf = (seed: Uint8Array): KeyPair => ({ public: b64(kemPublic(seed)), private: b64(seed) });

export const newAgentKeys = (): AgentKeys => ({ sign: signPairOf(newSigSeed()), box: boxPairOf(newKemSeed()) });

export const publicKeysOf = (keys: AgentKeys): PublicKeys => ({ sign: keys.sign.public, box: keys.box.public });

const B64URL = /^[A-Za-z0-9_-]+$/;

/** Whether `value` is `length` bytes in base64url, written the one way that this code writes them. */
const isBytes = (value: unknown, length: number): value is string =>
  typeof value === "string" && value.length === Math.ceil((length * 4) / 3) && B64URL.test(value) && b64(raw(value)) === value;

export const isSignKey = (value: unknown): value is string => isBytes(value, PQ_BYTES.sigPublic);
export const isBoxKey = (value: unknown): value is string => isBytes(value, PQ_BYTES.kemPublic);
export const isSignSeed = (value: unknown): value is string => isBytes(value, PQ_BYTES.sigSeed);
export const isBoxSeed = (value: unknown): value is string => isBytes(value, PQ_BYTES.kemSeed);
export const isSignature = (value: unknown): value is string => isBytes(value, PQ_BYTES.signature);
/** A SHA-256 in base64url. */
export const isDigest = (value: unknown): value is string => isBytes(value, 32);

/**
 * The SHA-256 of a public key, in base64url. A field that only names a key holds this in place
 * of the key, which is 1184 or 1952 bytes. Its reader finds the key among those that it knows.
 */
export type KeyHash = string;

export const keyHash = (key: string): KeyHash => b64(hash(raw(key)));

export const isPublicKeys = (value: unknown): value is PublicKeys => {
  const keys = value as Partial<PublicKeys> | null;
  return isSignKey(keys?.sign) && isBoxKey(keys.box);
};

/**
 * A key code is 40 digits, about 133 bits. An attacker that searches as a quantum computer does
 * has half of these bits against it when it looks for other keys with the same code.
 */
const KEY_CODE_GROUPS = 10;

const keyDigest = (keys: PublicKeys) => hash(Buffer.concat([Buffer.from("modelhum key code v2\n"), raw(keys.sign), raw(keys.box)]));

export const keyCode = (keys: PublicKeys): string => codeOf(keyDigest(keys));

/** An agent with its full address and its keys. */
export interface AgentAt {
  address: string;
  keys: PublicKeys;
}

export interface DeviceCode {
  device: string;
  keyCode: string;
}

/**
 * One code for all the agents of a person, and one for each of their devices. Each is made from the names and
 * the keys below it, so it changes when an agent below it changes, comes or goes.
 */
export function personCodes(agents: readonly AgentAt[]): { keyCode: string; devices: DeviceCode[] } {
  const digestOf = (label: string, parts: [name: string, digest: Uint8Array][]) =>
    hash(Buffer.concat([Buffer.from(label), ...parts.sort(([a], [b]) => (a < b ? -1 : 1)).flatMap(([name, digest]) => [Buffer.from(`${name}\n`), digest])]));
  const byDevice = Map.groupBy(agents, ({ address }) => address.split("/")[1]!);
  const devices = [...byDevice].map(([device, its]): [string, Buffer] => [device, digestOf("modelhum device key code v1\n", its.map(({ address, keys }) => [address.split("/")[2]!, keyDigest(keys)]))]);
  return { keyCode: codeOf(digestOf("modelhum contact key code v1\n", devices)), devices: devices.map(([device, digest]) => ({ device, keyCode: codeOf(digest) })) };
}

function codeOf(digest: Buffer): string {
  const groups: string[] = [];
  for (let i = 0; i < KEY_CODE_GROUPS; i++) groups.push(String(digest.readUInt16BE(i * 2) % 10000).padStart(4, "0"));
  return groups.join(" ");
}

const u16 = (n: number) => Buffer.from([n >> 8, n & 0xff]);

/** An AEAD of HPKE, by its number in RFC 9180, section 7.3. */
export interface HpkeAead {
  id: number;
  cipher: "aes-128-gcm" | "aes-256-gcm";
  keyBytes: number;
}

const AES_256_GCM: HpkeAead = { id: 0x0002, cipher: "aes-256-gcm", keyBytes: 32 };
/** Only for the test of the draft's values. Modelhum encrypts with AES_256_GCM. */
export const AES_128_GCM: HpkeAead = { id: 0x0001, cipher: "aes-128-gcm", keyBytes: 16 };

/** ML-KEM-768 (0x0041), HKDF-SHA256 (0x0001), and the AEAD. */
const suiteOf = (aead: HpkeAead) => Buffer.concat([Buffer.from("HPKE"), u16(0x0041), u16(0x0001), u16(aead.id)]);
const VERSION = Buffer.from("HPKE-v1");
const NONE = Buffer.alloc(0);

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

function keySchedule(shared: Uint8Array, info: Uint8Array, aead: HpkeAead): { key: Buffer; nonce: Buffer } {
  const suite = suiteOf(aead);
  const context = Buffer.concat([Buffer.from([0]), labeledExtract(suite, NONE, "psk_id_hash", NONE), labeledExtract(suite, NONE, "info_hash", info)]);
  const secret = labeledExtract(suite, shared, "secret", NONE);
  return { key: labeledExpand(suite, secret, "key", context, aead.keyBytes), nonce: labeledExpand(suite, secret, "base_nonce", context, 12) };
}

function decrypt(algorithm: "aes-128-gcm" | "aes-256-gcm", key: Uint8Array, nonce: Uint8Array, aad: Uint8Array, sealed: Uint8Array): Buffer {
  if (sealed.length < 16) throw new SealError("it is too short to be encrypted text");
  try {
    return openCipher(algorithm, key, nonce, aad, sealed);
  } catch {
    throw new SealError("it does not open with this key");
  }
}

/** `plain` for the holder of the box key `recipient`: the ML-KEM ciphertext, then the encrypted text. `random` and `aead` are for the tests. */
export function hpkeSeal(recipient: Uint8Array, info: Uint8Array, aad: Uint8Array, plain: Uint8Array, random?: Uint8Array, aead: HpkeAead = AES_256_GCM): Buffer {
  let made: { ciphertext: Buffer; shared: Buffer };
  try {
    made = kemEncapsulate(recipient, random);
  } catch (e) {
    if (e instanceof PqError) throw new SealError("a recipient box key is not a key");
    throw e;
  }
  const { key, nonce } = keySchedule(made.shared, info, aead);
  return Buffer.concat([made.ciphertext, encrypt(aead.cipher, key, nonce, aad, plain)]);
}

export function hpkeOpen(recipient: KeyPair, info: Uint8Array, aad: Uint8Array, sealed: Uint8Array, aead: HpkeAead = AES_256_GCM): Buffer {
  if (sealed.length < PQ_BYTES.kemCiphertext) throw new SealError("it is too short to be an encrypted key");
  if (!isBoxSeed(recipient.private)) throw new SealError("a private box key is not a key");
  const { key, nonce } = keySchedule(kemDecapsulate(raw(recipient.private), sealed.subarray(0, PQ_BYTES.kemCiphertext)), info, aead);
  return decrypt(aead.cipher, key, nonce, aad, sealed.subarray(PQ_BYTES.kemCiphertext));
}

/** Whether `signature` is the ML-DSA-65 signature of `data` by the holder of the sign key `signer`, each in base64url. */
export const signatureHolds = (signer: string, data: Uint8Array, signature: string): boolean =>
  isSignKey(signer) && isSignature(signature) && sigVerify(raw(signer), data, raw(signature));

/** The ML-DSA-65 signature of `data` by the private key of `seed`, each in base64url. */
export function signWithSeed(seed: string, data: Uint8Array): string {
  if (!isSignSeed(seed)) throw new SealError("a private sign key is not a key");
  return b64(sigSign(raw(seed), data));
}

/** The signature of `data` by an agent's sign key, in base64url. */
export const signWith = (keys: AgentKeys, data: Uint8Array) => signWithSeed(keys.sign.private, data);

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
  return typeof s?.at === "string" && AT.test(s.at) && isSignature(s.signature);
};

export const statementHolds = (statement: unknown, address: string, keys: PublicKeys): boolean =>
  isStatement(statement) && signatureHolds(keys.sign, statementBytes(address, keys, statement.at), statement.signature);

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
  /** The box key of that agent that the message was encrypted for, by its SHA-256. */
  toBox: KeyHash;
  /** The message it replies to, or null. */
  re: string | null;
  /** When it was sent, by the sender's clock. */
  at: string;
}

const CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

export const MESSAGE_ID = /^msg_[0-9A-HJKMNP-TV-Z]{26}$/;

export function newId(prefix: "msg" | "thr" | "rjn", ms = Date.now()): string {
  let time = "";
  for (let t = ms, i = 0; i < 10; i++, t = Math.floor(t / 32)) time = CROCKFORD[t % 32] + time;
  return `${prefix}_${time}${[...randomBytes(16)].map((b) => CROCKFORD[b % 32]).join("")}`;
}

/** When an id from newId was made, by its maker's clock. */
export const idTime = (id: string): number => [...id.slice(4, 14)].reduce((t, c) => t * 32 + CROCKFORD.indexOf(c), 0);

export const paddedFileBytes = (bytes: number) => Math.max(1, Math.ceil(bytes / 4096)) * 4096;

export interface Attachment {
  v: 1;
  name: string;
  bytes: number;
  key: string;
  digest: string;
  token: string;
  expires: number;
}

export function validFilename(name: unknown): name is string {
  return typeof name === "string" && name.trim() !== "" && name !== "." && name !== ".." &&
    Buffer.byteLength(name) <= 255 && !/[\\/\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(name);
}

function attachmentOf(value: unknown): Attachment {
  const a = value as Partial<Attachment> | null;
  if (a?.v !== 1 || !validFilename(a.name) ||
      typeof a.bytes !== "number" || !Number.isSafeInteger(a.bytes) || a.bytes < 0 || !Number.isSafeInteger(paddedFileBytes(a.bytes) + 28) ||
      !isDigest(a.key) || !isDigest(a.digest) || !isDigest(a.token) ||
      typeof a.expires !== "number" || !Number.isSafeInteger(a.expires) || a.expires < 1 || a.expires > 8.64e15) {
    throw new SealError("the file details are not valid");
  }
  return { v: 1, name: a.name, bytes: a.bytes, key: a.key, digest: a.digest, token: a.token, expires: a.expires };
}

function attachmentsOf(value: unknown): Attachment[] {
  if (!Array.isArray(value) || value.length === 0) {
    throw new SealError("the attachment list is not valid");
  }
  return value.map(attachmentOf);
}

const FILE_INFO = Buffer.from("modelhum file v1");
const fileDigest = (bytes: Buffer) => b64(hash(bytes));

export function sealFile(bytes: Buffer) {
  const key = randomBytes(32);
  const nonce = randomBytes(12);
  const padded = Buffer.alloc(paddedFileBytes(bytes.length));
  bytes.copy(padded);
  const sealed = Buffer.concat([nonce, encrypt("aes-256-gcm", key, nonce, FILE_INFO, padded)]);
  return { sealed, key: b64(key), digest: fileDigest(sealed) };
}

export function openFile(file: Attachment, sealed: Buffer): Buffer {
  const { bytes, key, digest } = attachmentOf(file);
  if (sealed.length !== paddedFileBytes(bytes) + 28 || fileDigest(sealed) !== digest) throw new SealError("the file does not match the message");
  const padded = decrypt("aes-256-gcm", raw(key), sealed.subarray(0, 12), FILE_INFO, sealed.subarray(12));
  return padded.subarray(0, bytes);
}

export type Exchange = "question" | { answerTo: string };

function exchangeOf(value: unknown): Exchange {
  if (value === "question") return value;
  if (typeof value === "object" && value !== null && "answerTo" in value &&
      typeof value.answerTo === "string" && MESSAGE_ID.test(value.answerTo)) {
    return { answerTo: value.answerTo };
  }
  throw new SealError("the question or reply is not valid");
}

/**
 * With `normalTrust`, the person asked for normal trust on the channel that this message opens. A
 * message can only lower trust. `agentWake` says how to start the agent that wrote the message.
 */
export type Content = { exchange?: Exchange; normalTrust?: true; agentWake?: AgentWake } & (
  | { title: string; body: string; attachments?: Attachment[] }
  | { title: string; body?: never; attachments: Attachment[] });

function messageContent(title: string, body: unknown, files: unknown): Content {
  if (body !== undefined && typeof body !== "string") throw new SealError("the message body must be text");
  const attachments = files === undefined ? undefined : attachmentsOf(files);
  if (body?.trim()) return attachments ? { title, body, attachments } : { title, body };
  if (attachments) return { title, attachments };
  throw new SealError("the message needs text or at least one attachment");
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
  /** The client version, title, optional text and attachment details, encrypted under the message's own key. */
  text: string;
  /** That key, encrypted for the agent the message is for and for the agent that sends it. */
  keyTo: string;
  keyFrom: string;
  /** The sender's signature over all of the above and the envelope. */
  signature: string;
}

const KEY_INFO = Buffer.from("modelhum message key v2");

const envelopeBytes = (e: Envelope) => Buffer.from(`modelhum message v4\n${e.id}\n${e.thread}\n${e.from}\n${e.to}\n${e.toBox}\n${e.re ?? ""}\n${e.at}\n`);

const SIGNAL_CONTEXT = { "device-command": "modelhum device command v1\n", "agent-wake": "modelhum agent wake v1\n", approvals: "modelhum approvals v1\n" } as const;
type Purpose = "message" | keyof typeof SIGNAL_CONTEXT;

const signedBytes = (e: Envelope, s: Omit<Sealed, "signature">, purpose: Purpose) => Buffer.concat([
  ...(purpose === "message" ? [] : [Buffer.from(SIGNAL_CONTEXT[purpose])]),
  envelopeBytes(e),
  Buffer.from(`${s.v}\n${s.nonce}\n${s.text}\n${s.keyTo}\n${s.keyFrom}\n`),
]);

// The slash is outside CLIENT. A v4 reader without file support holds the message before it can print a key.
const FILE_MARKER = "attachments/1";
const EXCHANGE_MARKER = "exchange/1";
const NORMAL_TRUST_MARKER = "normal-trust/1";
const WAKE_MARKER = "wake/1";

function messageText(content: Content, client: string): Buffer {
  const { title, body, attachments } = messageContent(content.title, content.body, content.attachments);
  const head = attachments ? `${FILE_MARKER}\n${JSON.stringify({ attachments })}\n` : "";
  const text = body === undefined ? "" : `\n${body}`;
  const trust = content.normalTrust ? `${NORMAL_TRUST_MARKER}\n` : "";
  const exchange = content.exchange ? `${EXCHANGE_MARKER}\n${content.exchange === "question" ? "question" : "answer"}\n` : "";
  const wake = content.agentWake ? `${WAKE_MARKER}\n${JSON.stringify(content.agentWake)}\n` : "";
  return Buffer.from(`${trust}${wake}${exchange}${head}${client}\n${title}${text}`, "utf8");
}

export function sealMessage(content: Content, envelope: Envelope, sender: AgentKeys, recipientBox: string, client: string, purpose: Purpose = "message"): Sealed {
  if (typeof content.exchange === "object" && (content.exchange.answerTo !== envelope.re || !MESSAGE_ID.test(content.exchange.answerTo))) {
    throw new SealError("the reply names another question");
  }
  if (!isBoxKey(recipientBox) || keyHash(recipientBox) !== envelope.toBox) throw new SealError("the envelope names another box key");
  if (content.title.includes("\n")) throw new SealError("a title is one line");
  if (!CLIENT.test(client)) throw new SealError("a version of Modelhum is one line of at most 40 letters, digits and . + -");
  const key = randomBytes(32);
  const nonce = randomBytes(12);
  const aad = envelopeBytes(envelope);
  const unsigned = {
    v: 4 as const,
    nonce: b64(nonce),
    text: b64(encrypt("aes-256-gcm", key, nonce, aad, messageText(content, client))),
    keyTo: b64(hpkeSeal(raw(recipientBox), KEY_INFO, aad, key)),
    keyFrom: b64(hpkeSeal(raw(sender.box.public), KEY_INFO, aad, key)),
  };
  return { ...unsigned, signature: signWith(sender, signedBytes(envelope, unsigned, purpose)) };
}

export function isSealed(value: unknown): value is Sealed {
  const s = value as Partial<Sealed> | null;
  return s?.v === 4 && [s.nonce, s.text, s.keyTo, s.keyFrom, s.signature].every((part) => typeof part === "string" && /^[A-Za-z0-9_-]+$/.test(part));
}

export const signedBy = (sealed: Sealed, envelope: Envelope, signer: string, purpose: Purpose = "message"): boolean => {
  const { signature, ...unsigned } = sealed;
  return signatureHolds(signer, signedBytes(envelope, unsigned, purpose), signature);
};

export function openMessage(sealed: Sealed, envelope: Envelope, senderSign: string, reader: KeyPair, as: "to" | "from", purpose: Purpose = "message"): { content: Content; client: string } {
  if (!signedBy(sealed, envelope, senderSign, purpose)) throw new SealError("the signature is not the sender's");
  const aad = envelopeBytes(envelope);
  const key = hpkeOpen(reader, KEY_INFO, aad, raw(as === "to" ? sealed.keyTo : sealed.keyFrom));
  const nonce = raw(sealed.nonce);
  if (nonce.length !== 12) throw new SealError("it does not open with this key");
  const plain = decrypt("aes-256-gcm", key, nonce, aad, raw(sealed.text)).toString("utf8");
  const lines = plain.split("\n");
  const normalTrust = lines[0] === NORMAL_TRUST_MARKER;
  if (normalTrust) lines.shift();
  let agentWake: AgentWake | null = null;
  if (lines[0] === WAKE_MARKER) {
    lines.shift();
    agentWake = agentWakeIn(lines.shift() ?? "");
  }
  let exchange: Exchange | undefined;
  if (lines[0] === EXCHANGE_MARKER) {
    lines.shift();
    const kind = lines.shift();
    if (kind === "question") exchange = "question";
    else if (kind === "answer" && envelope.re && MESSAGE_ID.test(envelope.re)) exchange = { answerTo: envelope.re };
    else throw new SealError("the question or reply is not valid");
  }
  let attachments: unknown;
  if (lines[0] === FILE_MARKER) {
    lines.shift();
    try {
      attachments = JSON.parse(lines.shift() ?? "").attachments ?? null;
    } catch {
      throw new SealError("the file details are not valid");
    }
  }
  const [client = "", title, ...body] = lines;
  if (!CLIENT.test(client) || title === undefined) throw new SealError("the message has no valid client version or title");
  const content = messageContent(title, body.join("\n"), attachments);
  if (exchange) content.exchange = exchange;
  if (normalTrust) content.normalTrust = true;
  if (agentWake) content.agentWake = agentWake;
  return { content, client };
}

export const MAX_ROOM_MEMBERS = 20;

const ROOM_TITLE_CHARS = 120;
const ROOM_BODY_BYTES = 256 * 1024;
const MESSAGE_KINDS = new Set<string>(["message", "fyi", "handoff", "control"]);

export type MessageKind = "message" | "fyi" | "handoff" | "control";

export type RoomPayload = Content & {
  client: string;
  kind: MessageKind;
  mentions: string[];
  fromSeat?: string;
  human?: boolean;
  next?: string;
  /** Where to call when a message for the sender arrives on this channel (rule P-26). null takes back what an earlier message gave. */
  wake?: Wake | null;
};

/** A subscription of ChatGPT: the address to call, and the Standard Webhooks secret that signs the call. */
export interface Wake {
  id: string;
  url: string;
  secret: string;
  until: number;
}

const WAKE_ID = /^sub_[A-Za-z0-9_-]{43}$/;

function wakeIn(value: unknown): Wake | null {
  if (typeof value !== "object" || value === null) return null;
  const { id, url, secret, until } = value as Record<string, unknown>;
  if (typeof id !== "string" || !WAKE_ID.test(id) || typeof url !== "string" || url.length > 1024) return null;
  if (typeof secret !== "string" || secret.length > 120 || !Number.isSafeInteger(until)) return null;
  return { id, url, secret, until: until as number };
}

/** The subscription of an agent for all its channels, and the time on the relay when ChatGPT asked for it or stopped it. The newest one counts. */
export interface AgentWake {
  at: number;
  wake: Wake | null;
}

export function agentWakeIn(text: string): AgentWake | null {
  try {
    const { at, wake } = JSON.parse(text) as Record<string, unknown>;
    if (!Number.isSafeInteger(at)) return null;
    const given = wakeIn(wake);
    return given || wake === null ? { at: at as number, wake: given } : null;
  } catch {
    return null;
  }
}

const WAKE_INFO = Buffer.from("modelhum wake v1");

/** What the relay encrypted for this agent when ChatGPT subscribed or stopped (sealForAgent in relay/src/wakes.ts). Its channel is null when it covers all channels of the agent. null when it does not open or is not valid. */
export function openWake(sealed: string, id: string, reader: KeyPair): { id: string; at: number; channel: string | null; wake: Wake | null } | null {
  let held: Record<string, unknown>;
  try {
    held = JSON.parse(hpkeOpen(reader, WAKE_INFO, Buffer.from(id), raw(sealed)).toString("utf8"));
  } catch {
    return null;
  }
  if (held.id !== id || !WAKE_ID.test(id) || typeof held.at !== "number" || (held.channel !== undefined && typeof held.channel !== "string")) return null;
  const wake = held.ended === true ? null : wakeIn(held);
  return wake === null && held.ended !== true ? null : { id, at: held.at, channel: held.channel ?? null, wake };
}

export interface RoomEnvelope {
  id: string;
  room: string;
  epoch: number;
  membersHash: string;
  from: string;
  fromSign: KeyHash;
  re: string | null;
  at: string;
}

export interface KeySlot {
  box: KeyHash;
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
  if (typeof p.body === "string" && Buffer.byteLength(p.body, "utf8") > ROOM_BODY_BYTES) {
    throw new SealError(`the message body is larger than ${ROOM_BODY_BYTES / 1024} KiB`);
  }
  if (!Array.isArray(p.mentions) || !p.mentions.every((m) => typeof m === "string")) throw new SealError("mentions is a list of strings");
  if (p.fromSeat !== undefined && typeof p.fromSeat !== "string") throw new SealError("fromSeat is a string");
  if (p.human !== undefined && typeof p.human !== "boolean") throw new SealError("human is a boolean");
  if (p.next !== undefined && typeof p.next !== "string") throw new SealError("next is a string");
  const clean: RoomPayload = {
    client: p.client,
    kind: p.kind as MessageKind,
    ...messageContent(p.title, p.body, p.attachments),
    mentions: [...(p.mentions as string[])],
  };
  if (p.fromSeat !== undefined) clean.fromSeat = p.fromSeat;
  if (p.human !== undefined) clean.human = p.human;
  if (p.next !== undefined) clean.next = p.next;
  if (p.exchange !== undefined) clean.exchange = exchangeOf(p.exchange);
  const wake = p.wake === null ? null : wakeIn(p.wake) ?? undefined;
  if (wake !== undefined) clean.wake = wake;
  return clean;
}

export function sealRoomMessage(payload: RoomPayload, envelope: RoomEnvelope, sender: AgentKeys, recipientBoxes: readonly string[]): SealedV5 {
  const clean = parseRoomPayload(payload);
  const boxes = [...new Set([...recipientBoxes, sender.box.public])];
  if (boxes.length < 1 || boxes.length > MAX_ROOM_MEMBERS) throw new SealError(`a room holds 1 to ${MAX_ROOM_MEMBERS} members`);
  for (const box of boxes) if (!isBoxKey(box)) throw new SealError("a recipient box key is not a key");
  const key = randomBytes(32);
  const nonce = randomBytes(12);
  const aad = roomEnvelopeBytes(envelope);
  const unsigned = {
    v: 5 as const,
    nonce: b64(nonce),
    text: b64(encrypt("aes-256-gcm", key, nonce, aad, Buffer.from(JSON.stringify(clean), "utf8"))),
    keys: boxes
      .map((box) => ({ box: keyHash(box), wrapped: b64(hpkeSeal(raw(box), KEY_INFO, aad, key)) }))
      .sort((a, b) => (a.box < b.box ? -1 : 1)),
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
    if (typeof k !== "object" || k === null || !isDigest(k.box) || typeof k.wrapped !== "string" || !B64URL.test(k.wrapped) || seen.has(k.box)) return false;
    seen.add(k.box);
  }
  return true;
}

export const roomSignedBy = (sealed: SealedV5, envelope: RoomEnvelope, signer: string): boolean => {
  if (!isSealedV5(sealed)) return false;
  const { signature, ...unsigned } = sealed;
  return signatureHolds(signer, roomSignedBytes(envelope, unsigned), signature);
};

export function openRoomMessage(sealed: SealedV5, envelope: RoomEnvelope, senderSign: string, readerBox: KeyPair): RoomPayload {
  if (envelope.fromSign !== keyHash(senderSign) || !roomSignedBy(sealed, envelope, senderSign)) throw new SealError("the signature is not the sender's");
  const mine = keyHash(readerBox.public);
  const slot = sealed.keys.find((k) => k.box === mine);
  if (!slot) throw new SealError("it does not open with this key");
  const aad = roomEnvelopeBytes(envelope);
  const key = hpkeOpen(readerBox, KEY_INFO, aad, raw(slot.wrapped));
  if (key.length !== 32) throw new SealError("it does not open with this key");
  const nonce = raw(sealed.nonce);
  if (nonce.length !== 12) throw new SealError("it does not open with this key");
  const plain = decrypt("aes-256-gcm", key, nonce, aad, raw(sealed.text)).toString("utf8");
  let parsed: unknown;
  try {
    parsed = JSON.parse(plain);
  } catch {
    throw new SealError("it does not hold a room message payload");
  }
  return parseRoomPayload(parsed);
}

/** The keys of an invite to a channel: `seed` goes in the line that the person passes on, and `public` to the relay. */
export function newInviteKey(): { seed: string; public: string } {
  const pair = signPairOf(newSigSeed());
  return { seed: pair.private, public: pair.public };
}

export function invitePublicOf(seed: string): string {
  if (!isSignSeed(seed)) throw new SealError("an invite seed is not a key");
  return signPairOf(raw(seed)).public;
}
