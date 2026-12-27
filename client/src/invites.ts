// Joining a computer to the person's account with the person's approval (rule A-13 in
// spec/addresses.md, rules P-17 to P-22, P-24 and P-25 in spec/privacy.md): the files, the relay's requests,
// and what the commands print. Every decision is in join.ts.
//
// On the machine that makes an invite, invites.json keeps the secret of each invite it made, by
// the invite's id, with the agent that made it, whose keys sign the approval. The relay never
// sees a secret. The file is 0600, and no command prints it or puts it in a log. A secret is
// forgotten when its line runs out, when it is cancelled, and before its approval is signed, so a
// line is approved once. What the person approved takes the secret's place until the relay
// confirms it, so that an approval that did not arrive is sent again, for the same request and
// keys. answered.json keeps the ids of the requests that the person approved or declined here,
// which this machine does not show again, whatever the relay lists.
//
// On a computer that asks to join, join.json keeps the request until it is answered: the id
// that the machine asks with and the keys it made for its agent, so that a setup that stopped
// waiting picks the same request up when it runs again. Nothing is saved in config.json or
// keys.json before the approval has been checked.

import { randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { approvable, approvedAgent, checkApproval, type ApprovalCheck, type ApprovalStatement, fingerprint, inviteId, listedAgents, pinsOf, inviterKeys, openJoin, sealJoin, requestOf, SECRET_BYTES, shows, signApproval, statementFor, tokenOf, verify, type JoinRequest, type JoinRoute, type KnownAgent, type Line, type WaitingJoin } from "./join.ts";
import { updatePinsLocked } from "./keys.ts";
import { AGENT_NAME, api, enrollLocked, Exit, EXIT, fullAddress, givenByPerson, home, identities, loadStored, locked, newMachineId, nextAfterSetup, out, RelayError, throughOutages, Unreachable, who, writeAtomic, type Config, type Machine } from "./lib.ts";
import { atOf, isBoxKey, isSignKey, isPublicKeys, keyCode, newAgentKeys, publicKeysOf, type PublicKeys, type AgentKeys } from "./seal.ts";
import { sameKeys } from "./trust.ts";
import { COMMAND, FLAVOR } from "./flavor.ts";

// ---- invites.json, on the machine that makes invites ---------------------------------------

interface KeptInvite {
  /** Gone once a request was approved with it. */
  secret?: string;
  /** What the person approved with it, until the relay confirms it. */
  approval?: { join: string; statement: string };
  /** The agent on this machine that made it. */
  agent: string;
  /** Invitations created before encrypted pairing have only the original agent name. */
  fingerprint?: string;
  made: number;
  expires: number | null;
}

const invitesPath = () => join(home(), "invites.json");

function keptInvites(): Record<string, KeptInvite> {
  try {
    const raw = JSON.parse(readFileSync(invitesPath(), "utf8")) as Record<string, Partial<KeptInvite>>;
    const kept: Record<string, KeptInvite> = {};
    const now = Date.now();
    for (const [id, i] of Object.entries(raw ?? {})) {
      const approval = typeof i?.approval?.join === "string" && typeof i.approval.statement === "string" ? { join: i.approval.join, statement: i.approval.statement } : undefined;
      if (/^[0-9a-f]{64}$/.test(id) && (typeof i?.secret === "string") !== (approval !== undefined) && typeof i.agent === "string" && typeof i.made === "number" && (i.expires === null || (typeof i.expires === "number" && i.expires >= now))) {
        if (i.fingerprint !== undefined && (typeof i.fingerprint !== "string" || !/^[0-9A-HJKMNP-TV-Z]{32}$/.test(i.fingerprint))) continue;
        kept[id] = { secret: i.secret, approval, agent: i.agent, made: i.made, expires: i.expires, fingerprint: i.fingerprint };
      }
    }
    return kept;
  } catch {
    return {};
  }
}

/** Changes invites.json under the lock of config.json. The invites that ran out are dropped, with their secrets. */
function changeInvites(change: (kept: Record<string, KeptInvite>) => void): Promise<void> {
  return locked(async () => {
    const kept = keptInvites();
    change(kept);
    mkdirSync(home(), { recursive: true, mode: 0o700 });
    if (Object.keys(kept).length === 0) rmSync(invitesPath(), { force: true });
    else writeAtomic(invitesPath(), `${JSON.stringify(kept, null, 2)}\n`, 0o600);
  });
}

/** Forgets the secret of an invite, which is used or cancelled. */
export const forgetInvite = (id: string): Promise<void> => changeInvites((kept) => void delete kept[id]);

// ---- answered.json: the requests the person answered here ----------------------------------

const answeredPath = () => join(home(), "answered.json");
/** How long an id is kept: longer than any request waits, which is a day. */
const ANSWERED_MS = 2 * 24 * 60 * 60 * 1000;

function answeredAt(): Record<string, number> {
  try {
    const raw = JSON.parse(readFileSync(answeredPath(), "utf8")) as Record<string, unknown>;
    return Object.fromEntries(Object.entries(raw ?? {}).filter((e): e is [string, number] => typeof e[1] === "number"));
  } catch {
    return {};
  }
}

const answered = (): Set<string> => new Set(Object.keys(answeredAt()));

/** Notes that the person answered a request here, before the relay hears of it. */
const noteAnswered = (id: string): Promise<void> =>
  locked(async () => {
    const now = Date.now();
    const kept = Object.fromEntries(Object.entries({ ...answeredAt(), [id]: now }).filter(([, at]) => at > now - ANSWERED_MS));
    mkdirSync(home(), { recursive: true, mode: 0o700 });
    writeAtomic(answeredPath(), `${JSON.stringify(kept, null, 2)}\n`, 0o600);
  });

/** What `modelhum agents invite --json` prints, and the app puts in the line under Add a device. */
export interface MadeInvite {
  token: string;
  id: string;
  expires: number | null;
  fingerprint: string;
  email: string;
}

/**
 * Makes an invite for the agent this command acts as: a new secret, kept here, and its hash on
 * the relay. The line's token carries the secret and the fingerprint of this agent's keys, which
 * sign the approval. `minutes` is undefined for the relay's day, and null for until it is used.
 */
export async function makeInvite(config: Config, device: string | undefined, minutes: number | null | undefined): Promise<MadeInvite & { device: string | null }> {
  const secret = randomBytes(SECRET_BYTES).toString("base64url");
  const id = inviteId(secret);
  let made: { email: string; device: string | null; id: string; expires: number | null };
  try {
    made = await api(config.relay, "POST", "/v1/agents/invites/encrypted", {
      token: config.token,
      body: { id, ...(device ? { device } : {}), ...(minutes === undefined ? {} : { minutes }) },
    });
  } catch (e) {
    if (e instanceof RelayError && e.status === 404) throw new Exit(EXIT.refused, RELAY_UPDATE);
    throw e;
  }
  if (made.id !== id) throw new Exit(EXIT.network, "the relay answered for another invite than the one that this machine made.");
  const fp = fingerprint(publicKeysOf(config.keys));
  await changeInvites((kept) => void (kept[id] = { secret, agent: config.agent, made: Date.now(), expires: made.expires, fingerprint: fp }));
  return { token: tokenOf(secret, fp), id, expires: made.expires, fingerprint: fp, email: made.email, device: made.device };
}

// ---- the requests that wait, on the account's machines -------------------------------------

/** What `modelhum agents joins --json` lists for each request, and the app shows. */
export interface JoinView {
  id: string;
  device: string;
  agent: string;
  program: string | null;
  keyCode: string | null;
  invite: string;
  asked: number;
  expires: number;
  verified: boolean | null;
}

const JOIN_ID = /^join_[0-9A-HJKMNP-TV-Z]{26}$/;

type Listed = JoinRoute & { id: string; asked: number; expires: number; request: WaitingJoin | null; maker?: Config };

function waitingOf(raw: unknown, kept: Record<string, KeptInvite>, agents: Config[]): Listed | null {
  const j = raw as Partial<Listed> & { sealed?: unknown };
  const word = (v: unknown): v is string => typeof v === "string" && AGENT_NAME.test(v);
  if (typeof j?.id !== "string" || !JOIN_ID.test(j.id) || typeof j.invite !== "string" || !/^[0-9a-f]{64}$/.test(j.invite) ||
      typeof j.machine !== "string" || !/^[A-Za-z0-9_-]{1,64}$/.test(j.machine) || !word(j.device) || !word(j.agent) ||
      typeof j.asked !== "number" || typeof j.expires !== "number") return null;
  const route = { invite: j.invite, machine: j.machine, device: j.device, agent: j.agent };
  const invite = kept[j.invite];
  const maker = invite && agents.find((a) => invite.fingerprint === undefined
    ? a.agent === invite.agent
    : fingerprint(publicKeysOf(a.keys)) === invite.fingerprint);
  const item = { ...route, id: j.id, asked: j.asked, expires: j.expires, maker };
  if (!invite || !maker) return { ...item, request: null };

  // Only local state can authorize the pre-upgrade request format.
  const legacy = invite.fingerprint === undefined && j.sealed === undefined;
  const inner = (legacy ? raw : openJoin(maker.keys, route, j.sealed)) as Partial<WaitingJoin> | null;
  if (!inner || inner.invite !== j.invite || inner.machine !== j.machine || inner.device !== j.device || inner.agent !== j.agent ||
      !(inner.program === null || word(inner.program)) || !isPublicKeys(inner.keys) ||
      typeof inner.proof !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(inner.proof)) return { ...item, request: null };
  return { ...item, request: { ...route, id: j.id, keys: inner.keys, program: inner.program, proof: inner.proof } };
}

async function waitingJoins(config: Config, kept: Record<string, KeptInvite>, machine: Machine): Promise<Listed[]> {
  const { joins } = await api<{ joins?: unknown[] }>(config.relay, "GET", "/v1/joins", { token: config.token });
  const done = answered();
  const agents = identities(machine);
  const result: Listed[] = [];
  for (const raw of Array.isArray(joins) ? joins : []) {
    const item = waitingOf(raw, kept, agents);
    if (item && shows(done, item.id)) result.push(item);
  }
  return result;
}

export async function listJoins(config: Config, machine: Machine): Promise<JoinView[]> {
  for (const [invite, { approval }] of Object.entries(keptInvites())) if (approval) await sendApproval(machine, invite, approval);
  const kept = keptInvites();
  return (await waitingJoins(config, kept, machine)).map(({ id, device, agent, invite, asked, expires, request }) => ({
    id, device, agent, program: request?.program ?? null, keyCode: request ? keyCode(request.keys) : null, invite, asked, expires,
    verified: !kept[invite] ? null : request ? verify(kept[invite].secret, request, request.proof) : false,
  }));
}

/** A key code as a person may give it: its digits. */
const digits = (code: string) => code.replace(/\s+/g, "");

function checkSeen(id: string, keys: PublicKeys, seen: string | undefined): void {
  if (seen === undefined || digits(seen) === digits(keyCode(keys))) return;
  throw new Exit(
    EXIT.refused,
    `the keys that ${id} asks with now have the key code ${keyCode(keys)}.\nThat is not the code that you were shown.\nNothing was approved.\n\nTo look at the request again, run:\n  ${COMMAND} agents joins`,
  );
}

/** Signs what the person approved, and sends it until the relay takes or refuses it. */
async function sendApproval(machine: Machine, invite: string, { join: id, statement }: NonNullable<KeptInvite["approval"]>): Promise<string> {
  const { email, device, agent, agents } = JSON.parse(statement) as ApprovalStatement;
  const address = `${email}/${device}/${agent}`;
  await noteAnswered(id);
  const maker = identities(machine).find((c) => sameKeys(publicKeysOf(c.keys), agents[0]!));
  if (!maker) {
    await forgetInvite(invite);
    throw new Exit(EXIT.refused, `This computer no longer has the keys for this invitation.\n\n${INVITE_HELP}`);
  }
  let answer: { address: string };
  try {
    answer = await api(maker.relay, "POST", "/v1/joins/approve", { token: maker.token, body: { id, statement, signature: signApproval(maker.keys, statement) } });
  } catch (e) {
    if (e instanceof RelayError && e.status < 500) await forgetInvite(invite);
    if (!(e instanceof Unreachable || (e instanceof RelayError && e.status >= 500 && e.code !== "change_waits"))) throw e;
    throw new Exit(EXIT.network, `the relay did not confirm the approval of ${address}.\nThis computer keeps the approval, and the ${FLAVOR.app} app sends it again.\n\nTo send it now, run:\n  ${COMMAND} agents joins`);
  }
  await forgetInvite(invite);
  if (answer?.address !== address) throw new Exit(EXIT.refused, "The relay did not confirm the approved address.\nCheck My Devices.");
  return address;
}

/**
 * Approves a request as the person saw it (rules P-18, P-21 and P-22). It is asked for again
 * here, and approved only when this machine shows it and its proof checks with the secret of a
 * line that this machine made, and, when `seen` is given, when its keys have the key code that
 * the person was shown. The agent that made the invite signs a statement for exactly those keys,
 * with this machine's own agents. Consume the line and pin the peer before releasing the
 * signature, even if the relay never acknowledges delivery (P-24). A request that was approved
 * here and that the relay has not confirmed is sent again as it was.
 */
export async function approveJoin(machine: Machine, asking: Config, id: string, seen: string | undefined): Promise<string> {
  const invites = keptInvites();
  const unconfirmed = Object.entries(invites).find(([, kept]) => kept.approval?.join === id);
  if (unconfirmed) {
    const [invite, { approval }] = unconfirmed;
    checkSeen(id, (JSON.parse(approval!.statement) as ApprovalStatement).keys, seen);
    return sendApproval(machine, invite, approval!);
  }
  const done = answered();
  if (!shows(done, id)) throw new Exit(EXIT.refused, `this machine already answered ${id}.\nNothing was approved.`);
  const listed = (await waitingJoins(asking, invites, machine)).find((j) => j.id === id);
  if (!listed) throw new Exit(EXIT.refused, `no request to join has the id ${id}.\n\nTo list the requests that wait, run:\n  ${COMMAND} agents joins`);
  const kept = invites[listed.invite];
  const join = listed.request;
  if (!kept) {
    throw new Exit(
      EXIT.refused,
      `this machine has no line for the invite that ${id} asks with.\nAnother of your computers made the line, or the line expired or was used.\n\nApprove the request on the computer that made the line, while the line works.`,
    );
  }
  const maker = listed.maker;
  if (!maker) throw new Exit(EXIT.refused, `This computer no longer has the keys for this invitation.\n\n${INVITE_HELP}`);
  if (!join) throw new Exit(EXIT.refused, `This computer could not open the join request.\nNothing was approved.\n\nDecline this request and send a new invitation.\n  ${COMMAND} agents decline ${id}\n  ${COMMAND} agents invite`);
  if (!approvable(kept.secret, done, join)) {
    throw new Exit(
      EXIT.refused,
      `${id} does not match the line that this machine made.\nWhoever asked does not hold the line, so it is likely not your AI.\nNothing was approved.\n\nTo decline it, run:\n  ${COMMAND} agents decline ${id}`,
    );
  }
  checkSeen(id, join.keys, seen);
  if (join.device === machine.device) throw new Exit(EXIT.refused, "Both computers have the same name.\nChoose a different device name on the new computer and retry.");
  const own: KnownAgent[] = [maker, ...identities(machine).filter((c) => c.agent !== maker.agent)]
    .map((config) => ({ address: fullAddress(config), ...publicKeysOf(config.keys) }));
  const peer = approvedAgent(machine.email, join);
  const approval = { join: id, statement: statementFor(join, machine.email, listedAgents(own, []), atOf(Date.now())) };
  await changeInvites((current) => {
    const invite = current[join.invite];
    if (!invite || invite.agent !== kept.agent || invite.fingerprint !== kept.fingerprint || invite.secret !== kept.secret || !shows(answered(), id)) {
      throw new Exit(EXIT.refused, `This invitation is no longer available.\n\n${INVITE_HELP}`);
    }
    // The other computer can receive the approval even if this computer never receives a reply.
    updatePinsLocked((pins) => pinsOf(pins, machine.email, [peer], givenByPerson()));
    current[join.invite] = { ...invite, secret: undefined, approval, expires: listed.expires };
  });
  return sendApproval(machine, join.invite, approval);
}

/** Declines a request. The id is noted as answered first, so this machine never shows it again, nor sends an approval of it again. */
export async function declineJoin(config: Config, id: string): Promise<void> {
  await noteAnswered(id);
  await changeInvites((kept) => {
    for (const [invite, { approval }] of Object.entries(kept)) if (approval?.join === id) delete kept[invite];
  });
  await api(config.relay, "POST", "/v1/joins/decline", { token: config.token, body: { id } });
}

// ---- join.json, on the computer that asks to join -----------------------------------------

interface Pending {
  encrypted?: true;
  relay: string;
  invite: string;
  fingerprint: string;
  machine: string;
  device: string;
  agent: string;
  program: string | null;
  keys: AgentKeys;
  /** The request's id and the account's email, once the relay took the request. */
  join: string | null;
  email: string | null;
}

const pendingPath = () => join(home(), "join.json");

function pending(): Pending | null {
  try {
    const p = JSON.parse(readFileSync(pendingPath(), "utf8")) as Partial<Pending>;
    const text = (v: unknown): v is string => typeof v === "string" && v !== "";
    const pair = (v: unknown, isPublic: (key: unknown) => boolean) => isPublic((v as { public?: unknown } | null)?.public) && typeof (v as { private?: unknown }).private === "string";
    if ((p.encrypted === true || p.encrypted === undefined) && text(p.relay) && text(p.invite) && text(p.fingerprint) && text(p.machine) && text(p.device) && text(p.agent) && (p.program === null || text(p.program)) && pair(p.keys?.sign, isSignKey) && pair(p.keys?.box, isBoxKey) && (p.join === null || text(p.join)) && (p.email === null || text(p.email))) {
      return p as Pending;
    }
  } catch {
    // None, or one that cannot be read, which a new request replaces.
  }
  return null;
}

function keepPending(p: Pending): void {
  mkdirSync(home(), { recursive: true, mode: 0o700 });
  writeAtomic(pendingPath(), `${JSON.stringify(p, null, 2)}\n`, 0o600);
}

const forgetPending = (): void => rmSync(pendingPath(), { force: true });

/** What the computer asks for: its agent's name, and its device's, which the person chose or which the computer gives. */
export interface Asked {
  agent: string;
  program: string | null;
  device: string;
  chosen: boolean;
}

/** A device's name with a number, such as studio-2, cut so that it stays a name (rules A-11 and A-15). */
const numbered = (name: string, n: number) => (n === 1 ? name : `${name.slice(0, 24 - `-${n}`.length).replace(/-+$/, "")}-${n}`);

/** The request that this computer makes, as join.json holds it. */
const requestFor = (p: Pending): JoinRequest => requestOf({ secret: "", fingerprint: p.fingerprint, invite: p.invite }, p, publicKeysOf(p.keys));

export const INVITE_HELP = `In the ${FLAVOR.app} app, open My Devices, choose Add a device, then Copy invitation.\nOn a machine that is set up, you can also run:\n  ${COMMAND} agents invite`;
const RELAY_UPDATE = "This relay does not support encrypted invitations.\nAsk the relay operator to update Modelhum.\nThen create a new invitation on the inviting computer.";
const NEW_LINE = "Ask the person for a new line.\n" + INVITE_HELP;

async function fetchInviter(relay: string, line: Line): Promise<PublicKeys> {
  let offered: unknown;
  try {
    offered = await api(relay, "POST", "/v1/joins/keys", { body: { invite: line.invite } });
  } catch (e) {
    if (e instanceof RelayError && (e.code === "bad_invite" || e.code === "old_invite")) {
      const saved = pending();
      if (saved?.relay === relay && saved.invite === line.invite && saved.fingerprint === line.fingerprint) forgetPending();
      if (e.code === "old_invite") throw new Exit(EXIT.refused, `This invitation predates encrypted pairing.\nUpdate Modelhum on the inviting computer.\n\n${NEW_LINE}`);
      throw new Exit(EXIT.refused, `the invite in this line no longer works.\nIt was used or cancelled, or it expired.\n\n${NEW_LINE}`);
    }
    if (e instanceof RelayError && e.status === 404) throw new Exit(EXIT.refused, RELAY_UPDATE);
    throw e;
  }
  const maker = inviterKeys(line, offered);
  if (!maker) {
    const reason = isPublicKeys(offered) ? "The public keys do not match the invitation fingerprint." : "The relay did not return two valid public keys.";
    throw new Exit(EXIT.refused, `${reason}\nNo join request was sent.\n\nAsk for a new invitation through a trusted channel.\nIf this happens again, stop and contact the relay operator.`);
  }
  return maker;
}

/** Asks the relay to join with the line, as the device asked for, or, for a name that the computer gave and another machine has, that name with -2, -3 and so on (rule A-15). */
async function ask(p: Pending, line: Line, chosen: boolean, maker: PublicKeys): Promise<Pending> {
  const names = chosen ? [p.device] : Array.from({ length: 11 }, (_, i) => numbered(p.device, i + 1));
  for (const device of names) {
    const next = { ...p, device };
    const request = requestFor(next);
    try {
      const made = await api<{ id: string; email: string }>(p.relay, "POST", "/v1/joins", { body: sealJoin(line, maker, request) });
      const asked = { ...next, join: made.id, email: made.email };
      keepPending(asked);
      return asked;
    } catch (e) {
      if (!(e instanceof RelayError)) throw e;
      if (e.code === "device_taken" && !chosen) continue;
      forgetPending();
      switch (e.code) {
        case "bad_invite":
          throw new Exit(EXIT.refused, `the invite in this line no longer works.\nIt was used or cancelled, or it expired.\n\n${NEW_LINE}`);
        case "device_taken":
          throw new Exit(EXIT.refused, `another computer of this person is already the device ${device}.\nChoose another name with --device, or with --computer-name in the line.`);
        case "bad_device": {
          // The relay's text names the device that the invite is for.
          const named = /the device ([a-z0-9-]+)/.exec(e.detail)?.[1];
          throw new Exit(
            EXIT.refused,
            named
              ? `this invite is for the device ${named}, not ${device}.\n\nRun the setup again with --device ${named}, or the line with --computer-name ${named}.`
              : `this invite names the device that this computer becomes.\n${e.detail}`,
          );
        }
        case "join_waiting":
          throw new Exit(EXIT.refused, `another computer already asked to join with this line, and waits for the person.\n\nTell the person.\nIf that computer is not theirs, they decline it in the ${FLAVOR.app} app.\nThen this computer can ask.`);
        case "too_many_agents":
          throw new Exit(EXIT.refused, `the person's account already has as many agents as it can have.\n\nTell the person.\nThey remove one in the ${FLAVOR.app} app, or on a machine that is set up with:\n  ${COMMAND} agents remove <agent>\nThen run this again.`);
        default:
          throw e;
      }
    }
  }
  forgetPending();
  throw new Exit(EXIT.refused, `this person already has a device with each name that this computer tried, from ${p.device}.\nChoose another name with --device, or with --computer-name in the line.`);
}

type Poll = { state: "waiting" | "declined" | "expired" | "gone" } | { state: "approved"; answer: unknown };
type Joined = Extract<ApprovalCheck, { ok: true }>;

async function poll(p: Pending): Promise<Poll> {
  try {
    const answer = await api<{ state?: unknown }>(p.relay, "POST", "/v1/joins/poll", { body: { id: p.join, machine: p.machine } });
    if (answer.state === "approved") return { state: "approved", answer };
    if (answer.state === "waiting" || answer.state === "declined" || answer.state === "expired") return { state: answer.state };
    throw new Exit(EXIT.network, `the relay answered the request to join in a form that this version of ${COMMAND} does not know.`);
  } catch (e) {
    if (e instanceof RelayError && e.code === "no_such_join") return { state: "gone" };
    throw e;
  }
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const POLL_MS = 1000;

/**
 * Asks to join the person's account with the line, or picks up this computer's request for the
 * same line, and waits up to `wait` seconds for the person to approve it on the machine that
 * made the line. The approval is checked against the line before anything is saved: its signer's
 * keys have the line's fingerprint, they signed it, and it is for this request and these keys.
 */
export async function joinWithLine(relay: string, line: Line, asked: Asked, wait: number): Promise<void> {
  let p = pending();
  const same = p !== null && p.relay === relay && p.invite === line.invite && p.fingerprint === line.fingerprint && p.agent === asked.agent && p.program === asked.program && (!asked.chosen || p.device === asked.device);
  if (!same || !p) {
    p = { encrypted: true, relay, invite: line.invite, fingerprint: line.fingerprint, machine: newMachineId(), device: asked.device, agent: asked.agent, program: asked.program, keys: newAgentKeys(), join: null, email: null };
  }
  // A request that this computer made before is asked about first. An answer other than waiting
  // comes once, so it is the first of the loop below. One that the relay no longer has is made again.
  const keepWaiting = throughOutages<Poll>({ state: "waiting" });
  let first = p.join === null ? null : await collect(p, () => poll(p!));
  if (first === null || first.state === "gone") {
    first = null;
    const maker = await fetchInviter(relay, line);
    p = { ...p, encrypted: true, join: null, email: null };
    // A retry must reuse this machine ID and both keys if the relay lost the reply.
    keepPending(p);
    p = await ask(p, line, asked.chosen, maker);
  }
  out(`Asked ${p.email} to approve this computer, ${p.device}, as ${p.agent}.\nThey approve it in the ${FLAVOR.app} app on the computer that made the line.\nThe key code of this computer is ${keyCode(publicKeysOf(p.keys))}.\nAn AI that approves it gives that code.\n\nWaiting for the person to approve...`);
  const until = Date.now() + wait * 1000;
  const joining = p;
  for (;;) {
    const polled = first ?? (await collect(joining, () => keepWaiting(() => poll(joining))));
    first = null;
    if (polled.state === "declined") {
      forgetPending();
      throw new Exit(EXIT.refused, "the person declined this computer.\nNothing was set up.");
    }
    if (polled.state === "expired" || polled.state === "gone") {
      forgetPending();
      throw new Exit(EXIT.refused, `the request to join expired before the person approved it.\nNothing was set up.\n\n${NEW_LINE}`);
    }
    if (polled.state === "joined") return ready(p, polled.as);
    if (Date.now() >= until) {
      throw new Exit(
        EXIT.refused,
        `nobody approved this computer within ${wait} seconds.\nThe request still waits.\n\nThe person approves it on the computer that made the line, in the ${FLAVOR.app} app or with ${COMMAND} agents approve.\nThen run the same line again, and it finishes the setup.`,
      );
    }
    await sleep(Math.min(POLL_MS, Math.max(0, until - Date.now())));
  }
}

/**
 * Asks for the answer and, when it is an approval, saves it before another setup on this computer
 * can ask: the relay gives a new token each time, and only the last one works.
 */
const collect = (p: Pending, ask: () => Promise<Poll>): Promise<Exclude<Poll, { state: "approved" }> | { state: "joined"; as: Joined }> =>
  locked(async () => {
    if (loadStored()) throw new Exit(EXIT.refused, "This computer was set up while you waited.\nCheck My Devices.");
    const polled = await ask();
    return polled.state === "approved" ? { state: "joined", as: await joinLocked(p, polled.answer) } : polled;
  });

async function joinLocked(p: Pending, answer: unknown): Promise<Joined> {
  const checked = checkApproval({ fingerprint: p.fingerprint, join: p.join!, request: requestFor(p) }, answer);
  if (!checked.ok) {
    forgetPending();
    throw new Exit(
      EXIT.refused,
      `the approval did not come from the machine that made the line.\nIts ${checked.why} does not hold.\nNothing was saved on this computer.\n\n` +
        `Tell the person.\nThe relay may have added this computer as the device ${p.device}.\nThey remove it in the ${FLAVOR.app} app, or on a machine that is set up with:\n  ${COMMAND} devices remove ${p.device}`,
    );
  }
  updatePinsLocked((pins) => pinsOf(pins, checked.email, checked.agents));
  try {
    await enrollLocked(
      { relay: p.relay, email: checked.email, name: checked.name, device: checked.device, machine: p.machine, agents: {} },
      { [checked.agent]: { token: checked.token, keys: p.keys, ...(p.program ? { for: p.program } : {}) } },
      () => false,
    );
  } finally {
    if (loadStored()) forgetPending();
  }
  return checked;
}

function ready(p: Pending, joined: Joined): void {
  out(`Ready. You are ${who({ email: joined.email, name: joined.name, address: joined.address })} on ${p.relay}.\n`);
  out(`To give another AI on this machine its own agent, run:\n  ${COMMAND} agents add\n`);
  out(nextAfterSetup(p.program));
}
