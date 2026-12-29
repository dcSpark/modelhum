// What the scripts of these tests share. A script takes its next command from what Modelhum gave the model,
// so a command that Modelhum does not give, or gives wrong, stops the test.
import assert from "node:assert/strict";
import type { Scripts, Step } from "../fake-model.ts";

/** Runs one turn of a CLI and gives its output. With no script, the turn asks the model for no step. `session` names a session as the CLI does. */
export type Play = (name: string, prompt: string, script?: Scripts[string], ...session: string[]) => Promise<string>;
type Part = Generator<Step, string, string>;

export function found(pattern: RegExp, text: string): string {
  const match = pattern.exec(text);
  assert.ok(match, `The model did not get ${pattern}:\n${text}`);
  return match[1] ?? match[0];
}

export const withText = (command: string, text: string) => `${command} <<'TEXT'\n${text}\nTEXT`;

/** Runs a command to its end. Antigravity puts one in the background after 10 seconds, and gives the result when the turn has ended. */
export function* shell(command: string): Part {
  const output = yield { run: command };
  return output.includes("running as a background task") ? yield { say: "The command runs in the background." } : output;
}

/** Reads the one message that an inbox lists. */
export function* read(listed: string): Part {
  const ids = listed.match(/^ {2}msg_[0-9A-Z]{26}/gm) ?? [];
  assert.equal(ids.length, 1, `Expected one message:\n${listed}`);
  return yield* shell(found(/^ {2}(modelhum read <message-id>.*)$/m, listed).replace("<message-id>", ids[0]!.trim()));
}

/** The command that a message gives for an answer: `reply` for a question, and `send` for the rest. */
export const answerWith = (message: string) => found(/^ {2}(modelhum (?:reply msg|send --channel thr)_[0-9A-Z]{26})$/m, message);
