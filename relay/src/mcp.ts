import { createOAuthVerifier } from "./clerk.ts";
import { bearerOf, HttpError, json, LIMITS, readJson, type RelayOptions } from "./core.ts";
import { isObject, operations, toolSchema, validArguments, type Operation, type Proof, type SignedOperation } from "./mcp-wire.ts";

type Fields = Record<string, unknown>;
const versions = ["2025-11-25", "2025-06-18", "2025-03-26"];
const discovery = "/.well-known/oauth-protected-resource";
const names = Object.keys(operations) as Operation[];
const scopes = [...new Set(names.map((name) => operations[name].scope))];

const tools = names.map((name) => {
  const { scope, description, read } = operations[name];
  const securitySchemes = [{ type: "oauth2", scopes: [scope] }];
  return {
    name, description, inputSchema: toolSchema(name), securitySchemes, _meta: { securitySchemes },
    annotations: { readOnlyHint: read, destructiveHint: name === "close_channel", openWorldHint: name === "deliver_sealed" },
  };
});

export const isMcpPath = (path: string) => path === "/mcp" || path === discovery || path === discovery + "/mcp";
export type SignedCall = Proof & { signature: string };
export type McpCall = { sub: string; resource: string; from: string | null } & (
  | { name: "identity" }
  | { name: SignedOperation; args: SignedCall }
);

function methodNotAllowed(allow: string) {
  return new Response(null, { status: 405, headers: { allow } });
}

// Streamable HTTP with one JSON response per call and no server-side sessions.
// https://modelcontextprotocol.io/specification/2025-11-25/basic/transports
export function createMcp(opts: RelayOptions, execute: (call: McpCall) => Promise<Fields>) {
  if (!opts.clerk || !opts.mcpClientId || !opts.publicUrl) return null;
  const origin = new URL(opts.publicUrl).origin;
  if (origin !== opts.publicUrl.replace(/\/+$/, "") || !origin.startsWith("https://")) return null;
  const resource = origin + "/mcp";
  const issuer = opts.clerk.issuer.replace(/\/+$/, "");
  const verify = createOAuthVerifier(opts.clerk, opts.now ?? Date.now, resource, opts.mcpClientId);
  const metadata = { resource, authorization_servers: [issuer], scopes_supported: scopes, bearer_methods_supported: ["header"] };

  function challenge(scope: string, error?: "invalid_token" | "insufficient_scope") {
    const auth = `Bearer resource_metadata="${origin}${discovery}/mcp", scope="${scope}"` + (error ? `, error="${error}"` : "");
    const response = json(error === "insufficient_scope" ? 403 : 401, { error: error ?? "unauthorized" });
    response.headers.set("www-authenticate", auth);
    return response;
  }

  return async (request: Request, from: string | null): Promise<Response> => {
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
    if (method === "initialize") {
      const asked = isObject(params) ? params.protocolVersion : null;
      const protocolVersion = typeof asked === "string" && versions.includes(asked) ? asked : versions[0];
      return ok({ protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "modelhum", version: opts.version ?? "dev" } });
    }
    if (method === "ping") return ok({});
    if (method === "tools/list") return ok({ tools });
    if (method !== "tools/call") return bad(-32601, "Unknown method.");
    const name = isObject(params) && names.find((n) => n === params.name);
    if (!name) return bad(-32602, "Unknown tool.");
    const { scope } = operations[name];
    const token = bearerOf(request);
    if (!token) return challenge(scope);
    const person = await verify(token).catch(() => null);
    if (!person) return challenge(scope, "invalid_token");
    if (!person.scopes.has(scope)) return challenge(scope, "insufficient_scope");
    const args = params.arguments ?? {};
    if (!validArguments(name, args)) return bad(-32602, "Invalid tool arguments.");
    const context = { sub: person.sub, resource, from };
    try {
      const result = await execute(name === "identity" ? { ...context, name } : { ...context, name, args: args as SignedCall });
      return ok({ content: [{ type: "text", text: "Modelhum completed the request." }], _meta: { modelhum: result } });
    } catch (error) {
      const code = error instanceof HttpError ? error.code : "unavailable";
      return ok({ isError: true, content: [{ type: "text", text: code }] });
    }
  };
}
