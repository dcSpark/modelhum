import { callbackKey, callbackUrl } from "./callback.ts";
import { canonicalJson, DAY, fromBase64Url, isObj, sha256Base64Url, THREAD_ID, toBase64Url } from "./core.ts";

// MCP Events: https://developers.openai.com/plugins/build/mcp-events
//
// ChatGPT gives a callback address and a signing secret for one agent, or for one channel of it. The
// relay encrypts them for that agent and holds only the encrypted text, in memory, until the agent
// collects it. It stores nothing. The agent gives them to those who write to it, always encrypted
// for them. The machine that sends a message verifies the address and makes the call (rule P-26).
// The relay never calls it, because a Worker's traces keep the address of each fetch:
// https://developers.cloudflare.com/workers/observability/traces/

export const WAKE_EVENT = "channel.message";
const HELD_MS = 5 * 60 * 1000;
const HELD_PER_AGENT = 20;
const HELD_IN_ALL = 1000;
const SHORTEST_MS = 30 * DAY;
const LONGEST_MS = 365 * DAY;

type Fields = Record<string, unknown>;

/** An error of JSON-RPC, with the code that the caller gets. */
export class RpcError extends Error {
  readonly code: number;
  constructor(code: number, message: string) {
    super(message);
    this.code = code;
  }
}
const invalid = (message: string) => new RpcError(-32602, message);
const ARGUMENTS = "The arguments are agent, a full address, and optionally channel, a channel id.";

export const wakeEvent = (app: string, command: string) => ({
  name: WAKE_EVENT,
  description: `A new message waits for this ${app} agent. Without the argument channel, one subscription covers all channels of the agent. The event holds no part of the message. Run "${command} wake" in ChatGPT Work to get the arguments, and run it again after you subscribe.`,
  delivery: ["webhook"],
  inputSchema: {
    type: "object",
    properties: {
      agent: { type: "string", description: `The full address of the ChatGPT Work agent, as "${command} wake" prints it.` },
      channel: { type: "string", description: "A channel id, which starts with thr_. It limits the subscription to that channel." },
    },
    required: ["agent"],
    additionalProperties: false,
  },
  payloadSchema: { type: "object", properties: { channel: { type: "string" } }, required: ["channel"], additionalProperties: false },
});

const bytesOf = (text: string) => new TextEncoder().encode(text);
const joined = (...parts: Uint8Array[]) => new Uint8Array(Buffer.concat(parts));
const u16 = (n: number) => new Uint8Array([n >> 8, n & 0xff]);
const NONE = new Uint8Array(0);

async function hmac(key: Uint8Array, data: Uint8Array): Promise<Uint8Array> {
  const signer = await crypto.subtle.importKey("raw", new Uint8Array(key), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return new Uint8Array(await crypto.subtle.sign("HMAC", signer, new Uint8Array(data)));
}

/**
 * HPKE in base mode with ML-KEM-768, HKDF-SHA256 and AES-256-GCM, as hpkeSeal in
 * client/src/seal.ts, with the Web Crypto that Node and Workers share.
 */
export async function sealForAgent(boxKey: string, info: string, aad: string, plain: string): Promise<string> {
  const version = bytesOf("HPKE-v1");
  const suite = joined(bytesOf("HPKE"), u16(0x0041), u16(0x0001), u16(0x0002));
  const extract = (salt: Uint8Array, label: string, ikm: Uint8Array) => hmac(salt.length ? salt : new Uint8Array(32), joined(version, suite, bytesOf(label), ikm));
  const expand = async (secret: Uint8Array, label: string, context: Uint8Array, length: number) =>
    (await hmac(secret, joined(u16(length), version, suite, bytesOf(label), context, new Uint8Array([1])))).slice(0, length);

  const recipient = await crypto.subtle.importKey("raw-public", fromBase64Url(boxKey), { name: "ML-KEM-768" }, false, ["encapsulateBits"]);
  const { sharedKey, ciphertext } = await crypto.subtle.encapsulateBits({ name: "ML-KEM-768" }, recipient);
  const context = joined(new Uint8Array([0]), await extract(NONE, "psk_id_hash", NONE), await extract(NONE, "info_hash", bytesOf(info)));
  const secret = await extract(new Uint8Array(sharedKey), "secret", NONE);
  const key = await crypto.subtle.importKey("raw", await expand(secret, "key", context, 32), "AES-GCM", false, ["encrypt"]);
  const iv = await expand(secret, "base_nonce", context, 12);
  const sealed = await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: bytesOf(aad) }, key, bytesOf(plain));
  return toBase64Url(joined(new Uint8Array(ciphertext), new Uint8Array(sealed)));
}

export const WAKE_INFO = "modelhum wake v1";

/** The agent that a subscription names, when it is one of the person's own. */
export interface WakeAgent {
  id: string;
  address: string;
  box: string;
}

export interface Subscriber {
  /** The person and the endpoint, which the id of a subscription names. */
  principal: string;
  agentAt(address: string): WakeAgent | null;
}

interface Held {
  agent: string;
  id: string;
  sealed: string;
}

export function createWakes(now: () => number) {
  let held: Held[] = [];
  const forget = (which: (one: Held) => boolean) => {
    held = held.filter((one) => !which(one));
  };

  async function read(by: Subscriber, params: unknown) {
    if (!isObj(params) || params.name !== WAKE_EVENT) throw invalid("Unknown event.");
    const { arguments: args, delivery } = params;
    if (!isObj(args)) throw invalid(ARGUMENTS);
    const { agent, channel, ...unknown } = args;
    if (typeof agent !== "string" || Object.keys(unknown).length > 0 || ("channel" in args && !(typeof channel === "string" && THREAD_ID.test(channel)))) throw invalid(ARGUMENTS);
    if (!isObj(delivery) || delivery.mode !== "webhook") throw invalid("The delivery mode is webhook.");
    const url = callbackUrl(delivery.url);
    if (!url) throw invalid("The callback is a public https address.");
    const id = "sub_" + await sha256Base64Url(canonicalJson([by.principal, url.href, WAKE_EVENT, args]));
    return { id, agent: by.agentAt(agent), channel, url, secret: delivery.secret };
  }

  /** Only the newest ones stay, so that neither many subscriptions nor many stops fill the memory or block the next one. */
  async function hold(id: string, agent: WakeAgent, asked: Fields): Promise<void> {
    const one = { agent: agent.id, id, sealed: await sealForAgent(agent.box, WAKE_INFO, id, JSON.stringify({ id, at: now(), ...asked })) };
    forget((other) => other.agent === one.agent && other.id === id);
    held.push(one);
    const own = held.filter((other) => other.agent === one.agent);
    if (own.length > HELD_PER_AGENT) forget((other) => other === own[0]);
    if (held.length > HELD_IN_ALL) held.shift();
    // Cloudflare drops the memory of an idle object after 10 seconds, but not while a timer waits:
    // https://developers.cloudflare.com/durable-objects/concepts/durable-object-lifecycle/
    const timer: { unref?(): void } | number = setTimeout(() => forget((other) => other === one), HELD_MS);
    if (typeof timer === "object") timer.unref?.();
  }

  return {
    async subscribe(by: Subscriber, params: unknown): Promise<Fields> {
      const { id, agent, channel, url, secret } = await read(by, params);
      if (!agent) throw invalid("The signed-in person has no such agent, or its computer is not set up.");
      if (!callbackKey(secret)) throw invalid("The secret is whsec_ and the base64 of 24 to 64 bytes.");
      const ttl = (params as Fields).ttlMs;
      if (ttl !== undefined && ttl !== null && !(Number.isSafeInteger(ttl) && (ttl as number) > 0)) throw invalid("ttlMs is a number of milliseconds.");
      const until = now() + Math.min(LONGEST_MS, Math.max(SHORTEST_MS, typeof ttl === "number" ? ttl : LONGEST_MS));
      await hold(id, agent, { channel, url: url.href, secret, until });
      return { id, refreshBefore: new Date(until).toISOString(), cursor: null, truncated: false };
    },
    async unsubscribe(by: Subscriber, params: unknown): Promise<Fields> {
      const { id, agent, channel } = await read(by, params);
      if (agent) await hold(id, agent, { channel, ended: true });
      return {};
    },
    waiting: (agent: string) => held.filter((one) => one.agent === agent).map(({ id, sealed }) => ({ id, sealed })),
    collected: (agent: string, sealed: string[]) => forget((one) => one.agent === agent && sealed.includes(one.sealed)),
  };
}
