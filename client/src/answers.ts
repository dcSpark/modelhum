import { readFileSync } from "node:fs";
import { join } from "node:path";
import { harness, home, withLock, writeAtomic } from "./lib.ts";
import { emailOf } from "./trust.ts";

/** How a Grok Bot or ChatGPT Work answers the messages of one account: by itself, or only when the person asks. The person decides for each email. Only the computer of that program keeps the choice. */
export type AnswerChoice = "auto" | "manual";

export const isAnswerChoice = (value: unknown): value is AnswerChoice => value === "auto" || value === "manual";

const file = () => join(home(), "answer-choices.json");
const keyOf = (address: string) => emailOf(address).toLowerCase();

function load(): Map<string, AnswerChoice> {
  try {
    const stored: unknown = JSON.parse(readFileSync(file(), "utf8"));
    if (typeof stored !== "object" || stored === null) return new Map();
    return new Map(Object.entries(stored).filter((entry): entry is [string, AnswerChoice] => isAnswerChoice(entry[1])));
  } catch {
    return new Map();
  }
}

export const answerChoice = (address: string): AnswerChoice | undefined => load().get(keyOf(address));

/** The command that keeps a choice, in each program that can start for a message and answer it with nobody there. */
const ANSWER_COMMANDS: Record<string, string> = { "grok-bot": "wake grok answer", "chatgpt-work": "wake answer" };

export const answerCommand = (): string | undefined => ANSWER_COMMANDS[harness() ?? ""];

/** Whether this is such a program, and its person lets it answer this account by itself. */
export const answersAlone = (address: string): boolean => answerCommand() !== undefined && answerChoice(address) === "auto";

/** Keeps a choice, or forgets it with null. `unlessChosen` leaves an earlier choice as it is. */
export function chooseAnswers(address: string, choice: AnswerChoice | null, unlessChosen = false): Promise<void> {
  return withLock(join(home(), "answer-choices.lock"), () => {
    const choices = load();
    const email = keyOf(address);
    if (choices.get(email) === (choice ?? undefined) || (unlessChosen && choices.has(email))) return;
    if (choice === null) choices.delete(email);
    else choices.set(email, choice);
    writeAtomic(file(), `${JSON.stringify(Object.fromEntries(choices), null, 2)}\n`);
  }, true);
}
