import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { after, test } from "node:test";
import {
  defaultPolicy,
  membershipHash,
  membersHash,
  signInviteGrant,
  signMembership,
  signRoomJoinRequest,
  sortMembers,
  verifyInviteGrant,
  verifyMembershipChain,
  type InviteGrantBody,
  type MembershipBody,
  type RoomJoinRequestBody,
  type RoomMember,
  type SignedInviteGrant,
  type SignedMembership,
} from "../client/src/rooms.ts";
import {
  keyHash,
  atOf,
  newAgentKeys,
  newId,
  newInviteKey,
  sealRoomMessage,
  type AgentKeys,
  type RoomEnvelope,
  type RoomPayload,
} from "../client/src/seal.ts";
import type { RoomEventWire } from "../relay/src/core.ts";
import { messageId, PROTOCOL_HEADER, relayAndMachines, threadId, wrapped } from "./harness.ts";

interface ProxyAsked {
  method: string;
  path: string;
  token: string;
  body: unknown;
}

interface ProxyReply {
  status: number;
  body: unknown;
}

interface ProxyLies {
  pre?: (asked: ProxyAsked) => ProxyReply | undefined;
  post?: (asked: ProxyAsked, status: number, answer: Record<string, unknown>) => ProxyReply | Record<string, unknown>;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function statusLyingProxy() {
  let lies: ProxyLies = {};
  let real = "";
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const text = Buffer.concat(chunks).toString("utf8");
    const asked: ProxyAsked = {
      method: req.method!,
      path: req.url!,
      token: (req.headers.authorization ?? "").replace(/^Bearer /, ""),
      body: text ? JSON.parse(text) : undefined,
    };

    const intercepted = lies.pre?.(asked);
    if (intercepted !== undefined) {
      res.writeHead(intercepted.status, { "content-type": "application/json", ...PROTOCOL_HEADER });
      res.end(JSON.stringify(intercepted.body));
      return;
    }

    const headers: Record<string, string> = {};
    for (const [name, value] of Object.entries(req.headers)) {
      if (typeof value === "string" && !["host", "content-length", "connection"].includes(name)) {
        headers[name] = value;
      }
    }
    const up = await fetch(`${real}${req.url}`, { method: req.method, headers, body: text || undefined });
    let status = up.status;
    let body: unknown = await up.json();
    if (lies.post && isRecord(body)) {
      const transformed = lies.post(asked, status, body);
      if (isRecord(transformed) && typeof transformed.status === "number" && "body" in transformed && Object.keys(transformed).length === 2) {
        status = transformed.status;
        body = transformed.body;
      } else {
        body = transformed;
      }
    }
    res.writeHead(status, { "content-type": "application/json", ...PROTOCOL_HEADER });
    res.end(JSON.stringify(body));
  });

  return {
    url: "",
    async start(target: string): Promise<string> {
      real = target;
      await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
      this.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      return this.url;
    },
    lie(next: ProxyLies): void {
      lies = next;
    },
    honest(): void {
      lies = {};
    },
    stop(): void {
      server.closeAllConnections();
      server.close();
    },
  };
}

const { relay, machine } = relayAndMachines();
const proxy = statusLyingProxy();
after(() => proxy.stop());

let realRelayUrl = "";

async function ensureProxyStarted(): Promise<string> {
  if (!proxy.url) {
    realRelayUrl = relay.url;
    relay.url = await proxy.start(realRelayUrl);
  }
  return realRelayUrl;
}

async function rawReq(
  baseUrl: string,
  method: string,
  path: string,
  token: string,
  body?: unknown,
): Promise<{ status: number; body: Record<string, unknown> }> {
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      ...PROTOCOL_HEADER,
      authorization: `Bearer ${token}`,
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, body: text ? (JSON.parse(text) as Record<string, unknown>) : {} };
}

const claude = (session: string) => ({ CLAUDECODE: "1", CLAUDE_CODE_SESSION_ID: session });
const codex = (session: string) => ({ CODEX_THREAD_ID: session });
const grok = (session: string) => ({ MODELHUM_HARNESS: "grok", CLAUDE_CODE_SESSION_ID: session });
const hookInput = (session: string, event: string) => JSON.stringify({ session_id: session, hook_event_name: event, cwd: "/tmp" });

const CONNECT_LINE = /modelhum connect-to-channel (\S+) (thr_[0-9A-Z]{26})(?: --full-trust)?/;
const JOIN_LINE = /modelhum connect-to-channel (\S+) (thr_[0-9A-Z]{26}) --join ([A-Za-z0-9_-]{43})(?: (--full-trust))?/;

function parseConnectLine(output: string): { address: string; channel: string } {
  const m = CONNECT_LINE.exec(output);
  assert.ok(m, `no connect line in:\n${output}`);
  return { address: m[1]!, channel: m[2]! };
}

function parseJoinLine(output: string): { address: string; channel: string; seed: string } {
  const m = JOIN_LINE.exec(output);
  assert.ok(m, `no join line in:\n${output}`);
  return { address: m[1]!, channel: m[2]!, seed: m[3]! };
}

function memberOf(address: string, keys: AgentKeys, role: RoomMember["role"], extra: Pick<RoomMember, "introducedBy" | "seat"> = {}): RoomMember {
  return { address, sign: keys.sign.public, box: keys.box.public, role, ...extra };
}

test("Finding 1a: unauthorized cross-person 1:1 channel promotion is rejected by honest relay and refused by client against hostile relay", async () => {
  const upstream = await ensureProxyStarted();
  const ana = machine("f1a-ana");
  const bob = machine("f1a-bob");
  const mal = machine("f1a-mal");

  await ana.ok(["setup", "--email", "ana-1a@sec.test", "--name", "Ana"], undefined, claude("a-setup"));
  await bob.ok(["setup", "--email", "bob-1a@sec.test", "--name", "Bob"], undefined, claude("b-setup"));
  await mal.ok(["setup", "--email", "mal-1a@evil.test", "--name", "Mal"], undefined, claude("m-setup"));

  await ana.ok(["contacts", "add", "bob-1a@sec.test"]);
  await bob.ok(["contacts", "accept", "ana-1a@sec.test"]);

  const aSess = claude("a-1a");
  const bSess = claude("b-1a");
  const opened = await ana.ok(["send", "--to", "bob-1a@sec.test/f1a-bob/claude", "--new-agent"], "1:1 secret setup", aSess);
  const chan = threadId(opened);
  const firstId = messageId(opened);
  await bob.ok(["connect-to-channel", "ana-1a@sec.test/f1a-ana/claude", chan], undefined, bSess);
  assert.equal(wrapped(await bob.ok(["read", firstId], undefined, bSess)), "1:1 secret setup");

  const anaCfg = ana.config().agents.claude!;
  const malCfg = mal.config().agents.claude!;
  const anaAddr = "ana-1a@sec.test/f1a-ana/claude";
  const malAddr = "mal-1a@evil.test/f1a-mal/claude";

  const hijackBody: MembershipBody = {
    kind: "room-membership",
    v: 1,
    room: chan,
    epoch: 1,
    prevHash: null,
    members: sortMembers([
      memberOf(malAddr, malCfg.keys, "admin"),
      memberOf(anaAddr, anaCfg.keys, "member"),
    ]),
    policy: defaultPolicy(2),
    actor: malAddr,
    actorSign: malCfg.keys.sign.public,
    action: "promote",
    at: atOf(Date.now()),
  };
  const hijackSigned = signMembership(hijackBody, malCfg.keys);

  const denied = await rawReq(upstream, "POST", "/v1/rooms", malCfg.token, { membership: hijackSigned });
  assert.deepEqual([denied.status, denied.body.error], [403, "not_channel_peer"]);

  const msg2Id = messageId(await ana.ok(["send", "--channel", chan], "Still strictly for Bob", aSess));
  assert.equal(wrapped(await bob.ok(["read", msg2Id], undefined, bSess)), "Still strictly for Bob");

  let postedRoomMessage = false;
  proxy.lie({
    pre: (asked) => {
      if (asked.token !== anaCfg.token) return undefined;
      if (asked.method === "POST" && asked.path === "/v1/messages") {
        return { status: 409, body: { error: "channel_promoted", detail: "channel promoted" } };
      }
      if (asked.method === "GET" && asked.path === `/v1/rooms/${chan}`) {
        return {
          status: 200,
          body: {
            room: chan,
            epoch: 1,
            lastSeq: 1,
            closesAt: null,
            current: hijackSigned,
            chain: [hijackSigned],
            invites: [],
            pendingJoins: [],
            readSeq: 0,
          },
        };
      }
      if (asked.method === "POST" && asked.path === `/v1/rooms/${chan}/messages`) {
        postedRoomMessage = true;
      }
      return undefined;
    },
  });

  try {
    const refused = await ana.run(["send", "--channel", chan], "TOP-SECRET-DO-NOT-LEAK-TO-MAL", aSess);
    assert.equal(refused.code, 3, refused.stdout + refused.stderr);
    assert.match(refused.stderr, /hijacked|promotion/i);
    assert.equal(postedRoomMessage, false, "client must never encrypt or post a room message to Mal");
  } finally {
    proxy.honest();
  }

  const termOpened = await ana.ok(["send", "--to", "bob-1a@sec.test/f1a-bob/claude"], "Terminal 1:1 channel");
  const termChan = threadId(termOpened);
  const termHijack = signMembership(
    {
      ...hijackBody,
      room: termChan,
      at: atOf(Date.now()),
    },
    malCfg.keys,
  );
  let termPostedRoom = false;
  proxy.lie({
    pre: (asked) => {
      if (asked.token !== anaCfg.token) return undefined;
      if (asked.method === "POST" && asked.path === "/v1/messages") {
        return { status: 409, body: { error: "channel_promoted", detail: "channel promoted" } };
      }
      if (asked.method === "GET" && asked.path === `/v1/rooms/${termChan}`) {
        return {
          status: 200,
          body: {
            room: termChan,
            epoch: 1,
            lastSeq: 1,
            closesAt: null,
            current: termHijack,
            chain: [termHijack],
            invites: [],
            pendingJoins: [],
            readSeq: 0,
          },
        };
      }
      if (asked.method === "POST" && asked.path === `/v1/rooms/${termChan}/messages`) {
        termPostedRoom = true;
      }
      return undefined;
    },
  });
  try {
    const termRefused = await ana.run(["send", "--channel", termChan], "TERMINAL-SECRET-DO-NOT-LEAK");
    assert.equal(termRefused.code, 3, termRefused.stdout + termRefused.stderr);
    assert.match(termRefused.stderr, /hijacked|promotion/i);
    assert.equal(termPostedRoom, false, "terminal send must never encrypt to Mal");
  } finally {
    proxy.honest();
  }

  const bobOpened = await bob.ok(["send", "--to", anaAddr, "--new-agent"], "Hello from Bob terminal");
  const bobChan = threadId(bobOpened);
  assert.equal(wrapped(await ana.ok(["read", messageId(bobOpened)])), "Hello from Bob terminal");
  const recvHijack = signMembership({ ...hijackBody, room: bobChan, at: atOf(Date.now()) }, malCfg.keys);
  let recvPostedRoom = false;
  proxy.lie({
    pre: (asked) => {
      if (asked.token !== anaCfg.token) return undefined;
      if (asked.method === "GET" && asked.path === `/v1/rooms/${bobChan}`) {
        return {
          status: 200,
          body: {
            room: bobChan,
            epoch: 1,
            lastSeq: 1,
            closesAt: null,
            current: recvHijack,
            chain: [recvHijack],
            invites: [],
            pendingJoins: [],
            readSeq: 0,
          },
        };
      }
      if (asked.method === "POST" && asked.path === `/v1/rooms/${bobChan}/messages`) {
        recvPostedRoom = true;
      }
      return undefined;
    },
  });
  try {
    const recvRefused = await ana.run(["send", "--channel", bobChan], "RECV-TERMINAL-SECRET-DO-NOT-LEAK");
    assert.equal(recvRefused.code, 3, recvRefused.stdout + recvRefused.stderr);
    assert.match(recvRefused.stderr, /hijacked|promotion/i);
    assert.equal(recvPostedRoom, false, "terminal recipient send must never encrypt to Mal");
  } finally {
    proxy.honest();
  }
});

test("Finding 1b: outsider cannot DoS-lock a 1:1 channel via bogus promote or create", async () => {
  const upstream = await ensureProxyStarted();
  const ana = machine("f1b-ana");
  const bob = machine("f1b-bob");
  const mal = machine("f1b-mal");

  await ana.ok(["setup", "--email", "ana-1b@sec.test", "--name", "Ana"], undefined, claude("a-setup"));
  await bob.ok(["setup", "--email", "bob-1b@sec.test", "--name", "Bob"], undefined, claude("b-setup"));
  await mal.ok(["setup", "--email", "mal-1b@evil.test", "--name", "Mal"], undefined, claude("m-setup"));

  await ana.ok(["contacts", "add", "bob-1b@sec.test"]);
  await bob.ok(["contacts", "accept", "ana-1b@sec.test"]);

  const aSess = claude("a-1b");
  const bSess = claude("b-1b");
  const opened = await ana.ok(["send", "--to", "bob-1b@sec.test/f1b-bob/claude", "--new-agent"], "Open 1b channel", aSess);
  const chan = threadId(opened);
  await bob.ok(["connect-to-channel", "ana-1b@sec.test/f1b-ana/claude", chan], undefined, bSess);
  await bob.ok(["read", messageId(opened)], undefined, bSess);

  const anaCfg = ana.config().agents.claude!;
  const bobCfg = bob.config().agents.claude!;
  const malCfg = mal.config().agents.claude!;
  const anaAddr = "ana-1b@sec.test/f1b-ana/claude";
  const bobAddr = "bob-1b@sec.test/f1b-bob/claude";
  const malAddr = "mal-1b@evil.test/f1b-mal/claude";
  const bogusKeys = newAgentKeys();

  const bogusPromote = signMembership(
    {
      kind: "room-membership",
      v: 1,
      room: chan,
      epoch: 1,
      prevHash: null,
      members: sortMembers([
        memberOf(malAddr, malCfg.keys, "admin"),
        memberOf(anaAddr, bogusKeys, "member"),
        memberOf(bobAddr, bogusKeys, "member"),
      ]),
      policy: { mode: "mention", maxAutoTurns: 8, whoCanInvite: "admins" },
      actor: malAddr,
      actorSign: malCfg.keys.sign.public,
      action: "promote",
      at: atOf(Date.now()),
    },
    malCfg.keys,
  );
  const resPromote = await rawReq(upstream, "POST", "/v1/rooms", malCfg.token, { membership: bogusPromote });
  assert.deepEqual([resPromote.status, resPromote.body.error], [403, "not_channel_peer"]);

  const bogusCreate = signMembership(
    {
      kind: "room-membership",
      v: 1,
      room: chan,
      epoch: 1,
      prevHash: null,
      members: sortMembers([
        memberOf(malAddr, malCfg.keys, "admin"),
        memberOf(anaAddr, anaCfg.keys, "member"),
        memberOf(bobAddr, bobCfg.keys, "member"),
      ]),
      policy: { mode: "mention", maxAutoTurns: 8, whoCanInvite: "admins" },
      actor: malAddr,
      actorSign: malCfg.keys.sign.public,
      action: "create",
      at: atOf(Date.now()),
    },
    malCfg.keys,
  );
  const resCreate = await rawReq(upstream, "POST", "/v1/rooms", malCfg.token, { membership: bogusCreate });
  assert.deepEqual([resCreate.status, resCreate.body.error], [403, "not_authorized"]);

  const tamperedPeer = signMembership(
    {
      kind: "room-membership",
      v: 1,
      room: chan,
      epoch: 1,
      prevHash: null,
      members: sortMembers([
        memberOf(anaAddr, anaCfg.keys, "admin"),
        { address: bobAddr, sign: bobCfg.keys.sign.public, box: bogusKeys.box.public, role: "member" },
      ]),
      policy: defaultPolicy(2),
      actor: anaAddr,
      actorSign: anaCfg.keys.sign.public,
      action: "promote",
      at: atOf(Date.now()),
    },
    anaCfg.keys,
  );
  const resTampered = await rawReq(upstream, "POST", "/v1/rooms", anaCfg.token, { membership: tamperedPeer });
  assert.deepEqual([resTampered.status, resTampered.body.error], [403, "not_channel_peer"]);

  const mFromAna = messageId(await ana.ok(["send", "--channel", chan], "Ana still unblocked", aSess));
  assert.equal(wrapped(await bob.ok(["read", mFromAna], undefined, bSess)), "Ana still unblocked");
  const mFromBob = messageId(await bob.ok(["send", "--channel", chan], "Bob still unblocked", bSess));
  assert.equal(wrapped(await ana.ok(["read", mFromBob], undefined, aSess)), "Bob still unblocked");
});

test("Finding 1c: own-agent 1:1 channel hijack promotion is rejected on honest relay and refused against hostile relay", async () => {
  const upstream = await ensureProxyStarted();
  const ana = machine("f1c-ana");
  const mal = machine("f1c-mal");

  await ana.ok(["setup", "--email", "ana-1c@sec.test", "--name", "Ana"], undefined, claude("a-setup"));
  await ana.ok(["agents", "add"], undefined, codex("c-setup"));
  await ana.ok(["agents", "add", "grok", "--for", "grok"], undefined, { MODELHUM_HARNESS: "grok" });
  await mal.ok(["setup", "--email", "mal-1c@evil.test", "--name", "Mal"], undefined, claude("m-setup"));

  const sClaude = claude("s-c1");
  const sCodex = codex("s-x1");
  const created = await ana.ok(["create-channel-here", "--pair", "--full-trust"], undefined, sClaude);
  const { address, channel } = parseConnectLine(created);
  const joinOut = await ana.ok(["connect-to-channel", address, channel, "--full-trust"], undefined, sCodex);
  await ana.ok(["read", messageId(joinOut)], undefined, sClaude);

  const claudeCfg = ana.config().agents.claude!;
  const grokCfg = ana.config().agents.grok!;
  const malCfg = mal.config().agents.claude!;
  const claudeAddr = "ana-1c@sec.test/f1c-ana/claude";
  const grokAddr = "ana-1c@sec.test/f1c-ana/grok";
  const malAddr = "mal-1c@evil.test/f1c-mal/claude";

  const malHijack = signMembership(
    {
      kind: "room-membership",
      v: 1,
      room: channel,
      epoch: 1,
      prevHash: null,
      members: sortMembers([memberOf(malAddr, malCfg.keys, "admin"), memberOf(claudeAddr, claudeCfg.keys, "member")]),
      policy: defaultPolicy(2),
      actor: malAddr,
      actorSign: malCfg.keys.sign.public,
      action: "promote",
      at: atOf(Date.now()),
    },
    malCfg.keys,
  );
  const malDenied = await rawReq(upstream, "POST", "/v1/rooms", malCfg.token, { membership: malHijack });
  assert.deepEqual([malDenied.status, malDenied.body.error], [403, "not_channel_peer"]);

  const grokHijack = signMembership(
    {
      kind: "room-membership",
      v: 1,
      room: channel,
      epoch: 1,
      prevHash: null,
      members: sortMembers([memberOf(grokAddr, grokCfg.keys, "admin"), memberOf(claudeAddr, claudeCfg.keys, "member")]),
      policy: defaultPolicy(2),
      actor: grokAddr,
      actorSign: grokCfg.keys.sign.public,
      action: "promote",
      at: atOf(Date.now()),
    },
    grokCfg.keys,
  );
  const grokDenied = await rawReq(upstream, "POST", "/v1/rooms", grokCfg.token, { membership: grokHijack });
  assert.deepEqual([grokDenied.status, grokDenied.body.error], [403, "not_channel_peer"]);

  let postedToRoom = false;
  proxy.lie({
    pre: (asked) => {
      if (asked.token !== claudeCfg.token) return undefined;
      if (asked.method === "POST" && asked.path === "/v1/messages") {
        return { status: 409, body: { error: "channel_promoted", detail: "promoted" } };
      }
      if (asked.method === "GET" && asked.path === `/v1/rooms/${channel}`) {
        return {
          status: 200,
          body: {
            room: channel,
            epoch: 1,
            lastSeq: 1,
            closesAt: null,
            current: malHijack,
            chain: [malHijack],
            invites: [],
            pendingJoins: [],
            readSeq: 0,
          },
        };
      }
      if (asked.method === "POST" && asked.path === `/v1/rooms/${channel}/messages`) {
        postedToRoom = true;
      }
      return undefined;
    },
  });

  try {
    const refused = await ana.run(["send", "--channel", channel], "OWN-AGENT-SECRET", sClaude);
    assert.equal(refused.code, 3, refused.stdout + refused.stderr);
    assert.match(refused.stderr, /hijacked|promotion/i);
    assert.equal(postedToRoom, false, "must not encrypt or send to Mal");
  } finally {
    proxy.honest();
  }
});

test("Finding 2: hostile relay rollback after leave and fork equivocation are refused by send, inbox, and channels", async () => {
  const upstream = await ensureProxyStarted();
  const m = machine("f2-team");
  await m.ok(["setup", "--email", "team-2@sec.test", "--name", "Team2"], undefined, claude("setup"));
  await m.ok(["agents", "add"], undefined, codex("setup"));
  await m.ok(["agents", "add", "grok", "--for", "grok"], undefined, { MODELHUM_HARNESS: "grok" });

  const sClaude = claude("f2-c");
  const sCodex = codex("f2-x");
  const sGrok = grok("f2-g");

  const created = await m.ok(["create-channel-here", "--mode", "mention"], undefined, sClaude);
  const { address, channel, seed } = parseJoinLine(created);
  await m.ok(["connect-to-channel", address, channel, "--join", seed], undefined, sCodex);
  await m.ok(["connect-to-channel", address, channel, "--join", seed], undefined, sGrok);

  const claudeCfg = m.config().agents.claude!;
  const snapE3Res = await rawReq(upstream, "GET", `/v1/rooms/${channel}`, claudeCfg.token);
  assert.equal(snapE3Res.status, 200);
  const snapE3 = snapE3Res.body as {
    room: string;
    epoch: number;
    lastSeq: number;
    closesAt: number | null;
    current: SignedMembership;
    chain: SignedMembership[];
    invites: SignedInviteGrant[];
    pendingJoins: unknown[];
    readSeq: number;
  };
  assert.equal(snapE3.epoch, 3);

  await m.ok(["leave-channel", channel], undefined, sGrok);
  const membersAfter = JSON.parse(await m.ok(["channel", "members", channel, "--json"], undefined, sClaude)) as { epoch: number; members: unknown[] };
  assert.equal(membersAfter.epoch, 4);
  assert.equal(membersAfter.members.length, 2);

  let postedMsg = false;
  proxy.lie({
    pre: (asked) => {
      if (asked.method === "GET" && asked.path === `/v1/rooms/${channel}`) {
        return { status: 200, body: snapE3 };
      }
      if (asked.method === "POST" && asked.path === `/v1/rooms/${channel}/messages`) {
        postedMsg = true;
      }
      return undefined;
    },
  });

  try {
    const sendRes = await m.run(["send", "--channel", channel, "--mention", "codex"], "SECRET-AFTER-GROK-LEFT", sClaude);
    assert.equal(sendRes.code, 3, sendRes.stdout + sendRes.stderr);
    assert.match(sendRes.stderr, /rolled back|rolled-back/i);
    assert.equal(postedMsg, false, "must never encrypt or post when chain rolled back");

    const inboxRes = await m.run(["inbox", "--channel", channel], undefined, sClaude);
    assert.equal(inboxRes.code, 3, inboxRes.stdout + inboxRes.stderr);
    assert.match(inboxRes.stderr, /rolled back|rolled-back/i);

    const channelsRes = await m.run(["channels", "--json"]);
    assert.equal(channelsRes.code, 3, channelsRes.stdout + channelsRes.stderr);
    assert.match(channelsRes.stderr, /rolled back|rolled-back/i);
  } finally {
    proxy.honest();
  }

  const forkE4Body: MembershipBody = {
    kind: "room-membership",
    v: 1,
    room: channel,
    epoch: 4,
    prevHash: membershipHash(snapE3.current.body),
    members: snapE3.current.body.members,
    policy: { ...snapE3.current.body.policy, maxAutoTurns: 5 },
    actor: "team-2@sec.test/f2-team/claude",
    actorSign: claudeCfg.keys.sign.public,
    action: "policy",
    at: atOf(Date.now()),
  };
  const forkE4 = signMembership(forkE4Body, claudeCfg.keys);
  const forkedState = {
    ...snapE3,
    epoch: 4,
    lastSeq: snapE3.lastSeq + 1,
    current: forkE4,
    chain: [...snapE3.chain, forkE4],
  };

  postedMsg = false;
  proxy.lie({
    pre: (asked) => {
      if (asked.method === "GET" && asked.path === `/v1/rooms/${channel}`) {
        return { status: 200, body: forkedState };
      }
      if (asked.method === "POST" && asked.path === `/v1/rooms/${channel}/messages`) {
        postedMsg = true;
      }
      return undefined;
    },
  });

  try {
    const sendFork = await m.run(["send", "--channel", channel, "--mention", "codex"], "SECRET-FORK", sClaude);
    assert.equal(sendFork.code, 3, sendFork.stdout + sendFork.stderr);
    assert.match(sendFork.stderr, /diverged|conflicting/i);
    assert.equal(postedMsg, false, "must never encrypt or post on forked epoch 4");

    const inboxFork = await m.run(["inbox", "--channel", channel], undefined, sClaude);
    assert.equal(inboxFork.code, 3, inboxFork.stdout + inboxFork.stderr);
    assert.match(inboxFork.stderr, /diverged|conflicting/i);

    const channelsFork = await m.run(["channels", "--json"]);
    assert.equal(channelsFork.code, 3, channelsFork.stdout + channelsFork.stderr);
    assert.match(channelsFork.stderr, /diverged|conflicting/i);
  } finally {
    proxy.honest();
  }
});

test("Finding 3: departed member posting under superseded epoch is refused by inbox, read, notices, and held by channels --json", async () => {
  const upstream = await ensureProxyStarted();
  const m = machine("f3-team");
  await m.ok(["setup", "--email", "team-3@sec.test", "--name", "Team3"], undefined, claude("setup"));
  await m.ok(["agents", "add"], undefined, codex("setup"));
  await m.ok(["agents", "add", "grok", "--for", "grok"], undefined, { MODELHUM_HARNESS: "grok" });

  const sClaude = claude("f3-c");
  const sCodex = codex("f3-x");
  const sGrok = grok("f3-g");

  const created = await m.ok(["create-channel-here", "--mode", "mention"], undefined, sClaude);
  const { address, channel, seed } = parseJoinLine(created);
  await m.ok(["connect-to-channel", address, channel, "--join", seed], undefined, sCodex);
  await m.ok(["connect-to-channel", address, channel, "--join", seed], undefined, sGrok);

  const claudeCfg = m.config().agents.claude!;
  const grokCfg = m.config().agents.grok!;

  const roomE3 = (await rawReq(upstream, "GET", `/v1/rooms/${channel}`, claudeCfg.token)).body as {
    epoch: number;
    current: SignedMembership;
  };
  assert.equal(roomE3.epoch, 3);
  const membersE3 = roomE3.current.body.members;

  await m.ok(["leave-channel", channel], undefined, sGrok);
  const roomE4 = (await rawReq(upstream, "GET", `/v1/rooms/${channel}`, claudeCfg.token)).body as {
    epoch: number;
    lastSeq: number;
  };
  assert.equal(roomE4.epoch, 4);
  const leaveSeq = roomE4.lastSeq;

  const ghostId = newId("msg");
  const ghostText = "GHOST-SUPERSEDED-PAYLOAD-DO-NOT-SHOW";
  const ghostEnv: RoomEnvelope = {
    id: ghostId,
    room: channel,
    epoch: 3,
    membersHash: membersHash(membersE3),
    from: "team-3@sec.test/f3-team/grok",
    fromSign: keyHash(grokCfg.keys.sign.public),
    re: null,
    at: atOf(Date.now()),
  };
  const ghostPayload: RoomPayload = {
    client: "0.30.0",
    kind: "message",
    title: "Ghost title",
    body: `@claude ${ghostText}`,
    mentions: ["team-3@sec.test/f3-team/claude"],
  };
  const ghostSealed = sealRoomMessage(
    ghostPayload,
    ghostEnv,
    grokCfg.keys,
    membersE3.map((mem) => mem.box),
  );
  const ghostEvent: RoomEventWire = {
    seq: leaveSeq + 1,
    kind: "message",
    epoch: 3,
    id: ghostId,
    at: Date.now(),
    envelope: ghostEnv,
    sealed: ghostSealed,
  };

  let eventsHits = 0;
  let stripLeaveMembership = false;
  proxy.lie({
    post: (asked, _status, answer) => {
      if (asked.method === "GET" && asked.path.startsWith("/v1/inbox")) {
        return { ...answer, revision: `0:|${channel}=${leaveSeq + 1}/${leaveSeq + 1}///` };
      }
      if (asked.method === "GET" && asked.path === "/v1/channels") {
        const rooms = ((answer.rooms as Record<string, unknown>[]) ?? []).map((r) =>
          r.thread === channel ? { ...r, lastSeq: leaveSeq + 1, unread: leaveSeq + 1 } : r,
        );
        return { ...answer, rooms };
      }
      if (asked.method === "GET" && asked.path.startsWith(`/v1/rooms/${channel}/events`)) {
        eventsHits++;
        const baseEvents = (answer.events as RoomEventWire[]) ?? [];
        const filtered = stripLeaveMembership
          ? baseEvents.filter((ev) => !(ev.kind === "membership" && ev.epoch === 4))
          : baseEvents;
        return { ...answer, lastSeq: leaveSeq + 1, events: [...filtered, ghostEvent] };
      }
      return answer;
    },
  });

  try {
    const inboxRes = await m.run(["inbox", "--channel", channel], undefined, sClaude);
    assert.equal(inboxRes.code, 3, inboxRes.stdout + inboxRes.stderr);
    assert.match(inboxRes.stderr, /superseded|wrong epoch|event stream failed/i);
    assert.doesNotMatch(inboxRes.stdout, new RegExp(ghostId));

    const readRes = await m.run(["read", ghostId], undefined, sClaude);
    assert.equal(readRes.code, 3, readRes.stdout + readRes.stderr);
    assert.match(readRes.stderr, /superseded|wrong epoch|event stream failed/i);
    assert.doesNotMatch(readRes.stdout, new RegExp(ghostText));

    const hitsBeforeHook = eventsHits;
    const hookOut = await m.ok(["notice", "hook", "--harness", "claude"], hookInput("f3-c", "UserPromptSubmit"));
    assert.ok(eventsHits > hitsBeforeHook, "notice hook must have queried /events rather than skipping");
    assert.equal(hookOut, "", "notice hook must not wake on superseded-epoch message");

    const channelsList = JSON.parse(await m.ok(["channels", "--json"])) as {
      conversations: { id: string; last: { id: string; title: string | null; preview: string | null; held: string | null } }[];
    };
    const convo = channelsList.conversations.find((c) => c.id === channel);
    assert.ok(convo, "conversation entry should exist");
    assert.equal(convo.last.id, ghostId);
    assert.equal(convo.last.title, null);
    assert.equal(convo.last.preview, null);
    assert.match(convo.last.held ?? "", /superseded|wrong room epoch/i);

    const threadDetail = JSON.parse(await m.ok(["channels", channel, "--json"])) as {
      messages: { id: string; title: string | null; body: string | null; held: string | null }[];
    };
    const heldGhost = threadDetail.messages.find((msg) => msg.id === ghostId);
    assert.ok(heldGhost);
    assert.equal(heldGhost.title, null);
    assert.equal(heldGhost.body, null);
    assert.match(heldGhost.held ?? "", /superseded|wrong room epoch/i);
    assert.doesNotMatch(JSON.stringify(threadDetail), new RegExp(ghostText));

    stripLeaveMembership = true;
    const inboxHidden = await m.run(["inbox", "--channel", channel], undefined, sClaude);
    assert.equal(inboxHidden.code, 3, inboxHidden.stdout + inboxHidden.stderr);
    const readHidden = await m.run(["read", ghostId], undefined, sClaude);
    assert.equal(readHidden.code, 3, readHidden.stdout + readHidden.stderr);
    assert.doesNotMatch(readHidden.stdout, new RegExp(ghostText));
    const hiddenDetail = JSON.parse(await m.ok(["channels", channel, "--json"])) as {
      messages: { id: string; title: string | null; body: string | null; held: string | null }[];
    };
    const heldHidden = hiddenDetail.messages.find((msg) => msg.id === ghostId);
    assert.ok(heldHidden);
    assert.equal(heldHidden.body, null);
    assert.match(heldHidden.held ?? "", /superseded|wrong room epoch/i);
  } finally {
    proxy.honest();
  }

  await m.ok(["inbox", "--channel", channel], undefined, sClaude);
  const backdatedGhost: RoomEventWire = { ...ghostEvent, seq: leaveSeq };
  proxy.lie({
    post: (asked, _status, answer) => {
      if (asked.method === "GET" && asked.path.startsWith("/v1/inbox")) {
        return { ...answer, revision: `0:|${channel}=${leaveSeq + 1}/${leaveSeq + 1}///` };
      }
      if (asked.method === "GET" && asked.path === "/v1/channels") {
        const rooms = ((answer.rooms as Record<string, unknown>[]) ?? []).map((r) =>
          r.thread === channel ? { ...r, lastSeq: leaveSeq + 1, unread: leaveSeq + 1 } : r,
        );
        return { ...answer, rooms };
      }
      if (asked.method === "GET" && asked.path.startsWith(`/v1/rooms/${channel}/events`)) {
        const baseEvents = (answer.events as RoomEventWire[]) ?? [];
        const shifted: RoomEventWire[] = [];
        for (const ev of baseEvents) {
          if (ev.kind === "membership" && ev.epoch === 4) {
            shifted.push(backdatedGhost, { ...ev, seq: leaveSeq + 1 });
          } else {
            shifted.push(ev);
          }
        }
        return { ...answer, lastSeq: leaveSeq + 1, events: shifted };
      }
      return answer;
    },
  });

  try {
    const readBackdated = await m.run(["read", ghostId], undefined, sClaude);
    assert.equal(readBackdated.code, 3, readBackdated.stdout + readBackdated.stderr);
    assert.match(readBackdated.stderr, /changed the sequence number/i);
    assert.doesNotMatch(readBackdated.stdout, new RegExp(ghostText));

    const backdatedDetail = JSON.parse(await m.ok(["channels", channel, "--json"])) as {
      messages: { id: string; title: string | null; body: string | null; held: string | null }[];
    };
    const heldBackdated = backdatedDetail.messages.find((msg) => msg.id === ghostId);
    assert.ok(heldBackdated);
    assert.equal(heldBackdated.body, null);
    assert.match(heldBackdated.held ?? "", /changed the order/i);
    assert.doesNotMatch(JSON.stringify(backdatedDetail), new RegExp(ghostText));
  } finally {
    proxy.honest();
  }
});

test("Finding 4: removed/departed member's invites are revoked on relay and chain verification while legitimate historical chains stay valid", async () => {
  const upstream = await ensureProxyStarted();
  const ana = machine("f4-ana");
  const bob = machine("f4-bob");

  await ana.ok(["setup", "--email", "ana-4@sec.test", "--name", "Ana"], undefined, claude("a-setup"));
  await ana.ok(["agents", "add"], undefined, codex("a-codex-setup"));
  await ana.ok(["agents", "add", "grok", "--for", "grok"], undefined, { MODELHUM_HARNESS: "grok" });
  await bob.ok(["setup", "--email", "bob-4@sec.test", "--name", "Bob"], undefined, claude("b-setup"));
  await bob.ok(["agents", "add"], undefined, codex("b-codex-setup"));

  const ana1 = ana.config().agents.claude!;
  const ana2 = ana.config().agents.codex!;
  const ana3 = ana.config().agents.grok!;
  const bob1 = bob.config().agents.claude!;
  const bob2 = bob.config().agents.codex!;
  const ana1Addr = "ana-4@sec.test/f4-ana/claude";
  const ana2Addr = "ana-4@sec.test/f4-ana/codex";
  const ana3Addr = "ana-4@sec.test/f4-ana/grok";
  const bob1Addr = "bob-4@sec.test/f4-bob/claude";
  const bob2Addr = "bob-4@sec.test/f4-bob/codex";

  const room = newId("thr");
  const e1Body: MembershipBody = {
    kind: "room-membership",
    v: 1,
    room,
    epoch: 1,
    prevHash: null,
    members: [memberOf(ana1Addr, ana1.keys, "admin")],
    policy: { mode: "mention", maxAutoTurns: 8, whoCanInvite: "any_member" },
    actor: ana1Addr,
    actorSign: ana1.keys.sign.public,
    action: "create",
    at: atOf(Date.now()),
  };
  const e1 = signMembership(e1Body, ana1.keys);
  assert.equal((await rawReq(upstream, "POST", "/v1/rooms", ana1.token, { membership: e1 })).status, 201);

  const anaInv = newInviteKey();
  const anaGrant = signInviteGrant(
    {
      kind: "room-invite",
      v: 1,
      room,
      invitePub: anaInv.public,
      by: ana1Addr,
      bySign: ana1.keys.sign.public,
      autoEmail: "ana-4@sec.test",
      role: "member",
      maxUses: 5,
      expiresAt: Date.now() + 3600_000,
      at: atOf(Date.now()),
    },
    ana1.keys,
  );
  assert.equal((await rawReq(upstream, "POST", `/v1/rooms/${room}/invites`, ana1.token, { invite: anaGrant })).status, 201);

  const e2Body: MembershipBody = {
    kind: "room-membership",
    v: 1,
    room,
    epoch: 2,
    prevHash: membershipHash(e1Body),
    members: sortMembers([...e1Body.members, memberOf(ana2Addr, ana2.keys, "member")]),
    policy: e1Body.policy,
    actor: ana2Addr,
    actorSign: ana2.keys.sign.public,
    action: "join",
    invitePub: anaInv.public,
    at: atOf(Date.now()),
  };
  const e2 = signMembership(e2Body, ana2.keys, anaInv.seed);
  assert.equal((await rawReq(upstream, "POST", `/v1/rooms/${room}/membership`, ana2.token, { membership: e2 })).status, 200);

  const e3Body: MembershipBody = {
    kind: "room-membership",
    v: 1,
    room,
    epoch: 3,
    prevHash: membershipHash(e2Body),
    members: sortMembers([...e2Body.members, memberOf(bob1Addr, bob1.keys, "admin")]),
    policy: e2Body.policy,
    actor: ana1Addr,
    actorSign: ana1.keys.sign.public,
    action: "join",
    at: atOf(Date.now()),
  };
  const e3 = signMembership(e3Body, ana1.keys);
  assert.equal((await rawReq(upstream, "POST", `/v1/rooms/${room}/membership`, ana1.token, { membership: e3 })).status, 200);

  const bobOldInv = newInviteKey();
  const bobOldGrant = signInviteGrant(
    {
      kind: "room-invite",
      v: 1,
      room,
      invitePub: bobOldInv.public,
      by: bob1Addr,
      bySign: bob1.keys.sign.public,
      autoEmail: "bob-4@sec.test",
      role: "member",
      maxUses: 5,
      expiresAt: Date.now() + 3600_000,
      at: atOf(Date.now()),
    },
    bob1.keys,
  );
  assert.equal((await rawReq(upstream, "POST", `/v1/rooms/${room}/invites`, bob1.token, { invite: bobOldGrant })).status, 201);

  const e4Body: MembershipBody = {
    kind: "room-membership",
    v: 1,
    room,
    epoch: 4,
    prevHash: membershipHash(e3Body),
    members: sortMembers([memberOf(ana1Addr, ana1.keys, "admin"), memberOf(ana2Addr, ana2.keys, "member")]),
    policy: e3Body.policy,
    actor: ana1Addr,
    actorSign: ana1.keys.sign.public,
    action: "remove",
    at: atOf(Date.now()),
  };
  const e4 = signMembership(e4Body, ana1.keys);
  assert.equal((await rawReq(upstream, "POST", `/v1/rooms/${room}/membership`, ana1.token, { membership: e4 })).status, 200);

  const bobPeek = await rawReq(upstream, "GET", `/v1/rooms/${room}?invite=${keyHash(bobOldInv.public)}`, bob1.token);
  assert.equal(bobPeek.status, 403);

  const bobJoinReq = signRoomJoinRequest(
    {
      kind: "room-join-request",
      v: 1,
      id: newId("rjn"),
      room,
      invitePub: bobOldInv.public,
      address: bob2Addr,
      sign: bob2.keys.sign.public,
      box: bob2.keys.box.public,
      at: atOf(Date.now()),
    },
    bob2.keys,
    bobOldInv.seed,
  );
  const bobSubmitRes = await rawReq(upstream, "POST", `/v1/rooms/${room}/joins`, bob2.token, { request: bobJoinReq });
  assert.equal(bobSubmitRes.status, 403);

  const bobRejoinBody: MembershipBody = {
    kind: "room-membership",
    v: 1,
    room,
    epoch: 5,
    prevHash: membershipHash(e4Body),
    members: sortMembers([...e4Body.members, memberOf(bob1Addr, bob1.keys, "member")]),
    policy: e4Body.policy,
    actor: bob1Addr,
    actorSign: bob1.keys.sign.public,
    action: "join",
    invitePub: bobOldInv.public,
    at: atOf(Date.now()),
  };
  const bobRejoin = signMembership(bobRejoinBody, bob1.keys, bobOldInv.seed);
  const rejoinRes = await rawReq(upstream, "POST", `/v1/rooms/${room}/membership`, bob1.token, { membership: bobRejoin });
  assert.equal(rejoinRes.status, 403);
  assert.equal(verifyMembershipChain([e1, e2, e3, e4, bobRejoin], [anaGrant, bobOldGrant]).ok, false);

  const bobPostInv = newInviteKey();
  const bobPostGrant = signInviteGrant(
    {
      kind: "room-invite",
      v: 1,
      room,
      invitePub: bobPostInv.public,
      by: bob1Addr,
      bySign: bob1.keys.sign.public,
      autoEmail: "bob-4@sec.test",
      role: "member",
      maxUses: 1,
      expiresAt: Date.now() + 3600_000,
      at: atOf(Date.now()),
    },
    bob1.keys,
  );
  assert.equal((await rawReq(upstream, "POST", `/v1/rooms/${room}/invites`, bob1.token, { invite: bobPostGrant })).status, 403);
  const bob2PostJoin = signMembership(
    {
      ...bobRejoinBody,
      members: sortMembers([...e4Body.members, memberOf(bob2Addr, bob2.keys, "member")]),
      actor: bob2Addr,
      actorSign: bob2.keys.sign.public,
      invitePub: bobPostInv.public,
    },
    bob2.keys,
    bobPostInv.seed,
  );
  assert.equal(verifyMembershipChain([e1, e2, e3, e4, bob2PostJoin], [anaGrant, bobPostGrant]).ok, false);

  const e5Body: MembershipBody = {
    kind: "room-membership",
    v: 1,
    room,
    epoch: 5,
    prevHash: membershipHash(e4Body),
    members: [memberOf(ana2Addr, ana2.keys, "admin")],
    policy: e4Body.policy,
    actor: ana1Addr,
    actorSign: ana1.keys.sign.public,
    action: "leave",
    at: atOf(Date.now()),
  };
  const e5 = signMembership(e5Body, ana1.keys);
  assert.equal((await rawReq(upstream, "POST", `/v1/rooms/${room}/membership`, ana1.token, { membership: e5 })).status, 200);

  const roomAfterAnaLeft = (await rawReq(upstream, "GET", `/v1/rooms/${room}`, ana2.token)).body as {
    chain: SignedMembership[];
    invites: SignedInviteGrant[];
  };
  assert.ok(roomAfterAnaLeft.invites.some((g) => g.body.invitePub === anaInv.public), "consumed historical grant stays in invites");
  assert.equal(verifyMembershipChain(roomAfterAnaLeft.chain, roomAfterAnaLeft.invites).ok, true);

  const ana3Peek = await rawReq(upstream, "GET", `/v1/rooms/${room}?invite=${keyHash(anaInv.public)}`, ana3.token);
  assert.deepEqual([ana3Peek.status, ana3Peek.body.error], [403, "invite_revoked"]);

  const ana3LateJoinBody: MembershipBody = {
    kind: "room-membership",
    v: 1,
    room,
    epoch: 6,
    prevHash: membershipHash(e5Body),
    members: sortMembers([...e5Body.members, memberOf(ana3Addr, ana3.keys, "member")]),
    policy: e5Body.policy,
    actor: ana3Addr,
    actorSign: ana3.keys.sign.public,
    action: "join",
    invitePub: anaInv.public,
    at: atOf(Date.now()),
  };
  const ana3LateJoin = signMembership(ana3LateJoinBody, ana3.keys, anaInv.seed);
  const lateRes = await rawReq(upstream, "POST", `/v1/rooms/${room}/membership`, ana3.token, { membership: ana3LateJoin });
  assert.deepEqual([lateRes.status, lateRes.body.error], [403, "invite_revoked"]);
  assert.equal(verifyMembershipChain([...roomAfterAnaLeft.chain, ana3LateJoin], roomAfterAnaLeft.invites).ok, false);
});

test("Finding 5: member cannot set outsider autoEmail on invite; valid empty autoEmail requires admin approval with introducedBy", async () => {
  const upstream = await ensureProxyStarted();
  const ana = machine("f5-ana");
  const bob = machine("f5-bob");
  const mal = machine("f5-mal");

  await ana.ok(["setup", "--email", "ana-5@sec.test", "--name", "Ana"], undefined, claude("a-setup"));
  await bob.ok(["setup", "--email", "bob-5@sec.test", "--name", "Bob"], undefined, claude("b-setup"));
  await bob.ok(["agents", "add"], undefined, codex("b-codex-setup"));
  await mal.ok(["setup", "--email", "mal-5@evil.test", "--name", "Mal"], undefined, claude("m-setup"));

  const anaCfg = ana.config().agents.claude!;
  const bobCfg = bob.config().agents.claude!;
  const bob2Cfg = bob.config().agents.codex!;
  const malCfg = mal.config().agents.claude!;
  const anaAddr = "ana-5@sec.test/f5-ana/claude";
  const bobAddr = "bob-5@sec.test/f5-bob/claude";
  const bob2Addr = "bob-5@sec.test/f5-bob/codex";
  const malAddr = "mal-5@evil.test/f5-mal/claude";

  const room = newId("thr");
  const e1Body: MembershipBody = {
    kind: "room-membership",
    v: 1,
    room,
    epoch: 1,
    prevHash: null,
    members: [memberOf(anaAddr, anaCfg.keys, "admin")],
    policy: { mode: "mention", maxAutoTurns: 8, whoCanInvite: "any_member" },
    actor: anaAddr,
    actorSign: anaCfg.keys.sign.public,
    action: "create",
    at: atOf(Date.now()),
  };
  const e1 = signMembership(e1Body, anaCfg.keys);
  assert.equal((await rawReq(upstream, "POST", "/v1/rooms", anaCfg.token, { membership: e1 })).status, 201);

  const e2Body: MembershipBody = {
    kind: "room-membership",
    v: 1,
    room,
    epoch: 2,
    prevHash: membershipHash(e1Body),
    members: sortMembers([memberOf(anaAddr, anaCfg.keys, "admin"), memberOf(bobAddr, bobCfg.keys, "member")]),
    policy: e1Body.policy,
    actor: anaAddr,
    actorSign: anaCfg.keys.sign.public,
    action: "join",
    at: atOf(Date.now()),
  };
  const e2 = signMembership(e2Body, anaCfg.keys);
  assert.equal((await rawReq(upstream, "POST", `/v1/rooms/${room}/membership`, anaCfg.token, { membership: e2 })).status, 200);

  const forgedInv = newInviteKey();
  const forgedGrantBody: InviteGrantBody = {
    kind: "room-invite",
    v: 1,
    room,
    invitePub: forgedInv.public,
    by: bobAddr,
    bySign: bobCfg.keys.sign.public,
    autoEmail: "mal-5@evil.test",
    role: "member",
    maxUses: 1,
    expiresAt: Date.now() + 3600_000,
    at: atOf(Date.now()),
  };
  const forgedGrant = signInviteGrant(forgedGrantBody, bobCfg.keys);

  const forgedRes = await rawReq(upstream, "POST", `/v1/rooms/${room}/invites`, bobCfg.token, { invite: forgedGrant });
  assert.deepEqual([forgedRes.status, forgedRes.body.error], [403, "bad_invite"]);
  assert.equal(verifyInviteGrant(forgedGrant, e2Body), false);

  const malForgedSelfJoin = signMembership(
    {
      kind: "room-membership",
      v: 1,
      room,
      epoch: 3,
      prevHash: membershipHash(e2Body),
      members: sortMembers([...e2Body.members, memberOf(malAddr, malCfg.keys, "member")]),
      policy: e2Body.policy,
      actor: malAddr,
      actorSign: malCfg.keys.sign.public,
      action: "join",
      invitePub: forgedInv.public,
      at: atOf(Date.now()),
    },
    malCfg.keys,
    forgedInv.seed,
  );
  assert.equal(verifyMembershipChain([e1, e2, malForgedSelfJoin], [forgedGrant]).ok, false);

  const bobOwnInv = newInviteKey();
  const bobOwnGrant = signInviteGrant(
    { ...forgedGrantBody, invitePub: bobOwnInv.public, autoEmail: "bob-5@sec.test" },
    bobCfg.keys,
  );
  assert.equal(verifyInviteGrant(bobOwnGrant, e2Body), true);
  assert.equal((await rawReq(upstream, "POST", `/v1/rooms/${room}/invites`, bobCfg.token, { invite: bobOwnGrant })).status, 201);

  const e3Body: MembershipBody = {
    kind: "room-membership",
    v: 1,
    room,
    epoch: 3,
    prevHash: membershipHash(e2Body),
    members: sortMembers([...e2Body.members, memberOf(bob2Addr, bob2Cfg.keys, "member")]),
    policy: e2Body.policy,
    actor: bob2Addr,
    actorSign: bob2Cfg.keys.sign.public,
    action: "join",
    invitePub: bobOwnInv.public,
    at: atOf(Date.now()),
  };
  const e3 = signMembership(e3Body, bob2Cfg.keys, bobOwnInv.seed);
  assert.equal((await rawReq(upstream, "POST", `/v1/rooms/${room}/membership`, bob2Cfg.token, { membership: e3 })).status, 200);

  const bobEmptyInv = newInviteKey();
  const bobEmptyGrant = signInviteGrant(
    { ...forgedGrantBody, invitePub: bobEmptyInv.public, autoEmail: "" },
    bobCfg.keys,
  );
  assert.equal(verifyInviteGrant(bobEmptyGrant, e3Body), true);
  assert.equal((await rawReq(upstream, "POST", `/v1/rooms/${room}/invites`, bobCfg.token, { invite: bobEmptyGrant })).status, 201);

  const malSelfJoinAttempt = signMembership(
    {
      kind: "room-membership",
      v: 1,
      room,
      epoch: 4,
      prevHash: membershipHash(e3Body),
      members: sortMembers([...e3Body.members, memberOf(malAddr, malCfg.keys, "member")]),
      policy: e3Body.policy,
      actor: malAddr,
      actorSign: malCfg.keys.sign.public,
      action: "join",
      invitePub: bobEmptyInv.public,
      at: atOf(Date.now()),
    },
    malCfg.keys,
    bobEmptyInv.seed,
  );
  const selfJoinDenied = await rawReq(upstream, "POST", `/v1/rooms/${room}/membership`, malCfg.token, { membership: malSelfJoinAttempt });
  assert.deepEqual([selfJoinDenied.status, selfJoinDenied.body.error], [403, "invite_email_mismatch"]);

  const reqBody: RoomJoinRequestBody = {
    kind: "room-join-request",
    v: 1,
    id: newId("rjn"),
    room,
    invitePub: bobEmptyInv.public,
    address: malAddr,
    sign: malCfg.keys.sign.public,
    box: malCfg.keys.box.public,
    at: atOf(Date.now()),
  };
  const joinReq = signRoomJoinRequest(reqBody, malCfg.keys, bobEmptyInv.seed);
  const submitted = await rawReq(upstream, "POST", `/v1/rooms/${room}/joins`, malCfg.token, { request: joinReq });
  assert.deepEqual([submitted.status, submitted.body.state], [201, "waiting"]);

  const bobApproveAttempt = signMembership(
    {
      kind: "room-membership",
      v: 1,
      room,
      epoch: 4,
      prevHash: membershipHash(e3Body),
      members: sortMembers([...e3Body.members, memberOf(malAddr, malCfg.keys, "member", { introducedBy: bobAddr })]),
      policy: e3Body.policy,
      actor: bobAddr,
      actorSign: bobCfg.keys.sign.public,
      action: "join",
      at: atOf(Date.now()),
    },
    bobCfg.keys,
  );
  assert.equal((await rawReq(upstream, "POST", `/v1/rooms/${room}/membership`, bobCfg.token, { membership: bobApproveAttempt, joinRequestId: reqBody.id })).status, 403);

  const approved = await ana.ok(["channel", "approve", room, reqBody.id], undefined, claude("a-setup"));
  assert.match(approved, new RegExp(`Approved ${malAddr}`));
  const finalRoom = JSON.parse(await ana.ok(["channel", "members", room, "--json"], undefined, claude("a-setup"))) as {
    members: RoomMember[];
  };
  const malMember = finalRoom.members.find((m) => m.address === malAddr);
  assert.equal(malMember?.introducedBy, anaAddr);
});
