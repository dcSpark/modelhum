import { closeSync, fstatSync, openSync, readSync } from "node:fs";
import { join } from "node:path";
import { heldBy, loadEnds, updateEnds, type ChannelEnd } from "./channels.ts";
import { logsFolder, PROGRAMS, type Config } from "./lib.ts";

export interface SessionMonitor {
  program: string;
  pid?: number;
  address?: string;
  waitingSince?: number;
  policyReported?: boolean;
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

const POLICY_MESSAGE = /^(?:your |this |the )?(?:request|prompt|message|session|task) (?:was |has been |is )?(?:blocked|flagged|refused) (?:by|for|due to) (?:our |the |a |potential )?(?:cybersecurity|safety|content|usage) (?:policy|policies|risk|reasons|guidelines|filters)\b/i;
const POLICY_CODE = /^(?:content_policy_violation|cyber_policy_violation|safety_policy_violation)\b/i;

function policyLine(line: string): boolean {
  const message = line.trim().replace(/^(?:api error:|error:|\d{4}-\d\d-\d\dT\S+ ERROR\b)\s*/i, "");
  if (POLICY_MESSAGE.test(message) || POLICY_CODE.test(message)) return true;
  if (!message.startsWith("{")) return false;
  try {
    const { error } = JSON.parse(message);
    return typeof error?.code === "string" && POLICY_CODE.test(error.code) ||
      typeof error?.message === "string" && POLICY_MESSAGE.test(error.message);
  } catch {
    return false;
  }
}

function policyError(file: string): boolean {
  try {
    const fd = openSync(file, "r");
    try {
      const size = fstatSync(fd).size;
      const tail = Buffer.alloc(Math.min(16384, size));
      const count = readSync(fd, tail, 0, tail.length, size - tail.length);
      return tail.toString("utf8", 0, count).split(/\r?\n/).some(policyLine);
    } finally {
      closeSync(fd);
    }
  } catch {
    return false;
  }
}

type SessionIssue = "policy" | "exit" | "quiet";

export function sessionIssue(child: SessionMonitor, channel: string, group: boolean): SessionIssue | undefined {
  if (!Object.hasOwn(PROGRAMS, child.program)) return;
  if (child.pid !== undefined) {
    if (!child.policyReported && policyError(sessionLog(group ? `${channel}-${child.program}` : channel))) return "policy";
    if (!alive(child.pid)) return "exit";
  }
  if (child.waitingSince !== undefined && Date.now() - child.waitingSince >= 300_000) return "quiet";
}

export function describeIssue(program: string, issue: SessionIssue): string {
  const name = PROGRAMS[program];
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
          if (issue === "policy") child.policyReported = true;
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
