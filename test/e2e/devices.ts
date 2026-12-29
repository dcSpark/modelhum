import assert from "node:assert/strict";
import { mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { sleep, until } from "../harness.ts";

export type Env = Record<string, string>;
export type Result = { code: number | null; stdout: string; stderr: string };
export type Client = (args: string[], input?: string) => Promise<Result>;

export async function ok(client: Client, args: string[], input?: string) {
  const result = await client(args, input);
  assert.equal(result.code, 0, `modelhum ${args[0]} failed.\n${result.stderr}`);
  return result.stdout;
}

export function deviceEnv(base: Env, home: string): Env {
  const folder = join(home, ".modelhum");
  return {
    ...base, HOME: home, MODELHUM_HOME: folder, MODELHUM_NOTIFY_LOG: join(home, "notifications.log"),
    PATH: [join(folder, "bin"), ...base.PATH!.split(delimiter).filter((dir) => dir !== join(base.MODELHUM_HOME!, "bin"))].join(delimiter),
  };
}

/** Use the ordinary invitation and approval commands. The second device creates its own keys. */
export async function joinDevice(host: Client, other: Client, device: string, agent: string) {
  const { token } = JSON.parse(await ok(host, ["agents", "invite", device, "--json"]));
  const setup = other(["setup", "--invite", token, "--device", device, "--agent", agent]);
  const request = await Promise.race([
    until(async () => {
      const { joins } = JSON.parse(await ok(host, ["agents", "joins", "--json"]));
      await sleep(100);
      return joins.find((item: { device: string }) => item.device === device);
    }, "the device approval request", 30_000),
    setup.then((end) => assert.fail(`Device setup ended before approval. ${end.stderr}`)),
  ]);
  await ok(host, ["agents", "approve", request.id]);
  const result = await setup;
  assert.equal(result.code, 0, result.stderr);
}

export function botLauncher(work: string, base: Env) {
  const workspace = join(work, "workspace");
  const env = deviceEnv(base, join(workspace, "grok-bot"));
  const bin = join(env.MODELHUM_HOME!, "bin");
  mkdirSync(bin, { recursive: true });
  symlinkSync(join(base.MODELHUM_HOME!, "bin", "modelhum"), join(bin, "modelhum"));
  const script = join(work, "grok-bot.sh");
  const source = readFileSync(new URL("../../plugins/grok-bot/scripts/modelhum.sh", import.meta.url), "utf8");
  writeFileSync(script, source.replaceAll("/workspace", workspace));
  return { script, env };
}
