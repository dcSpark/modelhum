import { launchSession, SESSION_ID } from "../../client/src/channels.ts";
import { COMMAND } from "../../client/src/flavor.ts";
import { logFailure, only, readStdin, type Args } from "../../client/src/lib.ts";
import { promptNotice } from "../../client/src/notices.ts";
import { AUTOMATIC_PROMPT } from "./cloud.ts";

export const program = "claude-web";
const WAIT_SECONDS = 60;

export const channelWait = (channel: string) => `${COMMAND} inbox --wait ${WAIT_SECONDS} --channel ${channel}`;

/** No message can start a turn in a chat. So the chat looks for messages each time the person writes. */
export async function notice(args: Args): Promise<void> {
  if (args.positional.length !== 1 || args.positional[0] !== "hook" || process.stdin.isTTY) return;
  if (process.env.CLAUDE_CODE_REMOTE !== "true" || !launchSession()) return;
  only(args, []);
  try {
    const event = JSON.parse(await readStdin());
    if (event.hook_event_name !== "UserPromptSubmit" || typeof event.session_id !== "string" || !SESSION_ID.test(event.session_id)) return;
    const chat = process.env.CLAUDE_CODE_SESSION_ID;
    if (chat && chat !== event.session_id) return;
    if (typeof event.prompt === "string" && event.prompt.startsWith(AUTOMATIC_PROMPT)) return;
    await promptNotice(event.session_id);
  } catch (error) {
    logFailure("notice hook", 0, error);
  }
}
