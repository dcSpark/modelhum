import { appName, clientOf } from "./flavor.ts";
import { createOAuthVerifier } from "./clerk.ts";
import { bearerOf, HttpError, json, LIMITS, readJson, sha256Hex, type RelayOptions } from "./core.ts";
import { isObject, operations, toolSchema, validArguments, type Operation, type Proof, type SignedOperation } from "./mcp-wire.ts";
import { RpcError, wakeEvent } from "./wakes.ts";

type Fields = Record<string, unknown>;
const versions = ["2025-11-25", "2025-06-18", "2025-03-26"];
const discovery = "/.well-known/oauth-protected-resource";
const names = Object.keys(operations) as Operation[];
const scopes = [...new Set(names.map((name) => operations[name].scope))];
const EVENT_SCOPE = operations.inbox.scope;
const REACHES_OTHERS: Operation[] = ["inbox", "deliver_sealed", "mark_read", "close_channel"];

const privateTools = names.map((name) => {
  const { scope, description, read } = operations[name];
  const securitySchemes = [{ type: "oauth2", scopes: [scope] }];
  const reaches = REACHES_OTHERS.includes(name);
  return {
    name, description, inputSchema: toolSchema(name), securitySchemes,
    _meta: {
      securitySchemes, ui: { visibility: ["app"] },
      "openai/visibility": "private", "openai/widgetAccessible": true,
    },
    annotations: { readOnlyHint: read, destructiveHint: reaches, openWorldHint: reaches },
  };
});

export const isMcpPath = (path: string) => path === "/mcp" || path === discovery || path === discovery + "/mcp";
export type SignedCall = Proof & { signature: string };
export type McpCall = { sub: string; resource: string } & (
  | { name: "identity" }
  | { name: SignedOperation; args: SignedCall }
);

function methodNotAllowed(allow: string) {
  return new Response(null, { status: 405, headers: { allow } });
}

type Subscription = (sub: string, resource: string, params: unknown) => Promise<Fields>;

// Streamable HTTP with one JSON response per call and no server-side sessions.
// https://modelcontextprotocol.io/specification/2025-11-25/basic/transports
export function createMcp(opts: RelayOptions, execute: (call: McpCall) => Promise<Fields>, events: { subscribe: Subscription; unsubscribe: Subscription }) {
  if (!opts.clerk || !opts.mcpClientId || !opts.mcpUi || !opts.publicUrl) return null;
  const origin = new URL(opts.publicUrl).origin;
  if (origin !== opts.publicUrl.replace(/\/+$/, "") || !origin.startsWith("https://")) return null;
  const resource = origin + "/mcp";
  const app = appName(opts.flavor);
  const { command } = clientOf(opts.flavor);
  const uri = `ui://${command}/inbox-v1.html`;
  const ui = { uri, name: app + " inbox", mimeType: "text/html;profile=mcp-app" };
  const securitySchemes = [{ type: "oauth2", scopes }];
  const launch = {
    name: "open_modelhum", title: "Open " + app,
    description: "Open the " + app + " panel to link this browser, read or send encrypted direct messages, reply and manage channels.",
    inputSchema: toolSchema("identity"), securitySchemes,
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    _meta: {
      securitySchemes, ui: { resourceUri: uri, visibility: ["model"] },
      "openai/outputTemplate": uri,
    },
  };
  const widget = {
    ...ui, text: opts.mcpUi,
    _meta: {
      ui: { domain: origin, prefersBorder: true, csp: { connectDomains: [], resourceDomains: [] } },
      "openai/widgetCSP": { connect_domains: [], resource_domains: [], redirect_domains: [origin] },
    },
  };
  const issuer = opts.clerk.issuer.replace(/\/+$/, "");
  const clientIds = [opts.mcpClientId];
  if (opts.mcpPluginClientId) clientIds.push(opts.mcpPluginClientId);
  const verify = createOAuthVerifier(opts.clerk, opts.now ?? Date.now, resource, clientIds);
  const metadata = { resource, authorization_servers: [issuer], scopes_supported: scopes, bearer_methods_supported: ["header"] };

  return async (request: Request): Promise<Response> => {
    const url = new URL(request.url);
    if (url.search) return json(400, { error: "invalid_request" });
    if (url.pathname !== "/mcp") return request.method === "GET" ? json(200, metadata) : methodNotAllowed("GET");
    const source = request.headers.get("origin");
    if (source !== null && source !== origin && source !== "https://chatgpt.com") return json(403, { error: "invalid_origin" });
    if (request.method !== "POST") return methodNotAllowed("POST");
    if (request.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() !== "application/json") return json(415, { error: "invalid_media_type" });
    const version = request.headers.get("mcp-protocol-version");
    if (version && !versions.includes(version)) return json(400, { error: "unsupported_version" });

    let rpc: Fields;
    try {
      rpc = await readJson(request, LIMITS.mcpBytes);
    } catch (e) {
      return json(e instanceof HttpError ? e.status : 400, { jsonrpc: "2.0", id: null, error: { code: -32700, message: "Invalid JSON." } });
    }
    const { method, params, id } = rpc;
    const bad = (code: number, message: string) => json(200, { jsonrpc: "2.0", id, error: { code, message } });
    const ok = (result: Fields) => json(200, { jsonrpc: "2.0", id, result });
    if (id === undefined && rpc.jsonrpc === "2.0" && typeof method === "string" && method.startsWith("notifications/")) return new Response(null, { status: 202 });
    if (rpc.jsonrpc !== "2.0" || typeof method !== "string" || !(typeof id === "string" || Number.isSafeInteger(id))) {
      return json(400, { jsonrpc: "2.0", id: null, error: { code: -32600, message: "Invalid request." } });
    }
    async function personFor(required: readonly string[], opening: boolean) {
      const scope = required.join(" ");
      function challenge(error?: "invalid_token" | "insufficient_scope") {
        // ChatGPT uses the tool result for account linking, and needs both error fields there, also without a token:
        // https://developers.openai.com/plugins/build/auth
        const reason = error ?? (opening ? "invalid_token" : undefined);
        const auth = `Bearer resource_metadata="${origin}${discovery}/mcp", scope="${scope}"` +
          (reason ? `, error="${reason}", error_description="Connect your ${app} account to continue"` : "");
        if (opening) return ok({
          isError: true, _meta: { "mcp/www_authenticate": [auth] },
          content: [{ type: "text", text: "Connect your Modelhum account to open the inbox." }],
        });
        const response = json(error === "insufficient_scope" ? 403 : 401, { error: error ?? "unauthorized" });
        response.headers.set("www-authenticate", auth);
        return response;
      }
      const token = bearerOf(request);
      if (!token) return challenge();
      const person = await verify(token).catch(() => null);
      if (!person) return challenge("invalid_token");
      if (!required.every((s) => person.scopes.has(s))) return challenge("insufficient_scope");
      return person;
    }
    if (method === "initialize") {
      const asked = isObject(params) ? params.protocolVersion : null;
      const protocolVersion = typeof asked === "string" && versions.includes(asked) ? asked : versions[0];
      return ok({ protocolVersion, capabilities: { tools: {}, resources: {}, events: {} }, serverInfo: { name: command, version: opts.version ?? "dev" } });
    }
    if (method === "ping") return ok({});
    if (method === "resources/list") return ok({ resources: [ui] });
    if (method === "resources/templates/list") return ok({ resourceTemplates: [] });
    if (method === "resources/read") {
      if (!isObject(params) || params.uri !== uri) return bad(-32002, "Unknown resource.");
      return ok({ contents: [widget] });
    }
    if (method === "tools/list") return ok({ tools: [launch, ...privateTools] });
    if (method === "events/list") return ok({ events: [wakeEvent(app, command)] });
    const event = method === "events/subscribe" ? events.subscribe : method === "events/unsubscribe" ? events.unsubscribe : null;
    if (event) {
      const person = await personFor([EVENT_SCOPE], false);
      if (person instanceof Response) return person;
      try {
        return ok(await event(person.sub, resource, params));
      } catch (error) {
        if (error instanceof RpcError) return bad(error.code, error.message);
        if (error instanceof HttpError && error.status < 500) return bad(-32602, error.code);
        throw error;
      }
    }
    if (method !== "tools/call") return bad(-32601, "Unknown method.");
    if (!isObject(params)) return bad(-32602, "Missing tool.");
    const opening = params.name === launch.name;
    const name = opening ? "identity" : names.find((n) => n === params.name);
    if (!name) return bad(-32602, "Unknown tool.");
    const person = await personFor(opening ? scopes : [operations[name].scope], opening);
    if (person instanceof Response) return person;
    const args = params.arguments ?? {};
    if (!validArguments(name, args)) return bad(-32602, "Invalid tool arguments.");
    const context = { sub: person.sub, resource };
    try {
      const result = await execute(name === "identity" ? { ...context, name } : { ...context, name, args: args as SignedCall });
      if (opening) {
        result.app = app;
        const session = isObject(params._meta) && params._meta["openai/session"];
        if (typeof session === "string" && session) result.chat = await sha256Hex(JSON.stringify([resource, result.account, session]));
      }
      const text = opening ? "Open the " + app + " panel to continue." : "Modelhum completed the request.";
      return ok({ content: [{ type: "text", text }], _meta: { modelhum: result } });
    } catch (error) {
      const code = error instanceof HttpError ? error.code : "unavailable";
      if (opening && code === "modelhum_sign_in_required") {
        const page = origin + "/link";
        return ok({
          isError: true, content: [{ type: "text", text: `Sign in to ${app} at ${page} first. Then open the panel again.` }],
          _meta: { modelhum: { app, error: code, page } },
        });
      }
      return ok({ isError: true, content: [{ type: "text", text: code }] });
    }
  };
}
