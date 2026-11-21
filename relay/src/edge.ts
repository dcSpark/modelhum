import { agentHashOf, base64urlBytes, bearerOf, checkProtocol, HttpError, json, noToken, pathOf, readJson, replyOf, sendIn, unknownToken, type AccountId, type Directory, type Mailbox, type Reply } from "./core.ts";

export interface Edge {
  handle(request: Request, from?: string): Promise<Response>;
}

/** What the edge asks of a mailbox: an agent's own requests. */
export interface AgentMailboxes {
  of(account: AccountId): Pick<Mailbox, "handle" | "send">;
}

const MAILBOX_ROUTES = /^(?:GET \/v1\/(?:me|agents|contacts|keys|inbox|inbox\/socket|sent|channels|messages\/[A-Za-z0-9_]+)|POST \/v1\/(?:messages|channels\/close|messages\/[A-Za-z0-9_]+\/read))$/;

/**
 * The routing rule. What an agent asks of its own messages, channels, agents, contacts and keys
 * goes to its mailbox. Everything else goes to the directory: a request that changes who exists,
 * every request with the person's sign-in, and every request without a token. GET /v1/agents and
 * GET /v1/contacts are the person's too.
 */
const askedBy = (method: string, path: string): "agent" | "agent or person" | null =>
  !MAILBOX_ROUTES.test(`${method} ${path}`) ? null : method === "GET" && (path === "/v1/agents" || path === "/v1/contacts") ? "agent or person" : "agent";

/** How many tokens the edge remembers the account of. */
const REMEMBERED_TOKENS = 10_000;

/** The header in which a client may name its account, so that the edge asks the directory nothing (rule S-5). */
export const ACCOUNT_HEADER = "handoff-account";

const ACCOUNT_ID = /^acc_[0-9A-HJKMNP-TV-Z]{26}$/;

function namedAccount(request: Request): AccountId | null {
  const named = request.headers.get(ACCOUNT_HEADER);
  return named !== null && ACCOUNT_ID.test(named) ? (named as AccountId) : null;
}

export function createEdge(directory: Directory, mailboxes: AgentMailboxes): Edge {
  const accounts = new Map<string, AccountId>();
  const remember = (tokenHash: string, account: AccountId) => {
    accounts.delete(tokenHash);
    if (accounts.size >= REMEMBERED_TOKENS) accounts.delete(accounts.keys().next().value!);
    accounts.set(tokenHash, account);
  };

  /**
   * Asks the mailbox of the account that a token belongs to. The edge takes that account from its
   * memory, else from the account that the client named, else from the directory, and remembers
   * it. The mailbox's check of the token decides: a mailbox that does not know the token makes the
   * edge forget the account and ask the directory, once (rule S-5).
   */
  async function inMailbox<T>(
    tokenHash: string, named: AccountId | null, ask: (mailbox: Pick<Mailbox, "handle" | "send">, again: boolean) => Promise<T>, refused: (answer: T) => boolean, unknown: () => T,
  ): Promise<T> {
    const guessed = accounts.get(tokenHash) ?? named;
    const account = guessed ?? (await directory.whose(tokenHash));
    if (account === null) return unknown();
    const answer = await ask(mailboxes.of(account), false);
    if (!refused(answer)) {
      remember(tokenHash, account);
      return answer;
    }
    accounts.delete(tokenHash);
    const now = guessed === null ? null : await directory.whose(tokenHash);
    if (now === null) return answer;
    const again = await ask(mailboxes.of(now), true);
    if (!refused(again)) remember(tokenHash, now);
    return again;
  }

  async function send(request: Request, tokenHash: string): Promise<Reply> {
    let parsed: ReturnType<typeof sendIn>;
    try {
      parsed = sendIn(await readJson(request));
    } catch (e) {
      if (!(e instanceof HttpError)) throw e;
      // Not from memory: a token that the edge remembers can be gone since, and its 401 comes first.
      return replyOf((await directory.whose(tokenHash)) === null ? unknownToken() : e);
    }
    const outgoing = { ...parsed, bytes: base64urlBytes(parsed.sealed.text) };
    return inMailbox(tokenHash, namedAccount(request), (mailbox) => mailbox.send(tokenHash, outgoing), (reply) => reply.status === 401, () => replyOf(unknownToken()));
  }

  function toMailbox(request: Request, tokenHash: string): Promise<Response> {
    const named = namedAccount(request);
    const spare = accounts.has(tokenHash) || named !== null ? request.clone() : null;
    return inMailbox(
      tokenHash,
      named,
      (mailbox, again) => mailbox.handle(again && spare ? spare : request, tokenHash),
      (response) => response.status === 401,
      () => {
        const reply = replyOf(unknownToken());
        return json(reply.status, reply.body);
      },
    );
  }

  return {
    async handle(request, from) {
      try {
        const path = pathOf(new URL(request.url));
        const by = askedBy(request.method, path);
        if (by === null) return await directory.handle(request, from);
        const bearer = bearerOf(request);
        checkProtocol(request, bearer);
        const tokenHash = await agentHashOf(bearer);
        if (tokenHash === null) {
          if (by === "agent or person") return await directory.handle(request, from);
          throw noToken();
        }
        if (request.method === "POST" && path === "/v1/messages") {
          const reply = await send(request, tokenHash);
          return json(reply.status, reply.body);
        }
        return await toMailbox(request, tokenHash);
      } catch (e) {
        const reply = replyOf(e);
        return json(reply.status, reply.body);
      }
    },
  };
}
