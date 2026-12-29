import { cloudDevice } from "../../relay/src/cloud.ts";
import { AGENT_WAKE, ask, otherDevices, tell, type Peer, type Target } from "./device-signals.ts";
import type { FullMessage, Opened } from "./keys.ts";
import { api, RelayError, VERSION, whoAmI, type Config } from "./lib.ts";
import { agentWakeIn, keyHash } from "./seal.ts";
import { isNewerBuild } from "./version.ts";
import { collectWakes, flushAgentWakes, gaveAgentWake, learnAgentWake, myAgentWake } from "./wake.ts";

const KEPT = "kept";
const OFFER_AGAIN_MS = 10 * 60 * 1000;

export interface Offered {
  has: string[];
  missing: string[];
}

/**
 * Gives the wake of this agent to the person's other computers, so that their first message can
 * already start it (rule P-26). A computer gets it only while its watcher runs. A program in the
 * cloud has no watcher, and gets it with an answer of this agent.
 */
export async function offerAgentWake(config: Config, waitMs: number): Promise<Offered> {
  const mine = myAgentWake(config);
  if (!mine) return { has: [], missing: [] };
  const deadline = Date.now() + waitMs;
  const { agents } = await whoAmI(config);
  const devices = await otherDevices(config, agents.filter(({ device }) => !cloudDevice(device)), deadline);
  const reachable = [...devices].flatMap(([device, peer]) => ("keys" in peer ? [{ device, peer }] : []));
  const signOf = (peer: Peer) => keyHash(peer.keys.sign);
  const targets: Target[] = reachable.filter(({ peer }) => !mine.given.includes(signOf(peer))).map(({ peer }) => ({ peer }));
  const payload = JSON.stringify({ at: mine.at, wake: mine.wake });
  await ask(config, targets, AGENT_WAKE, payload, deadline);
  await Promise.all(targets.filter((t) => !t.sent).map(({ peer }) => tell(config, peer, AGENT_WAKE, payload, 2000).catch(() => undefined)));
  const kept = targets.filter((t) => t.reply?.body === KEPT).map(({ peer }) => signOf(peer));
  await gaveAgentWake(config, mine.at, kept);
  const has = new Set([...mine.given, ...kept]);
  const named = reachable.filter(({ peer }) => has.has(signOf(peer))).map(({ device }) => device);
  return { has: named, missing: [...devices.keys()].filter((device) => !named.includes(device)) };
}

/** Offers the wake again when a computer can lack it. A check for messages does this, so it takes little time and seldom. */
export async function offerAgentWakeAgain(config: Config): Promise<void> {
  if (!myAgentWake(config)?.wake) return;
  await collectWakes(config).catch(() => undefined);
  if (Date.now() - myAgentWake(config)!.offeredAt < OFFER_AGAIN_MS) return;
  await offerAgentWake(config, 3000).catch(() => undefined);
}

/** What a watcher does with the wake that an agent of the same account gives. */
export async function keepAgentWake({ keys }: Peer, payload: string): Promise<string | undefined> {
  const given = agentWakeIn(payload);
  if (!given) return undefined;
  await learnAgentWake(keyHash(keys.sign), given);
  return KEPT;
}

/** Whether this client opens a message that carries a wake. A client from before this part holds such a message. */
export const opensAgentWake = (client: string, own = VERSION): boolean => client === own || isNewerBuild(client, own);

/** Keeps the wake that a message on a 1:1 channel carries. */
export async function learnFrom(opened: Opened): Promise<void> {
  if (opened.do !== "show" || opened.signedBy === "this agent" || !opened.content.agentWake) return;
  await learnAgentWake(keyHash(opened.signer.sign), opened.content.agentWake);
}

export const retryAgentWakes = (): Promise<void> => flushAgentWakes(async (config, id) => {
  try {
    return (await api<FullMessage>(config.relay, "GET", `/v1/messages/${id}`, { token: config.token })).state !== "read";
  } catch (e) {
    if (e instanceof RelayError && [403, 404, 410].includes(e.status)) return false;
    throw e;
  }
});
