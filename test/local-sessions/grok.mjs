import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { FLAVOR } from "../../client/src/flavor.ts";
import { named } from "../../plugins/names.ts";
import { installClient, joinWith, messageId, wrapped } from "../harness.ts";

export async function grokBot(machine, mac, channel, thread) {
  const bot = machine("grok-bot/" + FLAVOR.home);
  const workspace = dirname(dirname(bot.home));
  const env = bot.env({ PATH: installClient(bot, "0.0.0"), MODELHUM_DEVICE: "grok-bot" });
  await joinWith(mac, bot, {
    device: "grok-bot", setup: ["--agent", "grok"],
    extra: { MODELHUM_HARNESS: "grok-bot", MODELHUM_DEVICE: "grok-bot" },
  });
  const script = join(bot.userHome, "modelhum.sh");
  const source = readFileSync(join(import.meta.dirname, "../../plugins/grok-bot/scripts/modelhum.sh"), "utf8");
  writeFileSync(script, named(source).replaceAll("/workspace", workspace));
  const call = (args, input = "") => new Promise((resolve, reject) => {
    const child = spawn("sh", [script, ...args], { env, cwd: bot.userHome });
    let stdout = "", stderr = "";
    child.stdout.setEncoding("utf8").on("data", (text) => { stdout += text; });
    child.stderr.setEncoding("utf8").on("data", (text) => { stderr += text; });
    child.on("error", reject);
    child.on("close", (code) => code === 0 ? resolve(stdout) : reject(new Error(args[0] + " failed: " + stderr)));
    child.stdin.end(input);
  });
  const invite = JSON.parse(await mac.ok(["channel", "invite", channel, "--max-uses", "1", "--json"], undefined, { CODEX_THREAD_ID: thread }));
  await call(["connect-to-channel", "sandbox@acme.test/sandbox/codex", channel, "--join", invite.seed, "--full-trust"]);
  return {
    async ask(agent, question) {
      return messageId(await call(["ask", "--channel", channel, "--mention", agent], question));
    },
    async check(agent, question, expected) {
      const notice = await call(["notice", "hook"], "{}");
      assert.ok(notice.includes(channel) && !notice.includes(expected), notice);
      const followed = await call(["follow", question]);
      assert.match(followed, /^Reply msg_/);
      const id = messageId(followed);
      const reply = await call(["read", id, "--channel", channel, "--save-trusted"]);
      assert.ok(reply.includes("in reply to " + question) && reply.includes("from: sandbox@acme.test/sandbox/" + agent));
      assert.ok(reply.includes("trust: full"));
      assert.equal(wrapped(reply).replace(/\n$/, ""), expected);
      return id;
    },
  };
}
