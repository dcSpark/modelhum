import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { callbackKey, callbackUrl } from "../../relay/src/callback.ts";
import { api, Exit, EXIT, harness, home, identities, loadStored, logFailure, out, settle, RelayError, withLock, writeAtomic, type Config } from "./lib.ts";
import { admitBatch, type WakeBucket } from "./wake-bucket.ts";
import { wakeLimit, type WakeLimit } from "./wake-limit.ts";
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

interface WakeState {
  bucket?: WakeBucket;
  pending?: { owner: KeyHash; seq: number };
}

/** What another member of a channel gave, with the place in the channel of the message that carried it. */
interface Peer extends WakeState {
  channel: string;
  sign: KeyHash;
  seq: number;
  wake: Wake | null;
  /** The address that answered this machine's challenge. No event goes to another one. */
  verified?: string;
  /** Whether a call showed that this wake does not work. Each message of the member carries it again, so it stays off until it changes. */
  gone?: boolean;
}

/** The sender sets these routes locally. A message cannot register a target. */
interface LocalTarget {
  owner: KeyHash;
  channel: string;
  address: string;
  sign: KeyHash;
}

interface GrokRoutine extends LocalTarget, WakeState {
  url: string;
  key: string;
}

interface ClaudeSession extends LocalTarget, WakeState {
  session: string;
  queued?: boolean;
}

interface Stored {
  mine: Mine[];
  peers: Peer[];
  grok?: GrokRoutine[];
  claude?: ClaudeSession[];
}

const file = () => join(home(), "wake.json");

function load(): Stored {
  const empty: Stored = { mine: [], peers: [] };
  return existsSync(file()) ? { ...empty, ...(JSON.parse(readFileSync(file(), "utf8")) as Partial<Stored>) } : empty;
}

const change = <T>(work: (stored: Stored) => T): Promise<T> =>
  withLock(join(home(), "wake.lock"), () => {
    const stored = load();
    const result = work(stored);
    writeAtomic(file(), `${JSON.stringify(stored, null, 2)}\n`);
    return result;
  }, true);

const same = (a: Wake | null | undefined, b: Wake | null) => JSON.stringify(a) === JSON.stringify(b);
const ownerOf = (config: Config) => keyHash(config.keys.sign.public);
const mineIn = (stored: Stored, config: Config, channel: string) => stored.mine.find((m) => m.owner === ownerOf(config) && m.channel === channel);
const peerIn = (stored: Stored, channel: string, sign: KeyHash) => stored.peers.find((p) => p.channel === channel && p.sign === sign);
const grokIn = (stored: Stored, owner: KeyHash, channel: string, sign: KeyHash) =>
  stored.grok?.find((g) => g.owner === owner && g.channel === channel && g.sign === sign);

const claudeIn = (stored: Stored, owner: KeyHash, channel: string, sign: KeyHash) =>
  stored.claude?.find((c) => c.owner === owner && c.channel === channel && c.sign === sign);

function grokUrl(raw: string): URL | null {
  const url = callbackUrl(raw);
  // The Webhook POST URL in Grok Bot's personal routine. https://docs.grok.com/grok-bot/routine-triggers
  if (!url || url.origin !== "https://api2.cursor.sh" || url.href !== url.origin + url.pathname || raw !== url.href) return null;
  return /^\/automations\/webhook\/[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(url.pathname) ? url : null;
}

export async function setGrokRoutine(config: Config, channel: string, address: string, input: { sign: string; url: string; key: string } | null): Promise<void> {
  const owner = ownerOf(config);
  if (input && (!grokUrl(input.url) || !/^[A-Za-z0-9._~+\/-]{16,512}={0,2}$/.test(input.key))) {
    throw new Exit(EXIT.usage, "The Grok Bot webhook URL or key is invalid.\n\nCopy the POST URL and key from the routine in Grok Bot.");
  }
  await change((stored) => {
    const sign = input && keyHash(input.sign);
    stored.grok = (stored.grok ?? []).filter((g) => g.owner !== owner || g.channel !== channel || (g.address !== address && g.sign !== sign));
    if (input && sign) stored.grok.push({ owner, channel, address, sign, url: input.url, key: input.key });
  });
}

export async function setClaudeSession(config: Config, channel: string, address: string, input: { sign: string; session: string } | null): Promise<void> {
  const owner = ownerOf(config);
  await change((stored) => {
    const sign = input && keyHash(input.sign);
    const routes = stored.claude ?? [];
    const previous = sign && claudeIn(stored, owner, channel, sign);
    if (input && previous && previous.session === input.session && previous.address === address) return;
    stored.claude = routes.filter((r) => r.owner !== owner || r.channel !== channel || (r.address !== address && r.sign !== sign));
    if (input && sign) stored.claude.push({ owner, channel, address, sign, session: input.session });
  });
}

export async function queueClaudeNotice(config: Config, channel: string, address: string, sign: string): Promise<void> {
  try {
    const owner = ownerOf(config);
    const hash = keyHash(sign);
    if (!claudeIn(load(), owner, channel, hash)) return;
    await change((stored) => {
      const target = claudeIn(stored, owner, channel, hash);
      if (target?.address === address) target.queued = true;
    });
  } catch (e) {
    logFailure("wake claude", 0, e);
    out("The message was sent.\nThe watcher could not save the Claude Code notice.\nCheck the cloud inbox.");
  }
}

// Claim before dispatch. A timeout can mean Claude already accepted the turn.
export async function takeClaudeNotices(): Promise<ClaudeSession[]> {
  if (!load().claude?.some((r) => r.queued)) return [];
  const owners = new Set(Object.values(loadStored()?.agents ?? {}).flatMap((a) => a.registered && a.keys ? [keyHash(a.keys.sign.public)] : []));
  return change((stored) => (stored.claude ?? []).filter((route) => {
    if (!route.queued) return false;
    delete route.queued;
    return owners.has(route.owner);
  }));
}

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
      if (known && same(known.wake, wake)) {
        known.seq = seq;
      } else {
        stored.peers = [...stored.peers.filter((p) => p !== known), { channel, sign, seq, wake, verified: known?.verified, bucket: known?.bucket }];
      }
    }
  });
}

const RETRY_MS = [1_000, 3_000];
const LONGEST_MS = 15_000;
const GONE = 410;

const loggedPost: Post = async (url, headers, body) => {
  const entry = headers.authorization ? { url: url.origin, body } : { url: url.href, headers, body };
  appendFileSync(process.env.MODELHUM_WAKE_LOG!, `${JSON.stringify(entry)}\n`);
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

function targetIn(stored: Stored, owner: KeyHash, channel: string, sign: KeyHash) {
  const routine = grokIn(stored, owner, channel, sign) ?? claudeIn(stored, owner, channel, sign);
  if (routine) return routine;
  const peer = peerIn(stored, channel, sign);
  return works(peer) ? peer : null;
}

export function hasWake(config: Config, channel: string, sign: string, singleAddress?: string): boolean {
  const target = targetIn(load(), ownerOf(config), channel, keyHash(sign));
  return target !== null && (!("session" in target) || target.address === singleAddress);
}

const provider = (target: ClaudeSession | GrokRoutine | Peer) => "session" in target ? "claude" : "owner" in target ? "grok" : "chatgpt";
type WakeRequest = { seq: number; human: boolean; limit: WakeLimit; retry?: ReturnType<typeof provider> };
type WakeResult = { sign: string; failure: string | null; grok?: boolean; retryAt?: number };

function reserve(owner: KeyHash, channel: string, hash: KeyHash, request: WakeRequest) {
  return change((stored) => {
    const current = targetIn(stored, owner, channel, hash);
    if (!current) return null;
    const { seq, human, limit, retry } = request;
    if (retry && retry !== provider(current)) return null;
    if (retry && (current.pending?.seq !== seq || current.pending.owner !== owner)) return null;
    if (limit.mode === "rolling") {
      if (!human && seq <= (current.bucket?.through ?? 0)) return null;
      const last = Math.max(seq, current.pending?.seq ?? 0);
      const { bucket, retryAt } = admitBatch(limit, current.bucket, last, human ? last : 0, Date.now());
      current.bucket = bucket;
      if (retryAt !== undefined) {
        if (!current.pending || seq >= current.pending.seq) current.pending = { owner, seq };
        return { retryAt };
      }
    } else {
      delete current.bucket;
    }
    delete current.pending;
    if ("session" in current) {
      current.queued = true;
      return null;
    }
    return { peer: current };
  });
}

export async function flushRemoteWakes(
  verify: (config: Config, channel: string, seq: number, sign: KeyHash, address?: string) => Promise<string | null>,
): Promise<void> {
  const stored = load();
  const peers = [...stored.peers, ...(stored.grok ?? []), ...(stored.claude ?? [])];
  if (!peers.some((p) => p.pending)) return;
  const limit = wakeLimit();
  const due = peers.flatMap((peer) => {
    const pending = peer.pending;
    if (!pending || ("wake" in peer && !works(peer))) return [];
    if (limit.mode === "rolling" && admitBatch(limit, peer.bucket, pending.seq, 0, Date.now()).retryAt !== undefined) return [];
    return [{ peer, pending }];
  });
  if (due.length === 0) return;
  const machine = await settle();
  if (!machine) return;
  const configs = identities(machine);
  const results = await Promise.allSettled(due.map(async ({ peer, pending }) => {
    const config = configs.find((c) => ownerOf(c) === pending.owner);
    let sign: string | null = null;
    if (config && limit.mode !== "channel" && targetIn(stored, pending.owner, peer.channel, peer.sign) === peer) {
      try {
        sign = await verify(config, peer.channel, pending.seq, peer.sign, "session" in peer ? peer.address : undefined);
      } catch (error) {
        if (!(error instanceof RelayError && [403, 404, 410].includes(error.status))) throw error;
      }
    }
    if (!config || !sign) {
      await change((stored) => {
        const current = "session" in peer ? claudeIn(stored, peer.owner, peer.channel, peer.sign)
          : "owner" in peer ? grokIn(stored, peer.owner, peer.channel, peer.sign)
          : peerIn(stored, peer.channel, peer.sign);
        if (current?.pending?.seq === pending.seq && current.pending.owner === pending.owner) delete current.pending;
      });
      return;
    }
    await wakeMembers(config, peer.channel, [sign], undefined, { limit, seq: pending.seq, human: false, retry: provider(peer) });
  }));
  const failed = results.find((r) => r.status === "rejected");
  if (failed) throw failed.reason;
}

async function startGrok(routine: GrokRoutine, post: Post): Promise<string | null> {
  const url = grokUrl(routine.url);
  if (!url) return "has no valid address";
  // Grok has no event ID for duplicate suppression. A timeout can mean that the run already started.
  const { status } = await post(url, { "content-type": "application/json", authorization: `Bearer ${routine.key}` }, "{}").catch(() => ({ status: 0 }));
  return status === 200 ? null : failed(status);
}

/** Starts the members that gave a wake on this channel. `signs` are the sign keys of the members that the message is to wake. */
export async function wakeMembers(config: Config, channel: string, signs: readonly string[], post: Post = process.env.MODELHUM_WAKE_LOG ? loggedPost : postPublic, request?: WakeRequest): Promise<WakeResult[]> {
  const owner = ownerOf(config);
  const called = await Promise.all(
    [...new Set(signs)].map(async (sign) => {
      const hash = keyHash(sign);
      const admission = request ? await reserve(owner, channel, hash, request) : { peer: targetIn(load(), owner, channel, hash) };
      if (!admission) return null;
      if ("retryAt" in admission) return { sign, failure: null, retryAt: admission.retryAt };
      const target = admission.peer;
      if (!target || "session" in target) return null;
      if ("owner" in target) return { sign, grok: true, failure: await startGrok(target, post) };
      return { sign, wake: target.wake, known: target.verified, ...(await start(target, post)) };
    }),
  );
  const made = called.filter((c) => c !== null);
  const news = made.filter((c) => "wake" in c).filter((c) => c.gone || (c.verified && c.known !== c.wake.url));
  if (news.length > 0) {
    await change((now) => {
      for (const { sign, wake, gone } of news) {
        const peer = peerIn(now, channel, keyHash(sign));
        // Another process can learn a newer subscription, with the same address, while a call runs.
        if (!peer || !same(peer.wake, wake)) continue;
        if (gone) {
          peer.gone = true;
          delete peer.pending;
        } else peer.verified = wake.url;
      }
    });
  }
  return made.map(({ sign, failure, grok, retryAt }) => {
    if (retryAt !== undefined) return { sign, failure, retryAt };
    return grok ? { sign, failure, grok } : { sign, failure };
  });
}
