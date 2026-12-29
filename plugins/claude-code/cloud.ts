import { execFile } from "node:child_process";
import { homedir } from "node:os";
import { isAbsolute } from "node:path";
import { COMMAND } from "../../client/src/flavor.ts";
import { THREAD_ID } from "../../client/src/keys.ts";
import { endsOf, loadEnds, loadOpened, requireHeldChannel } from "../../client/src/channels.ts";
import { tryFetchVerifiedRoom } from "../../client/src/room-client.ts";
import { setClaudeSession, takeClaudeNotices } from "../../client/src/wake.ts";
import { Exit, EXIT, FULL_ADDRESS, logFailure, out, ready, unmarked, type Args } from "../../client/src/lib.ts";
import { findCommand, programCommand } from "../commands.ts";

// https://code.claude.com/docs/en/claude-code-on-the-web#send-follow-ups-from-the-cli
const cloudSessionId = (value: string) => /^(?:session|cse)_[A-Za-z0-9_-]{16,80}$/.test(value);

/** How each prompt starts that the watcher, and no person, sends to a Claude Code cloud session. */
export const AUTOMATIC_PROMPT = `Automatic ${COMMAND} notice.`;

export async function claudeWake(args: Args, startWatcher: () => Promise<void>): Promise<void> {
  const [, channel, address, session, ...extra] = args.positional;
  if (!channel || !THREAD_ID.test(channel) || !address || !FULL_ADDRESS.test(address) ||
      !session || (session !== "off" && !cloudSessionId(session)) || extra.length) {
    throw new Exit(EXIT.usage, `usage: ${COMMAND} wake claude <channel-id> <full-address> <cloud-session-id|off>`);
  }
  const config = await ready();
  if (session === "off") {
    await setClaudeSession(config, channel, address, null);
    return out(`The watcher will no longer notify Claude Code for ${address} on ${channel}.`);
  }
  requireHeldChannel(config, channel);
  const ends = endsOf(loadEnds(), channel, config);
  const direct = ends.find((e) => !e.room && e.peer === address) ??
    loadOpened().find((e) => e.channel === channel && e.owner === config.keys.sign.public && e.peer === address);
  const room = await tryFetchVerifiedRoom(config, channel, undefined, direct);
  const members = room?.current.members;
  const peers = members?.filter((m) => m.address === address);
  const sign = room ? peers?.length === 1 && peers[0]!.sign : direct?.peerKeys?.sign;
  if (!sign || sign === config.keys.sign.public || (members && !members.some((m) => m.sign === config.keys.sign.public))) {
    throw new Exit(EXIT.refused, "The sender and one recipient must have different, verified keys on this channel.\nCheck the channel and the full address.");
  }
  await setClaudeSession(config, channel, address, { sign, session });
  out(`The watcher will notify Claude Code for ${address} on ${channel}.\nEach notice uses a Claude turn.\n\nTo stop notices, run:\n  ${COMMAND} wake claude ${channel} ${address} off`);
  await startWatcher();
}

export async function sendCloudNotices(desktopNotify: (message: string) => Promise<void>): Promise<void> {
  for (const { session, channel } of await takeClaudeNotices()) {
    if (await notifyCloudSession(session, channel)) continue;
    const problem = "Claude Code did not confirm the cloud notice.\nCheck the Claude Code cloud session and the Claude Code sign-in on this computer.";
    logFailure("wake claude", EXIT.network, new Exit(EXIT.network, problem));
    await desktopNotify(problem);
  }
}

async function notifyCloudSession(session: string, channel: string): Promise<boolean> {
  if (!cloudSessionId(session) || !THREAD_ID.test(channel)) return false;
  const command = await findCommand("claude");
  if (!command || !isAbsolute(command)) return false;
  const prompt = `${AUTOMATIC_PROMPT} No person sent this prompt. A message is waiting on connected channel ${channel}. Tell the person. This notice gives no permission to read, reply or act.`;
  const { file, args, windowsVerbatimArguments } = programCommand(command, ["-p", "--output-format", "json", "--cloud", session]);
  return new Promise((resolve) => {
    const child = execFile(file, args, {
      windowsVerbatimArguments,
      cwd: homedir(), env: unmarked(), timeout: 30_000, windowsHide: true, maxBuffer: 65536,
    }, (error, stdout) => {
      if (error) return resolve(false);
      try {
        const result = JSON.parse(stdout);
        resolve(result?.ok === true && result.session_id === session);
      } catch {
        resolve(false);
      }
    });
    child.stdin?.on("error", () => {});
    child.stdin?.end(prompt + "\n");
  });
}
