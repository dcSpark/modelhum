import { closeSync, fstatSync, openSync, readSync } from "node:fs";
import { join } from "node:path";
import { heldBy, loadEnds, updateEnds, type ChannelEnd } from "./channels.ts";
import { logsFolder, PROGRAMS, type Config } from "./lib.ts";

export interface SessionMonitor {
  program: string;
  pid?: number;
  address?: string;
  waitingSince?: number;
  restrictionReported?: boolean;
  finished?: boolean;
  stopAt?: number;
}

export const sessionLog = (id: string) => join(logsFolder(), `session-${id}.log`);

export function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
}

type Restriction = "policy" | "authentication";

const POLICY_MESSAGE = /^(?:your |this |the )?(?:request|prompt|message|session|task) (?:was |has been |is )?(?:blocked|flagged|refused) (?:by|for|due to) (?:our |the |a |potential )?(?:cybersecurity|safety|content|usage) (?:policy|policies|risk|reasons|guidelines|filters)\b/i;
const POLICY_CODE = /^(?:content_policy_violation|cyber_policy_violation|safety_policy_violation)\b/i;

const CLAUDE_BLOCK = /^(?:.*\bapi_error \(success\): )?API Error: [\w. -]{1,60}['’]s safeguards flagged this message\b/i;
const CLAUDE_REFUSAL = /^API Error: [\w. -]{1,60} can['’]t help with this\. Start a new session to continue\.$/i;
const AUTH_REQUIRED = /^(?:you['’]re approved for [\w -]{1,64}, but )?this response cannot be shown as this session was not authenticated\b/i;
const CODEX_BLOCK = /^This content was flagged for possible cybersecurity risk\b/i;

function restrictionMessage(text: unknown): Restriction | undefined {
  if (typeof text !== "string") return;
  const line = text.trim().replace(/^\d{4}-\d\d-\d\dT\S+ ERROR\b\s*/i, "");
  if (CLAUDE_BLOCK.test(line) || CLAUDE_REFUSAL.test(line)) return "policy";
  const message = line.replace(/^(?:api error:|error:|(?:.*:run_turn\{[^}]*\}: )?turn error:)\s*/i, "");
  if (AUTH_REQUIRED.test(message)) return "authentication";
  if (CODEX_BLOCK.test(message) || POLICY_MESSAGE.test(message) || POLICY_CODE.test(message)) return "policy";
}

function restrictionLine(line: string): Restriction | undefined {
  if (!line.trimStart().startsWith("{")) return restrictionMessage(line);
  try {
    const record = JSON.parse(line);
    if (record?.type === "assistant") {
      if (record.isApiErrorMessage === true && record.message?.stop_reason === "refusal") return "policy";
      return;
    }
    const event = record?.type === "event_msg" ? record.payload : record;
    const error = event?.error ?? (event?.type === "error" ? event : undefined);
    // Codex uses cyber_policy for both content flags and missing session authentication.
    const restriction = restrictionMessage(error?.message);
    if (restriction) return restriction;
    if (error?.codex_error_info === "cyber_policy" || error?.code === "cyber_policy" ||
      (typeof error?.code === "string" && POLICY_CODE.test(error.code))) return "policy";
  } catch {
    return;
  }
}

function loggedRestriction(file: string): Restriction | undefined {
  try {
    const fd = openSync(file, "r");
    try {
      const size = fstatSync(fd).size;
      const tail = Buffer.alloc(Math.min(16384, size));
      const count = readSync(fd, tail, 0, tail.length, size - tail.length);
      for (const line of tail.toString("utf8", 0, count).split(/\r?\n/).reverse()) {
        const restriction = restrictionLine(line);
        if (restriction) return restriction;
      }
    } finally {
      closeSync(fd);
    }
  } catch {
    return;
  }
}

type SessionIssue = Restriction | "exit" | "quiet";

export function sessionIssue(child: SessionMonitor, channel: string, group: boolean): SessionIssue | undefined {
  if (!Object.hasOwn(PROGRAMS, child.program)) return;
  if (child.pid !== undefined) {
    if (!child.restrictionReported) {
      const restriction = loggedRestriction(sessionLog(group ? `${channel}-${child.program}` : channel));
      if (restriction) return restriction;
    }
    if (!alive(child.pid)) return "exit";
  }
  if (child.waitingSince !== undefined && Date.now() - child.waitingSince >= 300_000) return "quiet";
}

export function describeIssue(program: string, issue: SessionIssue): string {
  const name = PROGRAMS[program];
  if (issue === "authentication") return `${name} could not show its response.\nThe session needs authentication.`;
  if (issue === "policy") return `${name} logged a policy restriction.`;
  if (issue === "exit") return `${name} exited.\nModelhum cannot confirm that it finished the task.`;
  return `${name} has not replied for five minutes.\nIt may still be working.`;
}

export async function checkSessions(config: Config, session: string | null, channel?: string) {
  function inspect(ends: ChannelEnd[], consume: boolean) {
    const alerts: string[] = [];
    let watching = false;
    for (const end of heldBy(ends, config, session)) {
      if (!end.children || (channel !== undefined && end.channel !== channel)) continue;
      for (const child of end.children) {
        if (child.finished || (child.stopAt !== undefined && child.stopAt <= Date.now())) continue;
        watching = true;
        const issue = sessionIssue(child, end.channel, end.children.length > 1);
        if (!issue) continue;
        if (consume) {
          if (issue === "policy" || issue === "authentication") child.restrictionReported = true;
          if (issue === "exit" || (child.pid && !alive(child.pid))) child.finished = true;
          delete child.waitingSince;
        }
        alerts.push(`Modelhum session alert on channel ${end.channel}.\n${describeIssue(child.program, issue)}\nTell the person now.\nDo not restart the session without permission.`);
      }
    }
    return { watching, alerts };
  }

  const result = inspect(loadEnds(), false);
  // The inbox and a hook can wake together. Claim the alert once under the channel lock.
  return result.alerts.length ? updateEnds((ends) => inspect(ends, true)) : result;
}

export async function stopMonitoring(channel: string, at?: number): Promise<void> {
  if (!loadEnds().some((end) => end.channel === channel && end.children)) return;
  await updateEnds((ends) => {
    for (const end of ends) {
      if (end.channel !== channel || !end.children) continue;
      if (at === undefined) delete end.children;
      else for (const child of end.children) child.stopAt = at;
    }
  });
}
