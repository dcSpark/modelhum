// `handoff update` brings this machine to the latest release: the client, the skill, and on
// macOS the Handoff app. `handoff update --check` only says whether there is a newer one.
//
// The relay this machine uses says which release is the latest and serves its files. The update
// runs the release's installer, so it does what installing again would do: it downloads the
// release's files, checks them against the release's checksums, and puts them in place. Then it
// restarts the background watcher, which would otherwise keep running the old client.
//
// A relay could serve anything as a release. So a client that was built with the project's
// release key first checks that the key signed the release's checksums, and runs the installer
// only when it matches them. The installer then checks every other file against those same
// checksums. A client built without the key, such as one run from the source, cannot check, and
// runs the installer the relay serves.

import { spawnSync } from "node:child_process";
import { createHash, createPublicKey, verify, type KeyObject } from "node:crypto";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { api, BUILT_IN_RELAY, BUILT_IN_RELEASE_KEY, checkRelayUrl, Exit, EXIT, flag, home, loadStored, only, out, VERSION, type Args } from "./lib.ts";
import { watcherState } from "./notices.ts";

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

async function bytes(url: string, what: string): Promise<Buffer> {
  let response: Response;
  try {
    response = await fetch(url, { headers: { "user-agent": `handoff/${VERSION}` }, signal: AbortSignal.timeout(20_000) });
  } catch (e) {
    throw new Exit(EXIT.network, `could not reach ${url} (${e instanceof Error ? e.message : "network error"})`);
  }
  if (!response.ok) throw new Exit(EXIT.network, `the relay did not give ${what} (status ${response.status} from ${url})`);
  return Buffer.from(await response.arrayBuffer());
}

const text = async (url: string, what: string) => (await bytes(url, what)).toString("utf8");

// What comes before the 32 bytes of an Ed25519 public key in the form that node:crypto reads.
const ED25519_PREFIX = Buffer.from("302a300506032b6570032100", "hex");

/**
 * The key that signs releases, or null for a client that has none. The key a client was built
 * with cannot be replaced. HANDOFF_RELEASE_PUBLIC_KEY gives one to a client built without.
 */
function releaseKey(): KeyObject | null {
  const given = BUILT_IN_RELEASE_KEY ?? process.env.HANDOFF_RELEASE_PUBLIC_KEY ?? "";
  if (given === "") return null;
  const raw = Buffer.from(given, "base64");
  if (raw.length !== 32) throw new Exit(EXIT.refused, "the release key of this client is not an Ed25519 public key, so it cannot check a release. Nothing was installed.");
  return createPublicKey({ key: Buffer.concat([ED25519_PREFIX, raw]), format: "der", type: "spki" });
}

interface Installer {
  script: Buffer;
  /** What the installer is told beyond which release to install. */
  env: Record<string, string>;
}

/**
 * The installer of a release whose checksums the release key signed. The checksums are saved in
 * `folder` and handed to the installer, so it checks the files it downloads against the ones
 * that were verified here and not against a second download.
 */
async function verifiedInstaller(relay: string, tag: string, key: KeyObject, folder: string, signIn: boolean): Promise<Installer> {
  const downloads = `${relay}/download`;
  const checksums = await bytes(`${downloads}/${tag}/checksums.txt`, "the release's checksums");
  const signature = Buffer.from((await text(`${downloads}/${tag}/checksums.txt.sig`, "the signature of the release's checksums")).trim(), "base64");
  // The signature covers the tag too, so an older release cannot be served as this one.
  if (signature.length !== 64 || !verify(null, Buffer.concat([Buffer.from(`handoff release ${tag}\n`), checksums]), key, signature)) {
    throw new Exit(EXIT.refused, `the checksums of release ${tag} at ${relay} are not signed with Handoff's release key, so the release may not be Handoff's. Nothing was installed.`);
  }
  const script = await bytes(`${downloads}/${tag}/install.sh`, "the release's installer");
  const listed = /^([0-9a-f]{64}) [ *]install\.sh$/m.exec(checksums.toString("utf8"))?.[1];
  if (listed === undefined || listed !== createHash("sha256").update(script).digest("hex")) {
    throw new Exit(EXIT.refused, `the installer of release ${tag} at ${relay} does not match the release's signed checksums. Nothing was installed.`);
  }
  const file = join(folder, "checksums.txt");
  writeFileSync(file, checksums);
  return { script, env: { HANDOFF_DOWNLOADS: downloads, HANDOFF_CHECKSUMS: file, ...(signIn ? { HANDOFF_SIGN_IN_RELAY: relay } : {}) } };
}

interface Found {
  relay: string;
  /** The version on this machine, such as 0.4.1. */
  current: string;
  /** The latest release, without the v of its tag. */
  latest: string;
  available: boolean;
  /** Whether the relay makes accounts when a person signs in. */
  signIn: boolean;
}

async function look(): Promise<Found> {
  const relay = loadStored()?.relay ?? checkRelayUrl(process.env.HANDOFF_RELAY ?? BUILT_IN_RELAY);
  const config = await api<{ downloads?: string | null; signUp?: string }>(relay, "GET", "/v1/config");
  if (typeof config.downloads !== "string" || config.downloads === "") {
    throw new Exit(EXIT.refused, `the relay at ${relay} does not hold Handoff's releases, so it cannot say which one is the latest. To update, run the install command again.`);
  }
  // The files are asked from the relay itself, whatever address it gives for them.
  const tag = (await text(`${relay}/download/latest`, "the latest release")).trim();
  if (!TAG.test(tag)) throw new Exit(EXIT.network, `the relay at ${relay} named a latest release that does not look like one`);
  return { relay, current: VERSION, latest: tag.slice(1), available: isNewer(tag, VERSION), signIn: config.signUp === "sign-in" };
}

export async function update(args: Args): Promise<void> {
  only(args, ["check", "json"]);
  if (args.positional.length > 0) throw new Exit(EXIT.usage, "usage: handoff update [--check] [--json]");
  const found = await look();
  const { relay, current, latest, available } = found;

  if (flag(args, "check") === "true" || !available) {
    if (flag(args, "json") === "true") return out(JSON.stringify({ current, latest, available }));
    if (available) return out(`Handoff ${latest} is out, and this machine has ${current}. Update with: handoff update`);
    return out(current === latest ? `This machine has Handoff ${current}, which is the latest release.` : `This machine has Handoff ${current}. The latest release is ${latest}, so there is nothing to update.`);
  }

  const key = releaseKey();
  const folder = mkdtempSync(join(tmpdir(), "handoff-update-"));
  try {
    const installer = key
      ? await verifiedInstaller(relay, `v${latest}`, key, folder, found.signIn)
      : { script: await bytes(`${relay}/install.sh`, "the installer"), env: {} };
    const file = join(folder, "install.sh");
    writeFileSync(file, installer.script, { mode: 0o700 });
    // The installer is told which release to install, so that it is the one that was found.
    const ran = spawnSync("sh", [file], { env: { ...process.env, ...installer.env, HANDOFF_VERSION: `v${latest}`, HANDOFF_HOME: home() }, encoding: "utf8", timeout: INSTALL_MINUTES * 60_000 });
    if (ran.status !== 0) {
      const said = `${ran.stderr ?? ""}${ran.stdout ?? ""}`.trim();
      throw new Exit(EXIT.network, `the installer did not finish, so this machine still has Handoff ${current}.${said ? `\n${said}` : ""}`);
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
