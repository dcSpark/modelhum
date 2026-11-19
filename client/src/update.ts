// `handoff update` brings this machine to the latest release: the client, the skill, and on
// macOS the Handoff app when the machine has it. `handoff update --check` only says whether
// there is a newer one.
//
import { spawnSync } from "node:child_process";
import { createHash, createPublicKey, verify } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { api, BUILT_IN_RELAY, checkRelayUrl, Exit, EXIT, flag, home, loadStored, only, out, VERSION, type Args } from "./lib.ts";
import { watcherState } from "./notices.ts";
import { signedChecksums } from "./release.ts";

declare const HANDOFF_RELEASE_PUBLIC_KEY: string;
const publisher = typeof HANDOFF_RELEASE_PUBLIC_KEY === "string" ? HANDOFF_RELEASE_PUBLIC_KEY : "";

// A release's tag, such as v0.4.2, or v0.5.0-rc.1 for one that is not final.
const TAG = /^v(\d+)\.(\d+)\.(\d+)(-[0-9A-Za-z.]+)?$/;
const INSTALL_MINUTES = 15;

/**
 * Whether the release with tag `latest` is newer than the version `current` that is installed.
 * A build that carries no release number, such as one run from the source, counts as older.
 */
export function isNewer(latest: string, current: string): boolean {
  const there = TAG.exec(latest);
  const here = TAG.exec(current.startsWith("v") ? current : `v${current}`);
  if (!there) return false;
  if (!here) return true;
  for (const part of [1, 2, 3]) {
    const difference = Number(there[part]) - Number(here[part]);
    if (difference !== 0) return difference > 0;
  }
  // With the same numbers, a release is newer than a build on the way to it, such as 0.4.2-dev.
  return there[4] === undefined && here[4] !== undefined;
}

async function download(url: string, what: string): Promise<Buffer> {
  let response: Response;
  try {
    response = await fetch(url, { headers: { "user-agent": `handoff/${VERSION}` }, signal: AbortSignal.timeout(20_000) });
  } catch (e) {
    throw new Exit(EXIT.network, `could not reach ${url} (${e instanceof Error ? e.message : "network error"})`);
  }
  if (!response.ok) throw new Exit(EXIT.network, `the relay did not give ${what} (status ${response.status} from ${url})`);
  return Buffer.from(await response.arrayBuffer());
}

/** Written by the installer before publishing any component, cleared after the client is in place. */
function interrupted(): { tag: string; app: boolean } | null {
  const file = join(home(), "update-pending");
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
  const [tag, mode] = text.trim().split(" ");
  if (!tag || !TAG.test(tag) || (mode !== "app" && mode !== "cli")) throw new Exit(EXIT.refused, `cannot read the interrupted update in ${file}`);
  return { tag, app: mode === "app" };
}

async function releaseChecksums(base: string, tag: string): Promise<Buffer> {
  if (!publisher) throw new Exit(EXIT.refused, "this client has no release publisher key. Install a release client from the publisher.");
  const [checksums, signature] = await Promise.all([download(`${base}/checksums.txt`, "the release checksums"), download(`${base}/checksums.sig`, "the publisher's signature for the checksums")]);
  const key = createPublicKey({ key: Buffer.from(publisher, "base64"), type: "spki", format: "der" });
  if (!verify(null, signedChecksums(tag, checksums), key, signature)) throw new Exit(EXIT.refused, `the publisher's signature for ${tag} does not match its checksums. Nothing was installed.`);
  return checksums;
}

interface Found {
  relay: string;
  /** The version on this machine, such as 0.4.1. */
  current: string;
  /** The latest release, without the v of its tag. */
  latest: string;
  available: boolean;
}

async function look(pending: ReturnType<typeof interrupted>, current: string): Promise<Found> {
  const relay = loadStored()?.relay ?? checkRelayUrl(process.env.HANDOFF_RELAY ?? BUILT_IN_RELAY);
  const config = await api<{ downloads?: string | null }>(relay, "GET", "/v1/config");
  if (typeof config.downloads !== "string" || config.downloads === "") {
    throw new Exit(EXIT.refused, `the relay at ${relay} does not hold Handoff's releases, so it cannot say which one is the latest. Get the release directly from the publisher.`);
  }
  // The files are asked from the relay itself, whatever address it gives for them.
  let tag = (await download(`${relay}/download/latest`, "the latest release")).toString().trim();
  if (!TAG.test(tag)) throw new Exit(EXIT.network, `the relay at ${relay} named a latest release that does not look like one`);
  if (pending && isNewer(pending.tag, tag)) tag = pending.tag;
  const latest = tag.slice(1);
  return { relay, current, latest, available: isNewer(tag, current) || (pending?.tag === tag && latest === current) };
}

function installedVersion(): string | null {
  const bin = join(home(), "bin", "handoff");
  const ran = spawnSync(bin, ["version"], { encoding: "utf8", timeout: 5000 });
  if ((ran.error as NodeJS.ErrnoException | undefined)?.code === "ENOENT") return null;
  if (ran.status !== 0 || !ran.stdout.trim()) throw new Exit(EXIT.refused, `could not read the installed client version at ${bin}`);
  return ran.stdout.trim();
}

export async function update(args: Args): Promise<void> {
  only(args, ["check", "json"]);
  if (args.positional.length > 0) throw new Exit(EXIT.usage, "usage: handoff update [--check] [--json]");
  const pending = interrupted();
  const start = installedVersion();
  const active = start && isNewer(start.startsWith("v") ? start : `v${start}`, VERSION) ? start : VERSION;
  const found = await look(pending, active);
  const { relay, current, latest, available } = found;

  // A check only reports what the relay offers. The publisher's signature is checked before installing.
  if (flag(args, "check") === "true" || !available) {
    if (flag(args, "json") === "true") return out(JSON.stringify({ current, latest, available }));
    if (available && latest === current) return out(`The Handoff ${latest} update was interrupted. Finish it with: handoff update`);
    if (available) return out(`Handoff ${latest} is out, and this machine has ${current}. Update with: handoff update`);
    return out(current === latest ? `This machine has Handoff ${current}, which is the latest release.` : `This machine has Handoff ${current}. The latest release is ${latest}, so there is nothing to update.`);
  }

  const tag = `v${latest}`;
  const base = `${relay}/download/${tag}`;
  const checksums = await releaseChecksums(base, tag);
  const script = await download(`${base}/install.sh`, "the published installer");
  const installerLine = `${createHash("sha256").update(script).digest("hex")}  install.sh`;
  if (!checksums.toString().split("\n").includes(installerLine)) throw new Exit(EXIT.refused, "the installer does not match the publisher's checksum. Nothing was installed.");
  const folder = mkdtempSync(join(tmpdir(), "handoff-update-"));
  try {
    const file = join(folder, "install.sh");
    const manifest = join(folder, "checksums.txt");
    writeFileSync(file, script, { mode: 0o700 });
    writeFileSync(manifest, checksums, { mode: 0o600 });
    const hasApp = (!process.env.HANDOFF_NO_APP || process.env.HANDOFF_NO_APP === "0") && (pending?.app ?? existsSync(join(home(), "Handoff.app/Contents/MacOS/Handoff")));
    const env = { ...process.env, HANDOFF_VERSION: tag, HANDOFF_UPDATE_FROM: start ?? "", HANDOFF_HOME: home(), HANDOFF_RELAY: relay, HANDOFF_NO_APP: hasApp ? "0" : "1", HANDOFF_DOWNLOAD_BASE: base, HANDOFF_VERIFIED_CHECKSUMS: manifest };
    const ran = spawnSync("sh", [file], { env, encoding: "utf8", timeout: INSTALL_MINUTES * 60_000 });
    if (ran.status !== 0) {
      const said = `${ran.stderr ?? ""}${ran.stdout ?? ""}`.trim();
      throw new Exit(EXIT.network, `the installer did not finish. Run handoff update again to finish installing ${latest}.${said ? `\n${said}` : ""}`);
    }
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }

  // A watcher that runs as a background service is still the old client. The new one restarts it.
  let watcher = "";
  const installed = join(home(), "bin", "handoff");
  if (watcherState().service && existsSync(installed)) {
    const restarted = spawnSync(installed, ["watch", "install"], { encoding: "utf8", timeout: 60_000 });
    watcher = restarted.status === 0 ? " The background watcher was restarted." : " The background watcher still runs the old version. Restart it with: handoff watch install";
  }
  out(`Updated Handoff from ${current} to ${latest}.${watcher}`);
}
