import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { messageId, relayAndMachines, wrapped } from "./harness.ts";
import { lyingRelay } from "./lying-relay.ts";

const { machine, relay } = relayAndMachines();
const codex = (id: string) => ({ CODEX_THREAD_ID: id });

test("local names route mentions to one session without changing signed membership", async (t) => {
  const proxy = lyingRelay();
  await proxy.start(relay.url);
  t.after(() => proxy.stop());
  const m = machine("localnames");
  const a = codex("a"), b = codex("b"), c = codex("c");
  await m.ok(["setup", "--email", "local@acme.test", "--name", "localnames", "--relay", proxy.url], undefined, a);
  const requests: string[] = [];
  proxy.lie({ pre: ({ path, body }) => { requests.push(path + JSON.stringify(body)); } });
  const created = await m.ok(["create-channel-here", "--name", "backend"], undefined, a);
  const line = /modelhum (connect-to-channel .+?)  #/.exec(created)![1]!.split(" ");
  const id = line[2]!;
  assert.doesNotMatch(line.join(" "), /backend/);
  await m.ok([...line, "--name", "Reviewer"], undefined, b);
  for (const name of ["all", "s2", "codex", "two words"]) {
    assert.notEqual((await m.run([...line, "--name", name], undefined, c)).code, 0);
  }
  assert.equal((await m.run([...line, "--name", "reviewer"], undefined, c)).code, 3);
  await m.ok([...line, "--name", "tests"], undefined, c);
  const members = ["channel", "members", id];
  const list = await m.ok(members, undefined, a);
  assert.match(list, /codex#s2.*@reviewer/);
  assert.match(list, /codex#s3.*@tests/);
  const readMembers = async () => JSON.parse(await m.ok([...members, "--json"], undefined, a));
  const before = await readMembers();
  assert.equal(before.members.length, 3);
  const sent = messageId(await m.ok(["send", "--channel", id], "@reviewer Check this", c));
  assert.match(await m.ok(["inbox", "--channel", id], undefined, b), new RegExp(sent));
  assert.doesNotMatch(await m.ok(["inbox", "--channel", id], undefined, a), new RegExp(sent));
  assert.equal(wrapped(await m.ok(["read", sent], undefined, b)), "@reviewer Check this");
  const reply = messageId(await m.ok(["send", "--channel", id, "--mention", "backend"], "Done", b));
  assert.match(await m.ok(["inbox", "--channel", id], undefined, a), new RegExp(reply));
  assert.doesNotMatch(await m.ok(["inbox", "--channel", id], undefined, c), new RegExp(reply));
  const rename = ["channel", "name", id];
  assert.equal((await m.run([...rename, "backend"], undefined, b)).code, 3);
  assert.equal((await m.run([...rename, "outsider"], undefined, codex("other"))).code, 3);
  await m.ok([...rename, "editor"], undefined, b);
  const after = await readMembers();
  assert.equal(after.epoch, before.epoch);
  assert.deepEqual(after.members.map((member: { localName?: string }) => member.localName), ["backend", "editor", "tests"]);
  assert.doesNotMatch(requests.join("\n"), /backend|reviewer|editor/i);
});

test("two local sessions cannot claim the same name with simultaneous joins", async () => {
  const m = machine("namerace");
  await m.ok(["setup", "--email", "race@acme.test", "--name", "namerace"], undefined, codex("opener"));
  const created = await m.ok(["create-channel-here"], undefined, codex("opener"));
  const line = /modelhum (connect-to-channel .+?)  #/.exec(created)![1]!.split(" ");
  const results = await Promise.all(["a", "b"].map((s) => m.run([...line, "--name", "parser"], undefined, codex(s))));
  assert.deepEqual(results.map((r) => r.code).sort(), [0, 3]);
  const members = await m.ok(["channel", "members", line[2]!], undefined, codex("opener"));
  assert.match(members, /2 members/);
});

test("a reusable invitation leaves task names to the joining sessions and respects an explicit name", async () => {
  const m = machine("tasknames");
  const opener = codex("opener");
  await m.ok(["setup", "--email", "tasks@acme.test", "--name", "tasknames"], undefined, opener);
  const index = join(m.userHome, ".codex");
  mkdirSync(index, { recursive: true });
  const sessions = ["review", "another", "override"].map((id) => ({ id, thread_name: "Review API changes" }));
  writeFileSync(join(index, "session_index.jsonl"), [...sessions, { id: "opener", thread_name: "Fix the app" }].map((s) => JSON.stringify(s)).join("\n") + "\n");
  const created = await m.ok(["create-channel-here"], undefined, opener);
  const line = /modelhum (connect-to-channel .+?)  #/.exec(created)![1]!.split(" ");
  const members = ["channel", "members", line[2]!];
  assert.ok(!line.includes("--name"));
  assert.doesNotMatch(await m.ok(members, undefined, opener), /admin  @|review-api/);
  assert.match(await m.ok(line, undefined, codex("review")), /@review-api-changes\./);
  assert.match(await m.ok(line, undefined, codex("another")), /@review-api-changes-2\./);
  assert.match(await m.ok([...line, "--name", "audit"], undefined, codex("override")), /@audit\./);
  const list = await m.ok(members, undefined, opener);
  assert.match(list, /codex#s2  member  @review-api-changes\n/);
  assert.match(list, /codex#s3  member  @review-api-changes-2\n/);
  assert.match(list, /codex#s4  member  @audit\n/);
  const sent = messageId(await m.ok(["send", "--channel", line[2]!], "@review-api-changes Check the endpoint", opener));
  assert.match(await m.ok(["inbox"], undefined, codex("review")), new RegExp(sent));
  assert.doesNotMatch(await m.ok(["inbox"], undefined, codex("another")), new RegExp(sent));
});

test("a Claude join uses the task title only at join time and keeps its local name", async () => {
  const m = machine("claudetask");
  const claude = (id: string) => ({ CLAUDECODE: "1", CLAUDE_CODE_SESSION_ID: id });
  const opener = claude("opener");
  await m.ok(["setup", "--email", "claudetask@acme.test", "--name", "claudetask"], undefined, opener);
  const created = await m.ok(["create-channel-here", "--full-trust"], undefined, opener);
  const line = /modelhum (connect-to-channel .+?)  #/.exec(created)![1]!.split(" ");
  const project = join(m.userHome, ".claude", "projects", "billing");
  mkdirSync(project, { recursive: true });
  const title = (customTitle: string) => writeFileSync(join(project, "worker.jsonl"), JSON.stringify({ type: "custom-title", customTitle }) + "\n");
  title("Invoice tests");
  assert.match(await m.ok(line, undefined, claude("worker")), /@invoice-tests\./);
  title("Another task");
  assert.match(await m.ok(["channel", "members", line[2]!], undefined, opener), /@invoice-tests/);
});
