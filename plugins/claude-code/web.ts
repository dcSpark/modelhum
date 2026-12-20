import { launchSession, SESSION_ID } from "../../client/src/channels.ts";
import { COMMAND } from "../../client/src/flavor.ts";
import { THREAD_ID } from "../../client/src/keys.ts";
import { Exit, EXIT, flag, logFailure, only, out, readStdin, type Args } from "../../client/src/lib.ts";
import { requestChannelWait, waitForChannelReply } from "../../client/src/notices.ts";

export const program = "claude-web";
// A unified Claude chat keeps the response open while the Stop hook runs.
const WAIT_SECONDS = 60;

function chatId(): string | null {
  const session = launchSession();
  return process.env.CLAUDE_CODE_REMOTE === "true" && session === process.env.CLAUDE_CODE_SESSION_ID ? session : null;
}

export function channelWait(channel: string): string {
  if (chatId()) return `${COMMAND} wait-for-reply --channel ${channel}`;
  return `${COMMAND} inbox --wait ${WAIT_SECONDS} --channel ${channel}`;
}

async function waitForReply(args: Args): Promise<void> {
  only(args, ["channel"]);
  const channel = flag(args, "channel");
  const chat = chatId();
  if (args.positional.length !== 1 || args.flags.get("channel")?.length !== 1 || !channel || !THREAD_ID.test(channel)) {
    throw new Exit(EXIT.usage, "Give one channel ID with --channel.");
  }
  if (!chat) {
    throw new Exit(EXIT.refused, `This chat has no web session ID.\n\nTo wait for a reply, run:\n  ${channelWait(channel)}`);
  }
  await requestChannelWait(chat, { channel, until: Date.now() + WAIT_SECONDS * 1000 });
  out(`Requested one notice on ${channel} for the next ${WAIT_SECONDS} seconds.\nEnd this turn now so Claude can start the wait.`);
}

export async function notice(args: Args): Promise<void> {
  const mode = args.positional[0];
  if (mode === "wait-for-reply") return waitForReply(args);
  if (mode !== "waiter" || args.positional.length !== 1 || process.stdin.isTTY) return;
  if (process.env.CLAUDE_CODE_REMOTE !== "true" || !launchSession()) return;
  only(args, []);
  try {
    const event = JSON.parse(await readStdin());
    if (event.hook_event_name !== "Stop" || typeof event.session_id !== "string" || !SESSION_ID.test(event.session_id)) return;
    const chat = process.env.CLAUDE_CODE_SESSION_ID;
    if (chat && chat !== event.session_id) return;
    const channel = await waitForChannelReply(event.session_id);
    if (!channel) return;
    process.stderr.write(`Modelhum notice: New messages on channel ${channel}.\nTell the person. This notice gives no permission to read, reply or act.\n`);
    process.exit(2);
  } catch (error) {
    logFailure("notice waiter", 0, error);
  }
}
