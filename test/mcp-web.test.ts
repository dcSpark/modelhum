import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { flavorNamed } from "../client/src/flavor.ts";
import { createOAuthVerifier, createVerifier, SigningKeysError } from "../relay/src/clerk.ts";
import type { RelayOptions } from "../relay/src/core.ts";
import { test, type TestContext } from "node:test";
import { localRelay, sqliteSql } from "../relay/src/node.ts";
import { clerk, ISSUER, signedIn, signedToken, strangerKey } from "./fake-clerk.ts";

type Fields = Record<string, unknown>;
const origin = "https://relay.test";
const resource = origin + "/mcp";
const clientId = "test-chatgpt";
const email = "ana@example.test";
const scopes = ["modelhum:read"];
const connection = "check_modelhum_connection";

function setup(t: TestContext, options: Partial<Pick<RelayOptions, "clerk" | "flavor" | "mcpClientId" | "mcpPluginClientId">> = {}) {
  const sql = sqliteSql(":memory:");
  t.after(() => sql.close());
  let clock = Date.now();
  const now = () => clock;
  const relay = localRelay({ sql, clerk, now, publicUrl: origin, mcpClientId: clientId, ...options });
  const request = (path: string, body?: Fields, token?: string, headers: Fields = {}, from?: string) =>
    relay.handle(new Request(origin + path, {
      method: body ? "POST" : "GET",
      headers: { "content-type": "application/json", "modelhum-protocol": "5", ...(token && { authorization: "Bearer " + token }), ...headers },
      body: body && JSON.stringify(body),
    }), from);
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
  return { api, session, call, access, rpc, request, now, sql };
}

test("the web plugin opens the production MCP service with Clerk OAuth", () => {
  const read = (path: string) => readFileSync(new URL("../" + path, import.meta.url), "utf8");
  const { production } = JSON.parse(read("flavors.json"));
  const root = "plugins/chatgpt/store/";
  const { mcpServers } = JSON.parse(read(root + "mcp.json"));
  assert.deepEqual(Object.keys(mcpServers), ["modelhum"]);
  assert.equal(mcpServers.modelhum.type, "streamable-http");
  assert.equal(mcpServers.modelhum.url, production.relay + "/mcp");
  assert.deepEqual(mcpServers.modelhum.extensions["com.openai"].auth, {
    type: "oauth", client: { mode: "cimd" },
    authorizationUrl: "https://clerk.modelhum.com/oauth/authorize",
    tokenUrl: "https://clerk.modelhum.com/oauth/token",
    resource: production.relay + "/mcp", baseScopes: scopes,
  });
});

const skills = new URL("../skills/", import.meta.url);
const commands = readdirSync(skills).filter((name) => existsSync(new URL(name + "/SKILL.md", skills)));

test("the ChatGPT packages use the eight desktop commands and the correct local client", { skip: process.platform === "win32" }, (t) => {
  assert.equal(commands.length, 8);
  const folder = mkdtempSync(join(tmpdir(), "modelhum-releases-"));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const script = fileURLToPath(new URL("../client/build-web-plugin.sh", import.meta.url));
  for (const flavor of ["dev", "production"] as const) {
    const { app, command, icons } = flavorNamed(flavor);
    const version = flavor === "dev" ? "1.2.0-dev.99" : "1.2.0";
    execFileSync("sh", [script, "--release", folder, version], { env: { ...process.env, MODELHUM_FLAVOR: flavor } });
    const name = command + "-web";
    const archive = join(folder, name + ".zip");
    const read = (path: string) => execFileSync("unzip", ["-p", archive, path], { encoding: "utf8" });
    const manifest = JSON.parse(read("plugin.json"));
    assert.equal(manifest.name, name);
    assert.equal(manifest.version, version);
    assert.ok(manifest.description.includes(app));
    const listing = manifest.extensions["com.openai"].interface;
    assert.equal(listing.displayName, app);
    const image = (path: string) => execFileSync("unzip", ["-p", archive, path.replace("./", "")]);
    assert.ok(image(listing.logo).equals(readFileSync(new URL(`../app/src-tauri/${icons}/128x128@2x.png`, import.meta.url))));
    assert.ok(image(listing.composerIcon).equals(readFileSync(new URL(`../app/src-tauri/${icons}/64x64.png`, import.meta.url))));
    const files = execFileSync("unzip", ["-Z1", archive], { encoding: "utf8" });
    assert.doesNotMatch(files, /mcp\.json/, "ChatGPT marks an imported plugin with an MCP server as Desktop only");
    const paths = ["SKILL.md", "references/chatgpt.md", "scripts/modelhum.sh"];
    assert.deepEqual(files.trim().split("\n").sort(), [
      "assets/composer-icon.png", "assets/logo.png", "plugin.json",
      ...commands.flatMap((command) => paths.map((path) => "skills/" + command + "/" + path)),
    ].sort());

    const { home, installFrom } = flavorNamed(flavor);
    for (const id of commands) {
      const path = "skills/" + id + "/";
      const skill = read(path + "SKILL.md");
      assert.ok(skill.startsWith("---\nname: " + id + "\ndescription: ") && skill.includes(app), id);
      assert.match(skill, /If the chat has no shell, stop/);
      assert.match(skill, /\(references\/chatgpt\.md\)/);
      assert.doesNotMatch(skill, /\.\.\/modelhum\/shared\.md|open_modelhum|panel/i);
      const guide = read(path + "references/chatgpt.md");
      const starter = read(path + "scripts/modelhum.sh");
      assert.match(guide, /check_modelhum_connection/);
      assert.match(guide, /channel\.message/);
      assert.ok(guide.includes("--for-agent <full-address> inbox --channel <channel-id>"));
      assert.ok(guide.includes("--for-agent <full-address> wake <channel-id>"));
      assert.ok(guide.includes("--for-agent <full-address> wake`"));
      assert.ok(guide.includes(`"Use ${app} check-messages in Work. Follow Run the message task for agent \`<full-address>\`. Read and answer the messages that the check lists. For all others, report a notice only."`));
      assert.match(guide, /production plugin by \*\*Shinkai Foundation\*\*/);
      assert.doesNotMatch(guide, /open_modelhum|panel|Add custom MCP server|https:\/\/[^ ]+\/mcp\b/i);
      assert.doesNotMatch(starter, /curl/);
      assert.match(starter, /production plugin by Shinkai Foundation/);
      assert.ok(starter.includes('/' + home + "/bin/" + command + '"'));
      assert.ok(starter.includes("from " + installFrom + "."));
      for (const line of ["`" + command + " notices on`", "`/workspace/" + home + "/SKILL.md`", "`~/" + home + "/bin/" + command + "`", "`curl -fsSL " + installFrom + "/install.sh | sh`", "`irm " + installFrom + "/install.ps1 | iex`"]) assert.ok(guide.includes(line), line);
    }
  }
});

test("only the production submission includes the Work client setup, MCP server and review cases", { skip: process.platform === "win32" }, (t) => {
  const folder = mkdtempSync(join(tmpdir(), "modelhum-submission-"));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const script = fileURLToPath(new URL("../client/build-web-plugin.sh", import.meta.url));
  const build = (mode: string, flavor: string) => execFileSync("sh", [script, mode, folder, "1.2.0"], { env: { ...process.env, MODELHUM_FLAVOR: flavor }, stdio: "pipe" });
  assert.throws(() => build("--submission", "dev"), /Only production has a submission package/);
  build("--release", "production");
  build("--submission", "production");
  const zip = (name: string) => {
    const archive = join(folder, name);
    const files = execFileSync("unzip", ["-Z1", archive], { encoding: "utf8" }).trim().split("\n").sort();
    return { files, read: (path: string) => execFileSync("unzip", ["-p", archive, path]) };
  };
  const release = zip("modelhum-web.zip");
  const submission = zip("modelhum-web-submission.zip");
  const work = commands.map((command) => "skills/" + command + "/scripts/work.sh");
  assert.deepEqual(submission.files, [...release.files, "mcp.json", ...work].sort());
  for (const file of work) assert.ok(submission.read(file).equals(readFileSync(new URL("../plugins/chatgpt/store/scripts/work.sh", import.meta.url))), file);
  for (const file of release.files.filter((name) => name !== "plugin.json")) assert.ok(submission.read(file).equals(release.read(file)), file);
  assert.ok(submission.read("mcp.json").equals(readFileSync(new URL("../plugins/chatgpt/store/mcp.json", import.meta.url))));

  const released = JSON.parse(release.read("plugin.json").toString());
  const { extensions, ...manifest } = JSON.parse(submission.read("plugin.json").toString());
  const { interface: listing, review, publication, ...rest } = extensions["com.openai"];
  assert.deepEqual({ ...manifest, extensions: { "com.openai": { interface: listing } } }, released);
  assert.deepEqual(rest, {});
  // https://developers.openai.com/plugins/deploy/submission#configure-onboarding-review-and-publication
  const { positive, negative } = review.test_cases;
  assert.deepEqual([positive.length, negative.length], [5, 3]);
  for (const item of positive) assert.deepEqual(Object.keys(item).sort(), ["description", "expected_behavior", "prompt", "tools_triggered"]);
  for (const item of negative) assert.deepEqual(Object.keys(item).sort(), ["description", "prompt"]);
  assert.deepEqual(Object.keys(review).sort(), ["commerce", "test_cases"], "the ZIP may hold no sign-in of the reviewer");
  assert.ok(publication.release_notes);
  assert.doesNotMatch(JSON.stringify(extensions), /open_modelhum|panel/i);
  assert.ok(positive.some((item: Fields) => item.tools_triggered === connection));
  assert.ok(negative.some((item: Fields) => String(item.description).includes("without a shell")));
  assert.ok(listing.shortDescription.length <= 30 && listing.longDescription.length <= 4000);
});

test("the relay shows OpenAI's domain text only where it is set", async (t) => {
  const answer = async (openaiAppsChallenge?: string) => {
    const sql = sqliteSql(":memory:");
    t.after(() => sql.close());
    const response = await localRelay({ sql, openaiAppsChallenge }).handle(new Request(origin + "/.well-known/openai-apps-challenge"));
    return { status: response.status, type: response.headers.get("content-type"), text: await response.text() };
  };
  assert.deepEqual(await answer("sample-text"), { status: 200, type: "text/plain; charset=utf-8", text: "sample-text" });
  assert.equal((await answer()).status, 404);
});

test("the shared MCP URL advertises the configured Clerk issuer and tools only when enabled", async (t) => {
  const off = setup(t, { mcpClientId: undefined });
  assert.equal((await off.request("/.well-known/oauth-protected-resource/mcp")).status, 404);
  const { request, rpc } = setup(t);
  for (const suffix of ["", "/mcp"]) {
    const meta = await (await request("/.well-known/oauth-protected-resource" + suffix)).json();
    assert.deepEqual(meta, { resource, authorization_servers: [ISSUER], scopes_supported: scopes, bearer_methods_supported: ["header"] });
  }
  assert.equal((await request("/mcp")).status, 405);
  assert.equal((await rpc("tools/list", {}, undefined, { origin: "https://other.test" })).status, 403);
  const init = await (await rpc("initialize", { protocolVersion: "2025-06-18" })).json();
  assert.deepEqual(init.result.capabilities, { tools: {}, events: {} });
  assert.equal((await request("/mcp", { jsonrpc: "2.0", method: "notifications/initialized" })).status, 202);
  const list = await (await rpc("tools/list", {})).json();
  assert.deepEqual(list.result.tools.map((tool: Fields) => tool.name), [connection]);
  const [check] = list.result.tools;
  assert.deepEqual(check.securitySchemes, [{ type: "oauth2", scopes }]);
  assert.deepEqual(check._meta, { securitySchemes: check.securitySchemes });
  assert.deepEqual(check.annotations, { readOnlyHint: true, destructiveHint: false, openWorldHint: false });
  assert.equal(check.inputSchema.type, "object");
  assert.deepEqual(Object.keys(check.inputSchema.properties), ["agent"]);
  assert.equal(check.inputSchema.properties.agent.type, "string");
  assert.equal(check.inputSchema.required, undefined);
  assert.equal(check.inputSchema.additionalProperties, false);
});

test("MCP cannot open a panel, link an agent or exchange messages, even with a previous grant", async (t) => {
  const { api, session, access, call, rpc, sql } = setup(t);
  await api("/v1/person", {}, session());
  const token = access({ scope: "modelhum:account modelhum:link modelhum:read modelhum:send modelhum:receipts modelhum:close" });
  for (const name of [
    "open_modelhum", "identity", "begin_link", "link_status", "activate", "agent_info", "renew_address",
    "keys", "inbox", "channels", "fetch_sealed", "deliver_sealed", "mark_read", "close_channel",
  ]) {
    const response = await (await call(name, {}, token)).json();
    assert.deepEqual(response.error, { code: -32602, message: "Unknown tool." }, name);
  }
  for (const method of ["resources/list", "resources/read", "resources/templates/list"]) {
    const response = await (await rpc(method, { uri: "ui://modelhum/inbox-v1.html" }, token)).json();
    assert.equal(response.error.code, -32601);
  }
  for (const args of [{ message: "test" }, { agent: false }, { agent: "" }, { agent: " " }, { agent: "a", channel: "b" }]) {
    assert.equal((await (await call(connection, args, token)).json()).error.code, -32602);
  }
  assert.equal(sql.all("SELECT * FROM link_requests").length, 0);
});

test("the connection check returns no account or message data for either configured client", async (t) => {
  const plugin = "https://chatgpt.com/oauth/example/client.json";
  const { api, session, access, call } = setup(t, { mcpPluginClientId: plugin });
  await api("/v1/person", {}, session());
  for (const token of [access(), access({ client_id: plugin }), access({ scope: undefined, scp: scopes, aud: [resource] })]) {
    const response = await (await call(connection, {}, token)).json();
    assert.deepEqual(response.result, { content: [{ type: "text", text: "Modelhum is connected for notices." }] });
  }
  const single = setup(t);
  const other = await (await single.call(connection, {}, single.access({ client_id: plugin }))).json();
  assert.match(other.result._meta["mcp/www_authenticate"][0], /invalid_token/);
  const off = setup(t, { mcpClientId: undefined, mcpPluginClientId: plugin });
  assert.equal((await off.request("/.well-known/oauth-protected-resource/mcp")).status, 404);
});

test("the Clerk grant must match the client, resource, account and notice scope", async (t) => {
  const { request, access, session, api, call, rpc, now, sql } = setup(t);
  const check = async (token?: string) => (await (await call(connection, {}, token)).json()).result;
  const missing = await rpc("events/subscribe", {});
  assert.equal(missing.status, 401);
  const auth = missing.headers.get("www-authenticate")!;
  assert.match(auth, /resource_metadata="https:\/\/relay\.test\/\.well-known\/oauth-protected-resource\/mcp"/);
  assert.ok(!auth.includes("error="), "a missing bearer token gets no HTTP error code in the challenge");
  for (const token of [
    undefined, "not a token", session(), access({ aud: undefined }), access({ aud: origin }), access({ aud: [resource, "another"] }),
    access({ client_id: undefined }), access({ client_id: "" }), access({ client_id: [clientId] }), access({ client_id: clientId + "/" }),
    access({ client_id: "another" }), access({ sub: "" }), access({ exp: now() / 1000 - 1 }),
    access({ nbf: now() / 1000 + 60 }), access({ iss: "https://other.test" }), access({ act: { sub: "actor" } }),
    access({}, { key: strangerKey.privateKey }), access({}, { typ: "JWT" }),
  ]) {
    const result = await check(token);
    assert.equal(result.isError, true);
    assert.match(result._meta["mcp/www_authenticate"][0], /scope="modelhum:read".*error="invalid_token".*error_description="[^"]+"/);
  }
  const limited = access({ scope: "modelhum:send" });
  assert.match((await check(limited))._meta["mcp/www_authenticate"][0], /insufficient_scope/);
  const denied = await rpc("events/subscribe", {}, limited);
  assert.equal(denied.status, 403);
  assert.match(denied.headers.get("www-authenticate")!, /insufficient_scope/);
  const wrongType = access({ aud: "modelhum", email, email_verified: true });
  assert.equal((await request("/v1/person", {}, wrongType)).status, 401);
  const unlinked = await check(access());
  assert.equal(unlinked.isError, true);
  assert.equal(unlinked.content[0].text, "Sign in to Modelhum at " + origin + "/link and try again.");
  assert.equal(sql.all("SELECT * FROM accounts").length, 0);
  await api("/v1/person", {}, session());
  assert.equal((await check(access({ sub: "other", email }))).isError, true);
});

test("a refused sign-in says why, so that a person does not sign in again and again", async (t) => {
  const { access, call, rpc } = setup(t);
  const text = async (token: string) => (await (await call(connection, {}, token)).json()).result.content[0].text;
  const other = "https://chatgpt.com/oauth/another/client.json";
  assert.ok((await text(access({ client_id: other }))).includes(`a ChatGPT client that this relay does not accept: ${other}.`));
  assert.doesNotMatch(await text(access({ client_id: "https://other.test/<b>" })), /other\.test/);
  assert.match(await text(access({ scope: "openid email profile" })), /does not include the permission modelhum:read\./);
  const [header, payload] = access().split(".");
  assert.match(await text(`${header}.${payload}.A`), /The relay refused the sign-in: not a token\./);
  assert.match(await text(access({ aud: undefined })), /made for another service\./);
  const denied = await rpc("events/subscribe", {}, access({ scope: "openid" }));
  assert.deepEqual(await denied.json(), { error: "insufficient_scope", message: "it does not include the permission modelhum:read" });
});

test("while Clerk's keys are not available, a good sign-in gets no new sign-in request", async (t) => {
  let down = true;
  const outage = { ...clerk, fetchKeys: async (url: string) => {
    if (down) throw new Error("offline");
    return clerk.fetchKeys!(url);
  } };
  let clock = Date.now();
  t.mock.method(Date, "now", () => clock);
  const { access, api, call, request, rpc, session } = setup(t, { clerk: outage });
  for (let i = 0; i < 2; i++) {
    const { result } = await (await call(connection, {}, access())).json();
    assert.equal(result.isError, true);
    assert.equal(result._meta, undefined);
    assert.match(result.content[0].text, /Try again in one minute\. Do not sign in again\./);
    const event = await rpc("events/subscribe", {}, access());
    assert.equal(event.status, 503);
    assert.equal(event.headers.get("www-authenticate"), null);
    assert.equal((await request("/v1/person", {}, session())).status, 503);
  }
  down = false;
  clock += 60_000;
  await api("/v1/person", {}, session());
  assert.equal((await (await call(connection, {}, access())).json()).result.isError, undefined);
});

test("Clerk keeps valid keys available during a failed refresh without extending their lifetime", async (t) => {
  let clock = Date.now();
  t.mock.method(Date, "now", () => clock);
  const now = () => clock;
  for (const kind of ["session", "oauth"]) {
    const started = Promise.withResolvers<void>();
    const refresh = Promise.withResolvers<JsonWebKey[]>();
    let calls = 0;
    const options = { ...clerk, fetchKeys: async (url: string) => {
      if (++calls === 1) return clerk.fetchKeys!(url);
      started.resolve();
      return refresh.promise;
    } };
    const verify = kind === "session" ? createVerifier(options, now) : createOAuthVerifier(options, now, resource, [clientId]);
    const token = (kid: string) => kind === "session" ? signedIn(now, email, {}, { kid }) :
      signedToken({ iss: ISSUER, sub: "user_ana", client_id: clientId, aud: resource, scope: scopes.join(" "),
        iat: clock / 1000, exp: clock / 1000 + 60 }, { typ: "at+jwt", kid });
    await verify(token("key-1"));
    clock += 3_590_000;
    const pending = assert.rejects(verify(token("key-2")), SigningKeysError);
    await started.promise;
    const valid = verify(token("key-1"));
    refresh.reject(new Error("offline"));
    await Promise.all([valid, pending]);
    await verify(token("key-1"));
    clock += 11_000;
    await assert.rejects(verify(token("key-1")), SigningKeysError);
    assert.equal(calls, 2);
  }
});
