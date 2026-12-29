// Every decision of a machine about a computer that joins the person's account (rule A-13 in
// spec/addresses.md and P-17 to P-22, P-24 and P-25 in spec/privacy.md). The
// commands in invites.ts load what they need, call one of these, and act on the answer. The
// names are those of the model, spec/joining.qnt, so that a test can run its histories here.
//
// The person copies a line from the machine that makes it to the computer that joins:
//
//   TOKEN = hi_<SECRET>.<FP>
//
// SECRET is 32 random bytes that the inviting machine made, in base64url. The relay knows only
// INVITE, the SHA-256 of those bytes, so the secret never reaches it. FP is the fingerprint of
// the inviting agent's two public keys. The joining computer proves to the inviting machine
// that it holds the line with an HMAC of its request under SECRET, and the inviting machine
// proves to the joining computer that it approved with a signature of the keys that FP names.
// The joining computer checks FP before sealing the request and HMAC for the inviting agent.

import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { hpkeSeal, hpkeOpen, isPublicKeys, SealError, signatureHolds, isBoxKey, isSignature, isSignKey, signWith, type AgentKeys, type PublicKeys } from "./seal.ts";
import { sameKeys, type Pin, type Pins } from "./trust.ts";

const raw = (text: string) => Buffer.from(text, "base64url");

// ---- the line ------------------------------------------------------------------------------

const CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

/** The token in the line: hi_, the 32 bytes of the secret in base64url, a dot, and the 20 bytes of the fingerprint in Crockford base32. */
export const TOKEN = /^hi_([A-Za-z0-9_-]{43})\.([0-9A-HJKMNP-TV-Z]{32})$/;

/**
 * The sizes of the secret and of the fingerprint. An attacker that searches as a quantum computer
 * does has half of these bits against it, so each is two times the strength that it must have.
 */
export const SECRET_BYTES = 32;
const FINGERPRINT_BYTES = 20;

/** What a line holds: the secret, the fingerprint of the inviting agent's keys, and the invite's id on the relay. */
export interface Line {
  secret: string;
  fingerprint: string;
  invite: string;
}

/** INVITE, all that the relay gets of the secret: SHA-256 of the secret's bytes, in lower-case hex. */
export const inviteId = (secret: string): string => createHash("sha256").update(raw(secret)).digest("hex");

/** A token as the person pasted it, or null when it is not one. */
export function parseToken(text: string): Line | null {
  const m = TOKEN.exec(text.trim());
  if (!m || raw(m[1]!).length !== SECRET_BYTES) return null;
  return { secret: m[1]!, fingerprint: m[2]!, invite: inviteId(m[1]!) };
}

export const tokenOf = (secret: string, fingerprint: string): string => `hi_${secret}.${fingerprint}`;

function base32(bytes: Uint8Array): string {
  let text = "";
  let value = 0;
  let bits = 0;
  for (const byte of bytes) {
    value = ((value << 8) | byte) & 0xffff;
    bits += 8;
    while (bits >= 5) {
      text += CROCKFORD[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) text += CROCKFORD[(value << (5 - bits)) & 31];
  return text;
}

/**
 * FP, the fingerprint of an agent's two public keys: the first 20 bytes of SHA-256 of the raw
 * sign key followed by the raw box key, in Crockford base32. One fingerprint covers both keys.
 */
export const fingerprint = (keys: PublicKeys): string => base32(createHash("sha256").update(raw(keys.sign)).update(raw(keys.box)).digest().subarray(0, FINGERPRINT_BYTES));

// ---- the request ---------------------------------------------------------------------------

/** JSON with every object's keys sorted and no spaces, so that two machines make the same text of the same value. */
export function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value !== null && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>).filter(([, v]) => v !== undefined).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

/** REQUEST: what a joining computer asks for, an agent with these keys on this device, for the invite in its line. */
export interface JoinRequest {
  invite: string;
  machine: string;
  device: string;
  agent: string;
  /** The program the agent is for, such as claude, or null when setup could not tell. */
  program: string | null;
  keys: PublicKeys;
}

/** The request that a computer makes with a line, for the keys it made. */
export const requestOf = (line: Line, ask: { machine: string; device: string; agent: string; program: string | null }, mine: PublicKeys): JoinRequest => ({
  invite: line.invite, machine: ask.machine, device: ask.device, agent: ask.agent, program: ask.program, keys: { sign: mine.sign, box: mine.box },
});

/** Only the parts of a request, in a fixed form, whatever else a value holds. */
const requestPart = (r: JoinRequest): JoinRequest => ({ invite: r.invite, machine: r.machine, device: r.device, agent: r.agent, program: r.program, keys: { sign: r.keys.sign, box: r.keys.box } });

/** PROOF, that a request comes from whoever holds the line: HMAC-SHA256 of the canonical request, keyed with the secret's bytes, in base64url. */
export const proofOf = (secret: string, request: JoinRequest): string => createHmac("sha256", raw(secret)).update(canonical(requestPart(request))).digest("base64url");

/** Whether a proof was made with this secret for this request. */
export function checkProof(secret: string, request: JoinRequest, proof: string): boolean {
  const given = raw(proof);
  const wanted = raw(proofOf(secret, request));
  return given.length === wanted.length && timingSafeEqual(given, wanted);
}

const JOIN_INFO = Buffer.from("modelhum/join-request/v1");
// A 4800-byte JSON document plus ML-KEM and GCM fits the relay's 8192-character limit.
const JOIN_BYTES = 4800;

export type JoinRoute = Pick<JoinRequest, "invite" | "machine" | "device" | "agent">;

const routeOf = (r: JoinRoute): JoinRoute => ({ invite: r.invite, machine: r.machine, device: r.device, agent: r.agent });

export function inviterKeys(line: Line, offered: unknown): PublicKeys | null {
  if (!isPublicKeys(offered)) return null;
  const keys = { sign: offered.sign, box: offered.box };
  return fingerprint(keys) === line.fingerprint ? keys : null;
}

/** Only the routing fields travel outside the ciphertext. Bind them as HPKE associated data. */
export function sealJoin(line: Line, offered: PublicKeys, request: JoinRequest): JoinRoute & { sealed: string } {
  const maker = inviterKeys(line, offered);
  if (!maker || request.invite !== line.invite) throw new SealError("The invitation does not match the recipient.");
  const route = routeOf(request);
  const payload = Buffer.from(canonical({ ...requestPart(request), proof: proofOf(line.secret, request) }));
  if (payload.length > JOIN_BYTES) throw new SealError("The join request is too large.");
  const padded = Buffer.alloc(JOIN_BYTES, " ");
  payload.copy(padded);
  const sealed = hpkeSeal(raw(maker.box), JOIN_INFO, Buffer.from(canonical(route)), padded);
  return { ...route, sealed: sealed.toString("base64url") };
}

export function openJoin(keys: AgentKeys, route: JoinRoute, sealed: unknown): unknown {
  if (typeof sealed !== "string" || sealed.length > 8192 || !/^[A-Za-z0-9_-]+$/.test(sealed)) return null;
  try {
    const bytes = raw(sealed);
    if (bytes.toString("base64url") !== sealed) return null;
    const plain = hpkeOpen(keys.box, JOIN_INFO, Buffer.from(canonical(routeOf(route))), bytes);
    return JSON.parse(plain.toString("utf8"));
  } catch (e) {
    if (e instanceof SealError || e instanceof SyntaxError) return null;
    throw e;
  }
}

/** A request that waits, as GET /v1/joins lists it to the account's agents. */
export interface WaitingJoin extends JoinRequest {
  id: string;
  proof: string;
}

/**
 * What modelhum agents joins says of a request, with `held` the secret that this machine keeps
 * for a line, if any: true when the proof checks with it, so the request is the line holder's,
 * false when it does not, so it is not the person's AI, and null when this machine holds no
 * secret for the request's invite, which another machine made or which ran out or was used.
 */
export function verify(held: string | undefined, request: JoinRequest, proof: string): boolean | null {
  if (held === undefined || request.invite !== inviteId(held)) return null;
  return checkProof(held, request, proof);
}

/** Whether this machine shows a request for the person to answer: one that the person has not answered here, under that id. */
export const shows = (answered: ReadonlySet<string>, join: string): boolean => !answered.has(join);

/** Whether modelhum agents approve signs for a request: one that this machine shows, whose proof checks with the secret it holds. */
export const approvable = (held: string | undefined, answered: ReadonlySet<string>, join: WaitingJoin): boolean => shows(answered, join.id) && verify(held, join, join.proof) === true;

// ---- the approval --------------------------------------------------------------------------

/** One agent of the account, with its public keys. */
export interface KnownAgent {
  address: string;
  sign: string;
  box: string;
}

/**
 * The agents that an approval lists: the inviting machine's own, whose keys it made, the signer
 * among them. Not the keys that it only learned from the relay, which the new computer would
 * otherwise take as vouched for.
 */
export const listedAgents = (own: readonly KnownAgent[], _known: readonly KnownAgent[]): KnownAgent[] => own.map((a) => ({ address: a.address, sign: a.sign, box: a.box }));

/** The peer approved by the inviter, from the authenticated request and the local account. */
export function approvedAgent(email: string, request: JoinRequest): KnownAgent {
  return { address: `${email}/${request.device}/${request.agent}`, sign: request.keys.sign, box: request.keys.box };
}

/** What the inviting agent signs: this join, for these keys, at this full address, and the inviting machine's own agents. */
export interface ApprovalStatement {
  kind: "join-approval";
  v: 1;
  join: string;
  invite: string;
  email: string;
  device: string;
  agent: string;
  keys: PublicKeys;
  approvedAt: string;
  agents: KnownAgent[];
}

/** The statement for a request as the person saw it, as the exact text that is signed and sent. */
export function statementFor(join: WaitingJoin, email: string, agents: readonly KnownAgent[], approvedAt: string): string {
  const statement: ApprovalStatement = {
    kind: "join-approval",
    v: 1,
    join: join.id,
    invite: join.invite,
    email,
    device: join.device,
    agent: join.agent,
    keys: { sign: join.keys.sign, box: join.keys.box },
    approvedAt,
    agents: agents.map((a) => ({ address: a.address, sign: a.sign, box: a.box })),
  };
  return canonical(statement);
}

/** The signature of a statement by the agent that made the invite. */
export const signApproval = (keys: AgentKeys, statement: string): string => signWith(keys, Buffer.from(statement, "utf8"));

/** What the joining computer expects of an approval: the fingerprint in its line, the join the relay gave it, and the request it made. */
export interface Expected {
  fingerprint: string;
  join: string;
  request: JoinRequest;
}

/**
 * Why an approval is refused, in which case the joining computer saves nothing:
 *
 *   form         the answer is not an approval of the form this client knows.
 *   fingerprint  the signer's keys are not the ones the line's fingerprint names.
 *   signature    the statement is not signed by those keys.
 *   statement    the statement is not about this join, this invite, these keys, and the device
 *                and agent asked for, or lists agents that are not of its identity.
 */
export type ApprovalRefusal = "form" | "fingerprint" | "signature" | "statement";

export type ApprovalCheck =
  | {
      ok: true;
      /** Each from the signed statement. */
      email: string;
      device: string;
      agent: string;
      address: string;
      /** The agents that the statement lists, with the keys and at the addresses it gives. */
      agents: KnownAgent[];
      /** The new agent's token and the person's display name, which the relay gives and nothing signs. */
      token: string;
      name: string;
    }
  | { ok: false; why: ApprovalRefusal };

const FULL = /^[a-z0-9._+-]{1,64}@[a-z0-9-]+(?:\.[a-z0-9-]+)+(?:\/[a-z0-9](?:[a-z0-9-]{0,22}[a-z0-9])?){2}$/;
const text = (v: unknown): v is string => typeof v === "string";
const known = (v: unknown): v is KnownAgent => {
  const a = v as Partial<KnownAgent> | null;
  return typeof a === "object" && a !== null && text(a.address) && FULL.test(a.address) && isSignKey(a.sign) && isBoxKey(a.box);
};

/**
 * Whether an approval that the relay delivered came from the machine that made the line, and is
 * for this computer's request (rules A-13 and P-17). In order: the signer's keys have the line's
 * fingerprint, they signed the exact statement, and the statement names this join, its invite,
 * the device and agent asked for, and this computer's new keys. Nothing is taken from the parts
 * of the answer that no signature covers, other than the token, which only the relay can give,
 * and the person's display name: the address, the identity, the device and the agent come from
 * the statement, and the signer's address is not looked at (P-20).
 */
export function checkApproval(expected: Expected, answer: unknown): ApprovalCheck {
  const refuse = (why: ApprovalRefusal): ApprovalCheck => ({ ok: false, why });
  const a = answer as Record<string, unknown> | null;
  const approval = (typeof a === "object" && a !== null ? a.approval : null) as Record<string, unknown> | null;
  if (!a || !approval || typeof approval !== "object" || !text(a.token)) return refuse("form");
  const { statement, signature, signer } = approval;
  const keys = signer as Partial<PublicKeys> | null;
  if (!text(statement) || !text(signature) || !isSignature(signature) || typeof keys !== "object" || keys === null || !isSignKey(keys.sign) || !isBoxKey(keys.box)) return refuse("form");
  const maker = { sign: keys.sign, box: keys.box };
  if (fingerprint(maker) !== expected.fingerprint) return refuse("fingerprint");
  if (!signatureHolds(keys.sign, Buffer.from(statement, "utf8"), signature)) return refuse("signature");

  let s: Partial<ApprovalStatement>;
  try {
    s = JSON.parse(statement) as Partial<ApprovalStatement>;
  } catch {
    return refuse("statement");
  }
  const r = expected.request;
  const fits =
    typeof s === "object" && s !== null &&
    s.kind === "join-approval" && s.v === 1 &&
    s.join === expected.join && s.invite === r.invite &&
    typeof s.keys === "object" && s.keys !== null && sameKeys(s.keys, r.keys) &&
    s.device === r.device && s.agent === r.agent &&
    text(s.email) && FULL.test(`${s.email}/${s.device}/${s.agent}`) &&
    Array.isArray(s.agents) && s.agents.every(known) && s.agents.every((k) => k.address.split("/")[0] === s.email);
  if (!fits) return refuse("statement");
  const agents = s.agents!;
  if (!agents.some((agent) => sameKeys(agent, maker)) ||
      new Set(agents.map((a) => a.address)).size !== agents.length ||
      new Set(agents.map((a) => a.sign)).size !== agents.length ||
      new Set(agents.map((a) => a.box)).size !== agents.length ||
      agents.some((a) => a.address.split("/")[1] === r.device || a.sign === r.keys.sign || a.box === r.keys.box)) {
    return refuse("statement");
  }
  return {
    ok: true, email: s.email!, device: s.device!, agent: s.agent!, address: `${s.email}/${s.device}/${s.agent}`,
    agents: s.agents!.map((k) => ({ address: k.address, sign: k.sign, box: k.box })), token: a.token, name: text(a.name) ? a.name : "",
  };
}

/**
 * The pins of a computer that just joined (rules P-7 and P-20): each agent that the approval's
 * statement lists, with the keys and at the address the statement gives, as compared, since the
 * line's fingerprint vouches for the keys that signed it and those keys for their machine's own
 * agents. Keys that were remembered for one of them move to its address. Other keys that were
 * remembered at one of those addresses keep no address there. A comparison that the person
 * reported as a mismatch stays. `byPerson` says that the person, and not an AI, approved them here.
 */
export function pinsOf(pins: Pins, email: string, agents: readonly KnownAgent[], byPerson = false): Pin[] {
  let next: Pin[] = [...pins];
  for (const k of agents) {
    const keys = { sign: k.sign, box: k.box };
    const had = next.find((p) => p.email === email && sameKeys(p.keys, keys));
    next = next.filter((p) => p !== had).map((p) => (p.address === k.address ? { ...p, address: null } : p));
    const comparison = had?.comparison === "mismatched" ? "mismatched" : "matched";
    next.push({ keys, email, address: k.address, comparison, statedAt: had?.statedAt ?? "", ...(comparison === "matched" && (byPerson || had?.byPerson) ? { byPerson: true } : {}) });
  }
  return next;
}
