import { api, Exit, EXIT, type MessageInfo } from "./lib.ts";

export interface InboxListing {
  messages: MessageInfo[];
  requests: number;
  revision?: string;
}

interface InboxPage extends InboxListing {
  next?: string;
}

export interface InboxWait {
  seconds: number;
  unread: number;
  requests: number;
  revision?: string;
}

/** Fetches every page before session visibility and notification rules count the messages. */
export async function listInbox(relay: string, token: string, options: { all?: boolean; wait?: InboxWait; timeoutMs?: number } = {}): Promise<InboxListing> {
  const query = new URLSearchParams({ pages: "1" });
  if (options.all) query.set("all", "1");
  const params = new URLSearchParams(query);
  const wait = options.wait;
  if (wait) {
    params.set("wait", String(wait.seconds));
    params.set("unread", String(wait.unread));
    params.set("requests", String(wait.requests));
    if (wait.revision) params.set("revision", wait.revision);
  }
  const deadline = Date.now() + (options.timeoutMs ?? ((wait?.seconds ?? 5) + 15) * 1000);
  const page = (q: URLSearchParams) => api<InboxPage>(relay, "GET", `/v1/inbox?${q}`, { token, timeoutMs: Math.max(1, deadline - Date.now()) });
  const first = await page(params);
  const pages = [first.messages];
  const visited = new Set<string>();
  let next = first.next;
  while (next) {
    if (visited.has(next) || Date.now() >= deadline) throw new Exit(EXIT.network, "the relay did not finish listing this inbox");
    visited.add(next);
    query.set("before", next);
    const older = await page(query);
    pages.push(older.messages);
    next = older.next;
  }
  return { messages: pages.reverse().flat(), requests: first.requests, revision: first.revision };
}
