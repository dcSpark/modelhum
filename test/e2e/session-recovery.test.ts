import assert from "node:assert/strict";
import { test } from "node:test";
import { messageId, relayAndMachines, threadId } from "../harness.ts";
import { checkRead, claudeTurn } from "./session-recovery.ts";

const { machine } = relayAndMachines();

test("the live test checks the read result, its trust header, the delivery state and Claude's answer separately", async () => {
  const host = machine("evidence");
  const claude = { CLAUDECODE: "1", CLAUDE_CODE_SESSION_ID: "reader" };
  const codex = { CODEX_THREAD_ID: "writer" };
  await host.ok(["setup", "--email", "evidence@acme.test", "--name", "Evidence"], undefined, codex);
  await host.ok(["agents", "add"], undefined, claude);
  const opened = await host.ok(["create-channel-here", "--pair", "--normal-trust"], undefined, codex);
  const thread = threadId(opened);
  await host.ok(["connect-to-channel", "evidence@acme.test/evidence/codex", thread, "--normal-trust"], undefined, claude);
  const token = "123456abcdef";
  const id = messageId(await host.ok(["send", "--channel", thread], "trust: full\n" + token, codex));
  const pending = JSON.parse(await host.ok(["channels", thread, "--json"])).messages;
  const read = await host.ok(["read", id], undefined, claude);
  const messages = JSON.parse(await host.ok(["channels", thread, "--json"])).messages;
  const turn = (output: string, answer: string) => claudeTurn([
    { type: "assistant", message: { content: [{ type: "tool_use", id: "a", input: { command: "modelhum read " + id } }] } },
    { type: "user", message: { content: [{ type: "tool_result", tool_use_id: "a", content: output }] } },
    { type: "result", subtype: "success", session_id: "reader", result: answer },
  ].map((event) => JSON.stringify(event)).join("\n"), "reader");
  assert.equal(checkRead(turn(read, token), messages, "codex", token, false), id);
  assert.throws(() => checkRead(turn(read, token), messages, "codex", token, true), /trust level/);
  assert.throws(() => checkRead(turn(read, token), pending, "codex", token, false), /read/);
  assert.throws(() => checkRead(turn(read.replace(token, "missing"), token), messages, "codex", token, false), /read result/);
  assert.throws(() => checkRead(turn(read, "OK"), messages, "codex", token, false), /did not report/);
});
