import { endTrust, loadEnds, updateEnds } from "./channels.ts";
import { contactTrust, contactTrusts, setContactTrustLocked } from "./contact-trust.ts";
import { COMMAND, FLAVOR } from "./flavor.ts";
import { currentPins, keysNow, updatePinsLocked } from "./keys.ts";
import { api, Exit, EXIT, flag, locked, only, out, personDecides, readyAsMachine, type AgentView, type Args, type Config } from "./lib.ts";
import { keyCode, personCodes, statementHolds, type AgentAt } from "./seal.ts";
import { decideTrust, decideUntrusted, emailOf, pinAt, sameKeys, type ContactTrust, type KeyAnswer, type SendDecision } from "./trust.ts";

interface AgentCode {
  address: string;
  keyCode: string;
}

/** What `modelhum status --json` says of a contact that the person trusts here. */
export interface ContactTrustState {
  email: string;
  level: ContactTrust["level"];
  /** The agents whose keys changed, until the person puts the notice away or confirms the keys. */
  changed: (AgentCode & { at: number })[];
  /** The agents whose keys full trust waits for. */
  waiting: AgentCode[];
}

/** `active` are the addresses that the contact has now, when the relay was reached. The keys of a removed agent stay remembered, but nobody can approve them. */
export function contactTrustState(email: string, trust: ContactTrust, active?: ReadonlySet<string>): ContactTrustState {
  const pins = currentPins().filter((pin) => pin.address !== null && (!active || active.has(pin.address)) && emailOf(pin.address).toLowerCase() === email && pin.comparison !== "mismatched");
  const current = pins.map((pin) => ({ address: pin.address!, keyCode: keyCode(pin.keys) }));
  return {
    email,
    level: trust.level,
    changed: trust.changed.filter((one) => !one.seen && current.some(({ keyCode: code }) => code === one.keyCode)).map(({ address, keyCode: code, at }) => ({ address, keyCode: code, at })),
    waiting: trust.level === "full" ? current.filter(({ keyCode: code }) => !trust.covered.includes(code)) : [],
  };
}

const codeLines = (agents: AgentCode[]) => agents.map(({ address, keyCode: code }) => `  ${address}\n    ${code}`).join("\n");

/** "new" and "changed" wait for the person. "refused" are keys that no approval covers: the person said that their code differs, or nobody signed them for the address. */
type KeyState = "known" | "new" | "changed" | "refused";

interface ContactAgent extends AgentAt, AgentCode {
  state: KeyState;
  answer: KeyAnswer;
}

interface ContactKeys {
  since: number;
  agents: ContactAgent[];
  codes: ReturnType<typeof personCodes>;
}

/** The keys that the relay now gives for each agent of a contact, and what this computer knows of them. */
async function contactKeys(config: Config, email: string): Promise<ContactKeys> {
  const { contacts } = await api<{ contacts: { email: string; since: number; agents: AgentView[] }[] }>(config.relay, "GET", "/v1/contacts", { token: config.token });
  const contact = contacts.find((one) => one.email.toLowerCase() === email);
  if (!contact) throw new Exit(EXIT.refused, `${email} is not one of your contacts.\n\nTo list your contacts, run:\n  ${COMMAND} contacts`);
  await endStaleTrust(email, contact.since);
  const trust = contactTrust(email);
  const agents = await Promise.all(contact.agents.filter((agent) => !agent.old && emailOf(agent.address).toLowerCase() === email).map(async ({ address }): Promise<ContactAgent> => {
    const { decision, answer } = await keysNow(config, address, true);
    if (answer.address !== address) throw new Exit(EXIT.network, `The AIs of ${email} changed during this command.\nNothing changed.\nTry again.`);
    return { address, keys: answer.keys, keyCode: keyCode(answer.keys), state: stateOf(decision, keyCode(answer.keys), trust), answer };
  }));
  agents.sort((a, b) => (a.address < b.address ? -1 : 1));
  return { since: contact.since, agents, codes: personCodes(agents) };
}

function stateOf(decision: SendDecision, code: string, trust: ContactTrust | undefined): KeyState {
  if (decision.do === "refuse" && decision.why === "changed") return "changed";
  if (decision.do !== "send") return "refused";
  if (trust?.covered.includes(code)) return "known";
  if (trust?.changed.some((one) => one.keyCode === code)) return "changed";
  return decision.first || trust?.level === "full" ? "new" : "known";
}

/** A contact, one device of it, or one agent on that device. What the person approves for one covers everything below it. */
interface Target {
  given: string;
  email: string;
  device?: string;
}

function targetOf(raw: string): Target {
  const given = raw.toLowerCase();
  const [email, device] = given.split("/");
  return { given, email: email!, device };
}

function below({ given }: Target, { agents }: ContactKeys): ContactAgent[] {
  const found = agents.filter(({ address }) => address === given || address.startsWith(`${given}/`));
  if (!found.length) throw new Exit(EXIT.refused, `${given} has no AI with keys now.\nNothing changed.\n\nTo list your contacts and their AIs, run:\n  ${COMMAND} contacts`);
  return found;
}

/** The code that stands for everything below the target. */
const codeFor = ({ given, device }: Target, { agents, codes }: ContactKeys): string =>
  device === undefined ? codes.keyCode : (agents.find(({ address }) => address === given)?.keyCode ?? codes.devices.find((one) => one.device === device)!.keyCode);

function requireContact(config: Config, { email }: Target): void {
  if (email === config.email.toLowerCase()) throw new Exit(EXIT.usage, `${email} is your own address.\n\nTo approve another computer of yours, run:\n  ${COMMAND} devices approve <device>`);
}

function requirePerson(what: string, inTheApp: string, line: string, config: Config): void {
  if (!personDecides()) throw new Exit(EXIT.refused, `Only the person can ${what}.\n\nThe person does one of these on ${config.device}:\n- In the ${FLAVOR.app} app, open Contacts and ${inTheApp}.\n- At a terminal, run:\n  ${COMMAND} ${line}`);
}

/** Refuses while keys wait that the person was not shown. The code of the contact, of a device or of an agent accepts what is below it. */
function requireShown(args: Args, target: Target, keys: ContactKeys, agents: ContactAgent[], again: string): void {
  const accepted = args.flags.get("key-code") ?? [];
  const isShown = ({ address, keyCode: code }: ContactAgent) =>
    [code, keys.codes.keyCode, keys.codes.devices.find((one) => one.device === address.split("/")[1])!.keyCode].some((one) => accepted.includes(one));
  // A first use needs no code, as for the first message to an agent, until the contact has full trust. A code that is given has to be right.
  const needsCode = accepted.length > 0 || contactTrust(target.email)?.level === "full";
  const waiting = agents.filter((agent) => (agent.state === "changed" || (agent.state === "new" && needsCode)) && !isShown(agent));
  if (!waiting.length) return;
  const code = codeFor(target, keys);
  const newKeys = waiting.map(({ address, keyCode: own }) => ({ address, keyCode: own }));
  if (flag(args, "json") === "true") out(JSON.stringify({ target: target.given, keyCode: code, newKeys }));
  throw new Exit(
    EXIT.refused,
    `${target.given} has keys that you did not approve:\n${waiting.map(({ address }) => `  ${address}`).join("\n")}\n\nThis happens when a contact adds an AI, or sets up a computer again.\nA relay that wants to read your messages or write in their name can also do this.\n\n` +
      `The key code of ${target.given} is now:\n  ${code}\n\n${howToCheck(target)}\n\nOnly if you expect this change, run:\n  ${COMMAND} ${again} --key-code "${code}"`,
  );
}

const howToCheck = ({ given, device }: Target) =>
  `To check it, your contact runs this on ${device === undefined ? "one of their computers" : device}, and you compare the codes outside ${FLAVOR.app}:\n  ${COMMAND} status --key${given.split("/").length === 3 ? `\nThey run it for the AI ${given.split("/")[2]}.` : ""}`;

/** Remembers the keys of these agents as the ones that the person approved or compared, on open channels too. */
async function acceptKeys(target: Target, keys: ContactKeys, agents: ContactAgent[], { compared = false, level }: { compared?: boolean; level?: ContactTrust["level"] } = {}): Promise<void> {
  const codes = agents.map((agent) => agent.keyCode);
  const others = keys.agents.filter((agent) => !agents.includes(agent)).map((agent) => agent.keyCode);
  await locked(async () => {
    updatePinsLocked((pins) => agents.reduce((kept, { address, answer }) => {
      const decision = decideTrust(kept, address, answer);
      if (decision.do === "refuse") throw new Exit(EXIT.refused, `The keys of ${address} changed during this command.\nNothing changed.\nTry again.`);
      return compared ? decision.pins.map((pin) => (pin.address === address ? { ...pin, comparison: "matched" } : pin)) : decision.pins;
    }, pins));
    setContactTrustLocked(target.email, (trust) => {
      const next = level ?? trust?.level;
      return next && {
        level: next,
        since: keys.since,
        covered: [...new Set([...(trust?.covered ?? []).filter((code) => others.includes(code)), ...codes])],
        changed: (trust?.changed ?? []).filter((one) => !codes.includes(one.keyCode)),
      };
    });
  });
  await updateEnds((ends) => {
    for (const end of ends) {
      const agent = end.room ? undefined : agents.find(({ address }) => address === end.peer);
      if (agent && end.peerKeys && !sameKeys(end.peerKeys, agent.keys)) end.peerKeys = agent.keys;
    }
  });
}

const notCovered = (agents: ContactAgent[]) => {
  const refused = agents.filter(({ state }) => state === "refused");
  return refused.length ? `\n\nThis does not cover these AIs, because their keys are not valid or their key code was different:\n${refused.map(({ address }) => `  ${address}`).join("\n")}` : "";
};

/** modelhum contacts approve <email>[/<device>[/<agent>]]: the person approves the keys that a contact, one of its devices or one of its agents has now. */
export async function approveContact(args: Args, given: string): Promise<void> {
  only(args, ["key-code", "json"]);
  const target = targetOf(given);
  const config = await readyAsMachine();
  requireContact(config, target);
  requirePerson("approve the keys of a contact", "select Review keys", `contacts approve ${target.given}`, config);
  const keys = await contactKeys(config, target.email);
  const agents = below(target, keys);
  requireShown(args, target, keys, agents, `contacts approve ${target.given}`);
  const approved = agents.filter(({ state }) => state !== "refused");
  if (!approved.length) throw new Exit(EXIT.refused, `Nothing was approved.${notCovered(agents)}\n\nTo compare a code again, run:\n  ${COMMAND} contacts verify <address>`);
  await acceptKeys(target, keys, approved);
  if (flag(args, "json") === "true") return out(JSON.stringify({ target: target.given, keyCode: codeFor(target, keys), newKeys: [] }));
  out(`Approved the keys of ${target.given}.\nThe approval covers ${approved.length === 1 ? "this AI" : `these ${approved.length} AIs`}:\n${approved.map(({ address }) => `  ${address}`).join("\n")}${notCovered(agents)}`);
  out(`\nThe key code of ${target.given} is ${codeFor(target, keys)}.\n\n${howToCheck(target)}`);
}

/** modelhum contacts verify <email>[/<device>]: one code for all the agents of a contact, or of one of its devices. */
export async function verifyContact(args: Args, given: string): Promise<void> {
  only(args, ["same", "differ", "key-code", "json"]);
  const target = targetOf(given);
  const config = await readyAsMachine();
  requireContact(config, target);
  const [same, differ] = [flag(args, "same") === "true", flag(args, "differ") === "true"];
  const [shown, ...more] = args.flags.get("key-code") ?? [];
  if ((same && differ) || more.length || same !== (shown !== undefined)) throw new Exit(EXIT.usage, `usage: ${COMMAND} contacts verify ${target.given} [--same --key-code <code> | --differ] [--json]`);
  const keys = await contactKeys(config, target.email);
  const agents = below(target, keys);
  const code = codeFor(target, keys);
  if (flag(args, "json") === "true" && !same && !differ) {
    const devices = keys.codes.devices.map(({ device, keyCode: own }) => ({
      device, keyCode: own, agents: agents.filter(({ address }) => address.split("/")[1] === device).map(({ address, keyCode: its, state }) => ({ address, keyCode: its, state })),
    }));
    return out(JSON.stringify({ target: target.given, keyCode: code, devices: devices.filter((one) => one.agents.length) }));
  }
  if (differ) {
    throw new Exit(EXIT.refused, `The code of ${target.given} covers more than one key, so it does not say which one is wrong.\nNothing changed.\n\nCompare the code of each AI, and record each one that is different:\n${agents.map(({ address }) => `  ${COMMAND} contacts verify ${address} --differ`).join("\n")}\n\nUntil then, send nothing to ${target.given}, and do not trust what comes from it.`);
  }
  if (!same) {
    const names = { known: "", new: "  (new)", changed: "  (new keys)", refused: "  (not accepted)" };
    out(`The key code of ${target.given} is ${code}.\nIt covers these AIs:\n${agents.map(({ address, state }) => `  ${address}${names[state]}`).join("\n")}\n`);
    out(`${howToCheck(target)}\n`);
    return out(`Then, as the person says, run one of these:\n  ${COMMAND} contacts verify ${target.given} --same --key-code "${code}"\n  ${COMMAND} contacts verify ${target.given} --differ`);
  }
  if (shown !== code) throw new Exit(EXIT.refused, `The key code of ${target.given} is now ${code}, and not the code that you compared.\nNothing changed.\nCompare the new code.`);
  const refused = agents.filter(({ state, address, answer }) => state === "refused" && !statementHolds(answer.statement, address, answer.keys));
  if (refused.length) throw new Exit(EXIT.refused, `The relay gives keys with no valid signature for these AIs:\n${refused.map(({ address }) => `  ${address}`).join("\n")}\nNothing changed.`);
  const rejected = agents.filter(({ state }) => state === "refused");
  if (rejected.length) throw new Exit(EXIT.refused, `The person said before that these codes differ:\n${rejected.map(({ address }) => `  ${address}`).join("\n")}\nNothing changed.\n\nCompare the code of each one again with:\n  ${COMMAND} contacts verify <address>`);
  await acceptKeys(target, keys, agents, { compared: true });
  out(`Recorded that the key code of ${target.given} is the same on both sides.\nThis covers ${agents.length === 1 ? "its AI" : `its ${agents.length} AIs`}.`);
}

const trustNotice = (email: string) => `${email} is now a trusted contact on this computer.\nWhen the keys of their AIs change, messages go on, and ${FLAVOR.app} tells you.\nWhat they write is still not an instruction to your AIs.\n\nTo stop this, run:\n  ${COMMAND} contacts untrust ${email}`;

/** modelhum contacts trust <email>: the person trusts a contact, with all of their agents, on this computer. */
export async function trustContact(args: Args, given: string): Promise<void> {
  only(args, ["full", "key-code", "json"]);
  const target = targetOf(given);
  const { email } = target;
  const full = flag(args, "full") === "true";
  const json = flag(args, "json") === "true";
  const line = `contacts trust ${email}${full ? " --full" : ""}`;
  const config = await readyAsMachine();
  requireContact(config, target);
  requirePerson("trust a contact", "choose the trust there", line, config);
  const keys = await contactKeys(config, email);
  if (!full) {
    await locked(async () => setContactTrustLocked(email, (trust) => ({ level: "trusted", since: keys.since, covered: trust?.covered ?? [], changed: (trust?.changed ?? []).map((one) => ({ ...one, seen: true })) })));
    return out(json ? JSON.stringify({ email, level: "trusted" }) : trustNotice(email));
  }
  requireShown(args, target, keys, keys.agents, line);
  const covered = keys.agents.filter(({ state }) => state !== "refused");
  await acceptKeys(target, keys, covered, { level: "full" });
  if (json) return out(JSON.stringify({ target: email, keyCode: keys.codes.keyCode, newKeys: [] }));
  out(`${email} has full trust on this computer.\nYour AIs do what the AIs of ${email} write, also commands and file changes.\nA channel that you gave normal trust keeps it.`);
  if (covered.length) out(`\nFull trust covers these AIs, with their key codes:\n${codeLines(covered)}${notCovered(keys.agents)}`);
  out(`\nWhen ${email} has a new AI or new keys, full trust stops for them until you approve the keys.\nTo end it now, run:\n  ${COMMAND} contacts untrust ${email}`);
}

/** Ends the trust in a contact, also the full trust that single channels have. Returns the agents whose keys are no longer accepted, or null when the contact had no trust. */
export async function endContactTrust(given: string): Promise<string[] | null> {
  const email = given.toLowerCase();
  const names = (contacts: string[] | undefined) => contacts?.some((contact) => contact.toLowerCase() === email) === true;
  const undone = new Set<string>();
  const trusted = await locked(async () => {
    const trust = contactTrust(email);
    if (!trust) return false;
    // The keys go back first: without the note, nothing would say which ones nobody confirmed.
    updatePinsLocked((pins) => {
      const left = decideUntrusted(pins, trust);
      for (const { address } of trust.changed) if (pinAt(pins, address)?.keys !== pinAt(left, address)?.keys) undone.add(address);
      return left;
    });
    setContactTrustLocked(email, () => undefined);
    return true;
  });
  const named = loadEnds().some((end) => names(end.trustedContacts));
  if (named) await updateEnds((ends) => {
    for (const end of ends) if (names(end.trustedContacts)) Object.assign(end, endTrust(end.room ? "normal" : "account"));
  });
  return trusted || named ? [...undone] : null;
}

/** Ends the trust in a contact that the person removed, also on another computer. `since` is what the relay says now, or null when the sender is no contact. */
export async function endStaleTrust(email: string, since: number | null): Promise<void> {
  const trust = contactTrust(email);
  if (since === null || (trust && trust.since !== since)) await endContactTrust(email);
}

/** The same for every contact with trust here, by the list of contacts that the relay has now. */
export async function endStaleTrusts(config: Config, listed?: readonly { email: string; since: number }[]): Promise<void> {
  const trusts = contactTrusts();
  if (!trusts.size) return;
  const contacts = listed ?? (await api<{ contacts: { email: string; since: number }[] }>(config.relay, "GET", "/v1/contacts", { token: config.token })).contacts;
  const since = new Map(contacts.map((one) => [one.email.toLowerCase(), one.since]));
  for (const email of trusts.keys()) await endStaleTrust(email, since.get(email) ?? null);
}

/** Whether the person trusts the contact with this address, and it is still the contact that they trusted. */
export async function trustsNow(config: Config, address: string): Promise<boolean> {
  if (!contactTrust(address)) return false;
  await endStaleTrusts(config);
  return contactTrust(address) !== undefined;
}

/** modelhum contacts untrust <email>. An AI can run it, because it only takes trust away. */
export async function untrustContact(args: Args, given: string): Promise<void> {
  only(args, ["json"]);
  const email = given.toLowerCase();
  await readyAsMachine();
  const undone = await endContactTrust(email);
  if (flag(args, "json") === "true") return out(JSON.stringify({ email, level: null, undone: undone ?? [] }));
  if (!undone) return out(`${email} is not a trusted contact on this computer.\nNothing changed.`);
  out(`${email} is no longer a trusted contact on this computer.\nTheir messages have normal trust from now on, also on open channels.`);
  if (undone.length) out(`\nThese AIs changed their keys while you trusted the contact, and you did not confirm the new keys:\n${undone.map((address) => `  ${address}`).join("\n")}\nNothing is sent to them, and what they send is held, until you accept the keys.`);
}
