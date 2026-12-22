import {
  agentHashOf, bearerOf, checkProtocol, HttpError, json, LIMITS, noToken, notAWebSocket, pathOf, readJson, readText, replyOf, ROOM_ROUTES,
  sendIn, signedRoomMembershipIn, SOCKET_PATH, THREAD_ID, unknownToken,
  type AccountId, type Directory, type Mailbox, type Outgoing, type Reply, type RoomCaller, type Rooms,
} from "./core.ts";
import { FILE_PATH, type FileStorage } from "./files.ts";

export interface Edge {
  handle(request: Request, from?: string): Promise<Response>;
  /** A watcher's socket request. Only a host's upgrade path calls it, since only the host knows that the request is a WebSocket upgrade (rule S-12). */
  watch(request: Request): Promise<Response>;
}

type AgentMailbox = Pick<Mailbox, "handle" | "knows" | "callerOf" | "send" | "watch">;

export interface AgentMailboxes {
  of(account: AccountId): AgentMailbox;
}

const MAILBOX_ROUTES = /^(?:GET \/v1\/(?:me|agents|contacts|keys|inbox|grok-webhook|sent|channels|messages\/[A-Za-z0-9_]+)|POST \/v1\/(?:inbox\/signal|grok-webhook|messages|channels\/close|messages\/[A-Za-z0-9_]+\/read))$/;

const askedBy = (method: string, path: string): "agent" | "agent or person" | null =>
  !MAILBOX_ROUTES.test(`${method} ${path}`) ? null : method === "GET" && (path === "/v1/agents" || path === "/v1/contacts") ? "agent or person" : "agent";

const REMEMBERED_TOKENS = 10_000;

/** The header in which a client may name its account, so that the edge asks the directory nothing (rule S-5). */
export const ACCOUNT_HEADER = "modelhum-account";

const ACCOUNT_ID = /^acc_[0-9A-HJKMNP-TV-Z]{26}$/;

function namedAccount(request: Request): AccountId | null {
  const named = request.headers.get(ACCOUNT_HEADER);
  return named !== null && ACCOUNT_ID.test(named) ? (named as AccountId) : null;
}

const unknownTokenResponse = () => {
  const reply = replyOf(unknownToken());
  return json(reply.status, reply.body);
};

export function createEdge(directory: Directory, mailboxes: AgentMailboxes, rooms?: Rooms, files?: FileStorage): Edge {
  const accounts = new Map<string, AccountId>();
  const remember = (tokenHash: string, account: AccountId) => {
    accounts.delete(tokenHash);
    if (accounts.size >= REMEMBERED_TOKENS) accounts.delete(accounts.keys().next().value!);
    accounts.set(tokenHash, account);
  };
  const fromMemory = (tokenHash: string): AccountId | null => accounts.get(tokenHash) ?? null;

  type Ask<T> = (mailbox: AgentMailbox, again: boolean) => Promise<T>;

  /** The second ask, after the mailbox of a remembered or named account refused the token: the directory's account, asked once (rule S-5). */
  async function askAgainAfterRefusal<T>(tokenHash: string, ask: Ask<T>, refused: (answer: T) => boolean, refusal: T): Promise<T> {
    const account = await directory.whose(tokenHash);
    if (account === null) return refusal;
    const again = await ask(mailboxes.of(account), true);
    if (!refused(again)) remember(tokenHash, account);
    return again;
  }

  /** Asks the mailbox of a token's account: from memory, else the one that the client named, else the directory's. The mailbox's check of the token decides. */
  async function inMailbox<T>(tokenHash: string, named: AccountId | null, ask: Ask<T>, refused: (answer: T) => boolean, unknown: () => T): Promise<T> {
    const guessed = fromMemory(tokenHash) ?? named;
    const account = guessed ?? (await directory.whose(tokenHash));
    if (account === null) return unknown();
    const answer = await ask(mailboxes.of(account), false);
    if (!refused(answer)) {
      remember(tokenHash, account);
      return answer;
    }
    accounts.delete(tokenHash);
    return guessed === null ? answer : askAgainAfterRefusal(tokenHash, ask, refused, answer);
  }

  const tokenRefused = (reply: Reply) => reply.status === 401;
  const unknownTokenReply = () => replyOf(unknownToken());

  /** The answer to a send whose body is wrong. A token that the relay does not know is refused first, and the mailbox decides that as for any send. */
  function badSendReply(tokenHash: string, named: AccountId | null, error: HttpError): Promise<Reply> {
    return inMailbox(tokenHash, named, async (mailbox) => ((await mailbox.knows(tokenHash)) ? replyOf(error) : unknownTokenReply()), tokenRefused, unknownTokenReply);
  }

  async function send(request: Request, tokenHash: string): Promise<Reply> {
    const named = namedAccount(request);
    let parsed: Outgoing;
    try {
      parsed = sendIn(await readJson(request));
    } catch (e) {
      if (!(e instanceof HttpError)) throw e;
      return badSendReply(tokenHash, named, e);
    }
    return inMailbox(tokenHash, named, (mailbox) => mailbox.send(tokenHash, parsed), tokenRefused, unknownTokenReply);
  }

  function toMailbox(request: Request, tokenHash: string, call: (mailbox: Pick<Mailbox, "handle" | "watch">, request: Request) => Promise<Response>): Promise<Response> {
    const named = namedAccount(request);
    const spare = accounts.has(tokenHash) || named !== null ? request.clone() : null;
    return inMailbox(tokenHash, named, (mailbox, again) => call(mailbox, again && spare ? spare : request), (response) => response.status === 401, unknownTokenResponse);
  }

  const answered = async (work: () => Promise<Response>): Promise<Response> => {
    try {
      return await work();
    } catch (e) {
      const reply = replyOf(e);
      return json(reply.status, reply.body);
    }
  };

  function callerFor(request: Request, tokenHash: string) {
    return inMailbox<RoomCaller | null>(
      tokenHash,
      namedAccount(request),
      (mailbox) => mailbox.callerOf(tokenHash),
      (found) => found === null,
      () => null,
    );
  }

  async function toRoom(request: Request, path: string, caller: RoomCaller): Promise<Response> {
    if (!rooms) throw new HttpError(404, "not_found");
    if (request.method === "POST" && path === "/v1/rooms") {
      const body = await readJson(request, LIMITS.roomRequestBytes);
      const roomId = signedRoomMembershipIn(body.membership).body.room;
      const forwarded = new Request(request.url, { method: request.method, headers: request.headers, body: JSON.stringify(body) });
      return rooms.of(roomId).handle(forwarded, caller);
    }

    const roomId = path.slice("/v1/rooms/".length).split("/")[0] ?? "";
    if (!THREAD_ID.test(roomId)) throw new HttpError(404, "no_such_room");
    return rooms.of(roomId).handle(request, caller);
  }

  return {
    handle: (request, from) =>
      answered(async () => {
        const path = pathOf(new URL(request.url));
        if (path === SOCKET_PATH) throw notAWebSocket();
        if (path === FILE_PATH || ROOM_ROUTES.test(`${request.method} ${path}`)) {
          const bearer = bearerOf(request);
          checkProtocol(request, bearer);
          const tokenHash = await agentHashOf(bearer);
          if (tokenHash === null) throw noToken();
          const caller = await callerFor(request, tokenHash);
          if (caller === null) return unknownTokenResponse();
          if (path !== FILE_PATH) return toRoom(request, path, caller);
          if (!files) throw new HttpError(501, "files_unavailable");
          if (request.method === "POST") return files.upload(request);
          if (request.method === "GET") return files.download(request);
          throw new HttpError(405, "method_not_allowed");
        }
        const by = askedBy(request.method, path);
        if (by === null) return directory.handle(request, from);
        const bearer = bearerOf(request);
        checkProtocol(request, bearer);
        const tokenHash = await agentHashOf(bearer);
        if (tokenHash === null) {
          if (by === "agent or person") return directory.handle(request, from);
          throw noToken();
        }
        if (request.method === "POST" && path === "/v1/messages") {
          const reply = await send(request, tokenHash);
          return json(reply.status, reply.body);
        }
        if (request.method === "POST" && path === "/v1/inbox/signal") {
          const body = await readText(request, LIMITS.signalBytes);
          const forward = () => new Request(request.url, { method: "POST", headers: request.headers, body });
          return inMailbox(tokenHash, namedAccount(request), (mailbox) => mailbox.handle(forward(), tokenHash), (response) => response.status === 401, unknownTokenResponse);
        }
        return toMailbox(request, tokenHash, (mailbox, asked) => mailbox.handle(asked, tokenHash));
      }),
    watch: (request) =>
      answered(async () => {
        const bearer = bearerOf(request);
        checkProtocol(request, bearer);
        const tokenHash = await agentHashOf(bearer);
        if (tokenHash === null) throw noToken();
        return toMailbox(request, tokenHash, (mailbox, asked) => mailbox.watch(asked, tokenHash));
      }),
  };
}
