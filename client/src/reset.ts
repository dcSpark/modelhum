// `handoff reset` puts this machine back to how the installer left it (rule A-22). Restore to
// factory settings in the Handoff app runs it, then signs the person out and shows the setup
// screen again.
//
//   handoff reset --yes [--json]
//     { "relay": "removed" | "gone" | "kept" | "none", "device": string | null, "kept": string | null,
//       "watcher": boolean, "forgot": ["config.json", …] }
//
// relay says what became of this machine's device on the relay: removed now, gone already
// (removed from another machine), kept (and kept says why, in a sentence for the person), or none on a machine that was not
// set up. watcher says whether a background watcher was stopped. forgot names what the state
// folder held of this setup and no longer does.
//
// The device goes first, so its agents, whose keys this machine is about to forget, are not left
// for contacts to write to. What they had not read nobody can read any more (rule P-11). A relay
// that cannot be reached changes nothing, and neither does one that keeps the device when it has
// no sign-in, because then nobody could use the person's email again.

import { existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import { api, Exit, EXIT, flag, harness, home, loadStored, locked, markedBy, only, out, RelayError, type Args, type Stored } from "./lib.ts";
import { serviceInstalled, stopService } from "./notices.ts";

/**
 * What setting this machine up left in the state folder. The rest is the installer's: the
 * client in bin, the app, the skill, and the logs. config.lock goes with the lock that this
 * command holds.
 */
const SETUP_STATE = ["config.json", "keys.json", "channels.json", "channels.lock", "link.json", "watch.json", "relay-check.json", "active-session", "sessions", "deleted.json", "deleted.lock"];

const WHAT = "handoff reset removes this machine's device and its agents from your account on the relay, and forgets what this machine keeps of its setup: its agents and their keys, the keys it remembers of other agents, its channels, and what it deleted from its conversations. It stops the background watcher. The client, the Handoff app, the skill, the hooks and the logs stay.";

type Removal = { relay: "removed" | "gone" | "kept"; kept: string | null };

/** Removes this machine's device on the relay, as one of its agents that the relay still knows. */
async function removeDevice(stored: Stored): Promise<Removal> {
  if (!stored.device) return { relay: "kept", kept: "This machine has no device name yet, so the relay keeps its agents. Remove them in the Handoff app under Devices, signed in." };
  for (const { token } of Object.values(stored.agents)) {
    try {
      await api(stored.relay, "POST", "/v1/devices/remove", { token, body: { device: stored.device } });
      return { relay: "removed", kept: null };
    } catch (e) {
      // The relay no longer knows this agent, because it was removed from another machine.
      if (e instanceof RelayError && e.status === 401) continue;
      if (e instanceof RelayError && e.code === "last_agent") {
        const config = await api<{ signUp?: string }>(stored.relay, "GET", "/v1/config");
        if (config.signUp !== "sign-in") {
          throw new Exit(
            EXIT.refused,
            `this machine's agents are all the agents of ${stored.email}, and the relay at ${stored.relay} has no sign-in, so once this machine forgets them nobody could use ${stored.email} again. Nothing was changed.`,
          );
        }
        return {
          relay: "kept",
          kept: `The relay keeps this machine's device ${stored.device} and its agents, because they are all the agents of ${stored.email}, which only you, signed in, can remove. Remove it in the Handoff app under Devices, signed in.`,
        };
      }
      throw e;
    }
  }
  return { relay: "gone", kept: null };
}

export async function reset(args: Args): Promise<void> {
  only(args, ["yes", "json"]);
  if (args.positional.length > 0) throw new Exit(EXIT.usage, "usage: handoff reset --yes [--json]");
  if (markedBy() !== null || harness() !== null) {
    throw new Exit(EXIT.refused, "handoff reset is for a person, in the Handoff app or at a terminal. It removes this machine's agents, so it does not run inside an agent program.");
  }
  if (flag(args, "yes") !== "true") throw new Exit(EXIT.usage, `${WHAT} To go ahead, run: handoff reset --yes`);
  const json = flag(args, "json") === "true";

  const done = await locked(async () => {
    const stored = loadStored();
    const removal: Removal | null = stored ? await removeDevice(stored) : null;
    const watcher = serviceInstalled() && stopService();
    const forgot = SETUP_STATE.filter((name) => existsSync(join(home(), name)));
    for (const name of forgot) rmSync(join(home(), name), { recursive: true, force: true });
    return { relay: removal?.relay ?? "none", device: stored?.device ?? null, kept: removal?.kept ?? null, watcher, forgot };
  });

  if (json) return out(JSON.stringify(done, null, 2));
  if (done.relay === "removed") out(`Removed this machine's device ${done.device} and its agents from your account on the relay.`);
  else if (done.relay === "gone") out(`This machine's device ${done.device} was already removed from your account on the relay.`);
  else if (done.kept) out(done.kept);
  if (done.forgot.length > 0) out("This machine forgot its agents and their keys, the keys it remembered of other agents, and the rest of its setup.");
  else out("This machine was not set up, and kept nothing of a setup.");
  if (done.watcher) out("The background watcher is stopped and removed.");
  out("The client, the Handoff app, the skill, the hooks and the logs stay. Set this machine up again with: handoff setup");
}
