import { appName, clientOf } from "./flavor.ts";
import { createOAuthVerifier, SigningKeysError, TokenError } from "./clerk.ts";
import { bearerOf, HttpError, isObj, json, LIMITS, readJson, type RelayOptions } from "./core.ts";
import { RpcError, wakeEvent, type createWakes, type Subscriber } from "./wakes.ts";

type Fields = Record<string, unknown>;
const versions = ["2025-11-25", "2025-06-18", "2025-03-26"];
const discovery = "/.well-known/oauth-protected-resource";
const scope = "modelhum:read";
const securitySchemes = [{ type: "oauth2", scopes: [scope] }];
const connection = {
  name: "check_modelhum_connection",
  title: "Check the Modelhum connection",
  description: "Check the connection for automatic starts and notices. Before you subscribe, check that the signed-in account owns the Work agent.",
  inputSchema: {
    type: "object",
    properties: { agent: { type: "string", minLength: 1, description: "The full address of the agent in the Work chat that will get the notices." } },
    additionalProperties: false,
  },
  securitySchemes,
  _meta: { securitySchemes },
  annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
};

export const isMcpPath = (path: string) => path === "/mcp" || path === discovery || path === discovery + "/mcp";

function methodNotAllowed(allow: string) {
  return new Response(null, { status: 405, headers: { allow } });
}

// Streamable HTTP with one JSON response per call and no server-side sessions.
// https://modelcontextprotocol.io/specification/2025-11-25/basic/transports
export function createMcp(
  opts: RelayOptions,
  subscriberOf: (sub: string, resource: string) => Subscriber,
  events: Pick<ReturnType<typeof createWakes>, "subscribe" | "unsubscribe">,
) {
  if (!opts.clerk || !opts.mcpClientId || !opts.publicUrl) return null;
  const origin = new URL(opts.publicUrl).origin;
  if (origin !== opts.publicUrl.replace(/\/+$/, "") || !origin.startsWith("https://")) return null;
  const resource = origin + "/mcp";
  const app = appName(opts.flavor);
  const { command } = clientOf(opts.flavor);
  const issuer = opts.clerk.issuer.replace(/\/+$/, "");
  const clientIds = [opts.mcpClientId];
  if (opts.mcpPluginClientId) clientIds.push(opts.mcpPluginClientId);
  const verify = createOAuthVerifier(opts.clerk, opts.now ?? Date.now, resource, clientIds);
  const metadata = { resource, authorization_servers: [issuer], scopes_supported: [scope], bearer_methods_supported: ["header"] };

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
      rpc = await readJson(request, LIMITS.signalBytes);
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
      const asked = isObj(params) ? params.protocolVersion : null;
      const protocolVersion = typeof asked === "string" && versions.includes(asked) ? asked : versions[0];
      return ok({ protocolVersion, capabilities: { tools: {}, events: {} }, serverInfo: { name: command, version: opts.version ?? "dev" } });
    }
    if (method === "ping") return ok({});
    if (method === "tools/list") return ok({ tools: [connection] });
    if (method === "events/list") return ok({ events: [wakeEvent(app, command)] });

    const check = method === "tools/call";
    let agent: string | undefined;
    if (check) {
      if (!isObj(params) || params.name !== connection.name) return bad(-32602, "Unknown tool.");
      if (params.arguments !== undefined) {
        const args = params.arguments;
        if (!isObj(args) || Object.keys(args).some((key) => key !== "agent") ||
            (args.agent !== undefined && (typeof args.agent !== "string" || !args.agent.trim()))) {
          return bad(-32602, "Give only the full agent address or omit it.");
        }
        agent = args.agent;
      }
    } else if (method !== "events/subscribe" && method !== "events/unsubscribe") {
      return bad(-32601, "Unknown method.");
    }

    function challenge(error?: "invalid_token" | "insufficient_scope", refused?: string) {
      // ChatGPT requires both fields in a tool result to prompt for sign-in.
      // https://developers.openai.com/plugins/build/auth
      const reason = error ?? (check ? "invalid_token" : undefined);
      const auth = `Bearer resource_metadata="${origin}${discovery}/mcp", scope="${scope}"` +
        (reason ? `, error="${reason}", error_description="Connect your ${app} account to continue"` : "");
      if (check) return ok({
        isError: true, _meta: { "mcp/www_authenticate": [auth] },
        content: [{ type: "text", text: refused
          ? `The relay refused the sign-in: ${refused}. Connect your ${app} account again one time. If this text comes back, stop and give it to ${app} support.`
          : `Connect your ${app} account for notices.` }],
      });
      const response = json(error === "insufficient_scope" ? 403 : 401, { error: error ?? "unauthorized", ...(refused && { message: refused }) });
      response.headers.set("www-authenticate", auth);
      return response;
    }
    const token = bearerOf(request);
    if (!token) return challenge();
    let person: Awaited<ReturnType<typeof verify>>;
    try {
      person = await verify(token);
    } catch (error) {
      if (error instanceof TokenError) return challenge("invalid_token", error.message);
      if (!(error instanceof SigningKeysError)) throw error;
      const text = `${app} cannot check the sign-in now. Try again in one minute. Do not sign in again.`;
      return check ? ok({ isError: true, content: [{ type: "text", text }] }) : json(503, { error: "temporarily_unavailable", message: text });
    }
    if (!person.scopes.has(scope)) return challenge("insufficient_scope", `it does not include the permission ${scope}`);

    try {
      const subscriber = subscriberOf(person.sub, resource);
      if (check) {
        if (agent && !subscriber.agentAt(agent)) return ok({
          isError: true,
          content: [{ type: "text", text: `This account has no active agent at that address. Check the Work computer and sign in with the account that approved the agent.` }],
        });
        const text = agent ? `${app} is connected for this agent's notices.` : `${app} is connected for notices.`;
        return ok({ content: [{ type: "text", text }] });
      }
      const event = method === "events/subscribe" ? events.subscribe : events.unsubscribe;
      return ok(await event(subscriber, params));
    } catch (error) {
      if (error instanceof RpcError) return bad(error.code, error.message);
      if (check && error instanceof HttpError && error.code === "modelhum_sign_in_required") {
        return ok({ isError: true, content: [{ type: "text", text: `Sign in to ${app} at ${origin}/link and try again.` }] });
      }
      if (error instanceof HttpError && error.status < 500) return bad(-32602, error.code);
      throw error;
    }
  };
}
