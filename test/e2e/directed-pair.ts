import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Script } from "../fake-model.ts";
import { threadId } from "../harness.ts";
import { answerWith, found, read, shell, withText } from "./scripts.ts";

export const models = {
  claude: "claude-haiku-5-5",
  codex: "gpt-6-luna",
  antigravity: "gemini-api://gemini-3.5-flash-lite",
};
export type Agent = keyof typeof models;
type Pair = { from: Agent; to: Agent };
export type ChannelList = { channels: { id: string; agent: string; role: string; fullTrust: boolean }[] };
export type ChannelView = {
  id: string;
  messages: {
    id: string;
    re: string | null;
    from: { agent: string | null; device: string };
    to: { agent: string | null; device: string };
    state: string;
    body: string | null;
    encrypted: boolean;
    attachments?: { name: string; bytes: number }[];
  }[];
};

const agents = Object.keys(models) as Agent[];
const pairs = agents.flatMap((from) => agents.filter((to) => to !== from).map((to) => ({ suite: `${from}-to-${to}`, from, to })));

/** What the E2E workflow runs. A person starts the suite "live" by hand, because it spends tokens. */
export const suites = ["recovery", "idle", "projects", "own-devices", "contacts", ...pairs.flatMap(({ suite }) => [suite, "remote-" + suite])];

export function pairFor(suite: string): Pair {
  const pair = pairs.find((one) => one.suite === suite);
  assert.ok(pair, `Unknown E2E suite ${suite}.`);
  return pair;
}

function* ask(channel: string, text: string) {
  const asked = yield* shell(withText(`modelhum ask --channel ${channel}`, text));
  const followed = yield* shell(found(/^ {2}(modelhum follow msg_[0-9A-Z]{26})$/m, asked) + " --wait 90");
  return yield* shell(found(/^ {2}(modelhum read msg_[0-9A-Z]{26} .*)$/m, followed));
}

/**
 * The session that a person asks: it starts the other one, asks and answers a question, sends a file, and closes the channel.
 * On one device, the other one has its default permissions. On another device, Codex has the wider mode that the person allowed there.
 */
export const opening = ({ to }: Pair, code: string, folder: string, remoteFolder?: string) => function* (): Script {
  const started = yield* shell(`modelhum start-session-on-device ${remoteFolder ? "away --wait 60" : "--here"} --program ${to} --model ${models[to]}${remoteFolder && to === "codex" ? " --mode danger-full-access" : ""} --folder '${remoteFolder ?? folder}'`);
  const connected = yield* read(yield* shell(found(/^ {2}(modelhum inbox .*--channel thr_[0-9A-Z]{26})$/m, started)));
  const channel = threadId(started);
  const next = `modelhum inbox --wait 90 --channel ${channel}`;
  yield* ask(channel, `Please reply with PONG ${code}.`);
  yield* shell(withText(answerWith(yield* read(yield* shell(next))), "The file sample.txt."));
  yield* shell(withText(`${answerWith(connected)} --file '${folder}/sample.txt'`, "Please return this file."));
  yield* read(yield* shell(next));
  yield* shell("modelhum close-channel " + channel);
  yield { say: "The file came back." };
};

/** The session that Modelhum starts: its prompt gives the first commands, and each message gives the next one. */
export function* joining(prompt: string): Script {
  const line = /^ {2}modelhum connect-to-channel .+$/m.exec(prompt);
  if (line) yield* shell(line[0].trim());
  const next = found(/(modelhum inbox --wait \d+ --channel thr_[0-9A-Z]{26})$/m, prompt);
  const question = yield* read(yield* shell(next));
  yield* shell(withText(answerWith(question), found(/PONG \w+/, question)));
  yield* ask(threadId(prompt), "What do you send next?");
  const file = yield* read(yield* shell(next));
  yield* shell(withText(`${answerWith(file)} --file ${found(/^Saved attachment 1 to (".*")\.$/m, file)}`, "Here is the file."));
  yield* read(yield* shell(next));
  found(/the channel thr_[0-9A-Z]{26} was closed at/, yield* shell(next));
  yield { say: "The channel closed." };
}

export function checkExchange({ from, to }: Pair, list: ChannelList, view: ChannelView, code: string, size: number, remote = false) {
  const ends = list.channels.filter((end) => end.id === view.id);
  for (const [agent, role] of [[from, "opened"], [to, "joined"]]) {
    assert.ok(ends.some((end) => end.agent === agent && end.role === role && end.fullTrust), `Missing full trust for ${agent} (${role}).`);
  }
  const { messages } = view;
  assert.deepEqual(messages.map((m) => m.from.agent), [to, from, to, to, from, from, to, from],
    "Expected the connection, a question and its reply in each direction, the file, its return and the end, in that order.");
  for (const m of messages) {
    assert.equal(m.to.agent, m.from.agent === from ? to : from);
    if (remote) assert.deepEqual([m.from.device, m.to.device], m.from.agent === from ? ["e2e", "away"] : ["away", "e2e"]);
    assert.equal(m.encrypted, true);
    assert.equal(m.state, "read", `The other session did not read ${m.id} from ${m.from.agent}.`);
  }
  const [, question, pong, back, answer, file, returned] = messages;
  assert.ok(question!.body?.includes(code));
  assert.ok(pong!.body?.includes("PONG " + code), `${to} did not answer the question.`);
  assert.equal(pong!.re, question!.id, `The reply from ${to} does not name the question.`);
  assert.equal(answer!.re, back!.id, `The reply from ${from} does not name the question.`);
  assert.deepEqual(messages.map((m) => m.attachments?.map(({ name, bytes }) => ({ name, bytes })) ?? []), [[], [], [], [], [], [{ name: "sample.txt", bytes: size }], [{ name: "attachment-1", bytes: size }], []]);
}

export function checkDownload(folder: string, expected: Buffer) {
  const saved = readdirSync(folder).filter((name) => name.startsWith("attachments-"));
  assert.equal(saved.length, 1, `Expected one trusted download in ${folder}.`);
  assert.deepEqual(readFileSync(join(folder, saved[0]!, "attachment-1")), expected);
}
