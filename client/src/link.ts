// `handoff setup` on a relay where people sign in (rule A-18 in spec/addresses.md). The
// machine asks the relay for an agent for each AI program on it, opens the relay's page in this
// machine's browser, and shows the person the code. The person signs in there, or in a browser
// on any other device with the code, ticks the programs they want, and approves. The machine
// then collects the agents and makes their keys.
//
// The request is kept in link.json until it is collected. A setup that stopped waiting, as one
// that an agent program runs does after a minute, picks the same request up when it runs again,
// so the code the person has stays the one that counts. So does a setup that another program on
// this machine runs meanwhile, when the request asks for its agent too.
//
// The agents are collected once, by whichever setup that waits looks first, and under the lock
// of config.json, so that two setups never collect the same request. A device is one machine
// (rule A-15), so link.json also holds the one id that this machine asks with.

import { spawn } from "node:child_process";
import { appendFileSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { platform } from "node:os";
import { join } from "node:path";
import { api, enrollLocked, Exit, EXIT, giveSkill, home, loadStored, locked, newMachineId, out, PROGRAMS, RelayError, tellSkill, unmarked, who, writeAtomic, type NewAgents, type Stored } from "./lib.ts";

/** An agent that the machine asks for, and the program on it that the agent is for. */
export interface AskedAgent {
  agent: string;
  program: string | null;
}

export interface Asked {
  /** The agents asked for. The first is for the program that runs setup. */
  agents: AskedAgent[];
  device: string;
  /** Whether the person named the device with --device. A name that the computer gave can take a number instead (rule A-15). */
  chosen: boolean;
}

interface Link extends Asked {
  relay: string;
  poll: string;
  code: string;
  page: string;
  expires: number;
}

type Approved = { state: "approved"; email: string; name: string; device: string; agents: { agent: string; address: string; token: string }[] };
type Answer = { state: "waiting"; expires: number } | Approved | { state: "declined" };
/** Where a request stands for this setup: waiting, set up by this run, or done with by another setup on this machine. */
type Outcome = { state: "waiting"; expires: number } | { state: "done"; made: Approved; skills: ReturnType<typeof giveSkill> } | { state: "elsewhere" };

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
      ["relay", "device", "poll", "code", "page"].every((key) => text(link[key as keyof Link])) &&
      typeof link.expires === "number" &&
      typeof link.chosen === "boolean" &&
      Array.isArray(link.agents) &&
      link.agents.length > 0 &&
      link.agents.every((a) => text(a?.agent));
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

const isKept = (link: Link) => kept()?.links.some((other) => other.poll === link.poll) === true;

/** A request that waits for the same device, and asks for the agent that this setup is for. */
const covers = (link: Link, relay: string, asked: Asked) =>
  link.relay === relay && link.device === asked.device && link.chosen === asked.chosen && link.agents.some((a) => a.agent === asked.agents[0]!.agent);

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

/**
 * Asks the relay about a request, for a caller that holds the lock. Once the person approved it,
 * this collects the agents and sets the machine up with them, before link.json forgets it, so a
 * run that is cut off in between leaves a request that the next run collects again. Null is the
 * answer for a request that expired.
 */
async function settleLink(link: Link, machine: string): Promise<Outcome | null> {
  const answer = await poll(link);
  if (!answer) {
    drop(link);
    return null;
  }
  if (answer.state === "declined") {
    drop(link);
    throw new Exit(EXIT.refused, DECLINED);
  }
  if (answer.state === "waiting") return answer;
  const programOf = (agent: string) => link.agents.find((a) => a.agent === agent)?.program ?? null;
  const agents: NewAgents = Object.fromEntries(answer.agents.map((a) => [a.agent, { token: a.token, ...(programOf(a.agent) ? { for: programOf(a.agent)! } : {}) }]));
  // The machine can have been set up meanwhile, as with an invite code. The agents join what is
  // there only when it is of the same person and on the same device. Any others the person
  // approved by mistake, or somebody else did. Their tokens are kept nowhere, and they are
  // removed on the relay, except the account's last agent, which the relay keeps.
  const fits = (stored: Stored) => stored.relay === link.relay && stored.email === answer.email && (stored.device === undefined || stored.device === answer.device);
  const joined = await enrollLocked({ relay: link.relay, email: answer.email, name: answer.name, device: answer.device, machine, agents: {} }, agents, fits);
  drop(link);
  if (!joined) {
    const here = loadStored()!;
    let removed = 0;
    for (const a of answer.agents) {
      await api(link.relay, "POST", "/v1/agents/remove", { token: a.token, body: { device: answer.device, agent: a.agent } }).then(
        () => removed++,
        () => {},
      );
    }
    const addresses = answer.agents.map((a) => a.address).join(", ");
    const all = removed === answer.agents.length;
    throw new Exit(
      EXIT.refused,
      `this machine was set up as ${here.email}/${here.device ?? ""} while this request waited, and ${answer.email} approved this one as ${addresses}. ${all ? "Those agents were removed again." : `Nothing of them is kept on this machine. ${answer.email} can remove them with handoff agents remove, on a machine of theirs.`} For an agent of this machine, run: handoff agents add`,
    );
  }
  // Each program that got an agent gets the skill too, as one that came after the install has none (rule A-20).
  const skills = giveSkill(Object.values(agents).flatMap((agent) => (agent.for ? [agent.for] : [])));
  return { state: "done", made: answer, skills };
}

/** This machine's request for what is asked: the one that waits, or a new one, which `fresh` says. The page opens only for a new one. */
function request(relay: string, asked: Asked): Promise<{ link: Link; machine: string; outcome: Outcome; fresh: boolean }> {
  return locked(async () => {
    const file = kept();
    const machine = file?.machine ?? newMachineId();
    const before = file?.links.find((link) => covers(link, relay, asked));
    const outcome = before ? await settleLink(before, machine) : null;
    if (before && outcome) return { link: before, machine, outcome, fresh: false };
    const made = await api<{ code: string; poll: string; page: string; expires: number }>(relay, "POST", "/v1/links", {
      body: { agents: asked.agents.map((a) => ({ agent: a.agent, ...(a.program ? { for: a.program } : {}) })), device: asked.device, chosen: asked.chosen, machine },
    });
    const link: Link = { ...asked, relay, poll: made.poll, code: made.code, page: made.page, expires: made.expires };
    keep(machine, [...(kept()?.links ?? []), link]);
    return { link, machine, outcome: { state: "waiting", expires: made.expires }, fresh: true };
  });
}

/** A request of this machine that still waits for the person: the page and the code to approve it with. */
export interface Waiting {
  code: string;
  page: string;
  expires: number;
}

/**
 * Finishes a setup that the person approved after the setup that asked stopped waiting, as one
 * that an agent program runs does after a minute. `handoff status` does this each time it looks,
 * and the Handoff app runs it every 20 seconds, so a Mac with the app open sets itself up once
 * the person approves, with no step after that (rule A-18). It asks for nothing new and opens
 * no page. A request that was declined or that expired is dropped, and one that the relay could
 * not be asked about stays for the next look. Returns the request that still waits, if any.
 */
export async function finishApproved(): Promise<Waiting | null> {
  if (!kept()) return null;
  return locked(async () => {
    const file = kept();
    let waiting: Link | null = null;
    for (const link of file?.links ?? []) {
      try {
        const outcome = await settleLink(link, file!.machine);
        if (outcome?.state === "waiting") waiting ??= link;
      } catch {
        // Declined, set up meanwhile as someone else, or the relay out of reach: settleLink
        // dropped the first two, and the last waits for the next look.
      }
    }
    return waiting && { code: waiting.code, page: waiting.page, expires: waiting.expires };
  });
}

/**
 * Opens an address in the browser of the person at this machine. Not over SSH, where the
 * person is elsewhere, and not on a Linux machine without a display. Tests name a file in
 * HANDOFF_OPEN_FILE, which gets the address instead, so that no test opens a browser.
 */
function openInBrowser(address: string): boolean {
  if (process.env.SSH_CONNECTION || process.env.SSH_TTY) return false;
  const file = process.env.HANDOFF_OPEN_FILE;
  if (file !== undefined) {
    if (file !== "") appendFileSync(file, `${address}\n`);
    return file !== "";
  }
  const opener: [string, string[]] | null =
    platform() === "darwin" ? ["open", [address]] : platform() === "win32" ? ["cmd", ["/c", "start", "", address]] : process.env.DISPLAY || process.env.WAYLAND_DISPLAY ? ["xdg-open", [address]] : null;
  if (!opener) return false;
  const child = spawn(opener[0], opener[1], { stdio: "ignore", detached: true, env: unmarked() });
  child.on("error", () => {});
  child.unref();
  return true;
}

const clock = (ms: number) => new Date(ms).toISOString().slice(11, 16);
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const programName = (a: AskedAgent) => (a.program ? (Object.hasOwn(PROGRAMS, a.program) ? PROGRAMS[a.program]! : a.program) : `the agent ${a.agent}`);
const listed = (names: string[]) => (names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`);

/**
 * Asks for this machine's agents, or picks up the request that this machine made before, and
 * waits up to `wait` seconds for the person to approve it. Without `wait` it waits as long as
 * the code works when the command runs in a terminal, and a minute otherwise, so that an agent
 * program gets its turn back to tell the person. When the code stops working is the relay's to
 * say, so this machine's clock only counts the wait.
 */
export async function setupInBrowser(relay: string, asked: Asked, wait: number | undefined, browser = true): Promise<void> {
  const { link, machine, outcome, fresh } = await request(relay, asked);
  const ended = outcome.state === "waiting" ? await approval(link, machine, outcome.expires, fresh && browser, wait) : outcome;
  const mine = asked.agents[0]!;
  if (ended.state === "elsewhere") {
    // Another setup on this machine collected the request, or saw it end.
    const stored = loadStored();
    if (!stored) throw new Exit(EXIT.refused, "the request ended in another handoff setup on this machine before it set anything up. To ask again, run: handoff setup");
    if (!stored.agents[mine.agent]) {
      throw new Exit(EXIT.refused, `this machine is set up as ${stored.email}/${stored.device ?? ""}, and the person approved no agent for ${programName(mine)}. To add one, run: handoff agents add`);
    }
    out(`Ready. You are ${who({ email: stored.email, name: stored.name, address: `${stored.email}/${stored.device}/${mine.agent}` })} on ${relay}.`);
    out("Next: handoff contacts add <colleague's email>");
    return;
  }
  const { made } = ended;
  const own = made.agents.find((a) => a.agent === mine.agent);
  const others = made.agents.filter((a) => a !== own).map((a) => `${a.address} for ${programName(link.agents.find((b) => b.agent === a.agent)!)}`);
  if (own) out(`Ready. You are ${who({ email: made.email, name: made.name, address: own.address })} on ${relay}.`);
  else out(`Ready. The person approved no agent for ${programName(mine)}, so this program has none yet. To add one, run: handoff agents add`);
  if (others.length > 0) out(`This machine also has ${listed(others)}.`);
  tellSkill(ended.skills);
  if (made.device !== asked.device) {
    out(`This machine is the device ${made.device}, because ${asked.device} is another machine of yours. If ${asked.device} was this machine before it was set up again, remove it with handoff devices remove ${asked.device}, then take its name with handoff devices rename ${asked.device}`);
  }
  out("Next: handoff contacts add <colleague's email>");
}

async function approval(link: Link, machine: string, expires: number, fresh: boolean, wait: number | undefined): Promise<Exclude<Outcome, { state: "waiting" }>> {
  // The code goes after # in the address, so it stays in the browser and reaches no server's log.
  const opened = fresh && openInBrowser(`${link.page}#${link.code}`);
  out(`To set up ${listed(link.agents.map(programName))} on this machine, the person signs in at ${link.relay} and approves it.`);
  if (opened) out(`The page is open in this machine's browser. If it is not, open ${link.page} in a browser, on this or any other device, sign in, and enter the code ${link.code}`);
  else out(`Open ${link.page} in a browser, on this or any other device, sign in, and enter the code ${link.code}`);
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
    const outcome = await locked(async () => (isKept(link) ? ((await settleLink(link, machine)) ?? "expired") : ({ state: "elsewhere" } as const)));
    if (outcome === "expired") throw new Exit(EXIT.refused, `the code ${link.code} expired before anyone approved it. Run handoff setup again for a new one.`);
    if (outcome.state !== "waiting") return outcome;
  }
}
