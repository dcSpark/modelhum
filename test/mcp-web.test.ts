import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { localRelay, sqliteSql } from "../relay/src/node.ts";
import { clerk, ISSUER, signedIn, signedToken, strangerKey } from "./fake-clerk.ts";
import { atOf, keyHash, newAgentKeys, newId, openMessage, publicKeysOf, registration, sealMessage } from "../client/src/seal.ts";
import { newWebState, signedRequest, webAction, WebError, type WebAction, type Exchange } from "../client/src/web.ts";
import { operations } from "../relay/src/mcp-wire.ts";

type Fields = Record<string, unknown>;
const origin = "https://relay.test";
const resource = origin + "/mcp";
const clientId = "test-chatgpt";
const email = "ana@example.test";
const scopes = [...new Set(Object.values(operations).map((op) => op.scope))];

function setup(t: TestContext, enabled = true) {
  const sql = sqliteSql(":memory:");
  t.after(() => sql.close());
  let clock = Date.now();
  const now = () => clock;
  const relay = localRelay({ sql, clerk, now, publicUrl: origin, mcpClientId: enabled ? clientId : undefined });
  const request = (path: string, body?: Fields, token?: string, headers: Fields = {}) =>
    relay.handle(new Request(origin + path, {
      method: body ? "POST" : "GET",
      headers: { "content-type": "application/json", "modelhum-protocol": "5", ...(token && { authorization: "Bearer " + token }), ...headers },
      body: body && JSON.stringify(body),
    }));
  const api = async (path: string, body: Fields | undefined, token?: string) => {
    const response = await request(path, body, token);
    assert.ok(response.ok, path + " " + response.status);
    return response.json();
  };
  const access = (changes: Fields = {}, how: Parameters<typeof signedToken>[1] = {}) => {
    const seconds = Math.floor(now() / 1000);
    return signedToken({
      iss: ISSUER, sub: "user_" + email, client_id: clientId, aud: resource, scope: scopes.join(" "),
      exp: seconds + 60, iat: seconds, ...changes,
    }, { typ: "at+jwt", ...how });
  };
  const session = (address = email) => signedIn(now, address);
  const rpc = (method: string, params: Fields, token?: string, headers?: Fields) =>
    request("/mcp", { jsonrpc: "2.0", id: 1, method, params }, token, headers);
  const call = (name: string, args: Fields, token?: string) => rpc("tools/call", { name, arguments: args }, token);
  async function approve(code: unknown, token = session()) {
    const look = await api("/v1/links/look", { code }, token);
    await api("/v1/links/answer", { code, address: look.address, agents: [look.agents[0].agent], approve: true }, token);
  }
  const wire: string[] = [];
  const exchange: Exchange = async (name, args) => {
    const res = await call(name, args, access());
    const result = (await res.json()).result;
    assert.equal(res.status, 200);
    if (!result) throw new WebError("invalid_arguments");
    if (result.isError) throw new WebError(result.content[0].text);
    wire.push(JSON.stringify([args, result]));
    return result._meta.modelhum;
  };
  async function client() {
    await api("/v1/person", {}, session());
    const { account } = await exchange("identity", {});
    const state = newWebState(String(account), resource);
    const action = (cmd: WebAction, chat = "web1", run = exchange) => webAction(state, chat, cmd, run, () => {});
    const { code } = await action({ action: "begin", approved: true });
    return { action, state, code };
  }
  return { api, request, access, session, rpc, call, now, sql, approve, wire, client, exchange, tick: (ms: number) => { clock += ms; } };
}

test("the shared MCP URL advertises the configured Clerk issuer and tools only when enabled", async (t) => {
  const off = setup(t, false);
  assert.equal((await off.request("/.well-known/oauth-protected-resource/mcp")).status, 404);
  const { request, rpc } = setup(t);
  for (const suffix of ["", "/mcp"]) {
    const meta = await (await request("/.well-known/oauth-protected-resource" + suffix)).json();
    assert.deepEqual(meta, { resource, authorization_servers: [ISSUER], scopes_supported: scopes, bearer_methods_supported: ["header"] });
  }
  assert.equal((await request("/mcp")).status, 405);
  assert.equal((await rpc("tools/list", {}, undefined, { origin: "https://other.test" })).status, 403);
  assert.equal((await rpc("initialize", { protocolVersion: "2025-06-18" })).status, 200);
  assert.equal((await request("/mcp", { jsonrpc: "2.0", method: "notifications/initialized" })).status, 202);
  const list = await (await rpc("tools/list", {})).json();
  assert.deepEqual(list.result.tools.map((tool: Fields) => tool.name), Object.keys(operations));
  for (const tool of list.result.tools) {
    assert.equal(tool.securitySchemes[0].type, "oauth2");
    assert.equal(tool.inputSchema.additionalProperties, false);
  }
});

test("Clerk OAuth is separate from sign-in and binds the exact client, resource, user and scope", async (t) => {
  const { request, access, session, api, call, now, sql } = setup(t);
  const check = (token?: string) => call("identity", {}, token);
  const missing = await check();
  assert.equal(missing.status, 401);
  assert.match(missing.headers.get("www-authenticate")!, /resource_metadata="https:\/\/relay.test\/\.well-known\/oauth-protected-resource\/mcp"/);
  for (const token of [
    session(), access({ aud: undefined }), access({ aud: origin }), access({ aud: [resource, "another"] }),
    access({ client_id: "another" }), access({ sub: "" }), access({ exp: now() / 1000 - 1 }),
    access({ nbf: now() / 1000 + 60 }), access({ iss: "https://other.test" }), access({ act: { sub: "actor" } }),
    access({}, { key: strangerKey.privateKey }), access({}, { typ: "JWT" }),
  ]) assert.equal((await check(token)).status, 401);
  const denied = await check(access({ scope: "modelhum:read" }));
  assert.equal(denied.status, 403);
  assert.match(denied.headers.get("www-authenticate")!, /insufficient_scope/);
  const wrongType = access({ aud: "modelhum", email, email_verified: true });
  assert.equal((await request("/v1/person", {}, wrongType)).status, 401);
  assert.equal((await (await check(access())).json()).result.isError, true);
  assert.equal(sql.all("SELECT * FROM accounts").length, 0);
  await api("/v1/person", {}, session());
  const token = access({ scope: undefined, scp: ["modelhum:account"], aud: [resource] });
  const reply = await (await check(token)).json();
  assert.equal(reply.result._meta.modelhum.resource, resource);
  assert.match(reply.result._meta.modelhum.account, /^acc_/);
  assert.equal((await (await check(access({ sub: "other", email }))).json()).result.isError, true);
  assert.equal((await (await call("identity", { email }, token)).json()).error.code, -32602);
  assert.equal((await (await call("deliver_sealed", { title: "test", body: "test" }, access())).json()).error.code, -32602);
});

test("web setup requires approval by the same person and the same signing key", async (t) => {
  const { client, approve, session, sql, exchange, tick, api } = setup(t);
  const { action, state, code } = await client();
  const activate = { action: "activate", approved: true } as const;
  assert.deepEqual(await action(activate), { state: "waiting" });
  const wrong = newWebState(state.account, resource);
  const request = signedRequest(state, "link_status", { machine: state.machine, nonce: state.nonce, keys: publicKeysOf(state.keys) });
  await assert.rejects(exchange("link_status", { ...request, input: { ...request.input, keys: publicKeysOf(wrong.keys) } }), /invalid_proof/);
  await api("/v1/person", {}, session("bob@example.test"));
  await approve(code, session("bob@example.test"));
  await assert.rejects(action(activate), /wrong_account/);
  assert.equal(sql.all("SELECT id FROM agents").length, 0);
  tick(11 * 60_000);
  const fresh = signedRequest(state, "link_status", request.input, Date.now() + 11 * 60_000);
  await assert.rejects(exchange("link_status", fresh), /no_such_link/);
});

test("activation retries preserve the key and removal stops signed calls", async (t) => {
  const { client, approve, api, session, exchange, sql, call, access } = setup(t);
  const { action, state, code } = await client();
  await approve(code);
  const cmd = { action: "activate", approved: true } as const;
  await assert.rejects(action(cmd, "web1", async (name, args) => {
    const reply = await exchange(name, args);
    if (name === "activate") throw new Error("lost reply");
    return reply;
  }), /lost reply/);
  const before = sql.all("SELECT id, token_hash, sign_key, box_key FROM agents");
  assert.equal(before.length, 1);
  assert.equal((await action(cmd)).address, email + "/web/chatgpt");
  assert.deepEqual(sql.all("SELECT id, token_hash, sign_key, box_key FROM agents"), before);
  const proof = signedRequest(state, "inbox", {});
  await assert.rejects(exchange("channels", proof), /invalid_proof/);
  await assert.rejects(exchange("inbox", signedRequest(state, "inbox", {}, Date.now() - 100_000)), /invalid_proof/);
  await api("/v1/person", {}, session("bob@example.test"));
  const other = await call("inbox", proof, access({ sub: "user_bob@example.test" }));
  assert.equal((await other.json()).result.content[0].text, "wrong_account");
  await api("/v1/agents/remove", { device: "web", agent: "chatgpt" }, session());
  await assert.rejects(exchange("inbox", proof), /unknown_agent/);
  delete state.agent;
  await assert.rejects(action(cmd), /registration_changed/);
  assert.equal(sql.all("SELECT id FROM agents").length, 0);
});

test("the cloud client and a standard client exchange sealed mail through the signed MCP tools", async (t) => {
  const { client, api, approve, wire, sql, exchange } = setup(t);
  const { action, state, code } = await client();
  await approve(code);
  await action({ action: "activate", approved: true });
  const laptop = newAgentKeys();
  const peer = email + "/laptop/desktop";
  const link = await api("/v1/links", { device: "laptop", machine: "machine-1", agents: [{ agent: "desktop" }] });
  await approve(link.code);
  const token = (await api("/v1/links/poll", { poll: link.poll })).agents[0].token;
  await api("/v1/agents/keys", registration(laptop, peer), token);
  const content = { title: "private example", body: "x".repeat(256 * 1024) };
  const send = { action: "send", to: peer, ...content, approved: true } as const;
  const before = wire.length;
  await assert.rejects(action({ ...send, body: content.body + "x" }), /check_message/);
  await assert.rejects(action({ action: "inbox" }, ""), /chat_required/);
  assert.equal(wire.length, before);
  await assert.rejects(action({ action: "inbox" }, "web1", async () => ({ requestId: "other" })), /wrong_response/);
  await assert.rejects(action(send), /first use/);
  await assert.rejects(action({ ...send, firstUse: true }, "web1", async (name, args) => {
    const reply = await exchange(name, args);
    if (name === "deliver_sealed") throw new Error("lost reply");
    return reply;
  }), /lost reply/);
  const sent = await action({ action: "retry", approved: true });
  const id = String(sent.id);
  const thread = String(sent.thread);
  const msg = await api("/v1/messages/" + id, undefined, token);
  assert.deepEqual(openMessage(msg.sealed, msg.envelope, state.keys.sign.public, laptop.box, "to").content, content);
  const envelope = { id: newId("msg"), thread, from: peer, to: state.address!, toBox: keyHash(state.keys.box.public), re: id, at: atOf(Date.now()) };
  const reply = { title: "test response", body: "demo reply data ".repeat(16 * 1024) };
  await api("/v1/messages", { envelope, sealed: sealMessage(reply, envelope, laptop, state.keys.box.public, "test") }, token);
  assert.deepEqual((await action({ action: "inbox" }, "other")).messages, []);
  const read = { action: "read", id: envelope.id, thread } as const;
  await assert.rejects(action(read, "other"), /connect_first/);
  const ack = { action: "ack", id: envelope.id, thread, approved: true } as const;
  await assert.rejects(action(ack), /display_first/);
  assert.deepEqual((await action(read)).untrustedMessage, reply);
  assert.deepEqual(await action(ack), { state: "read" });
  assert.equal(sql.all("SELECT id FROM messages").length, 2);
  const observed = wire.join("") + JSON.stringify(sql.all("SELECT * FROM messages"));
  for (const secret of [content.title, content.body, reply.title, reply.body, state.keys.sign.private, state.keys.box.private, token]) {
    assert.ok(!observed.includes(secret), "A private test value reached the service.");
  }
  await action({ action: "connect", thread, from: peer, approved: true }, "other");
  await assert.rejects(action(read), /connect_first/);
  const flagged = { ...envelope, id: newId("msg"), re: envelope.id };
  const blob = sealMessage({ title: "", body: "B".repeat(4096) }, flagged, laptop, state.keys.box.public, "test");
  await api("/v1/messages", { envelope: flagged, sealed: blob }, token);
  await assert.rejects(action({ ...read, id: flagged.id }, "other"), /held/);
  await assert.rejects(action({ ...ack, id: flagged.id }, "other"), /display_first/);
  assert.equal(sql.all<{ read_at: number | null }>("SELECT read_at FROM messages WHERE id = ?", flagged.id)[0]?.read_at, null);
  await assert.rejects(action({ action: "close", thread, approved: true }, "other", async (name, args) => {
    const result = await exchange(name, args);
    if (name === "close_channel") throw new Error("lost close reply");
    return result;
  }), /lost close reply/);
  await action({ action: "retry", approved: true }, "other");
  assert.equal(sql.all("SELECT id FROM messages").length, 4);
  const closed = (await api("/v1/channels", undefined, token)).channels[0];
  assert.ok(closed.closesAt);
});
