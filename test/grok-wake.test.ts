import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { newId } from "../client/src/seal.ts";
import { relayAndMachines } from "./harness.ts";

const { machine } = relayAndMachines();
const address = "bot@acme.test/grok-bot/grok";
const url = "https://api2.cursor.sh/automations/webhook/12345678-aaaa-4abc-8abc-aaaaaaaaaaaa";
const key = "example-bot-key-for-a-test";

test("P-27: a program other than Grok Bot cannot run wake grok, and keeps no webhook", async () => {
  const mac = machine("macbook");
  for (const program of ["claude", "codex", "grok", "chatgpt-work", "none"]) {
    for (const words of [["register"], ["answer", "bot@acme.test"], [newId("thr"), address], [newId("thr"), address, "off"]]) {
      const refused = await mac.run(["wake", "grok", ...words], `${url}\n${key}\n`, { MODELHUM_HARNESS: program });
      assert.deepEqual(refused, {
        code: 3,
        stdout: "",
        stderr: "modelhum: only Grok Bot uses modelhum wake grok.\n\nTo let the relay start the Bot, run this command in Grok Bot:\n  modelhum wake grok register\n",
      }, `${program}: ${words.join(" ")}`);
    }
  }
  assert.ok(!existsSync(join(mac.home, "wake.json")));
});
