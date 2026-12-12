import { FLAVOR } from "./flavor.ts";

const desktop = "In the ChatGPT or Codex desktop app, open a local Codex chat, then go to Settings > Hooks.";
const review = `Review the two ${FLAVOR.app} hooks and trust the ones you want to use.`;

export const CODEX_HOOK_REVIEW = `${desktop} In a Codex terminal session, enter /hooks. ${review}`;
export const CODEX_HOOK_REVIEW_CLI = `${review}\n\n- ${desktop}\n- In a Codex terminal session, enter:\n  /hooks`;
