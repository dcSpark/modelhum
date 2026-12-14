// `modelhum reset` puts this machine back to how the installer left it (rule A-22). Restore to
// factory settings in the Modelhum app runs it, then signs the person out and shows the setup
// screen again.
//
//   modelhum reset --yes [--unless-kept | --local-only] [--json]
//     { "relay": "removed" | "gone" | "kept" | "none", "devices": ["studio"], "kept": string | null,
//       "watcher": boolean, "forgot": ["config.json", …] }
//
// relay says what became of this machine's devices on the relay: removed now, gone already
// (removed from another machine), kept (and kept tells the person how to remove them), or
// none on a machine that was not set up. devices are their names as the relay knows them now.
// With --unless-kept, a reset that would end with kept changes nothing and is refused.
// With --local-only, reset skips the relay and forgets only the setup on this computer.
// watcher says whether a background watcher was stopped. forgot names what the state folder
// held of this setup and no longer does.
//
// The devices go first, so their agents, whose keys this machine is about to forget, are not
// left for contacts to write to. What they had not read nobody can read any more (rule P-11).
// Which devices they are is what the relay says of each agent here now, not what config.json
// says: a device can have been renamed from another machine, and its old name given to another
// one. A machine from before devices has an agent on a device of each agent's name (rule A-9).
// By default, an unreachable relay changes nothing, and neither does one without sign-in when
// these are all of the person's agents, because then nobody could use the person's email again.

import { existsSync, readFileSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { api, configPath, Exit, EXIT, flag, home, loadStored, locked, only, out, RelayError, withLock, withSetupState, writeAtomic, type Args, type Stored } from "./lib.ts";
import { remoteSessions } from "./start-session.ts";
import { serviceInstalled, stopService } from "./notices.ts";
import { COMMAND, FLAVOR } from "./flavor.ts";

/**
 * What setting this machine up left in the state folder. The rest is the installer's: the
 * client in bin, the app, the skill, and the logs. config.lock goes with the lock that this
 * command holds.
 */
const SETUP_STATE = ["config.json", "started-sessions.json", "keys.json", "channels.json", "opened.json", "room-watermarks.json", "link.json", "invites.json", "answered.json", "join.json", "watch.json", "relay-check.json", "active-session", "sessions", "deleted.json"];

const WHAT = `${COMMAND} reset removes this machine's device and its agents from the relay.\nThis machine then forgets its agents, keys and channels.\nThe client and the ${FLAVOR.app} app stay.`;

type Removal = { relay: "removed" | "gone" | "kept"; devices: string[]; kept: string | null };

/** What the relay says of the agent a token is for: the device it is on now, and every agent of its person. */
interface Me {
  device: string;
  agents: { device: string }[];
}

/**
 * When this machine's agents are all of the person's agents, no agent may remove them (the
 * relay answers last_agent). On a relay with sign-in the person can, so the reset goes on and
 * says so. Without sign-in nothing changes.
 */
async function keptForThePerson(stored: Stored, devices: string[]): Promise<Removal> {
  const config = await api<{ signUp?: string }>(stored.relay, "GET", "/v1/config");
  if (config.signUp !== "sign-in") {
    throw new Exit(
      EXIT.refused,
      `nothing was changed.\nThis machine has all the agents of ${stored.email}, and the relay at ${stored.relay} has no sign-in.\nWithout these agents, nobody can use ${stored.email} again.`,
    );
  }
  const named = devices.join(" and ");
  return {
    relay: "kept",
    devices,
    kept: `The relay still has the ${devices.length === 1 ? "device" : "devices"} ${named}.\nTo remove ${devices.length === 1 ? "it" : "them"}, sign in to the ${FLAVOR.app} app as ${stored.email} and open My Devices.`,
  };
}

/** Removes the devices that the relay says this machine's agents are on, each as one of its own agents. */
async function removeDevices(stored: Stored, unlessKept: boolean): Promise<Removal> {
  const live: { token: string; me: Me }[] = [];
  for (const { token } of Object.values(stored.agents)) {
    try {
      live.push({ token, me: await api<Me>(stored.relay, "GET", "/v1/me", { token }) });
    } catch (e) {
      // The relay no longer knows this agent, because it was removed from another machine.
      if (e instanceof RelayError && e.status === 401) continue;
      throw e;
    }
  }
  if (live.length === 0) return { relay: "gone", devices: [], kept: null };
  const devices = [...new Set(live.map(({ me }) => me.device))];
  if (live[0]!.me.agents.every((agent) => devices.includes(agent.device))) {
    const kept = await keptForThePerson(stored, devices);
    if (!unlessKept) return kept;
    throw new Exit(
      EXIT.refused,
      `nothing was changed.\nThis machine has all the agents of ${stored.email}, and only ${stored.email} can remove them from the relay.\n\nSign in to the ${FLAVOR.app} app as ${stored.email}. Then sign out in Settings.`,
    );
  }
  for (const device of devices) {
    const { token } = live.find(({ me }) => me.device === device)!;
    await api(stored.relay, "POST", "/v1/devices/remove", { token, body: { device } });
  }
  return { relay: "removed", devices, kept: null };
}

// Replacing config.json retires the old keys. Until the last deletion,
// even an older client sees a nonempty file with no usable identity.
const ERASING = '{"resetPending":true}\n';

function interrupted(): boolean {
  try {
    return statSync(configPath()).size === ERASING.length && readFileSync(configPath(), "utf8") === ERASING;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw new Exit(EXIT.refused, "Modelhum cannot check the local setup.\n\nCheck that this account can read the setup folder.");
  }
}

function forgetSetup(): string[] {
  const settings = join(home(), "remote-sessions.json");
  const forgot = SETUP_STATE.filter((name) => existsSync(join(home(), name)));
  if (forgot.length === 0 && !existsSync(settings)) return [];
  writeAtomic(configPath(), ERASING);
  if (existsSync(settings)) {
    if (remoteSessions().on) forgot.unshift("remote-sessions.json");
    else writeAtomic(settings, JSON.stringify({ off: true }));
  }
  for (const name of forgot) {
    if (name !== "config.json") rmSync(join(home(), name), { recursive: true, force: true });
  }
  rmSync(configPath(), { force: true });
  return forgot;
}

function finishLocalReset(): Promise<string[]> {
  return withLock(join(home(), "remote-sessions.lock"), () =>
    withLock(join(home(), "started-sessions.lock"), () => withSetupState(forgetSetup)),
  );
}

export async function recoverReset(): Promise<void> {
  if (!interrupted()) return;
  await locked(async () => {
    if (interrupted()) await finishLocalReset();
  });
}

export async function reset(args: Args): Promise<void> {
  only(args, ["yes", "json", "unless-kept", "local-only"]);
  const localOnly = flag(args, "local-only") === "true";
  if (args.positional.length > 0 || (args.flags.has("local-only") && (!localOnly || args.flags.has("unless-kept")))) {
    throw new Exit(EXIT.usage, `usage: ${COMMAND} reset --yes [--unless-kept | --local-only] [--json]`);
  }
  if (localOnly && flag(args, "yes") !== "true") {
    throw new Exit(EXIT.usage, `This deletes the local setup, keys and conversations.\nThe device stays on the account.\n\nTo continue, run:\n  ${COMMAND} reset --local-only --yes`);
  }
  if (flag(args, "yes") !== "true") throw new Exit(EXIT.usage, `${WHAT}\n\nTo continue, run:\n  ${COMMAND} reset --yes`);
  const json = flag(args, "json") === "true";
  const unlessKept = flag(args, "unless-kept") === "true";

  const done = await locked(async () => {
    const stored = loadStored();
    let removal: Removal | null = null;
    if (stored) {
      removal = localOnly
        ? { relay: "kept", devices: [], kept: "The local reset did not change the account on the relay." }
        : await removeDevices(stored, unlessKept);
    }
    const watcher = serviceInstalled() && stopService();
    const forgot = await finishLocalReset();
    return { relay: removal?.relay ?? "none", devices: removal?.devices ?? [], kept: removal?.kept ?? null, watcher, forgot };
  });

  if (json) return out(JSON.stringify(done, null, 2));
  if (done.forgot.length === 0) return out(`This machine was not set up.\n\nTo set it up, run:\n  ${COMMAND} setup`);
  out("This machine is reset. It forgot its agents and keys.\n");
  if (done.relay === "removed") out(`Removed the device ${done.devices.join(" and ")} and its agents from the relay.\n`);
  else if (done.relay === "gone") out("The relay no longer had this machine's agents.\n");
  else if (done.kept) out(`${done.kept}\n`);
  out(`To set up this machine again, run:\n  ${COMMAND} setup`);
}
