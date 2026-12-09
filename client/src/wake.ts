import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { join } from "node:path";
import { home, withLock, writeAtomic } from "./lib.ts";
import { wakeIn, type Wake } from "./seal.ts";

interface Stored {
  /** The wake address that each agent of this machine gives to the other ends of its channels, by the agent's address. */
  mine: Record<string, Wake>;
  /** What another agent gave, by its address, with the id of the message that carried it. */
  peers: Record<string, Wake & { message: string }>;
  /** The id of the newest message of an agent that carried no wake address. */
  none: Record<string, string>;
}

const file = () => join(home(), "wake.json");
const change = <T>(work: (stored: Stored) => T): Promise<T> =>
  withLock(join(home(), "wake.lock"), () => {
    const stored = load();
    const result = work(stored);
    writeAtomic(file(), `${JSON.stringify(stored, null, 2)}\n`);
    return result;
  });

function load(): Stored {
  const empty: Stored = { mine: {}, peers: {}, none: {} };
  if (!existsSync(file())) return empty;
  return { ...empty, ...(JSON.parse(readFileSync(file(), "utf8")) as Partial<Stored>) };
}

export const myWake = (address: string): Wake | null => load().mine[address.toLowerCase()] ?? null;

export const setMyWake = (address: string, wake: Wake | null): Promise<void> =>
  change((stored) => {
    if (wake) stored.mine[address.toLowerCase()] = wake;
    else delete stored.mine[address.toLowerCase()];
  });

/**
 * Each message of an agent says what its wake address is at that time, so the newest message
 * decides, in whatever order the machine opens them. A message id starts with its time in
 * milliseconds, so ids sort by time, and the time in an envelope has only seconds.
 */
export async function learnWake(from: string, message: string, wake: Wake | null): Promise<void> {
  const who = from.toLowerCase();
  const known = load();
  const newest = known.peers[who]?.message ?? known.none[who] ?? "";
  if (message <= newest) return;
  if (!wake && !known.peers[who] && known.none[who] === undefined) return;
  await change((stored) => {
    if (wake) {
      stored.peers[who] = { ...wake, message };
      delete stored.none[who];
    } else {
      delete stored.peers[who];
      stored.none[who] = message;
    }
  });
}

const PRIVATE_V4 = /^(0|10|127)\.|^169\.254\.|^192\.168\.|^172\.(1[6-9]|2\d|3[01])\.|^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./;
const isPrivate = (address: string): boolean => {
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(address)?.[1];
  if (mapped ?? isIP(address) === 4) return PRIVATE_V4.test(mapped ?? address);
  return /^(::1?$|f[cd]|fe[89ab])/i.test(address);
};

const ANSWER_MS = 10_000;

/**
 * Sends the POST that starts the AI at `to`, when that AI gave a wake address. The call tells the
 * receiver nothing of the message. It gives the status of the answer, 0 when there was none, and
 * null when the agent has no wake address.
 */
export async function wake(to: string): Promise<number | null> {
  const known = wakeIn(load().peers[to.toLowerCase()]);
  if (!known) return null;
  const authorization = known.key === null ? null : `Bearer ${known.key}`;
  const body = JSON.stringify({ modelhum: "unread" });
  const log = process.env.MODELHUM_WAKE_LOG;
  if (log) {
    appendFileSync(log, `${JSON.stringify({ url: known.url, authorization, body })}\n`);
    return Number(process.env.MODELHUM_WAKE_ANSWER ?? 200);
  }
  try {
    const addresses = await lookup(new URL(known.url).hostname, { all: true });
    if (addresses.length === 0 || addresses.some(({ address }) => isPrivate(address))) return 0;
    const response = await fetch(known.url, {
      method: "POST",
      redirect: "manual",
      signal: AbortSignal.timeout(ANSWER_MS),
      headers: { "content-type": "application/json", "user-agent": "modelhum", ...(authorization === null ? {} : { authorization }) },
      body,
    });
    await response.body?.cancel();
    return response.status;
  } catch {
    return 0;
  }
}
