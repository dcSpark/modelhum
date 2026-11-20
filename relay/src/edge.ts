import { agentHashOf, base64urlBytes, bearerOf, checkProtocol, HttpError, json, pathOf, readJson, replyOf, sendIn, type Core, type Reply } from "./core.ts";

/** The one way in to the relay on both hosts. On Cloudflare it runs in the Worker, in front of the core in the Durable Object. */
export interface Edge {
  handle(request: Request, from?: string): Promise<Response>;
  cleanup(): Promise<void>;
}

export function createEdge(core: Core): Edge {
  async function send(request: Request): Promise<Reply> {
    const bearer = bearerOf(request);
    checkProtocol(request, bearer);
    const agentHash = await agentHashOf(bearer);
    let parsed: ReturnType<typeof sendIn>;
    try {
      parsed = sendIn(await readJson(request));
    } catch (e) {
      if (!(e instanceof HttpError)) throw e;
      return (await core.confirm(agentHash)) ?? replyOf(e);
    }
    return core.send(agentHash, { ...parsed, bytes: base64urlBytes(parsed.sealed.text) });
  }

  return {
    async handle(request, from) {
      try {
        if (request.method === "POST" && pathOf(new URL(request.url)) === "/v1/messages") {
          const reply = await send(request);
          return json(reply.status, reply.body);
        }
        return await core.handle(request, from);
      } catch (e) {
        const reply = replyOf(e);
        return json(reply.status, reply.body);
      }
    },
    cleanup: () => core.cleanup(),
  };
}
