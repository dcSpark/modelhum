import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { callbackKey, callbackUrl } from "../../relay/src/callback.ts";
import { api, harness, home, RelayError, withLock, writeAtomic, type Config } from "./lib.ts";
import { postPublic, type Post } from "./public-post.ts";
import { keyHash, openWake, type KeyHash, type RoomEnvelope, type RoomPayload, type Wake } from "./seal.ts";

/** What an agent of this machine gives to the other members of a channel. null says that it has no wake there now. */
interface Mine {
  owner: KeyHash;
  channel: string;
  at: number;
  wake: Wake | null;
  /** Whether a message took it to the other members. */
  told: boolean;
}

/** What another member of a channel gave, with the place in the channel of the message that carried it. */
interface Peer {
  channel: string;
  sign: KeyHash;
  seq: number;
  wake: Wake | null;
  /** The address that answered this machine's challenge. No event goes to another one. */
  verified?: string;
  /** Whether a call showed that this wake does not work. Each message of the member carries it again, so it stays off until it changes. */
  gone?: boolean;
}

interface Stored {
  mine: Mine[];
  peers: Peer[];
}

const file = () => join(home(), "wake.json");

function load(): Stored {
  const empty: Stored = { mine: [], peers: [] };
  return existsSync(file()) ? { ...empty, ...(JSON.parse(readFileSync(file(), "utf8")) as Partial<Stored>) } : empty;
}

const change = (work: (stored: Stored) => void): Promise<void> =>
  withLock(join(home(), "wake.lock"), () => {
    const stored = load();
    work(stored);
    writeAtomic(file(), `${JSON.stringify(stored, null, 2)}\n`);
  });

const same = (a: Wake | null | undefined, b: Wake | null) => JSON.stringify(a) === JSON.stringify(b);
const ownerOf = (config: Config) => keyHash(config.keys.sign.public);
const mineIn = (stored: Stored, config: Config, channel: string) => stored.mine.find((m) => m.owner === ownerOf(config) && m.channel === channel);
const peerIn = (stored: Stored, channel: string, sign: KeyHash) => stored.peers.find((p) => p.channel === channel && p.sign === sign);

export const myWake = (config: Config, channel: string): Pick<Mine, "wake" | "told"> | undefined => mineIn(load(), config, channel);

/** Takes what ChatGPT asked of the relay for this agent, which the relay holds encrypted until now (rule P-26). */
export async function collectWakes(config: Config): Promise<void> {
  if (harness() !== "chatgpt-work") return;
  let held: { id: string; sealed: string }[];
  try {
    held = (await api<{ wakes: { id: string; sealed: string }[] }>(config.relay, "GET", "/v1/wakes", { token: config.token })).wakes;
  } catch (e) {
    if (e instanceof RelayError && e.status === 404) return;
    throw e;
  }
  if (held.length === 0) return;
  const opened = held.flatMap(({ id, sealed }) => openWake(sealed, id, config.keys.box) ?? []).sort((a, b) => a.at - b.at);
  await change((stored) => {
    for (const { id, at, channel, wake } of opened) {
      const known = mineIn(stored, config, channel);
      if (wake === null && known?.wake?.id !== id) continue;
      if (known && known.at > at) continue;
      stored.mine = [...stored.mine.filter((m) => m !== known), { owner: ownerOf(config), channel, at, wake, told: false }];
    }
  });
  await api(config.relay, "POST", "/v1/wakes/collected", { token: config.token, body: { sealed: held.map(({ sealed }) => sealed) } });
}

export async function toldWake(config: Config, channel: string, wake: Wake | null): Promise<void> {
  const untold = (m: Mine | undefined) => m !== undefined && !m.told && same(m.wake, wake);
  if (!untold(mineIn(load(), config, channel))) return;
  await change((stored) => {
    const mine = mineIn(stored, config, channel);
    if (untold(mine)) mine!.told = true;
  });
}

/** Keeps what opened messages of other members carried. The last message of a member in the channel decides. */
export async function learnWakes(config: Config, channel: string, opened: readonly { seq: number; envelope: RoomEnvelope; payload: RoomPayload }[]): Promise<void> {
  const carried = opened.flatMap(({ seq, envelope, payload }) =>
    payload.wake === undefined || envelope.fromSign === ownerOf(config) ? [] : [{ sign: envelope.fromSign, seq, wake: payload.wake }]);
  const newer = (stored: Stored) => carried.filter(({ sign, seq }) => seq > (peerIn(stored, channel, sign)?.seq ?? 0));
  if (newer(load()).length === 0) return;
  await change((stored) => {
    for (const { sign, seq, wake } of newer(stored)) {
      const known = peerIn(stored, channel, sign);
      stored.peers = [...stored.peers.filter((p) => p !== known), { channel, sign, seq, wake, verified: known?.verified, gone: known?.gone && same(known.wake, wake) }];
    }
  });
}

const RETRY_MS = [1_000, 3_000];
const LONGEST_MS = 15_000;
const GONE = 410;

const loggedPost: Post = async (url, headers, body) => {
  appendFileSync(process.env.MODELHUM_WAKE_LOG!, `${JSON.stringify({ url: url.href, headers, body })}\n`);
  return { status: Number(process.env.MODELHUM_WAKE_ANSWER ?? 200), text: JSON.stringify({ challenge: JSON.parse(body).challenge }) };
};

/** One call, signed as Standard Webhooks and tried again with the same id when the failure can pass. */
async function call(url: URL, key: Uint8Array, wake: Wake, id: string, body: string, until: number, post: Post): Promise<{ status: number; text: string }> {
  for (let tries = 0; ; tries++) {
    const at = String(Math.floor(Date.now() / 1000));
    const signature = createHmac("sha256", key).update(`${id}.${at}.${body}`).digest("base64");
    const headers = {
      "content-type": "application/json", "user-agent": "modelhum", "webhook-id": id, "webhook-timestamp": at,
      "webhook-signature": `v1,${signature}`, "x-mcp-subscription-id": wake.id,
    };
    const answer = await post(url, headers, body).catch(() => ({ status: 0, text: "" }));
    const passing = answer.status === 0 || answer.status === 429 || answer.status >= 500;
    const wait = RETRY_MS[tries];
    if (!passing || wait === undefined || Date.now() + wait > until) return answer;
    await new Promise((resolve) => setTimeout(resolve, wait));
  }
}

function echoes(text: string, challenge: string): boolean {
  try {
    const echoed = Buffer.from(String((JSON.parse(text) as { challenge?: unknown } | null)?.challenge));
    return echoed.length === challenge.length && timingSafeEqual(echoed, Buffer.from(challenge));
  } catch {
    return false;
  }
}

const accepted = (status: number) => status >= 200 && status < 300;
const failed = (status: number) => (status === 0 ? "got no answer" : `failed with status ${status}`);

/**
 * Tells ChatGPT that a message waits on the channel, and nothing of the message. The address first
 * proves with a challenge that it takes such calls, so a member cannot give the address of somebody
 * else: https://developers.openai.com/plugins/build/mcp-events
 */
async function start({ channel, wake, verified }: Peer & { wake: Wake }, post: Post): Promise<{ failure: string | null; verified: boolean; gone: boolean }> {
  const url = callbackUrl(wake.url);
  const key = callbackKey(wake.secret);
  if (!url || !key) return { failure: "has no valid address", verified: false, gone: true };
  const until = Date.now() + LONGEST_MS;
  if (verified !== wake.url) {
    const challenge = randomBytes(32).toString("base64url");
    const answer = await call(url, key, wake, `msg_verification_${randomBytes(16).toString("hex")}`, JSON.stringify({ type: "verification", challenge }), until, post);
    if (!accepted(answer.status)) return { failure: failed(answer.status), verified: false, gone: answer.status === GONE };
    if (!echoes(answer.text, challenge)) return { failure: "got a wrong answer", verified: false, gone: true };
  }
  const eventId = `evt_${randomBytes(16).toString("hex")}`;
  const body = JSON.stringify({ eventId, name: "channel.message", timestamp: new Date().toISOString(), data: { channel }, cursor: null });
  const { status } = await call(url, key, wake, eventId, body, until, post);
  return { failure: accepted(status) ? null : failed(status), verified: true, gone: status === GONE };
}

const works = (peer: Peer | undefined): peer is Peer & { wake: Wake } => !!peer?.wake && !peer.gone && peer.wake.until > Date.now();

export const hasWake = (channel: string, sign: string): boolean => works(peerIn(load(), channel, keyHash(sign)));

/** Starts the members that gave a wake on this channel. `signs` are the sign keys of the members that the message is to wake. */
export async function wakeMembers(channel: string, signs: readonly string[], post: Post = process.env.MODELHUM_WAKE_LOG ? loggedPost : postPublic): Promise<{ sign: string; failure: string | null }[]> {
  const stored = load();
  const called = await Promise.all(
    [...new Set(signs)].map(async (sign) => {
      const peer = peerIn(stored, channel, keyHash(sign));
      if (!works(peer)) return null;
      return { sign, wake: peer.wake, known: peer.verified, ...(await start(peer, post)) };
    }),
  );
  const made = called.filter((c) => c !== null);
  const news = made.filter((c) => c.gone || (c.verified && c.known !== c.wake.url));
  if (news.length > 0) {
    await change((now) => {
      for (const { sign, wake, gone } of news) {
        const peer = peerIn(now, channel, keyHash(sign));
        // Another process can learn a newer subscription, with the same address, while a call runs.
        if (!peer || !same(peer.wake, wake)) continue;
        if (gone) peer.gone = true;
        else peer.verified = wake.url;
      }
    });
  }
  return made.map(({ sign, failure }) => ({ sign, failure }));
}
