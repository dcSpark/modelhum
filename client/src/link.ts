import { spawn } from "node:child_process";
import { appendFileSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { platform } from "node:os";
import { basename, dirname, isAbsolute, join } from "node:path";
import { chooseAnalytics } from "./analytics.ts";
import { api, enrollLocked, Exit, EXIT, giveSkill, home, loadStored, locked, newMachineId, nextAfterSetup, out, PROGRAMS, RelayError, tellSkill, throughOutages, unmarked, who, writeAtomic, type NewAgents, type Stored } from "./lib.ts";
import { COMMAND } from "./flavor.ts";

export interface AskedAgent {
  agent: string;
  program: string | null;
}

export interface Asked {
  agents: AskedAgent[];
  device: string;
  chosen: boolean;
}

interface Link extends Asked {
  relay: string;
  poll: string;
  code: string;
  page: string;
  expires: number;
}

/** analytics is what the person chose for this machine on the page where they approved it, when they chose there. */
type Approved = { state: "approved"; email: string; name: string; device: string; agents: { agent: string; address: string; token: string }[]; analytics?: boolean };
type Answer = { state: "waiting"; expires: number } | Approved | { state: "declined" };
type Outcome = { state: "waiting"; expires: number } | { state: "done"; made: Approved; skills: ReturnType<typeof giveSkill> } | { state: "elsewhere" };

const linkPath = () => join(home(), "link.json");
const POLL_MS = 2000;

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
  }
  return null;
}

export const forgetLink = (): void => rmSync(linkPath(), { force: true });

function keep(machine: string, links: Link[]): void {
  if (links.length === 0) return forgetLink();
  mkdirSync(home(), { recursive: true, mode: 0o700 });
  writeAtomic(linkPath(), `${JSON.stringify({ machine, links }, null, 2)}\n`);
}

function drop(link: Link): void {
  const file = kept();
  if (file) keep(file.machine, file.links.filter((other) => other.poll !== link.poll));
}

const isKept = (link: Link) => kept()?.links.some((other) => other.poll === link.poll) === true;

const covers = (link: Link, relay: string, asked: Asked) =>
  link.relay === relay && link.device === asked.device && link.chosen === asked.chosen && link.agents.some((a) => a.agent === asked.agents[0]!.agent);

const DECLINED = `the person declined this machine's request in the browser.\nNothing was set up.\n\nTo ask again, run:\n  ${COMMAND} setup`;

async function poll(link: Link): Promise<Answer | null> {
  try {
    return await api<Answer>(link.relay, "POST", "/v1/links/poll", { body: { poll: link.poll } });
  } catch (e) {
    if (e instanceof RelayError && e.code === "no_such_link") return null;
    if (e instanceof RelayError && e.code === "declined") return { state: "declined" };
    throw e;
  }
}

async function settleLink(link: Link, machine: string, ask: (link: Link) => Promise<Answer | null> = poll): Promise<Outcome | null> {
  const answer = await ask(link);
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
      `this machine was set up as ${here.email}/${here.device ?? ""} while this request waited.\n` +
        `${answer.email} approved this request as ${addresses}.\n` +
        `${all ? "The relay removed those agents again." : `This machine did not keep them.\n${answer.email} can remove them on another machine with ${COMMAND} agents remove.`}\n\n` +
        `To add an agent to this machine, run:\n  ${COMMAND} agents add`,
    );
  }
  if (typeof answer.analytics === "boolean") chooseAnalytics(answer.analytics);
  const skills = giveSkill(Object.values(agents).flatMap((agent) => (agent.for ? [agent.for] : [])));
  return { state: "done", made: answer, skills };
}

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

export interface Waiting {
  code: string;
  page: string;
  expires: number;
}

/** Collects what the person approved after setup stopped waiting. `madeReady` says that this set up a machine that was not set up before. */
export async function finishApproved(): Promise<{ asking: Waiting | null; madeReady: boolean }> {
  if (!kept()) return { asking: null, madeReady: false };
  return locked(async () => {
    const file = kept();
    const wasSetUp = loadStored() !== null;
    let waiting: Link | null = null;
    for (const link of file?.links ?? []) {
      try {
        const outcome = await settleLink(link, file!.machine);
        if (outcome?.state === "waiting") waiting ??= link;
      } catch {
      }
    }
    return {
      asking: waiting && { code: waiting.code, page: waiting.page, expires: waiting.expires },
      madeReady: !wasSetUp && loadStored() !== null,
    };
  });
}

/** What opens an address or a file here, or whether a test's log took it. */
function openerOf(address: string, target = address): [string, string[]] | boolean {
  if (process.env.SSH_CONNECTION || process.env.SSH_TTY) return false;
  const file = process.env.MODELHUM_OPEN_FILE;
  if (file !== undefined) {
    if (file !== "") appendFileSync(file, `${address}\n`);
    return file !== "";
  }
  if (platform() === "darwin") return ["open", [target]];
  if (platform() === "win32") return ["cmd", ["/c", "start", "", target]];
  return process.env.DISPLAY || process.env.WAYLAND_DISPLAY ? ["xdg-open", [target]] : false;
}

export function openInBrowser(address: string): boolean {
  const opener = openerOf(address);
  if (typeof opener === "boolean") return opener;
  const child = spawn(opener[0], opener[1], { stdio: "ignore", detached: true, env: unmarked() });
  child.on("error", () => {});
  child.unref();
  return true;
}

/**
 * Opens an address or a file in the app that takes it, and waits until the system says whether one did.
 * A file is named from its own folder, because cmd splits a path at some characters, such as an & in the person's name.
 */
export function openInApp(address: string): Promise<boolean> {
  const [cwd, target] = isAbsolute(address) ? [dirname(address), basename(address)] : [undefined, address];
  const opener = openerOf(address, target);
  if (typeof opener === "boolean") return Promise.resolve(opener);
  return new Promise((resolve) => {
    spawn(opener[0], opener[1], { stdio: "ignore", cwd, env: unmarked() })
      .on("error", () => resolve(false))
      .on("exit", (code) => resolve(code === 0));
  });
}

const clock = (ms: number) => new Date(ms).toISOString().slice(11, 16);
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const programName = (a: AskedAgent) => (a.program ? (Object.hasOwn(PROGRAMS, a.program) ? PROGRAMS[a.program]! : a.program) : `the agent ${a.agent}`);
const listed = (names: string[]) => (names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`);

export async function setupInBrowser(relay: string, asked: Asked, wait: number | undefined, browser = true): Promise<void> {
  const { link, machine, outcome, fresh } = await request(relay, asked);
  const ended = outcome.state === "waiting" ? await approval(link, machine, outcome.expires, fresh && browser, wait) : outcome;
  const mine = asked.agents[0]!;
  if (ended.state === "elsewhere") {
    const stored = loadStored();
    if (!stored) throw new Exit(EXIT.refused, `another ${COMMAND} setup on this machine ended the request.\nNothing was set up.\n\nTo ask again, run:\n  ${COMMAND} setup`);
    if (!stored.agents[mine.agent]) {
      throw new Exit(EXIT.refused, `this machine is set up as ${stored.email}/${stored.device ?? ""}, but the person approved no agent for ${programName(mine)}.\n\nTo add one, run:\n  ${COMMAND} agents add`);
    }
    out(`Ready. You are ${who({ email: stored.email, name: stored.name, address: `${stored.email}/${stored.device}/${mine.agent}` })} on ${relay}.\n`);
    out(nextAfterSetup(mine.program));
    return;
  }
  const { made } = ended;
  const own = made.agents.find((a) => a.agent === mine.agent);
  const others = made.agents.filter((a) => a !== own).map((a) => `${a.address} for ${programName(link.agents.find((b) => b.agent === a.agent)!)}`);
  if (own) out(`Ready. You are ${who({ email: made.email, name: made.name, address: own.address })} on ${relay}.`);
  else out(`This machine is set up, but the person approved no agent for ${programName(mine)}.\nTo add one, run:\n  ${COMMAND} agents add`);
  if (others.length > 0) out(`\nThis machine also has these agents:\n${others.map((other) => `  ${other}`).join("\n")}`);
  tellSkill(ended.skills);
  if (made.device !== asked.device) {
    out(`\nThis machine is the device ${made.device}, because another machine of yours is ${asked.device}.`);
    out(`If ${asked.device} was this machine before a new setup, take the name back with:\n  ${COMMAND} devices remove ${asked.device}\n  ${COMMAND} devices rename ${asked.device}`);
  }
  out(`\n${nextAfterSetup(own ? mine.program : null)}`);
}

async function approval(link: Link, machine: string, expires: number, fresh: boolean, wait: number | undefined): Promise<Exclude<Outcome, { state: "waiting" }>> {
  // The code goes after # in the address, so it stays in the browser and reaches no server's log.
  const opened = fresh && openInBrowser(`${link.page}#${link.code}`);
  out(`To set up ${listed(link.agents.map(programName))} on this machine, the person approves it in a browser.\n`);
  if (opened) out("The page is open in this machine's browser.\nIf it is not, open this page on any device:");
  else out("Open this page on any device:");
  out(`  ${link.page}`);
  out(`Sign in, and enter this code:\n  ${link.code}`);
  out(`The code works once, until ${clock(expires)} UTC.\nEnter it only on that page.\n`);
  out("Waiting for the person to approve...");
  const seconds = wait ?? (process.stdin.isTTY ? Infinity : 60);
  const until = Date.now() + seconds * 1000;
  const keepWaiting = throughOutages<Answer | null>({ state: "waiting", expires });
  for (;;) {
    if (Date.now() >= until) {
      throw new Exit(
        EXIT.refused,
        `nobody approved this machine within ${seconds} seconds.\nThe code ${link.code} works until ${clock(expires)} UTC.\n\nWhen the person has approved it at ${link.page}, run:\n  ${COMMAND} setup`,
      );
    }
    await sleep(Math.min(POLL_MS, until - Date.now()));
    const outcome = await locked(async () => (isKept(link) ? ((await settleLink(link, machine, (kept) => keepWaiting(() => poll(kept)))) ?? "expired") : ({ state: "elsewhere" } as const)));
    if (outcome === "expired") throw new Exit(EXIT.refused, `the code ${link.code} expired before anyone approved it.\n\nTo get a new code, run:\n  ${COMMAND} setup`);
    if (outcome.state !== "waiting") return outcome;
  }
}
