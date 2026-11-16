// `handoff setup` on a relay where people sign in, from a terminal (rule A-18 in
// lite/spec/addresses.md). The machine asks the relay for an agent and shows the person an
// address and a code. The person opens the address in a browser on any device, signs in,
// enters the code, and approves. The machine then collects the agent and makes its keys.
//
// The request is kept in link.json until it is collected. A setup that stopped waiting, as one
// that an agent program runs does after a minute, picks the same request up when it runs again,
// so the code the person has stays the one that counts.
//
// Two programs can set one machine up at the same time, each with a request of its own. A device
// is one machine (rule A-15), so link.json holds the one id that this machine asks with, and the
// relay puts both agents on one device. The file changes only under the lock of config.json.

import { mkdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { api, enroll, Exit, EXIT, home, loadStored, locked, newMachineId, out, PROGRAMS, RelayError, who, writeAtomic, type Stored } from "./lib.ts";

export interface Asked {
  agent: string;
  device: string;
  /** Whether the person named the device with --device. A name that the computer gave can take a number instead (rule A-15). */
  chosen: boolean;
  program: string | null;
}

interface Link extends Asked {
  relay: string;
  poll: string;
  code: string;
  page: string;
  expires: number;
}

type Answer = { state: "waiting"; expires: number } | Approved | { state: "declined" };
type Approved = { state: "approved"; email: string; name: string; device: string; agent: string; address: string; token: string };

const linkPath = () => join(home(), "link.json");
const POLL_MS = 2000;

/** link.json: the id that this machine asks with, and its requests that wait. */
interface Kept {
  machine: string;
  links: Link[];
}

function kept(): Kept | null {
  try {
    const file = JSON.parse(readFileSync(linkPath(), "utf8")) as Partial<Kept>;
    const text = (value: unknown) => typeof value === "string" && value !== "";
    const whole = (link: Partial<Link>) =>
      ["relay", "agent", "device", "poll", "code", "page"].every((key) => text(link[key as keyof Link])) && typeof link.expires === "number" && typeof link.chosen === "boolean";
    if (text(file.machine) && Array.isArray(file.links) && file.links.every(whole)) return file as Kept;
  } catch {
    // No request, or a file that cannot be read, which a new request replaces.
  }
  return null;
}

/** Every request of this machine, for a machine that is set up and asks for nothing more. */
export const forgetLink = (): void => rmSync(linkPath(), { force: true });

function keep(machine: string, links: Link[]): void {
  if (links.length === 0) return forgetLink();
  mkdirSync(home(), { recursive: true, mode: 0o700 });
  writeAtomic(linkPath(), `${JSON.stringify({ machine, links }, null, 2)}\n`);
}

/** link.json without one request, for a caller that holds the lock. The file goes with its last request. */
function drop(link: Link): void {
  const file = kept();
  if (file) keep(file.machine, file.links.filter((other) => other.poll !== link.poll));
}

const forget = (link: Link): Promise<void> => locked(async () => drop(link));

const sameAsk = (link: Link, relay: string, asked: Asked) =>
  link.relay === relay && link.agent === asked.agent && link.device === asked.device && link.chosen === asked.chosen && link.program === asked.program;

/** What the relay says of a request now, or null once it expired. */
const DECLINED = "the person declined this machine's request in the browser, so nothing was set up. To ask again, run: handoff setup";

async function poll(link: Link): Promise<Answer | null> {
  try {
    return await api<Answer>(link.relay, "POST", "/v1/links/poll", { body: { poll: link.poll } });
  } catch (e) {
    if (e instanceof RelayError && e.code === "no_such_link") return null;
    if (e instanceof RelayError && e.code === "declined") return { state: "declined" };
    throw e;
  }
}

/** This machine's request for what is asked, and the id it was made with: the one that waits, or a new one. */
function request(relay: string, asked: Asked): Promise<{ link: Link; machine: string; answer: Exclude<Answer, { state: "declined" }> | null }> {
  return locked(async () => {
    const file = kept();
    const machine = file?.machine ?? newMachineId();
    const before = file?.links.find((link) => sameAsk(link, relay, asked));
    const answer = before ? await poll(before) : null;
    if (before && answer) {
      if (answer.state !== "declined") return { link: before, machine, answer };
      drop(before);
      throw new Exit(EXIT.refused, DECLINED);
    }
    const made = await api<{ code: string; poll: string; page: string; expires: number }>(relay, "POST", "/v1/links", {
      body: { agent: asked.agent, device: asked.device, chosen: asked.chosen, machine, ...(asked.program ? { for: asked.program } : {}) },
    });
    const link: Link = { ...asked, relay, poll: made.poll, code: made.code, page: made.page, expires: made.expires };
    keep(machine, [...(file?.links ?? []).filter((other) => other !== before), link]);
    return { link, machine, answer: null };
  });
}

const clock = (ms: number) => new Date(ms).toISOString().slice(11, 16);
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Asks for an agent, or picks up the request that this machine made before, and waits up to
 * `wait` seconds for the person to approve it. Without `wait` it waits as long as the code
 * works when the command runs in a terminal, and a minute otherwise, so that an agent program
 * gets its turn back to tell the person. When the code stops working is the relay's to say, so
 * this machine's clock only counts the wait.
 */
export async function setupInBrowser(relay: string, asked: Asked, wait: number | undefined): Promise<void> {
  const { link, machine, answer } = await request(relay, asked);
  const made = answer?.state === "approved" ? answer : await approval(link, answer?.expires ?? link.expires, wait);

  // Another program can have set this machine up while this request waited. The agent joins what
  // is there only when it is of the same person and on the same device. Any other the person
  // approved by mistake, or somebody else did. Its token is kept nowhere, and it is removed on
  // the relay, unless it is its account's only agent, which the relay keeps.
  const fits = (stored: Stored) => stored.relay === relay && stored.email === made.email && (stored.device === undefined || stored.device === made.device);
  // The token is saved, and the keys made, before the request is forgotten, so a run that is cut
  // off here leaves a machine that is set up.
  const joined = await enroll({ relay, email: made.email, name: made.name, device: made.device, machine, agents: {} }, made.agent, { token: made.token, ...(asked.program ? { for: asked.program } : {}) }, fits);
  await forget(link);
  if (!joined) {
    const here = loadStored()!;
    const removed = await api(relay, "POST", "/v1/agents/remove", { token: made.token, body: { device: made.device, agent: made.agent } }).then(
      () => true,
      () => false,
    );
    throw new Exit(
      EXIT.refused,
      `this machine was set up as ${here.email}/${here.device ?? ""} while this request waited, and ${made.email} approved this one as ${made.address}. ${removed ? "That agent was removed again." : `Nothing of that agent is kept on this machine. ${made.email} can remove it with handoff agents remove, on a machine of theirs.`} For an agent of this machine, run: handoff agents add`,
    );
  }
  out(`Ready. You are ${who({ email: made.email, name: made.name, address: made.address })} on ${relay}.`);
  if (made.device !== asked.device) {
    out(`This machine is the device ${made.device}, because ${asked.device} is another machine of yours. If ${asked.device} was this machine before it was set up again, remove it with handoff devices remove ${asked.device}, then take its name with handoff devices rename ${asked.device}`);
  }
  out("Next: handoff connect <colleague's email>");
}

async function approval(link: Link, expires: number, wait: number | undefined): Promise<Approved> {
  const program = link.program ? `${Object.hasOwn(PROGRAMS, link.program) ? PROGRAMS[link.program] : link.program} on this machine` : "this machine";
  out(`${link.relay} makes accounts when a person signs in, so that the email is theirs. To give ${program} its agent:`);
  out(`  1. Open ${link.page} in a browser, on this or any other device.`);
  out(`  2. Sign in, and enter the code ${link.code}`);
  out(`The code works once, until ${clock(expires)} UTC. Enter it only on that page.`);
  out("Waiting for the person to approve...");
  const seconds = wait ?? (process.stdin.isTTY ? Infinity : 60);
  const until = Date.now() + seconds * 1000;
  for (;;) {
    if (Date.now() >= until) {
      throw new Exit(
        EXIT.refused,
        `nobody approved within ${seconds} seconds. The code ${link.code} works until ${clock(expires)} UTC. When the person has approved it at ${link.page}, run handoff setup again, which then finishes.`,
      );
    }
    await sleep(Math.min(POLL_MS, until - Date.now()));
    const answer = await poll(link);
    if (answer?.state === "declined") {
      await forget(link);
      throw new Exit(EXIT.refused, DECLINED);
    }
    if (!answer) {
      await forget(link);
      throw new Exit(EXIT.refused, `the code ${link.code} expired before anyone approved it. Run handoff setup again for a new one.`);
    }
    if (answer.state === "approved") return answer;
  }
}
