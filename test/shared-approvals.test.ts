import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { pathToFileURL } from "node:url";
import { keyHash, newAgentKeys, publicKeysOf } from "../client/src/seal.ts";
import { decideVouched, vouchedBy, type Pin, type Vouched } from "../client/src/trust.ts";
import { clerk } from "./fake-clerk.ts";
import { relayAndMachines, until } from "./harness.ts";
import { signInWith } from "./sign-in.ts";

const skip = process.platform === "win32" ? "Modelhum starts no watcher here in the tests" : process.env.MODELHUM_TEST_RELAY ? "needs the test's own relay, with sign-in" : false;
const { relay, machine } = relayAndMachines({ clerk });
type Machine = ReturnType<typeof machine>;
type StoredPin = { address: string | null; comparison: string; keys: { sign: string; box: string } };

const pinsFile = (who: Machine) => join(who.home, "keys.json");
const pins = (who: Machine): StoredPin[] => (existsSync(pinsFile(who)) ? JSON.parse(readFileSync(pinsFile(who), "utf8")).pins : []);
const standing = (who: Machine, address: string) => pins(who).find((pin) => pin.address === address)?.comparison ?? "none";
const told = (who: Machine) => (existsSync(who.notifications) ? readFileSync(who.notifications, "utf8") : "");
function change(who: Machine, address: string, to: (pin: StoredPin) => void) {
  const file = JSON.parse(readFileSync(pinsFile(who), "utf8"));
  for (const pin of file.pins) if (pin.address === address) to(pin);
  writeFileSync(pinsFile(who), JSON.stringify(file));
}

async function computers(email: string, ...names: string[]): Promise<Machine[]> {
  const made = names.map((name) => machine(name));
  for (const who of made) await signInWith(relay.url, who, email, ["--agent", "claude"]);
  return made;
}

/** Give `asker`, a computer that `who` approved, when there is one: an open connection of `who` can then also be of its look for approvals. */
async function watch(t: TestContext, who: Machine, asker?: Machine) {
  const watcher = who.start(["watch"], undefined, { PATH: "/usr/bin:/bin" });
  t.after(async () => { await watcher.stop(); });
  if (!asker) await until(() => Object.values(who.config().agents).every(({ token }) => relay.sockets(token)! > 0), "the watcher to listen");
  else await until(async () => (await asker.run(["devices", "command", who.config().device!, "version"])).code === 0, "the watcher to answer", 20_000);
  return watcher;
}

const source = (file: string) => JSON.stringify(pathToFileURL(join(import.meta.dirname, "../client/src", file)).href);

/** Asks a device for its approvals, whatever this machine knows of it. */
async function askList(t: TestContext, who: Machine, device: string): Promise<string> {
  const child = spawn(process.execPath, ["--input-type=module-typescript", "-e", `
import { APPROVALS, ask, otherDevices } from ${source("device-signals.ts")};
import { identities, loadStored, whoAmI } from ${source("lib.ts")};
const config = identities(loadStored())[0];
const deadline = Date.now() + 3000;
const target = { peer: (await otherDevices(config, (await whoAmI(config)).agents, deadline)).get(${JSON.stringify(device)}) };
await ask(config, [target], APPROVALS, "list", deadline);
console.log(target.reply?.body ?? "no reply");
process.exit(0);
`], { env: who.env({}), stdio: ["ignore", "pipe", "inherit"] });
  t.after(() => { child.kill(); });
  let output = "";
  child.stdout.setEncoding("utf8").on("data", (d) => (output += d));
  return until(() => output.trim(), "the answer", 15_000);
}

test("an approval on one computer counts on the person's other approved computers, which say so", { skip, timeout: 60_000 }, async (t) => {
  const [studio, laptop, tower] = await computers("share@acme.test", "studio", "laptop", "tower") as [Machine, Machine, Machine];
  await studio.ok(["devices", "approve", "laptop"]);
  await laptop.ok(["devices", "approve", "studio"]);
  await watch(t, studio, laptop);
  await watch(t, laptop, studio);
  assert.equal((await tower.run(["devices", "command", "laptop", "version"])).code, 3, "nobody approved it yet");

  await studio.ok(["devices", "approve", "tower"]);
  await until(() => standing(laptop, "share@acme.test/tower/claude") === "matched", "the approval on the laptop", 15_000);
  await until(() => told(laptop).includes("tower is now approved on this computer, because you approved it on studio.\n"), "the notification");
  assert.match(await tower.ok(["devices", "command", "laptop", "version"]), /^laptop reported Modelhum /);

  // The new computer decides for itself. One approval there brings the others.
  assert.equal(standing(tower, "share@acme.test/studio/claude"), "none");
  const approved = await tower.ok(["devices", "approve", "studio"]);
  assert.match(approved, /\nlaptop is now approved too, because you approved it on studio\.\n/);
  assert.equal(standing(tower, "share@acme.test/laptop/claude"), "matched");
});

test("a computer that was off takes over the approval when its watcher starts", { skip, timeout: 60_000 }, async (t) => {
  const [desk, book, late] = await computers("off@acme.test", "desk", "book", "late") as [Machine, Machine, Machine];
  await desk.ok(["devices", "approve", "book", "late"]);
  await book.ok(["devices", "approve", "desk"]);
  assert.equal(standing(book, "off@acme.test/late/claude"), "none");
  await watch(t, desk, book);
  await watch(t, book, desk);
  await until(() => standing(book, "off@acme.test/late/claude") === "matched", "the approval", 15_000);
});

test("a request of a computer that another one approved goes on with no question to the person", { skip, timeout: 60_000 }, async (t) => {
  const [one, two, three] = await computers("ask@acme.test", "one", "two", "three") as [Machine, Machine, Machine];
  await one.ok(["devices", "approve", "two"]);
  await two.ok(["devices", "approve", "one"]);
  await watch(t, two, one);
  await one.ok(["devices", "approve", "three"]);
  // two looks for 3 seconds, one more time for the news, and then not again for 10 seconds. The watcher of one is off until all of that is over.
  await new Promise((resolve) => setTimeout(resolve, 14_000));
  await watch(t, one, two);
  assert.notEqual(standing(two, "ask@acme.test/three/claude"), "matched");
  assert.match(await three.ok(["devices", "command", "two", "version", "--wait", "10"]), /^two reported Modelhum /);
  assert.doesNotMatch(told(two), /asks to use this computer/);
});

test("an approval never spreads from a computer that is not approved, to keys that differ, or to changed keys", { skip, timeout: 60_000 }, async (t) => {
  const [home, away, odd, fresh] = await computers("limits@acme.test", "home", "away", "odd", "fresh") as [Machine, Machine, Machine, Machine];
  await home.ok(["devices", "approve", "away", "odd", "fresh"]);
  await watch(t, home, away);

  assert.equal(await askList(t, away, "home").then((said) => /^\S+\/claude \S{43} \S{43}\n/.test(said)), true, "an approved computer gets the list");
  const watcher = await watch(t, away);
  assert.equal(await askList(t, fresh, "away"), "no reply");
  assert.equal(told(away), "", "a question about approvals asks the person nothing");
  assert.ok(!pins(away).some((pin) => pin.comparison === "matched"), "home approved away, and away approved nobody");
  await watcher.stop();

  // away knows the other two already: the person said that odd's code differs, and fresh had other keys.
  await away.ok(["devices", "approve", "odd", "fresh"]);
  change(away, "limits@acme.test/odd/claude", (pin) => (pin.comparison = "mismatched"));
  change(away, "limits@acme.test/fresh/claude", (pin) => { pin.comparison = "unchecked"; pin.keys = publicKeysOf(newAgentKeys()); });
  const said = await away.ok(["devices", "approve", "home"]);
  assert.doesNotMatch(said, /is now approved too/);
  assert.equal(standing(away, "limits@acme.test/odd/claude"), "mismatched");
  assert.equal(standing(away, "limits@acme.test/fresh/claude"), "unchecked");
});

test("an AI that is added on an approved computer is not approved until the person approves it on another one", { skip, timeout: 60_000 }, async (t) => {
  const email = "added@acme.test";
  const [den, loft, attic] = await computers(email, "den", "loft", "attic") as [Machine, Machine, Machine];
  await den.ok(["devices", "approve", "loft", "attic"]);
  await loft.ok(["devices", "approve", "den", "attic"]);
  await attic.ok(["devices", "approve", "den", "loft"]);
  await den.ok(["agents", "add", "codex"], undefined, { CLAUDECODE: "1" });
  const added = `${email}/den/codex`;
  await watch(t, den, loft);
  assert.doesNotMatch(await askList(t, loft, "den"), /den\//, "den does not vouch for its own agents");
  await loft.ok(["devices", "approve", "attic"]);
  assert.notEqual(standing(loft, added), "matched");

  await watch(t, loft, attic);
  await watch(t, attic, loft);
  await loft.ok(["devices", "approve", "den"]);
  await until(() => standing(attic, added) === "matched", "the person's approval on the third computer", 15_000);
});

test("a watcher looks for approvals each time its connection opens, because it heard of none before that", { skip, timeout: 60_000 }, async (t) => {
  const email = "again@acme.test";
  const [giver, taker, third] = await computers(email, "giver-two", "taker-two", "third-two") as [Machine, Machine, Machine];
  void third;
  const address = `${email}/third-two/claude`;
  await giver.ok(["devices", "approve", "taker-two", "third-two"]);
  change(giver, address, (pin) => (pin.comparison = "unchecked"));
  await taker.ok(["devices", "approve", "giver-two"]);
  await watch(t, giver, taker);
  await watch(t, taker, giver);
  assert.notEqual(standing(taker, address), "matched");
  // An approval whose news is lost.
  change(giver, address, (pin) => (pin.comparison = "matched"));
  relay.dropSockets();
  await until(() => standing(taker, address) === "matched", "the look after the connection opens again", 20_000);
});

test("a computer that was approved for only one of its agents still shares the approvals", { skip, timeout: 60_000 }, async (t) => {
  const email = "partly@acme.test";
  const [giver, taker, third] = await computers(email, "giver", "taker", "third") as [Machine, Machine, Machine];
  void third;
  await taker.ok(["agents", "add", "codex"], undefined, { CLAUDECODE: "1" });
  await giver.ok(["devices", "approve", "taker", "third"]);
  // The agent that is first on the taker is not approved, as when the person compared the code of only the other one.
  const [first] = Object.keys(taker.config().agents);
  change(giver, `${email}/taker/${first}`, (pin) => (pin.comparison = "unchecked"));
  assert.deepEqual(["claude", "codex"].map((agent) => standing(giver, `${email}/taker/${agent}`)).sort(), ["matched", "unchecked"]);
  await watch(t, giver);
  assert.match(await taker.ok(["devices", "approve", "giver"]), /\nthird is now approved too, because you approved it on giver\.\n/);

  // The news of a later approval also comes from the taker's approved agent.
  await watch(t, taker, giver);
  const later = machine("later");
  await signInWith(relay.url, later, email, ["--agent", "claude"]);
  await giver.ok(["devices", "approve", "later"]);
  await until(() => standing(taker, `${email}/later/claude`) === "matched", "the later approval", 15_000);
});

test("a large account's approvals fit in one answer", { skip, timeout: 60_000 }, async (t) => {
  const [big, asker] = await computers("a.person.with.a.long.name@long-company-name.test", "big", "asker") as [Machine, Machine];
  await big.ok(["devices", "approve", "asker"]);
  const file = JSON.parse(readFileSync(pinsFile(big), "utf8"));
  const known = file.pins.find((pin: StoredPin) => pin.address?.includes("/asker/"));
  for (let i = 0; i < 60; i++) file.pins.push({ ...known, keys: publicKeysOf(newAgentKeys()), address: known.address.replace("/asker/", `/computer-number-${i}/`) });
  writeFileSync(pinsFile(big), JSON.stringify(file));
  await watch(t, big, asker);
  const list = (await askList(t, asker, "big")).split("\n");
  assert.ok(list.length >= 40 && list.length <= 60, `${list.length} agents`);
});

test("a device that nobody approved hears so in time, also while an approved computer is off", { skip, timeout: 60_000 }, async (t) => {
  const [open, off, stranger] = await computers("slow@acme.test", "open", "off", "stranger") as [Machine, Machine, Machine];
  await open.ok(["devices", "approve", "off"]);
  await watch(t, open, off);
  const refused = await stranger.run(["devices", "command", "open", "version"]);
  assert.equal(refused.code, 3, refused.stderr);
  assert.match(refused.stderr, /^modelhum: open has not approved this computer, stranger\./);
  await until(() => told(open).includes("stranger asks to use this computer."), "the question to the person");
});

test("devices approve takes several computers, and one that it refuses does not stop the others", { skip, timeout: 60_000 }, async () => {
  const [here, first, second] = await computers("several@acme.test", "here", "first", "second") as [Machine, Machine, Machine];
  void first; void second;
  const mixed = await here.run(["devices", "approve", "first", "nowhere", "second"]);
  assert.equal(mixed.code, 3);
  assert.match(mixed.stdout, /^Approved first and second\.\n2 agents of those computers can now /);
  assert.match(mixed.stderr, /^modelhum: This account has no device named nowhere /);
  assert.deepEqual(["first", "second"].map((name) => standing(here, `several@acme.test/${name}/claude`)), ["matched", "matched"]);
  assert.equal((await here.run(["devices", "approve", "first", "second"], undefined, { CLAUDECODE: "1" })).code, 3, "only the person approves");
});

test("setup names the person's other computers for one confirmation, which no AI gives", { skip, timeout: 60_000 }, async () => {
  const email = "fresh@acme.test";
  const [first, second, third] = [machine("first-one"), machine("second-one"), machine("third-one")];
  assert.doesNotMatch(await signInWith(relay.url, first, email, ["--agent", "claude"]), /other computers/, "the only computer");
  await signInWith(relay.url, second, email, ["--agent", "claude"]);
  const said = await signInWith(relay.url, third, email, ["--agent", "claude"]);
  assert.match(said, /\nThis account has other computers:\n- first-one\n- second-one\n\nAn approved computer can start AI sessions on this computer\.\n/);
  assert.match(said, /\nApprove third-one on one of them, and those that approved that one approve it too\.\n/);
  assert.match(said, /\nTo approve them, the person runs in a terminal:\n {2}modelhum devices approve first-one second-one\n/);
  assert.ok(!pins(third).some((pin) => pin.comparison === "matched"), "without an answer nothing is approved");
});

for (const [typed, comparison, said] of [["y", "matched", /\nApproved old-one-y and old-two-y\.\r?\n/], ["", undefined, /\nNone of them is approved\.\r?\n/]] as const) {
  test(`at a terminal, setup asks one time for all the other computers: ${typed || "no answer"}`, { skip, timeout: 60_000 }, async () => {
    const [email, end] = [`typed${typed}@acme.test`, typed || "n"];
    for (const name of ["old-one", "old-two"]) await signInWith(relay.url, machine(`${name}-${end}`), email, ["--agent", "claude"]);
    const added = machine(`added-${end}`);
    assert.match(await signInWith(relay.url, added, email, ["--agent", "claude"], {}, `${typed}\n`), said);
    assert.deepEqual(pins(added).map((pin) => pin.comparison), comparison ? [comparison, comparison] : []);
  });
}

test("a computer that joins with an invitation line takes over the approvals of the computer that made it", { skip, timeout: 60_000 }, async (t) => {
  const email = "line@acme.test";
  const [desk, old] = await computers(email, "line-desk", "line-old") as [Machine, Machine];
  await desk.ok(["devices", "approve", "line-old"]);
  await watch(t, desk, old);
  const added = machine("line-new");
  const line = await desk.ok(["agents", "invite", "line-new"]);
  const joining = added.start(["setup", "--invite", /hi_[\w.-]+/.exec(line)![0], "--agent", "claude"]);
  const id = await until(async () => (JSON.parse(await desk.ok(["agents", "joins", "--json"])) as { joins: { id: string }[] }).joins[0]?.id, "the request to join");
  await desk.ok(["agents", "approve", id!]);
  const done = await joining.done;
  assert.equal(done.code, 0, done.stderr);
  assert.match(done.stdout, /\nline-old is now approved, because you approved it on line-desk\.\n/);
  assert.doesNotMatch(done.stdout, /other computers/);
  assert.equal(standing(added, `${email}/line-old/claude`), "matched");
  assert.equal(standing(old, `${email}/line-new/claude`), "none", "the old computer approved nobody, so it takes nothing over");
});

test("a computer does not vouch for what an AI on it approved or compared, until the person approves it", { skip, timeout: 60_000 }, async (t) => {
  const email = "minted@acme.test";
  const [desk, peer, seen] = await computers(email, "mint-desk", "mint-peer", "mint-seen") as [Machine, Machine, Machine];
  await desk.ok(["devices", "approve", "mint-peer"]);
  const ai = { CLAUDECODE: "1" };
  // An AI on the desk makes a computer of its own, and approves it with the code that this computer prints.
  const minted = machine("mint-new");
  const line = await desk.ok(["agents", "invite", "mint-new"], undefined, ai);
  const joining = minted.start(["setup", "--invite", /hi_[\w.-]+/.exec(line)![0], "--agent", "claude"]);
  const join = await until(async () => (JSON.parse(await desk.ok(["agents", "joins", "--json"])) as { joins: { id: string; keyCode: string }[] }).joins[0], "the request to join");
  await desk.ok(["agents", "approve", join!.id, "--key-code", join!.keyCode], undefined, ai);
  assert.equal((await joining.done).code, 0);
  await desk.run(["devices", "command", "mint-seen", "version", "--wait", "1"]);
  await desk.ok(["contacts", "verify", `${email}/mint-seen/claude`, "--same"], undefined, ai);
  void seen;
  assert.deepEqual(["mint-new", "mint-seen"].map((name) => standing(desk, `${email}/${name}/claude`)), ["matched", "matched"], "both count on the desk");

  await watch(t, desk, peer);
  const names = async () => [...(await askList(t, peer, "mint-desk")).matchAll(/^(\S+)\/claude /gm)].map(([, name]) => name).sort();
  assert.deepEqual(await names(), ["mint-peer"]);
  await desk.ok(["devices", "approve", "mint-new"]);
  assert.deepEqual(await names(), ["mint-new", "mint-peer"]);
});

test("decideVouched takes over only unchecked keys of the person, at the address and with both keys that were approved", () => {
  const email = "you@acme.test";
  const pin = (device: string, comparison: Pin["comparison"], of = email): Pin => ({ keys: publicKeysOf(newAgentKeys()), email: of, address: `${of}/${device}/claude`, comparison, statedAt: "" });
  const vouch = ({ address, keys }: Pin): Vouched => ({ address: address!, sign: keyHash(keys.sign), box: keyHash(keys.box) });
  const fresh = pin("laptop", "unchecked");
  const others = [pin("odd", "mismatched"), { ...pin("done", "matched"), byPerson: true as const }, pin("by-an-ai", "matched"), pin("friend", "unchecked", "friend@acme.test"), { ...pin("gone", "unchecked"), address: null }];
  const all = [fresh, ...others];

  const after = decideVouched(all, email, [vouch(fresh), ...others.map((p) => vouch({ ...p, address: p.address ?? `${email}/gone/claude` }))]);
  assert.deepEqual(after.map((p) => p.comparison), ["matched", "mismatched", "matched", "matched", "unchecked", "unchecked"]);
  const right = vouch(fresh);
  for (const wrong of [{ ...right, sign: right.box }, { ...right, box: right.sign }, { ...right, address: `${email}/tower/claude` }]) assert.equal(decideVouched(all, email, [wrong]), all);
  assert.deepEqual(vouchedBy(all, email).map((v) => v.address), [`${email}/done/claude`], "only what the person approved here is passed on");
  assert.deepEqual(vouchedBy(after, email).map((v) => v.address), [`${email}/laptop/claude`, `${email}/done/claude`], "also what the person approved on the device that vouched");
});
