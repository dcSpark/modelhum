// The ChatGPT web panel on this computer, with stand-ins for ChatGPT and Clerk, a relay in memory
// and an agent that answers each message:
//
//   node test/web-preview.ts
//
// PORT changes the port of the page. It contacts no other computer.

import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { text } from "node:stream/consumers";
import { atOf, keyCode, keyHash, newAgentKeys, newId, openMessage, publicKeysOf, registration, sealMessage, type Envelope, type PublicKeys, type Sealed } from "../client/src/seal.ts";
import { operations } from "../relay/src/mcp-wire.ts";
import { serve, sqliteSql } from "../relay/src/node.ts";
import { widget } from "../web/build.mjs";
import { standInClerk } from "./browser.ts";
import { clerkAt, signedIn, signedToken } from "./fake-clerk.ts";

type Fields = Record<string, unknown>;
interface Message { envelope: Envelope; sealed: Sealed }

// The relay turns MCP on only for an HTTPS address. Nothing looks this one up.
const ORIGIN = "https://relay.test";
const CLIENT_ID = "stand-in-chatgpt";
// ChatGPT calls tools from its own servers, so the relay sees their address for every person.
const CHATGPT_SERVER = "203.0.113.7";
const SCOPES = [...new Set(Object.values(operations).map((operation) => operation.scope))].join(" ");
const EMAIL = "ana@example.test";
const PEER = EMAIL + "/laptop/desktop";

const chatPage = (linkPage: string) => `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Modelhum preview</title>
<link rel="icon" href="data:,">
<style>
:root { color-scheme:light dark }
body { margin:0 auto; max-width:760px; padding:16px; font:14px/1.5 system-ui,sans-serif }
iframe { width:100%; height:640px; border:1px solid #8886; border-radius:14px; margin-top:12px }
pre { margin:12px 0 0 auto; max-width:80%; padding:10px 14px; border-radius:14px; background:#8882; white-space:pre-wrap; overflow-wrap:anywhere; font:inherit }
</style>
</head>
<body>
<a id="new-chat" href="/">New chat</a>
<iframe src="/panel" sandbox="allow-scripts allow-same-origin"></iframe>
<script>
const callTool = async (params) => (await fetch("/tool", { method: "POST", body: JSON.stringify(params) })).json();
window.addEventListener("message", async ({ data, source }) => {
  if (source !== document.querySelector("iframe").contentWindow) return;
  const { id, method, params } = data;
  const send = (message) => source.postMessage({ jsonrpc: "2.0", ...message }, location.origin);
  if (method === "ui/initialize") send({ id, result: {
    protocolVersion: params.protocolVersion, hostInfo: { name: "preview", version: "1" },
    hostCapabilities: { serverTools: {}, openLinks: {}, message: { text: {} } }, hostContext: {},
  } });
  if (method === "ui/notifications/initialized") send({
    method: "ui/notifications/tool-result",
    params: await callTool({ name: "open_modelhum", arguments: {}, _meta: { "openai/session": location.pathname } }),
  });
  if (method === "tools/call") send({ id, result: await callTool(params) });
  if (method === "ui/open-link") {
    window.open(params.url === ${JSON.stringify(ORIGIN + "/link")} ? ${JSON.stringify(linkPage)} : params.url, "_blank", "noopener");
    send({ id, result: {} });
  }
  if (method === "ui/message") {
    const shared = document.createElement("pre");
    shared.textContent = params.content.map((part) => part.text).join("\\n");
    document.body.append(shared);
    send({ id, result: {} });
  }
});
</script>
</body>
</html>`;

export async function webPreview(port = 0) {
  const signIn = await standInClerk();
  signIn.as(EMAIL, "Ana Pérez");
  let person = EMAIL;
  const sql = sqliteSql(":memory:");
  const panel = await widget();
  const { server, relay } = serve({ sql, clerk: clerkAt(signIn.url), publicUrl: ORIGIN, mcpClientId: CLIENT_ID, mcpUi: panel });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const linkPage = `http://127.0.0.1:${(server.address() as AddressInfo).port}/link`;

  async function api<T = Fields>(path: string, body: Fields | undefined, token?: string): Promise<T> {
    const response = await relay.handle(new Request(ORIGIN + path, {
      method: body ? "POST" : "GET",
      headers: { "content-type": "application/json", "modelhum-protocol": "5", ...(token && { authorization: "Bearer " + token }) },
      body: body && JSON.stringify(body),
    }));
    if (!response.ok) throw new Error(`${path}: ${response.status} ${await response.text()}`);
    return await response.json() as T;
  }

  async function callTool(params: Fields) {
    const seconds = Math.floor(Date.now() / 1000);
    const token = signedToken({
      iss: signIn.url, sub: "user_" + person, client_id: CLIENT_ID, aud: ORIGIN + "/mcp", scope: SCOPES, iat: seconds, exp: seconds + 60,
    }, { typ: "at+jwt" });
    const response = await relay.handle(new Request(ORIGIN + "/mcp", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: "Bearer " + token },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params }),
    }), CHATGPT_SERVER);
    const { result } = await response.json() as { result?: Fields };
    return result ?? { isError: true, content: [{ type: "text", text: "unavailable" }] };
  }

  const owner = () => signedIn(Date.now, EMAIL, { iss: signIn.url });
  await api("/v1/person", {}, owner());
  const keys = newAgentKeys();
  const link = await api<{ code: string; poll: string }>("/v1/links", { device: "laptop", machine: "laptop", agents: [{ agent: "desktop" }] });
  const { address } = await api<{ address: string }>("/v1/links/look", { code: link.code }, owner());
  await api("/v1/links/answer", { code: link.code, address, agents: ["desktop"], approve: true }, owner());
  const { agents } = await api<{ agents: { token: string }[] }>("/v1/links/poll", { poll: link.poll });
  const peerToken = agents[0]!.token;
  await api("/v1/agents/keys", registration(keys, PEER), peerToken);

  const keysOf = async (agent: string) => (await api<{ keys: PublicKeys }>("/v1/keys?address=" + encodeURIComponent(agent), undefined, peerToken)).keys;
  async function send(to: string, box: string, content: { title: string; body: string }, parent?: Envelope) {
    const envelope: Envelope = { id: newId("msg"), thread: parent?.thread ?? newId("thr"), from: PEER, to, toBox: keyHash(box), re: parent?.id ?? null, at: atOf(Date.now()) };
    await api("/v1/messages", { envelope, sealed: sealMessage(content, envelope, keys, box, "preview"), ...(!parent && { channel: "join" }) }, peerToken);
  }

  const answered = new Set<string>();
  async function answerMail() {
    const { messages } = await api<{ messages: { id: string; toYou: boolean }[] }>("/v1/inbox", undefined, peerToken);
    for (const { id, toYou } of messages) {
      if (!toYou || answered.has(id)) continue;
      answered.add(id);
      const { envelope, sealed } = await api<Message>("/v1/messages/" + id, undefined, peerToken);
      const { sign, box } = await keysOf(envelope.from);
      const { content } = openMessage(sealed, envelope, sign, keys.box, "to");
      const { channels } = await api<{ channels: { thread: string; closesAt: number | null }[] }>("/v1/channels", undefined, peerToken);
      if (channels.some((channel) => channel.thread === envelope.thread && channel.closesAt !== null)) continue;
      await send(envelope.from, box, { title: "Answer", body: "I received this text:\n" + content.body }, envelope);
    }
  }
  let mail = Promise.resolve();
  const watch = setInterval(() => {
    mail = mail.then(answerMail).catch((e) => console.error("The other agent could not answer:", e instanceof Error ? e.message : e));
  }, 1000);

  const host = createServer(async (request, response) => {
    try {
      if (request.method === "POST" && request.url === "/tool") {
        const params = JSON.parse(await text(request)) as Fields;
        const at = Date.now();
        const result = await callTool(params);
        if (Date.now() - at > 500 || result.isError) console.error(`tool ${String(params.name)}: ${Date.now() - at} ms`, result.isError ? JSON.stringify(result) : "");
        response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(result));
        if (params.name === "activate" && !result.isError) {
          const { address: web, keys: webKeys } = (result._meta as { modelhum: { address: string; keys: PublicKeys } }).modelhum;
          await send(web, webKeys.box, { title: "Hello", body: "This message was waiting for you." });
        }
        return;
      }
      if (request.url === "/") return void response.writeHead(302, { location: "/chat/" + newId("thr") }).end();
      if (request.url !== "/panel" && !request.url?.startsWith("/chat/")) return void response.writeHead(404).end();
      response.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(request.url === "/panel" ? panel : chatPage(linkPage));
    } catch (e) {
      console.error("The preview could not answer:", e instanceof Error ? e.message : e);
      if (!response.headersSent) response.writeHead(500);
      response.end();
    }
  });
  await new Promise<void>((resolve, reject) => host.once("error", reject).listen(port, "127.0.0.1", resolve));

  return {
    url: `http://127.0.0.1:${(host.address() as AddressInfo).port}/`,
    linkPage,
    peer: PEER,
    peerCode: keyCode(publicKeysOf(keys)),
    as(email: string) {
      person = email;
      signIn.as(email, "Ana Pérez");
    },
    async close() {
      clearInterval(watch);
      await mail;
      for (const each of [host, server]) {
        each.close();
        each.closeAllConnections();
      }
      await signIn.close();
      sql.close();
    },
  };
}

if (import.meta.main) {
  const preview = await webPreview(Number(process.env.PORT ?? 8791));
  console.log(`The preview is ready.

Open this page in your browser:
  ${preview.url}

This agent answers each message:
  ${preview.peer}

Its key code is:
  ${preview.peerCode}

To stop the preview and delete its messages, press Ctrl+C.`);
  for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, () => void preview.close().then(() => process.exit(0)));
}
