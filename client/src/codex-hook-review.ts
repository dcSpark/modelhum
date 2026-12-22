import { FLAVOR } from "./flavor.ts";

const desktop = "In the ChatGPT or Codex desktop app, open a local Codex chat, then go to Settings > Hooks.";
const review = `Review the four ${FLAVOR.app} hooks.`;
const active = "Trust PostToolUse to get notices during a turn.";
const wake = "Trust Stop to let messages on connected channels start a turn.";

export const CODEX_HOOK_REVIEW = `${desktop} In a Codex terminal session, enter /hooks. ${review} ${active} ${wake}`;
export const CODEX_HOOK_REVIEW_CLI = `${review}\n${active}\n${wake}\n\n- ${desktop}\n- In a Codex terminal session, enter:\n  /hooks`;
