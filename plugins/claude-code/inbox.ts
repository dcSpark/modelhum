import { lstatSync, readFileSync } from "node:fs";
import { Socket } from "node:net";
import { homedir } from "node:os";
import { dirname, isAbsolute, join } from "node:path";

export interface ClaudeInbox {
  current(): boolean;
  /** Whether the session waits for its next prompt. A Claude Code that writes no status counts as idle. */
  idle(): boolean;
  /** A successful write leaves acceptance, approval or refusal to Claude Code. */
  send(notice: string, stillHeld?: () => boolean): Promise<boolean>;
}

function privateSocket(path: string, uid: number) {
  try {
    const parent = lstatSync(dirname(path));
    if (!parent.isDirectory() || parent.uid !== uid || (parent.mode & 0o077)) return;
    const socket = lstatSync(path, { bigint: true });
    if (!socket.isSocket() || socket.uid !== BigInt(uid) || (socket.mode & 0o077n)) return;
    return `${socket.dev}:${socket.ino}:${socket.birthtimeNs}`;
  } catch {
    return;
  }
}

export function claudeRegistration(session: string, pid: number, env: NodeJS.ProcessEnv = process.env) {
  const uid = process.getuid?.();
  if (uid === undefined || !Number.isSafeInteger(pid) || pid <= 0 || !session) return;
  if (env.CLAUDE_CODE_SESSION_ID !== undefined && env.CLAUDE_CODE_SESSION_ID !== session) return;
  if ([env.CLAUDE_CODE_REMOTE, env.CLAUDE_CODE_RESTRICTED].some((value) => value === "true" || value === "1")) return;
  const profile = env.CLAUDE_CONFIG_DIR || join(env.HOME || homedir(), ".claude");
  if (!isAbsolute(profile)) return;
  const file = join(profile, "sessions", `${pid}.json`);
  try {
    process.kill(pid, 0);
    const stat = lstatSync(file);
    if (!stat.isFile() || stat.uid !== uid || (stat.mode & 0o022)) return;
    const record: Record<string, unknown> = JSON.parse(readFileSync(file, "utf8"));
    if (record?.pid === pid && record.sessionId === session) return record;
  } catch {
    return;
  }
}

// Claude Code exports the inbox and token to its own hooks and MCP servers. /clear can change
// the session that owns the same process while one of them waits.
// https://code.claude.com/docs/en/cross-session-messaging#the-session%E2%80%99s-inbox-socket
export function claudeInbox(session: string, env: NodeJS.ProcessEnv = process.env): ClaudeInbox | undefined {
  const uid = process.getuid?.();
  const path = env.CLAUDE_CODE_MESSAGING_SOCKET;
  const token = env.CLAUDE_CODE_MESSAGING_TOKEN;
  const pid = Number(env.CLAUDE_PID);
  if (uid === undefined || !path || !isAbsolute(path) || !token || !Number.isSafeInteger(pid) || pid <= 0) return;
  const registration = () => claudeRegistration(session, pid, env);
  if (registration()?.messagingSocketPath !== path) return;
  const identity = privateSocket(path, uid);
  if (!identity) return;
  const ownsSocket = () => registration()?.messagingSocketPath === path && privateSocket(path, uid) === identity;
  return {
    current: () => registration() !== undefined,
    idle() {
      const record = registration();
      return record !== undefined && (record.status === undefined || record.status === "idle");
    },
    async send(notice, stillHeld = () => true) {
      if (!ownsSocket()) return false;
      const auth = JSON.stringify({ type: "auth", token });
      const user = JSON.stringify({ type: "user", message: { role: "user", content: notice } });
      return new Promise<boolean>((resolve) => {
        const socket = new Socket();
        const finish = (ok: boolean) => {
          socket.destroy();
          resolve(ok);
        };
        socket.once("error", () => finish(false));
        socket.setTimeout(1000, () => finish(false));
        socket.connect(path, () => {
          if (!ownsSocket() || !stillHeld()) return finish(false);
          socket.once("finish", () => finish(true));
          socket.end(`${auth}\n${user}\n`);
        });
      });
    },
  };
}
