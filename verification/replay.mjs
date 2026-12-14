import assert from "node:assert/strict";
import { createInterface } from "node:readline";
import { fullTrust, sight } from "../client/src/channels.ts";
import { fingerprint, inviterKeys, parseToken, tokenOf } from "../client/src/join.ts";
import { defaultPolicy, roomFullTrust, shouldWake } from "../client/src/rooms.ts";
import { keyCode, newAgentKeys, publicKeysOf, signStatement } from "../client/src/seal.ts";
import { decideStart } from "../client/src/start-session.ts";
import { decideOpen, decideSend, reaches } from "../client/src/trust.ts";

const modes = ["direct", "mention", "coordinator", "pipeline"];
const roles = ["admin", "coordinator", "member"];
const address = (account, device, agent) => `u${account}@example.test/d${device}/a${agent}`;
const viewerAddress = address(1, 1, 1);
const writer = address(1, 2, 1);
const old = "2026-10-01T00:00:00Z";
const now = "2026-10-02T00:00:00Z";
const me = newAgentKeys();
const other = newAgentKeys();
const mine = publicKeysOf(me);
const theirs = publicKeysOf(other);
const line = parseToken(tokenOf(Buffer.alloc(32, 1).toString("base64url"), fingerprint(mine)));
const member = (address, role) => ({ address, role, ...mine });
const pin = (keys, address, mismatched) => ({
  keys, email: "u1@example.test", address, statedAt: now, comparison: mismatched ? "mismatched" : "unchecked",
});

// These fixed-size byte patterns exercise public encodings only.
function pattern(sign,box) {
  return { sign: Buffer.alloc(1952,sign).toString("base64url"), box: Buffer.alloc(1184,box).toString("base64url") };
}

const decisions = {
  fingerprint(a,b) { return fingerprint(pattern(a,b)); },
  comparison(a,b) { return keyCode(pattern(a,b)); },
  start(on, modesAllowed, samePerson, otherDevice, compared, ageMs, wantsMode, answered, running, startsLastHour) {
    return decideStart({ on, modesAllowed, samePerson, otherDevice, compared, ageMs, wantsMode,
      answered, running, startsLastHour }).do === "start";
  },
  wake(mode, role, another, sender, human, silent, mentioned, next, autoTurnsRemaining) {
    const members = [member(viewerAddress, roles[role]), member(writer, another ? "coordinator" : "member")];
    return shouldWake({ policy: defaultPolicy(2, modes[mode]), members, from: sender ? viewerAddress : writer,
      kind: silent ? "fyi" : "message", mentions: mentioned ? [viewerAddress] : [], human,
      next: next ? viewerAddress : undefined, viewerAddress, autoTurnsRemaining }).wake;
  },
  pair(sign, box) {
    return inviterKeys(line, { sign: sign ? mine.sign : theirs.sign, box: box ? mine.box : theirs.box }) !== null;
  },
  trust(consent, account, owners) {
    const members = owners.map((owner, i) => member(address(owner, i, 1), "member"));
    return roomFullTrust(consent ? "full" : undefined, { members }, account ? "U1@example.test" : "");
  },
  route(depth, account, device, agent) {
    return reaches(viewerAddress.split("/").slice(0, depth).join("/"), address(account, device, agent));
  },
  send(route, signed, matches, known, fresh, blocked, occupied, left, newAgent) {
    const pins = [];
    if (known) pins.push(pin(mine, writer, blocked));
    if (occupied) pins.push(pin(theirs, viewerAddress, false));
    const answer = { address: viewerAddress, keys: mine,
      statement: signStatement(signed ? me : other, viewerAddress, fresh ? now : old) };
    const moved = address(1, 3, 1);
    const incumbent = left ? { address: moved, keys: theirs, statement: signStatement(other, moved, now) } : null;
    return decideSend(pins, route ? viewerAddress : writer, answer,
      { newAgent, writer: matches ? mine : theirs, incumbent }).do === "send";
  },
  sight(slots, viewer) {
    const ends = slots.map(([session, self, sent]) => ({
      channel: "t", owner: mine.sign, session: session || null, peerKeys: self ? mine : theirs, sent: sent ? ["m"] : [],
    }));
    return sight(ends, { keys: me }, { id: "m", thread: "t" }, viewer === "person" ? viewer : { session: viewer || null });
  },
  direct(explicit, known, same) {
    return fullTrust({ trust: explicit ? "full" : undefined, peer: known ? address(same ? 1 : 2, 1, 1) : null },
      { email: "u1@example.test" });
  },
  legacy(plainAllowed, known) {
    const pins = known ? [pin(theirs, writer, false)] : [];
    const message = { form: "plain", content: { title: "", text: "" },
      relaySays: { id: "m", thread: "t", re: null, from: writer, to: viewerAddress } };
    return decideOpen(pins, { address: viewerAddress, keys: me }, message, { plainAllowed }).do === "show plain";
  },
};

const counts = {};
for await (const row of createInterface({ input: process.stdin })) {
  const [name, args, expected] = JSON.parse(row);
  assert.equal(decisions[name](...args), expected, row);
  counts[name] = (counts[name] ?? 0) + 1;
}
assert.deepEqual(counts, { start: 4608, wake: 2304, pair: 4, trust: 20, route: 24, send: 512, legacy: 4, sight: 628, direct: 8, fingerprint: 256, comparison: 256 });
console.log("Client decisions matching Dafny", counts);
