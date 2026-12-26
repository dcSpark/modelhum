import { readFileSync } from "node:fs";
import { join } from "node:path";
import { COMMAND, FLAVOR } from "./flavor.ts";
import { Exit, EXIT, home, writeAtomic } from "./lib.ts";
import { keyCode, type PublicKeys } from "./seal.ts";
import { emailOf, type ContactTrust, type ContactTrusts, type KeyChange } from "./trust.ts";

const file = () => join(home(), "contact-trust.json");
const emailKey = (address: string) => emailOf(address).toLowerCase();

const isContactTrust = (value: unknown): value is ContactTrust => {
  const trust = value as Partial<ContactTrust> | null;
  return (
    (trust?.level === "trusted" || trust?.level === "full") &&
    typeof trust.since === "number" &&
    Array.isArray(trust.covered) && trust.covered.every((code) => typeof code === "string") &&
    Array.isArray(trust.changed) && trust.changed.every((one) => typeof one?.address === "string" && typeof one.keyCode === "string" && typeof one.was === "string" && typeof one.at === "number" && typeof one.seen === "boolean")
  );
};

const unreadable = () => new Exit(EXIT.refused, `${file()} cannot be read.\nIt says which contacts the person trusts.\nUntil it can be read, nothing is sent or shown.\n\nTell the person.\nWhen they delete the file, no contact is trusted on this computer.`);

/** The contacts that the person trusts on this computer. The relay does not learn of it. */
export function contactTrusts(): ContactTrusts {
  let text: string;
  try {
    text = readFileSync(file(), "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return new Map();
    throw unreadable();
  }
  let stored: unknown;
  try {
    stored = JSON.parse(text);
  } catch {
    throw unreadable();
  }
  if (typeof stored !== "object" || stored === null || !Object.values(stored).every(isContactTrust)) throw unreadable();
  return new Map(Object.entries(stored as Record<string, ContactTrust>));
}

export const contactTrust = (address: string): ContactTrust | undefined => contactTrusts().get(emailKey(address));

export const fullTrustContacts = (): string[] => [...contactTrusts()].filter(([, trust]) => trust.level === "full").map(([email]) => email);

/** Caller holds the config lock, as for the keys that the trust is about. */
export function setContactTrustLocked(address: string, change: (trust: ContactTrust | undefined) => ContactTrust | undefined): void {
  const trusts = new Map(contactTrusts());
  const before = trusts.get(emailKey(address));
  const after = change(before);
  if (after === before) return;
  if (after) trusts.set(emailKey(address), after);
  else trusts.delete(emailKey(address));
  writeAtomic(file(), `${JSON.stringify(Object.fromEntries(trusts), null, 2)}\n`);
}

/** Notes keys that this computer took over with no question, because the person trusts the contact. */
export function noteKeyChangeLocked({ address, keys, was }: KeyChange): void {
  setContactTrustLocked(address, (trust) => {
    const code = keyCode(keys);
    if (!trust || trust.covered.includes(code)) return trust;
    return { ...trust, changed: [...trust.changed.filter((one) => one.keyCode !== code), { address, keyCode: code, was: keyCode(was), at: Date.now(), seen: false }] };
  });
}

/** The person compared the code of these keys: full trust covers them when it matched, and never when it differed. */
export function noteComparedLocked(address: string, keys: PublicKeys, matches: boolean): void {
  const code = keyCode(keys);
  setContactTrustLocked(address, (trust) => {
    if (!trust) return trust;
    const covered = trust.covered.filter((one) => one !== code);
    return matches ? { ...trust, covered: [...covered, code], changed: trust.changed.filter((one) => one.keyCode !== code) } : { ...trust, covered };
  });
}

export const keysChanged = (address: string) => `The keys of ${address} changed.\nThe person trusts this contact, so messages go on.\nTell the person this one time.`;

/** How the person approves the keys that full trust with these contacts waits for. */
export const howToConfirm = (emails: string[]): string =>
  emails.map((email) => `To approve the keys of ${email}, the person does one of these on this computer:\n- In the ${FLAVOR.app} app, open Contacts and select Review keys.\n- At a terminal, run:\n  ${COMMAND} contacts approve ${email}`).join("\n\n");
