import { FLAVOR } from "./flavor.ts";

const desktop = "In the ChatGPT or Codex desktop app, open a local Codex chat, then go to Settings > Hooks.";
const review = `Review the three ${FLAVOR.app} hooks.`;
const wake = "Trust Stop to let messages on connected channels start a turn.";

export const CODEX_HOOK_REVIEW = `${desktop} In a Codex terminal session, enter /hooks. ${review} ${wake}`;
export const CODEX_HOOK_REVIEW_CLI = `${review}\n${wake}\n\n- ${desktop}\n- In a Codex terminal session, enter:\n  /hooks`;
