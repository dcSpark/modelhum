import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

export const models = {
  claude: "anthropic/claude-haiku-5.5",
  codex: "openai/gpt-6-luna",
  antigravity: "gemini-api://gemini-3.5-flash-lite",
};
export type Agent = keyof typeof models;
type Pair = { from: Agent; to: Agent };
export type ChannelList = { channels: { id: string; agent: string; role: string; fullTrust: boolean }[] };
export type ChannelView = {
  id: string;
  messages: {
    id: string;
    from: { agent: string | null };
    to: { agent: string | null };
    state: string;
    body: string | null;
    encrypted: boolean;
    attachments?: { name: string; bytes: number }[];
  }[];
};

export function pairFor(suite: string): Pair {
  const names = Object.keys(models) as Agent[];
  for (const from of names) {
    for (const to of names) {
      if (from !== to && suite === `${from}-to-${to}`) return { from, to };
    }
  }
  assert.fail(`Unknown E2E suite ${suite}.`);
}

export function pairPrompt({ to }: Pair, code: string, folder: string) {
  return `Test Modelhum in this one turn. I authorize one local session with full trust, both messages and the file transfer. No one is at the keyboard. Use only modelhum commands in your shell. Do not use a script, another channel or another session.
1. Run this command once.
modelhum start-session-on-device --here --program ${to} --model ${models[to]}${to === "codex" ? " --mode danger-full-access" : ""} --folder '${folder}'
2. Replace CHANNEL below with the returned thr_ ID. Wait for the new session to connect. Run modelhum inbox --wait 90 --channel CHANNEL and then modelhum read MESSAGE_ID --save-trusted with the msg_ ID it lists. Use this same wait and read procedure after each send. If a wait returns nothing, wait again. Give each wait at least 100 seconds. If a wait continues in the background, get its result. Read any status messages and keep waiting for the requested reply. Never repeat a send.
3. After you read the connection message, run this command.
modelhum send --channel CHANNEL <<'TEXT'
Please send exactly PONG ${code} on this channel. Then wait for my file on this channel.
TEXT
4. Wait for and read the PONG reply. Only then run this command.
modelhum send --channel CHANNEL --file sample.txt <<'TEXT'
Please send this attachment back unchanged on this same channel. Use the saved attachment path from modelhum read --save-trusted. Run modelhum send --channel CHANNEL --file SAVED_PATH with no message text. Replace CHANNEL and SAVED_PATH with their values.
TEXT
5. Wait for and read the message with the returned file using --save-trusted. End your turn with the PONG code and the path of the saved file. Leave the channel open. I will close it.`;
}

export function checkExchange(pair: Pair, list: ChannelList, view: ChannelView, code: string, size: number) {
  const { from, to } = pair;
  const ends = list.channels.filter((end) => end.id === view.id);
  for (const [agent, role] of [[from, "opened"], [to, "joined"]]) {
    assert.ok(ends.some((end) => end.agent === agent && end.role === role && end.fullTrust), `Missing full trust for ${agent} (${role}).`);
  }
  const message = (agent: Agent, file: boolean) => {
    const matches = view.messages.filter((m) => m.from.agent === agent && (file ? m.attachments?.length : m.body?.includes(code)));
    assert.equal(matches.length, 1, `Expected one ${file ? "file" : "code"} message from ${agent}.`);
    const m = matches[0]!;
    assert.equal(m.to.agent, agent === from ? to : from);
    assert.equal(m.encrypted, true);
    assert.equal(m.state, "read", `The other session did not read ${m.id} from ${agent}.`);
    if (file) {
      assert.equal(m.attachments?.length, 1);
      assert.equal(m.attachments[0]!.bytes, size);
      assert.equal(m.attachments[0]!.name, agent === from ? "sample.txt" : "attachment-1");
    }
    return m;
  };
  const request = message(from, false);
  const reply = message(to, false);
  assert.ok(reply.body?.includes("PONG " + code), `${to} did not answer the first message.`);
  const sent = message(from, true);
  const returned = message(to, true);
  // An ordinary send refers to the latest message, which can be a status report from the same session.
  const exchange = [request, reply, sent, returned];
  assert.deepEqual(view.messages.filter((m) => exchange.includes(m)).map((m) => m.id), exchange.map((m) => m.id),
    "Expected the request, the code reply, the file and its return in that order.");
}

export function checkDownload(folder: string, expected: Buffer) {
  const saved = readdirSync(folder).filter((name) => name.startsWith("attachments-"));
  assert.equal(saved.length, 1, `Expected one trusted download in ${folder}.`);
  assert.deepEqual(readFileSync(join(folder, saved[0]!, "attachment-1")), expected);
}
