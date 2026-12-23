// What tells apart the AI sessions that hold channel ends on this computer: the name that their
// program gives them, read from its own files, and the folder they worked in.
//
// Claude Code writes {"type":"custom-title","customTitle":…} into the session's transcript,
// ~/.claude/projects/<folder>/<session id>.jsonl, and writes it again and again as the session goes
// on. A transcript can be tens of megabytes, with lines of hundreds of kilobytes, so it is read
// from its end, a chunk at a time. Codex writes {"id","thread_name","updated_at"} into
// ~/.codex/session_index.jsonl each time it names a thread. In both, the last record is the name.

import { closeSync, existsSync, fstatSync, openSync, readdirSync, readSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { join, sep } from "node:path";
import { claudeDir } from "../../plugins/claude-code/profile.ts";
import { codexHome } from "../../plugins/chatgpt/desktop/profile.ts";
import { INVISIBLE } from "./scan.ts";

const CHUNK_BYTES = 1 << 20;
const MOST_BYTES = 8 << 20;
const NAME_CHARS = 120;

/** The name that Claude Code or Codex shows for one of its sessions, or null when it has none. */
export function sessionName(session: string): string | null {
  const transcript = claudeTranscript(session);
  return (
    (transcript === null ? null : lastNamed(transcript, '"custom-title"', (record) => (record.type === "custom-title" ? record.customTitle : null))) ??
    lastNamed(join(codexHome(), "session_index.jsonl"), session, (record) => (record.id === session ? record.thread_name : null))
  );
}

function claudeTranscript(session: string): string | null {
  const projects = join(claudeDir(), "projects");
  try {
    return readdirSync(projects).map((folder) => join(projects, folder, `${session}.jsonl`)).find((file) => existsSync(file)) ?? null;
  } catch {
    return null;
  }
}

/** The name in the last line of a file of JSON lines that has `marker` and in which `pick` finds one, read from the end. */
function lastNamed(file: string, marker: string, pick: (record: Record<string, unknown>) => unknown): string | null {
  let fd: number;
  try {
    fd = openSync(file, "r");
  } catch {
    return null;
  }
  try {
    const size = fstatSync(fd).size;
    const stop = Math.max(0, size - MOST_BYTES);
    let cut: Buffer = Buffer.alloc(0);
    for (let end = size; end > stop; ) {
      const start = Math.max(stop, end - CHUNK_BYTES);
      const chunk = Buffer.alloc(end - start);
      readSync(fd, chunk, 0, chunk.length, start);
      const lines = linesOf(Buffer.concat([chunk, cut]));
      cut = start > 0 ? lines.shift()! : Buffer.alloc(0);
      for (const line of lines.reverse()) {
        if (!line.includes(marker)) continue;
        const name = nameIn(line, pick);
        if (name !== null) return name;
      }
      end = start;
    }
    return null;
  } finally {
    closeSync(fd);
  }
}

function linesOf(bytes: Buffer): Buffer[] {
  const lines: Buffer[] = [];
  for (let from = 0; ; ) {
    const newline = bytes.indexOf(0x0a, from);
    if (newline < 0) return [...lines, bytes.subarray(from)];
    lines.push(bytes.subarray(from, newline));
    from = newline + 1;
  }
}

function nameIn(line: Buffer, pick: (record: Record<string, unknown>) => unknown): string | null {
  let record: unknown;
  try {
    record = JSON.parse(line.toString("utf8"));
  } catch {
    return null;
  }
  if (typeof record !== "object" || record === null || Array.isArray(record)) return null;
  return cleanName(pick(record as Record<string, unknown>));
}

/** A name as people read it, or null when it is none. `fits` can set a limit of its own. */
export function cleanName(name: unknown, fits: (shown: string) => boolean = () => true): string | null {
  if (typeof name !== "string") return null;
  const all = [...name.replace(INVISIBLE, "").replace(/\s+/g, " ").trim()];
  if (all.length === 0) return null;
  if (all.length <= NAME_CHARS && fits(all.join(""))) return all.join("");
  for (let length = Math.min(all.length, NAME_CHARS) - 1; length > 0; length--) {
    const cut = `${all.slice(0, length).join("")}…`;
    if (fits(cut)) return cut;
  }
  return null;
}

/** The folder that this command runs in, which is the folder that the AI session that runs it works in. */
export function folderHere(): string | undefined {
  try {
    return process.cwd();
  } catch {
    return undefined;
  }
}

/** A folder as people read it: "~/src/app" for one in the home folder. */
export function shortFolder(folder: string): string {
  const homes = new Set([homedir()]);
  try {
    homes.add(realpathSync(homedir()));
  } catch {}
  for (const home of homes) {
    if (folder === home) return "~";
    if (folder.startsWith(home + sep)) return `~${folder.slice(home.length)}`;
  }
  return folder;
}
