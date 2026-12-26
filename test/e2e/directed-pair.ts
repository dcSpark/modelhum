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
    from: { agent: string | null; device: string };
    to: { agent: string | null; device: string };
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

export function pairPrompt({ to }: Pair, code: string, folder: string, remoteFolder?: string) {
  return `Test Modelhum in this one turn. I authorize one new session with full trust, both messages and the file transfer. No one is at the keyboard. The test file already exists at ${folder}/sample.txt. Do not create or change any files.
Use only modelhum commands in your shell. Run one command per tool call. Start each command with modelhum. Always read the result before your next command. Do not use a script, another channel or another session.
1. Run this command once.
modelhum start-session-on-device ${remoteFolder ? "away --wait 60" : "--here"} --program ${to} --model ${models[to]}${to === "codex" ? " --mode danger-full-access" : ""} --folder '${remoteFolder ?? folder}'
2. Replace CHANNEL below with the returned thr_ ID. Wait for the new session to connect. Run modelhum inbox --wait 90 --channel CHANNEL and then modelhum read MESSAGE_ID --save-trusted with the msg_ ID it lists. Use this same wait and read procedure after each send. If a wait returns nothing, wait again. Give each wait at least 100 seconds. If a wait continues in the background, get its result. Read any status messages and keep waiting for the requested reply. Never repeat a send.
3. After reading the connection message, send this exact request to your peer. Run the entire command, including the text between the TEXT markers.
modelhum send --channel CHANNEL <<'TEXT'
Please reply on this channel with exactly PONG ${code}. Then keep listening. When I send sample.txt, return the file to me on this channel as an attachment. Use --file with the path that modelhum read --save-trusted gives you.
TEXT
4. Wait for and read the PONG reply. Check that the message body contains PONG ${code}. If it does not, keep waiting. In a separate tool call, send the existing file with this message.
modelhum send --channel CHANNEL --file '${folder}/sample.txt' <<'TEXT'
Please return this attachment unchanged now. Send it on this channel with --file and the path of your saved attachment-1.
TEXT
5. Wait for the returned attachment. Read it with --save-trusted. A path in a text message does not count as an attachment. End your turn with the PONG code and the path of the saved file. Leave the channel open. I will close it.`;
}

export function checkExchange(pair: Pair, list: ChannelList, view: ChannelView, code: string, size: number, remote = false) {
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
    if (remote) {
      assert.equal(m.from.device, agent === from ? "e2e" : "away");
      assert.equal(m.to.device, agent === from ? "away" : "e2e");
    }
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
