import { contactTrusts } from "./contact-trust.ts";
import { endStaleTrusts } from "./contact-trust-commands.ts";
import { loadEnds, endsOf, endTrust, pendingJoins, samePerson, newEndTrust, updateEnds, type ChannelEnd } from "./channels.ts";
import { COMMAND } from "./flavor.ts";
import { listInbox } from "./inbox.ts";
import { currentPins, THREAD_ID } from "./keys.ts";
import { Exit, EXIT, flag, fullAddress, harness, identities, markedBy, only, out, PROGRAMS, settle, type Args, type Config } from "./lib.ts";
import { registeredClaude } from "./local-sessions.ts";
import { hearAgain, startWatcher } from "./notices.ts";
import { knownFolders } from "./projects.ts";
import { listChannelsAndRooms } from "./room-client.ts";
import { sessionLog } from "./session-health.ts";
import { sessionName } from "./sessions.ts";
import { NotStarted, prepareAnswer, startAnswer, startablePrograms } from "./start-session.ts";
import { emailOf, trustWith } from "./trust.ts";

interface Offered {
  config: Config;
  /** The program of the agent that the message was sent to. */
  program: string | null;
  peer: string;
  messages: { id: string; at: number; unread: boolean }[];
}

const STARTUP_MS = 8_000;

async function offered(channel: string): Promise<Offered> {
  const machine = await settle();
  for (const config of machine ? identities(machine) : []) {
    const { messages } = await listInbox(config.relay, config.token, { all: true });
    const here = messages.filter((m) => m.thread === channel && m.toYou);
    if (!here.length) continue;
    const { channels, rooms = [] } = await listChannelsAndRooms(config);
    if (rooms.some((r) => r.thread === channel)) throw new Exit(EXIT.refused, "This is a group channel.\nTo connect a session, use its connection line.");
    if (channels.some((c) => c.thread === channel && c.closesAt !== null && c.closesAt <= Date.now())) throw new Exit(EXIT.refused, "This channel is closed.");
    requireUnheld(endsOf(loadEnds(), channel, config));
    const newest = here.reduce((a, b) => (Number(b.at) > Number(a.at) ? b : a));
    if (newest.from.address.toLowerCase() === fullAddress(config).toLowerCase()) throw new Exit(EXIT.refused, "This channel is between two sessions of one agent.\nTo connect a session, use its connection line.");
    return {
      config,
      program: machine!.agents[config.agent]?.for ?? (Object.hasOwn(PROGRAMS, config.agent) ? config.agent : null),
      peer: newest.from.address,
      messages: here.map((m) => ({ id: m.id, at: Number(m.at) || 0, unread: m.state !== "read" })),
    };
  }
  throw new Exit(EXIT.refused, `No message on the channel ${channel} waits for an agent on this computer.`);
}

function requireUnheld(ends: ChannelEnd[]): void {
  if (ends.some((end) => end.session !== null)) throw new Exit(EXIT.refused, "A session on this computer already has this channel.");
}

/** Only a Claude Code session that acts as the agent the message was sent to can read it. */
const openSessions = async ({ config }: Offered) =>
  ((await registeredClaude(config)) ?? []).map((s) => ({ id: s.id, name: s.name || sessionName(s.id) || null, folder: s.folder ?? null, status: s.status, wake: s.wake }));

async function printChoices(channel: string, offer: Offered): Promise<void> {
  const contact = samePerson(offer.peer, offer.config) ? null : emailOf(offer.peer).toLowerCase();
  await endStaleTrusts(offer.config);
  const pins = currentPins();
  const compared = pins.some((pin) => pin.comparison === "matched" && pin.address?.toLowerCase() === offer.peer.toLowerCase());
  out(JSON.stringify({
    channel, from: offer.peer, agent: offer.config.agent, program: offer.program, contact, compared, fullTrust: contact !== null && trustWith("account", offer.config.email, [{ address: offer.peer }], pins, contactTrusts()).full,
    programs: await startablePrograms(), sessions: await openSessions(offer), folders: knownFolders(),
  }));
}

/** Gives the waiting end of a channel to a session, and returns what puts it back. */
async function giveEnd(channel: string, { config, peer, messages }: Offered, session: string, folder: string | undefined, fullTrust: boolean): Promise<() => Promise<void>> {
  const last = messages.reduce((a, b) => (b.at > a.at ? b : a));
  const contact = !samePerson(peer, config);
  const trust = fullTrust && contact ? endTrust({ contacts: [emailOf(peer).toLowerCase()] }) : newEndTrust(fullTrust ? "full" : contact ? "normal" : undefined);
  const before = await updateEnds((ends) => {
    const own = endsOf(ends, channel, config);
    requireUnheld(own);
    const prior = own[0] && { ...own[0] };
    if (own[0]) Object.assign(own[0], { session, folder, at: Date.now(), ...trust });
    else ends.push({ channel, owner: config.keys.sign.public, session, folder, peer, ...trust, last: last.id, lastAt: last.at, at: Date.now(), sent: pendingJoins(config, channel), role: "joined" });
    return prior;
  });
  return () => updateEnds((ends) => {
    const at = ends.findIndex((end) => end.channel === channel && end.owner === config.keys.sign.public && end.session === session);
    if (at >= 0) ends.splice(at, 1, ...(before ? [before] : []));
  });
}

async function firstRead({ config, messages }: Offered, running: () => boolean): Promise<boolean> {
  const waiting = new Set(messages.filter((m) => m.unread).map((m) => m.id));
  const until = Date.now() + STARTUP_MS;
  while (Date.now() < until) {
    if (!running()) return false;
    await new Promise((resolve) => setTimeout(resolve, 1000));
    const now = await listInbox(config.relay, config.token).catch(() => null);
    if (now && waiting.size > 0 && !now.messages.some((m) => waiting.has(m.id))) return true;
  }
  return running();
}

/** modelhum channel answer: the person chooses which AI session answers a message that waits, and whether it gets full trust. The Modelhum app runs it. */
export async function answerChannel(args: Args): Promise<void> {
  only(args, ["json", "session", "program", "folder", "full-trust", "mode"]);
  const usage = `usage: ${COMMAND} channel answer <channel-id> --program <program> [--folder <full path>] [--full-trust [--mode <mode>]]\n       ${COMMAND} channel answer <channel-id> --session <claude-session-id> [--full-trust]\n       ${COMMAND} channel answer <channel-id> --json`;
  if (harness() || markedBy()) throw new Exit(EXIT.refused, "The person chooses the session in the Modelhum app, or in a terminal on this computer.");
  const [, channel, ...extra] = args.positional;
  const [session, program, folder, mode] = [flag(args, "session"), flag(args, "program"), flag(args, "folder"), flag(args, "mode")];
  const json = flag(args, "json") === "true";
  if (!channel || extra.length || !THREAD_ID.test(channel) || [json, session !== undefined, program !== undefined].filter(Boolean).length !== 1 || ((folder !== undefined || mode !== undefined) && program === undefined)) throw new Exit(EXIT.usage, usage);
  const fullTrust = flag(args, "full-trust") === "true";
  if (mode !== undefined && !fullTrust) throw new Exit(EXIT.usage, `--mode needs --full-trust.\n${usage}`);
  const offer = await offered(channel);
  if (json) return printChoices(channel, offer);
  const trust = fullTrust ? "\nIt has full trust on this channel." : "";

  if (session !== undefined) {
    const target = (await openSessions(offer)).find((s) => s.id === session);
    if (!target) throw new Exit(EXIT.refused, "This Claude Code session is not open, or it uses another agent.\nChoose another session.");
    await giveEnd(channel, offer, session, target.folder ?? undefined, fullTrust);
    await hearAgain(session, offer.messages.map((m) => m.id));
    await startWatcher();
    return out(`Connected the Claude Code session ${JSON.stringify(target.name ?? target.folder ?? session)}.${trust}${target.wake ? "" : "\nIt reads the message on its next turn.\nTo start that turn now, write to the session."}`);
  }

  try {
    const launch = await prepareAnswer({ channel, program: program!, folder: folder ?? null, mode: mode ?? null, full: fullTrust || samePerson(offer.peer, offer.config) });
    const id = launch.session;
    const putBack = await giveEnd(channel, offer, id, launch.folder, fullTrust);
    let started;
    try {
      started = await startAnswer(launch, offer.config, offer.peer);
      if (!await firstRead(offer, started.running)) throw new NotStarted(`${PROGRAMS[program!]} stopped before it read the message.\nCheck that you are signed in to it on this computer.\n\nIts log is:\n  ${sessionLog(channel)}`);
    } catch (e) {
      await putBack();
      throw e;
    }
    await startWatcher();
    out(`Started ${PROGRAMS[program!]}.${trust}\n${started.name ? `To see it, open "${started.name}" in Claude Desktop, under Code.` : "It runs in the background.\nIts messages show on this channel."}\n${started.can}`);
  } catch (e) {
    if (e instanceof NotStarted) throw new Exit(EXIT.refused, `${e.message}\n\nThe message still waits for a session.`);
    throw e;
  }
}
