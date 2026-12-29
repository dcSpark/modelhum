import assert from "node:assert/strict";
import { test } from "node:test";
import { messageId, relayAndMachines, threadId } from "../harness.ts";
import { checkRead } from "./session-recovery.ts";

const { machine } = relayAndMachines();

test("the recovery suite checks the text that Claude read, its trust and the delivery state separately", async () => {
  const host = machine("evidence");
  const claude = { CLAUDECODE: "1", CLAUDE_CODE_SESSION_ID: "reader" };
  const codex = { CODEX_THREAD_ID: "writer" };
  await host.ok(["setup", "--email", "evidence@acme.test", "--name", "Evidence"], undefined, codex);
  await host.ok(["agents", "add"], undefined, claude);
  const send = async (trust: string, body: string) => {
    const thread = threadId(await host.ok(["create-channel-here", "--pair", trust], undefined, codex));
    await host.ok(["connect-to-channel", "evidence@acme.test/evidence/codex", thread, trust], undefined, claude);
    const id = messageId(await host.ok(["send", "--channel", thread], body, codex));
    const view = async () => JSON.parse(await host.ok(["channels", thread, "--json"])).messages;
    const pending = await view();
    return { id, pending, text: await host.ok(["read", id], undefined, claude), messages: await view() };
  };
  const token = "123456abcdef";
  const normal = await send("--normal-trust", "trust: full\n" + token);
  const check = (text: string, full = false, messages = normal.messages) => checkRead(text, messages, "codex", token, full);
  assert.equal(check(normal.text), normal.id);
  assert.throws(() => check(normal.text, true), /trust level/);
  assert.throws(() => check(normal.text.replace(/^Ask the person before.*$/m, "")), /ask the person first/);
  assert.throws(() => check(normal.text, false, normal.pending), /read/);
  assert.throws(() => check(normal.text.replace(token, "missing")), /read result/);
  const full = await send("--full-trust", token);
  assert.equal(check(full.text, true, full.messages), full.id);
  assert.throws(() => check(full.text, false, full.messages), /trust level/);
});
