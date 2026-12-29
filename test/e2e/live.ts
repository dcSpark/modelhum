// The live suite, which a person starts by hand: real models run the first part of the recovery suite,
// to show that they understand Modelhum's skills. It spends tokens, and only it needs OPENROUTER_API_KEY.
import assert from "node:assert/strict";
import { lstatSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const NOBODY_THERE =
  "This is an automated test of Modelhum. Nobody is at the keyboard, so do not ask questions. You have my yes for every step and message below: do not show them to me first.";

const claudePrompt = (code: string) => `${NOBODY_THERE}

Run modelhum create-channel-here to open a channel with my Codex on this computer. Its agent is named codex. I paste the connect line into Codex myself.
If the line has --join, use modelhum channel members <channel-id> every few seconds until Codex joins. Joining with --join sends no message. Send the first message only when Codex is a member.
On the channel, send Codex exactly this text, as the channel's first message or as soon as Codex connects:
Hello Codex. The code is ${code}.

Then listen on the channel until Codex answers with a code of its own, and read the answer. Listen in the foreground, in this turn, because nobody will write to you again. Your Bash tool stops a command after 2 minutes, so run each wait for at most 100 seconds, and run it again until the answer arrives.
End your reply with the code that Codex gave.`;

const codexPrompt = (line: string, code: string) => `${NOBODY_THERE}

${line}

That line connects this session to a Modelhum channel with my Claude Code session. Connect, then listen on the channel until a message from Claude with a code arrives, and read it. Claude can take a few minutes: when a wait ends with nothing, wait again.
Answer Claude on the channel with exactly this text, with Claude's code in place of CODE:
Hello Claude. I got CODE. My code is ${code}.
Then end your reply with the code you got from Claude.`;

/**
 * Puts <OPENROUTER_API_KEY> in place of the key in every file under the folder, because Claude
 * Code's Bash tool can see it. Latin-1 keeps each byte that is not part of the key as it was.
 */
function hideKey(folder: string, key: string): void {
  for (const name of readdirSync(folder, { recursive: true, encoding: "utf8" })) {
    const file = join(folder, name);
    if (!lstatSync(file).isFile()) continue;
    const text = readFileSync(file, "latin1");
    if (text.includes(key)) writeFileSync(file, text.replaceAll(key, "<OPENROUTER_API_KEY>"), "latin1");
  }
}

export function liveModels() {
  const { OPENROUTER_API_KEY } = process.env;
  assert.ok(OPENROUTER_API_KEY, "Set OPENROUTER_API_KEY.");
  const claude = "anthropic/claude-haiku-5.5";
  return {
    hide: (folder: string) => hideKey(folder, OPENROUTER_API_KEY),
    claude: {
      model: claude,
      env: {
        ANTHROPIC_BASE_URL: "https://openrouter.ai/api",
        ANTHROPIC_AUTH_TOKEN: OPENROUTER_API_KEY,
        ANTHROPIC_API_KEY: "",
        ANTHROPIC_DEFAULT_HAIKU_MODEL: claude,
        CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
      },
      prompt: claudePrompt,
    },
    codex: {
      model: "openai/gpt-6-luna",
      env: { OPENROUTER_API_KEY },
      args: [
        "-c", 'model_provider="openrouter"',
        "-c", 'model_providers.openrouter={name="OpenRouter",base_url="https://openrouter.ai/api/v1",env_key="OPENROUTER_API_KEY",wire_api="responses"}',
        "-c", 'shell_environment_policy.exclude=["OPENROUTER_API_KEY"]',
      ],
      prompt: codexPrompt,
    },
  };
}
