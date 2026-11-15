// `handoff setup` on a relay where people sign in, from a terminal (rule A-18 in
// lite/spec/addresses.md). The machine asks the relay for an agent and shows the person an
// address and a code. The person opens the address in a browser on any device, signs in,
// enters the code, and approves. The machine then collects the agent and makes its keys.
//
// The request is kept in link.json until it is collected. A setup that stopped waiting, as one
// that an agent program runs does after a minute, picks the same request up when it runs again,
// so the code the person has stays the one that counts.

import { mkdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { api, enroll, Exit, EXIT, home, newMachineId, out, PROGRAMS, RelayError, who, writeAtomic } from "./lib.ts";

/** What a machine asks for: an agent's name, a device's name and whether the person chose it, and the program the agent is for. */
export interface Asked {
  agent: string;
  device: string;
  chosen: boolean;
  program: string | null;
}

/** A request that waits for the person, as link.json holds it. */
interface Link extends Asked {
  relay: string;
  /** The id this machine made for itself. The relay keeps it for the agent's device. */
  machine: string;
  /** The secret that collects the agent. Only this machine has it. */
  poll: string;
  code: string;
  page: string;
  expires: number;
}

/** What the relay answers when the machine asks whether the person approved. */
type Answer = { state: "waiting"; expires: number } | Approved;
type Approved = { state: "approved"; email: string; name: string; device: string; agent: string; address: string; token: string };

const linkPath = () => join(home(), "link.json");
const POLL_MS = 2000;

function keptLink(): Link | null {
  try {
    const link = JSON.parse(readFileSync(linkPath(), "utf8")) as Partial<Link>;
    const text = (value: unknown) => typeof value === "string" && value !== "";
    if (["relay", "agent", "device", "machine", "poll", "code", "page"].every((key) => text(link[key as keyof Link])) && typeof link.expires === "number" && typeof link.chosen === "boolean") {
      return link as Link;
    }
  } catch {
    // None, or one that cannot be read, which a new request replaces.
  }
  return null;
}

/** Drops a request that is answered, gone, or no longer needed. */
export const forgetLink = (): void => rmSync(linkPath(), { force: true });

const sameAsk = (link: Link, relay: string, asked: Asked) =>
  link.relay === relay && link.agent === asked.agent && link.device === asked.device && link.chosen === asked.chosen && link.program === asked.program;

/** What the relay says of a request now, or null when it has none: it expired, or its agent was collected. */
async function poll(link: Link): Promise<Answer | null> {
  try {
    return await api<Answer>(link.relay, "POST", "/v1/links/poll", { body: { poll: link.poll } });
  } catch (e) {
    if (e instanceof RelayError && e.code === "no_such_link") return null;
    if (e instanceof RelayError && e.code === "declined") {
      forgetLink();
      throw new Exit(EXIT.refused, "the person declined this machine's request in the browser, so nothing was set up. To ask again, run: handoff setup");
    }
    throw e;
  }
}

async function ask(relay: string, asked: Asked): Promise<Link> {
  const machine = newMachineId();
  const made = await api<{ code: string; poll: string; page: string; expires: number }>(relay, "POST", "/v1/links", {
    body: { agent: asked.agent, device: asked.device, chosen: asked.chosen, machine, ...(asked.program ? { for: asked.program } : {}) },
  });
  const link: Link = { ...asked, relay, machine, poll: made.poll, code: made.code, page: made.page, expires: made.expires };
  mkdirSync(home(), { recursive: true, mode: 0o700 });
  writeAtomic(linkPath(), `${JSON.stringify(link, null, 2)}\n`);
  return link;
}

const clock = (ms: number) => new Date(ms).toISOString().slice(11, 16);
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Asks for an agent, or picks up the request that this machine made before, and waits up to
 * `wait` seconds for the person to approve it. Without `wait` it waits as long as the code
 * works when the command runs in a terminal, and a minute otherwise, so that an agent program
 * gets its turn back to tell the person.
 */
export async function setupInBrowser(relay: string, asked: Asked, wait: number | undefined): Promise<void> {
  const kept = keptLink();
  const resumed = kept && sameAsk(kept, relay, asked) ? kept : null;
  const answer = resumed ? await poll(resumed) : null;
  // A kept request that the relay no longer has expired, so a new one takes its place.
  const link = resumed && answer ? resumed : await ask(relay, asked);
  const made = answer?.state === "approved" ? answer : await approval(link, answer?.expires ?? link.expires, wait);

  // The token is saved, and the keys made, before the request is forgotten, so a run that is cut
  // off here leaves a machine that is set up.
  await enroll({ relay, email: made.email, name: made.name, device: made.device, machine: link.machine, agents: {} }, made.agent, { token: made.token, ...(asked.program ? { for: asked.program } : {}) });
  forgetLink();
  out(`Ready. You are ${who({ email: made.email, name: made.name, address: made.address })} on ${relay}.`);
  if (made.device !== asked.device) {
    out(`This machine is the device ${made.device}, because ${asked.device} is another machine of yours. If ${asked.device} was this machine before it was set up again, remove it with handoff devices remove ${asked.device}, then take its name with handoff devices rename ${asked.device}`);
  }
  out("Next: handoff connect <colleague's email>");
}

/** Shows the person what to do, and waits until they approved, the wait is over, or the code expired. */
async function approval(link: Link, expires: number, wait: number | undefined): Promise<Approved> {
  const program = link.program ? `${PROGRAMS[link.program] ?? link.program} on this machine` : "this machine";
  out(`${link.relay} makes accounts when a person signs in, so that the email is theirs. To give ${program} its agent:`);
  out(`  1. Open ${link.page} in a browser, on this or any other device.`);
  out(`  2. Sign in, and enter the code ${link.code}`);
  out(`The code works once, until ${clock(expires)} UTC. Enter it only on that page.`);
  out("Waiting for the person to approve...");
  const seconds = wait ?? (process.stdin.isTTY ? Infinity : 60);
  const until = Math.min(expires, Date.now() + seconds * 1000);
  for (;;) {
    if (Date.now() >= until) {
      throw new Exit(
        EXIT.refused,
        until < expires
          ? `nobody approved within ${seconds} seconds. The code ${link.code} works until ${clock(expires)} UTC. When the person has approved it at ${link.page}, run handoff setup again, which then finishes.`
          : `the code ${link.code} expired before anyone approved it. Run handoff setup again for a new one.`,
      );
    }
    await sleep(Math.min(POLL_MS, until - Date.now()));
    const answer = await poll(link);
    if (!answer) {
      forgetLink();
      throw new Exit(EXIT.refused, `the request for the code ${link.code} is gone, because it expired or another handoff setup collected it. Run handoff setup again.`);
    }
    if (answer.state === "approved") return answer;
  }
}
