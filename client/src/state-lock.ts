import { randomBytes } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, renameSync, rmdirSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

const wait = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

function ownerExited(pid: number): boolean {
  if (!Number.isSafeInteger(pid) || pid < 1 || pid > 0x7fffffff) return false;
  try {
    process.kill(pid, 0);
    return false;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ESRCH";
  }
}

// Another process can claim the path between unlink and rmdir. Its different
// marker keeps the directory nonempty, so a delayed cleaner cannot remove it.
function removeMarker(lock: string, marker: string): void {
  try {
    unlinkSync(join(lock, marker));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  try {
    rmdirSync(lock);
  } catch (error) {
    if (!["ENOENT", "ENOTEMPTY", "EEXIST", "EPERM"].includes((error as NodeJS.ErrnoException).code ?? "")) throw error;
  }
}

function recover(lock: string): void {
  let files: string[];
  try {
    files = readdirSync(lock);
  } catch (error) {
    // Older clients used a PID file. unlink cannot remove a successor directory.
    if ((error as NodeJS.ErrnoException).code !== "ENOTDIR") throw error;
    const pid = readFileSync(lock, "utf8");
    if (/^[1-9][0-9]*$/.test(pid) && ownerExited(Number(pid))) unlinkSync(lock);
    return;
  }
  if (files.length === 0) {
    rmdirSync(lock);
    return;
  }
  const marker = files[0]!;
  const owner = /^([1-9][0-9]*)-[a-f0-9]{32}$/.exec(marker);
  if (files.length === 1 && owner && ownerExited(Number(owner[1]))) removeMarker(lock, marker);
}

export type LockFailure = (code?: string) => Error;

export async function acquire(lock: string, timeout: number, failure: LockFailure, signal?: AbortSignal): Promise<() => void> {
  signal?.throwIfAborted();
  const marker = process.pid + "-" + randomBytes(16).toString("hex");
  const stage = lock + "." + marker;
  const until = performance.now() + timeout;
  try {
    mkdirSync(dirname(lock), { recursive: true, mode: 0o700 });
    mkdirSync(stage, { mode: 0o700 });
    try {
      writeFileSync(join(stage, marker), "", { flag: "wx", mode: 0o600 });
    } catch (error) {
      removeMarker(stage, marker);
      throw error;
    }
  } catch (error) {
    throw failure((error as NodeJS.ErrnoException).code);
  }

  let acquired = false;
  try {
    for (;;) {
      signal?.throwIfAborted();
      try {
        // Rename publishes the marker and ownership in one filesystem step.
        // A nonempty target directory cannot be replaced.
        renameSync(stage, lock);
        acquired = true;
        return () => removeMarker(lock, marker);
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (!["EEXIST", "ENOTEMPTY", "ENOTDIR", "EPERM", "EACCES", "EBUSY"].includes(code ?? "")) throw failure(code);
        try {
          recover(lock);
        } catch (cleanup) {
          const reason = (cleanup as NodeJS.ErrnoException).code;
          if (!["ENOENT", "ENOTEMPTY", "EEXIST", "EPERM", "EISDIR", "EBUSY"].includes(reason ?? "")) throw failure(reason);
        }
        if (performance.now() >= until) throw failure();
        await wait(25);
      }
    }
  } finally {
    if (!acquired) removeMarker(stage, marker);
  }
}
