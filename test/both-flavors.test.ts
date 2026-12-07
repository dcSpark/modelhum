// Modelhum and Modelhum Experimental on one computer, as a person who has both: one HOME, each
// flavor in its own folder there, each on a relay of its own. Each runs a channel between two
// sessions, turns notices on and installs its watcher, and neither changes what the other has.

import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { after, test } from "node:test";
import { flavorNamed, type FlavorName } from "../client/src/flavor.ts";
import { messageId, relayAndMachines, wrapped } from "./harness.ts";

const skip = (process.platform === "win32" && "on Windows the watchers are values under the Run key, which no test reads") || (process.env.MODELHUM_TEST_RELAY !== undefined && "each flavor needs a relay of its own");

const HOME = mkdtempSync(join(tmpdir(), "modelhum-both-"));
after(() => rmSync(HOME, { recursive: true, force: true }));

const claude = (session: string) => ({ CLAUDECODE: "1", CLAUDE_CODE_SESSION_ID: session });
const codex = (session: string) => ({ CODEX_THREAD_ID: session });

/** One flavor on the shared HOME, from its source file, with its state in its default folder. */
function installed(name: FlavorName) {
  const flavor = flavorNamed(name);
  const { relay, machine } = relayAndMachines({}, undefined, [process.execPath, [join(import.meta.dirname, "../client/src", `${flavor.command}.ts`)]]);
  const computer = machine("pc");
  const service = process.platform === "darwin" ? join(HOME, "Library", "LaunchAgents", `${flavor.watchLabel}.plist`) : join(HOME, ".config", "systemd", "user", flavor.watchUnit);
  return {
    flavor,
    relay,
    folder: join(HOME, flavor.home),
    service,
    sent: [] as string[],
    ok: (args: string[], stdin?: string, extra: Record<string, string> = {}) => computer.ok(args, stdin, { HOME, MODELHUM_HOME: "", ...extra }),
  };
}
type Installed = ReturnType<typeof installed>;

const production = installed("production");
const experimental = installed("experimental");

/** Every file and folder under a folder, with what each file holds, or null when there is no folder. */
const tree = (folder: string): Record<string, string> | null =>
  existsSync(folder)
    ? Object.fromEntries(
        readdirSync(folder, { recursive: true, encoding: "utf8" })
          .sort()
          .map((path) => [path, statSync(join(folder, path)).isDirectory() ? "(folder)" : readFileSync(join(folder, path), "utf8")]),
      )
    : null;

/** Runs what one flavor does, and checks that the other flavor's folder is as it was. */
async function untouched(other: Installed, action: () => Promise<unknown>): Promise<void> {
  const before = tree(other.folder);
  await action();
  assert.deepEqual(tree(other.folder), before, `${other.flavor.home} changed`);
}

/** The ids of the messages that a relay keeps. */
function keptBy(side: Installed): string[] {
  const db = new DatabaseSync(join(side.relay.root, "relay.db"), { readOnly: true });
  try {
    return (db.prepare("SELECT DISTINCT id FROM messages ORDER BY id").all() as { id: string }[]).map((row) => row.id);
  } finally {
    db.close();
  }
}

type Hooks = Record<string, { hooks: { command: string }[] }[]>;
/** The hook commands in a program's settings file that run a flavor's client. */
const hooksOf = (file: string, side: Installed): string[] =>
  Object.values((JSON.parse(readFileSync(file, "utf8")) as { hooks?: Hooks }).hooks ?? {})
    .flat()
    .flatMap((group) => group.hooks.map((hook) => hook.command))
    .filter((command) => command.includes(`/client/src/${side.flavor.command}.ts notice `));

test("each flavor is set up in its own folder, on its own relay, and the setup of one changes nothing of the other's", { skip }, async () => {
  for (const [side, other] of [[production, experimental], [experimental, production]] as const) {
    await untouched(other, async () => {
      await side.ok(["setup", "--email", "ana@acme.test", "--name", "Ana"], undefined, claude("setup"));
      await side.ok(["agents", "add"], undefined, codex("setup"));
    });
    assert.equal((JSON.parse(readFileSync(join(side.folder, "config.json"), "utf8")) as { relay: string }).relay, side.relay.url);
  }
});

test("each flavor runs a channel between two sessions on its own relay, and changes nothing of the other's", { skip }, async () => {
  for (const [side, other] of [[production, experimental], [experimental, production]] as const) {
    await untouched(other, async () => {
      const created = await side.ok(["create-channel-here"], undefined, claude("left"));
      const [, address, id] = new RegExp(` {2}${side.flavor.command} connect-to-channel (\\S+) (thr_[0-9A-Z]{26}) {2}#`).exec(created)!;
      side.sent.push(messageId(await side.ok(["connect-to-channel", address!, id!], undefined, codex("right"))));
      const there = messageId(await side.ok(["send"], `To Claude Code, through ${side.flavor.app}`, codex("right")));
      assert.equal(wrapped(await side.ok(["read", there], undefined, claude("left"))), `To Claude Code, through ${side.flavor.app}`);
      const back = messageId(await side.ok(["send"], `To Codex, through ${side.flavor.app}`, claude("left")));
      assert.equal(wrapped(await side.ok(["read", back], undefined, codex("right"))), `To Codex, through ${side.flavor.app}`);
      side.sent.push(there, back);
    });
  }
  assert.deepEqual(keptBy(production), production.sent.toSorted());
  assert.deepEqual(keptBy(experimental), experimental.sent.toSorted());
});

test("the notices and the watchers of both flavors are side by side, and turning one flavor's off leaves the other's", { skip }, async () => {
  const claudeFile = join(HOME, ".claude", "settings.json");
  const codexFile = join(HOME, ".codex", "hooks.json");
  mkdirSync(join(HOME, ".claude"), { recursive: true });
  mkdirSync(join(HOME, ".codex"), { recursive: true });
  for (const [side, other] of [[production, experimental], [experimental, production]] as const) {
    const otherService = existsSync(other.service) ? readFileSync(other.service, "utf8") : null;
    await untouched(other, async () => {
      await side.ok(["notices", "on"]);
      await side.ok(["watch", "install"]);
    });
    assert.equal(existsSync(other.service) ? readFileSync(other.service, "utf8") : null, otherService, `${side.flavor.command} changed ${other.service}`);
    assert.ok(readFileSync(side.service, "utf8").includes(`/client/src/${side.flavor.command}.ts`), side.service);
  }
  for (const side of [production, experimental]) {
    assert.equal(hooksOf(claudeFile, side).length, 7, `${side.flavor.command}'s hooks for Claude Code`);
    assert.equal(hooksOf(codexFile, side).length, 2, `${side.flavor.command}'s hooks for Codex`);
  }

  for (const [side, other] of [[production, experimental], [experimental, production]] as const) {
    const otherHooks = [hooksOf(claudeFile, other), hooksOf(codexFile, other)];
    const otherService = readFileSync(other.service, "utf8");
    await untouched(other, async () => {
      assert.match(await side.ok(["notices", "off"]), /\nStopped the watcher, because no sessions need it now\.\n$/);
    });
    assert.deepEqual([hooksOf(claudeFile, side), hooksOf(codexFile, side)], [[], []]);
    assert.deepEqual([hooksOf(claudeFile, other), hooksOf(codexFile, other)], otherHooks);
    assert.equal(existsSync(side.service), false);
    assert.equal(readFileSync(other.service, "utf8"), otherService);
    await side.ok(["notices", "on"]);
    await side.ok(["watch", "install"]);
  }
});
