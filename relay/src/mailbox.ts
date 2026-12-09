import {
  agentsView, CLEANUP_INTERVAL_MS, contactsView, DAY, fullAddress, fullAddressIn, HttpError, internalError, json, keysOf, LIMITS, meView, notAContact, notAWebSocket, OUTBOX_SCHEMA, outboxOn, parseAddress, pathOf,
  postWebhook, reached, readJson, replyOf, olderRelayLeft, SOCKET_PATH, SOCKET_REFUSED, unknownToken, webhookIn, type AccountFacts, type AccountId, type Address, type CallWebhook, type ChannelPeerInfo, type ChannelPeersResult, type Contact, type Delivery,
  type Envelope, type FormerAgent, type Copy, type Mailbox, type Mailboxes, type OutboxEntry, type Outgoing, type OwnAgent, type PublicAgent, type PublicKeys,
  type Receipt, type Refusal, type Reply, type RoomRef, type Sealed, type Sql, type WakeNoLaterThan, type Watcher, type Watchers,
} from "./core.ts";

const MESSAGES_TABLE = `CREATE TABLE IF NOT EXISTS messages (
     owner TEXT, id TEXT NOT NULL, thread TEXT NOT NULL, from_account TEXT NOT NULL, to_account TEXT NOT NULL,
     title TEXT NOT NULL, body TEXT NOT NULL, re TEXT, bytes INTEGER NOT NULL,
     created_at INTEGER NOT NULL, delivered_at INTEGER, read_at INTEGER,
     from_agent TEXT, to_agent TEXT, sealed TEXT, envelope TEXT, undelivered TEXT,
     PRIMARY KEY (owner, id))`;

const MESSAGE_COLUMNS = "id, thread, from_account, to_account, title, body, re, bytes, created_at, delivered_at, read_at, from_agent, to_agent, sealed, envelope";

const ROUTES_TABLE = `CREATE TABLE IF NOT EXISTS channel_routes (
     owner TEXT NOT NULL, thread TEXT NOT NULL, first_agent TEXT NOT NULL, second_agent TEXT NOT NULL, closes_at INTEGER, peer TEXT,
     by_join INTEGER NOT NULL DEFAULT 1,
     PRIMARY KEY (owner, thread))`;

const ROOM_REFS_TABLE = `CREATE TABLE IF NOT EXISTS room_refs (
     owner TEXT NOT NULL, thread TEXT NOT NULL, last_seq INTEGER NOT NULL, closes_at INTEGER, updated_at INTEGER NOT NULL,
     members_count INTEGER NOT NULL, mode TEXT NOT NULL, promoted INTEGER NOT NULL DEFAULT 0,
     agents_json TEXT NOT NULL, reads_json TEXT NOT NULL DEFAULT '{}',
     pending_joins INTEGER NOT NULL DEFAULT 0, latest_join TEXT, admins_json TEXT,
     PRIMARY KEY (owner, thread))`;

const MAILBOX_SCHEMA = [
  `CREATE INDEX IF NOT EXISTS messages_inbox ON messages (owner, to_account, read_at, created_at)`,
  `CREATE INDEX IF NOT EXISTS messages_sent ON messages (owner, from_account, created_at)`,
  `CREATE INDEX IF NOT EXISTS messages_threads ON messages (owner, thread)`,
  // The mail that legacyMail gives to the default agent. With (owner, to_account) as its only columns, SQLite's planner
  // chose messages_inbox for that update, which reads each unread message of the account. The test of rule S-11 measures it.
  `CREATE INDEX IF NOT EXISTS messages_unassigned ON messages (owner, to_account, to_agent, read_at) WHERE to_agent IS NULL AND read_at IS NULL`,
  `CREATE TABLE IF NOT EXISTS copies (owner TEXT PRIMARY KEY, version INTEGER NOT NULL, copy TEXT NOT NULL)`,
  ROOM_REFS_TABLE,
  ...OUTBOX_SCHEMA,
  `CREATE TABLE IF NOT EXISTS webhooks (
     owner TEXT NOT NULL, agent TEXT NOT NULL, url TEXT NOT NULL, authorization TEXT,
     told TEXT NOT NULL DEFAULT '{}', sent_at INTEGER NOT NULL DEFAULT 0, tries INTEGER NOT NULL DEFAULT 0, due_at INTEGER, last_status INTEGER,
     PRIMARY KEY (owner, agent))`,
];

interface WebhookRow {
  agent: string;
  url: string;
  authorization: string | null;
  told: string;
  sent_at: number;
  tries: number;
  due_at: number | null;
  last_status: number | null;
}

/** The unread mail that a webhook was told of: the newest direct message, and the last message of each group with unread ones. */
interface Told {
  at: number;
  unread: number;
  rooms: Record<string, number>;
}

const isNews = (now: Told, told: Partial<Told>): boolean =>
  now.at > (told.at ?? 0) ||
  (now.at === told.at && now.unread > (told.unread ?? 0)) ||
  Object.entries(now.rooms).some(([thread, seq]) => seq > (told.rooms?.[thread] ?? 0));

interface RoomRefRow {
  thread: string;
  last_seq: number;
  closes_at: number | null;
  updated_at: number;
  members_count: number;
  mode: string;
  promoted: number;
  agents_json: string;
  reads_json: string;
  pending_joins: number;
  latest_join: string | null;
  admins_json: string | null;
}

interface MessageRow {
  owner: string;
  id: string;
  thread: string;
  from_account: string;
  to_account: string;
  from_agent: string | null;
  to_agent: string | null;
  title: string;
  body: string;
  sealed: string | null;
  envelope: string | null;
  re: string | null;
  bytes: number;
  created_at: number;
  delivered_at: number | null;
  read_at: number | null;
  undelivered: string | null;
}

interface RouteRow {
  first_agent: string;
  second_agent: string;
  closes_at: number | null;
  peer: AccountId | typeof NO_PEER;
  /**
   * 1 for a channel that a send with channel "join" opened, as each channel before this column was.
   * A message lists only those as on a channel, so a client that reads that word keeps the
   * conversations that it wrote as plain messages (rule A-14).
   */
  by_join: 0 | 1;
}

type Participants = Pick<MessageRow, "from_account" | "from_agent" | "to_account" | "to_agent">;

// A message read before devices may still belong to its recipient account as a whole.
const addressedTo = (row: Participants, account: string, agent: string) =>
  row.to_account === account && (row.to_agent === agent || row.to_agent === null);

function replyTarget(parent: Participants, account: string, agent: string): { account: string; agent: string | null } | null {
  if (parent.from_account === account && parent.from_agent === agent) return { account: parent.to_account, agent: parent.to_agent };
  if (addressedTo(parent, account, agent)) return { account: parent.from_account, agent: parent.from_agent };
  return null;
}

const ID_RE = /^(?:acc|req|msg|thr)_[0-9A-HJKMNP-TV-Z]{26}$/;

/** Why a record's message reaches nobody, as its undelivered column holds it. */
const UNDELIVERED = {
  agentRemoved: "agent_removed",
  /** The code with which the reader's mailbox refused a delivery that was tried again. */
  refusedAs: (refusal: Refusal) => String(refusal.body.error ?? refusal.status),
} as const;

/** The peer of a channel's route when both its agents are the owner's. */
const NO_PEER = null;

type Taken = { stored: true; reply: Reply; waiting: OutboxEntry | null } | { stored: false; lateRefusal: HttpError; delivery: Delivery };

type Admission = { stored: false; me: AccountFacts; agent: PublicAgent } | { stored: true };

interface Known {
  copy: Copy;
  byToken: Map<string, OwnAgent>;
  contacts: Map<string, Contact>;
  byEmail: Map<string, Contact>;
  agents: Map<string, { account: AccountFacts } & ({ here: true; agent: PublicAgent } | { here: false; agent: FormerAgent })>;
}

function knowing(copy: Copy): Known {
  const agents: Known["agents"] = new Map();
  const add = (account: AccountFacts, here: PublicAgent[], gone: FormerAgent[]) => {
    for (const agent of gone) agents.set(agent.id, { account, here: false, agent });
    for (const agent of here) agents.set(agent.id, { account, here: true, agent });
  };
  add(copy.account, copy.agents, copy.former);
  for (const contact of copy.contacts) add(contact.account, contact.agents, contact.former);
  return {
    copy,
    byToken: new Map(copy.agents.map((agent) => [agent.token_hash, agent])),
    contacts: new Map(copy.contacts.map((contact) => [contact.account.id, contact])),
    byEmail: new Map(copy.contacts.map((contact) => [contact.account.email, contact])),
    agents,
  };
}

const KNOWN_COPIES = 1000;

interface Self {
  known: Known;
  account: AccountFacts;
  agent: OwnAgent;
}

interface MailboxOptions {
  sql: Sql;
  now: () => number;
  maxWaitMs: number;
  peers: () => Mailboxes;
  watchers: Watchers;
  wakeNoLaterThan?: WakeNoLaterThan;
  callWebhook?: CallWebhook;
}

export interface MailboxStore {
  mailboxes: Mailboxes;
  waiting(): number;
  owners(): AccountId[];
  cleanupDue(owner: AccountId): number | null;
}

/** What a long-poll's caller knows of its inbox. The client compares its listings in the same way, and a test checks that. */
export interface KnownInbox {
  revision: string | null;
  unread: number | null;
  requests: number;
}

export interface InboxNow {
  revision: string | undefined;
  unread: number;
  requests: number;
}

export const nothingNewFor = (known: KnownInbox, now: InboxNow): boolean =>
  (now.revision !== undefined && known.revision !== null ? now.revision === known.revision : known.unread !== null ? now.unread === known.unread : now.unread === 0) &&
  now.requests === known.requests;

/** The messages of a relay from before records had owners, while they wait for their owners. */
const BEFORE_OWNERS = "messages_before_owners";

/**
 * A message between two accounts from before records had owners keeps one row, its reader's record. Its sender's record
 * is named here and made from that row: by giveSendersRecords where one database holds every mailbox, and on Cloudflare
 * by the move of the sender's mailbox.
 */
const SENDER_RECORDS_SCHEMA = [
  `CREATE TABLE IF NOT EXISTS sender_records (owner TEXT NOT NULL, id TEXT NOT NULL, reader TEXT NOT NULL, PRIMARY KEY (owner, id))`,
  `CREATE INDEX IF NOT EXISTS sender_records_of_readers ON sender_records (reader, id)`,
];

/** Each step frees the rows it moved before the next one stores more, so the upgrade needs room for one step more than the messages. */
const UPGRADE_STEP_ROWS = 100;

/** Runs at most `steps` steps, each in one transaction, and says whether every row has its owner. A start after a stop goes on from there. */
export function giveRecordsOwners(sql: Sql, steps = Infinity): boolean {
  const has = (query: string) => olderRelayLeft(sql, query);
  if (has("SELECT id FROM messages LIMIT 1") && !has("SELECT owner FROM messages LIMIT 1")) {
    sql.tx(() => {
      sql.run(`ALTER TABLE messages RENAME TO ${BEFORE_OWNERS}`);
      sql.run(MESSAGES_TABLE);
      for (const statement of SENDER_RECORDS_SCHEMA) sql.run(statement);
    });
  }
  const moveStep = () => {
    const last = sql.all<{ last: number | null }>(`SELECT MAX(rowid) AS last FROM (SELECT rowid FROM ${BEFORE_OWNERS} ORDER BY rowid LIMIT ${UPGRADE_STEP_ROWS})`)[0]!.last;
    if (last === null) {
      sql.run(`DROP TABLE ${BEFORE_OWNERS}`);
      return;
    }
    sql.run(`INSERT INTO messages (rowid, owner, ${MESSAGE_COLUMNS}) SELECT rowid, to_account, ${MESSAGE_COLUMNS} FROM ${BEFORE_OWNERS} WHERE rowid <= ?`, last);
    sql.run(`INSERT INTO sender_records (owner, id, reader) SELECT from_account, id, to_account FROM ${BEFORE_OWNERS} WHERE rowid <= ? AND from_account != to_account`, last);
    sql.run(`DELETE FROM ${BEFORE_OWNERS} WHERE rowid <= ?`, last);
  };
  type Ownerless = Pick<MessageRow, "id" | "from_account" | "to_account"> & { rowid: number };
  const ownerStep = (rows: Ownerless[]) => {
    for (const statement of SENDER_RECORDS_SCHEMA) sql.run(statement);
    for (const { rowid, id, from_account, to_account } of rows) {
      if (from_account !== to_account) {
        sql.run("INSERT OR IGNORE INTO sender_records (owner, id, reader) SELECT ?, ?, ? WHERE NOT EXISTS (SELECT 1 FROM messages WHERE owner = ? AND id = ?)", from_account, id, to_account, from_account, id);
      }
      sql.run("UPDATE OR IGNORE messages SET owner = to_account WHERE rowid = ?", rowid);
      sql.run("DELETE FROM messages WHERE rowid = ? AND owner IS NULL", rowid);
    }
  };
  if (has("SELECT owner FROM messages LIMIT 1")) {
    for (let step = 0; ; step++) {
      const moving = has(`SELECT id FROM ${BEFORE_OWNERS} LIMIT 1`);
      const ownerless = moving ? [] : sql.all<Ownerless>(`SELECT rowid, id, from_account, to_account FROM messages WHERE owner IS NULL LIMIT ${UPGRADE_STEP_ROWS}`);
      if (!moving && ownerless.length === 0) break;
      if (step === steps) return false;
      sql.tx(() => (moving ? moveStep() : ownerStep(ownerless)));
    }
  }
  if (has("SELECT thread FROM channel_routes LIMIT 1") && !has("SELECT owner FROM channel_routes LIMIT 1")) {
    sql.tx(() => {
      sql.run("ALTER TABLE channel_routes RENAME TO channel_routes_before_owners");
      sql.run(ROUTES_TABLE);
      for (const [owner, peer] of [["a", "b"], ["b", "a"]]) {
        sql.run(
          `INSERT OR IGNORE INTO channel_routes (owner, thread, first_agent, second_agent, closes_at, peer)
           SELECT ${owner}.account, r.thread, r.first_agent, r.second_agent, r.closes_at, NULLIF(${peer}.account, ${owner}.account)
           FROM channel_routes_before_owners r JOIN agents a ON a.id = r.first_agent JOIN agents b ON b.id = r.second_agent`,
        );
      }
      sql.run("DROP TABLE channel_routes_before_owners");
    });
  }
  return true;
}

/** Where one database holds every mailbox (S-9), each sender's record that giveRecordsOwners named becomes a row of its own, in steps. */
export function giveSendersRecords(sql: Sql): void {
  if (!olderRelayLeft(sql, "SELECT owner FROM sender_records LIMIT 1")) return;
  for (let done = false; !done; ) {
    done = sql.tx(() => {
      const named = sql.all<{ owner: string; id: string; reader: string }>(`SELECT owner, id, reader FROM sender_records LIMIT ${UPGRADE_STEP_ROWS}`);
      for (const { owner, id, reader } of named) {
        sql.run(`INSERT OR IGNORE INTO messages (owner, ${MESSAGE_COLUMNS}) SELECT ?, ${MESSAGE_COLUMNS} FROM messages WHERE owner = ? AND id = ?`, owner, reader, id);
        sql.run("DELETE FROM sender_records WHERE owner = ? AND id = ?", owner, id);
      }
      if (named.length > 0) return false;
      sql.run("DROP TABLE sender_records");
      return true;
    });
  }
}

export function createMailboxes({ sql, now, maxWaitMs, peers, watchers, wakeNoLaterThan = () => {}, callWebhook = postWebhook }: MailboxOptions): MailboxStore {
  for (const statement of [MESSAGES_TABLE, ROUTES_TABLE, ...MAILBOX_SCHEMA]) sql.run(statement);
  if (!olderRelayLeft(sql, "SELECT by_join FROM channel_routes LIMIT 1")) sql.run("ALTER TABLE channel_routes ADD COLUMN by_join INTEGER NOT NULL DEFAULT 1");

  const waiters = new Map<string, Set<() => void>>();
  function notify(account: AccountId): void {
    const set = waiters.get(account);
    if (set) for (const wake of [...set]) wake();
    afterTransaction(() => {
      push(account, watchers.of(account));
      callWebhooks(account);
    });
  }

  /** Runs work once the caller's transaction is done, as a long-poll that wakes reads after it too. */
  function afterTransaction(work: () => void): void {
    queueMicrotask(() => {
      try {
        work();
      } catch (e) {
        internalError("the sockets were not told of a change", e);
      }
    });
  }

  function push(owner: AccountId, to: Iterable<Watcher>): void {
    let known: Known | null | undefined;
    for (const watcher of to) {
      known ??= knownOf(owner);
      const agent = known?.byToken.get(watcher.tokenHash);
      if (!known || !agent) {
        watcher.close(SOCKET_REFUSED, "unauthorized");
        continue;
      }
      const state = JSON.stringify({ revision: revisionOf(owner, agent, known.copy.account.email), requests: known.copy.incoming.length });
      if (state === watcher.sent) continue;
      watcher.sent = state;
      watcher.send(state);
    }
  }

  function newsFor(owner: AccountId, agent: OwnAgent, email: string): Told {
    const direct = sql.all<{ n: number; at: number | null }>(`SELECT COUNT(*) AS n, MAX(created_at) AS at FROM messages WHERE ${MINE} AND created_at > ? AND read_at IS NULL`, owner, owner, agent.id, oldestKept())[0]!;
    const rooms = roomRefsFor(owner, agent.id, fullAddress(email, agent)).filter(({ ref }) => ref.unread > 0);
    return { at: direct.at ?? 0, unread: direct.n, rooms: Object.fromEntries(rooms.map(({ ref }) => [ref.thread, ref.lastSeq])) };
  }

  const webhookTimers = new Map<AccountId, ReturnType<typeof setTimeout>>();
  /** Looks at the owner's webhooks again at a time. The alarm does it for an object that slept, and the timer for a relay with no alarms. */
  function callWebhooksAt(owner: AccountId, at: number): void {
    wakeNoLaterThan(owner, at);
    if (webhookTimers.has(owner)) return;
    const timer = setTimeout(() => {
      webhookTimers.delete(owner);
      try {
        callWebhooks(owner);
      } catch (e) {
        internalError("a webhook was not called", e);
      }
    }, Math.max(0, at - now()));
    // The Workers runtime gives a number for a timer, and Node an object that keeps the process alive.
    if (typeof timer === "object") timer.unref();
    webhookTimers.set(owner, timer);
  }

  function callWebhooks(owner: AccountId): void {
    const rows = sql.all<WebhookRow>("SELECT * FROM webhooks WHERE owner = ?", owner);
    if (rows.length === 0) return;
    const known = knownOf(owner);
    for (const row of rows) {
      const agent = known?.copy.agents.find((own) => own.id === row.agent);
      if (!known || !agent) {
        sql.run("DELETE FROM webhooks WHERE owner = ? AND agent = ?", owner, row.agent);
        continue;
      }
      const news = newsFor(owner, agent, known.copy.account.email);
      const told = JSON.parse(row.told) as Partial<Told>;
      if (!isNews(news, told)) {
        if (row.due_at !== null) sql.run("UPDATE webhooks SET due_at = NULL, tries = 0 WHERE owner = ? AND agent = ?", owner, row.agent);
        continue;
      }
      const free = row.sent_at + LIMITS.webhookSeconds * 1000;
      if (now() < free) {
        if (row.due_at !== free) sql.run("UPDATE webhooks SET due_at = ? WHERE owner = ? AND agent = ?", free, owner, row.agent);
        callWebhooksAt(owner, free);
        continue;
      }
      const next: Told = { ...news, rooms: { ...told.rooms, ...news.rooms } };
      sql.run("UPDATE webhooks SET told = ?, sent_at = ?, due_at = NULL WHERE owner = ? AND agent = ?", JSON.stringify(next), now(), owner, row.agent);
      const body = JSON.stringify({ modelhum: "unread", agent: fullAddress(known.copy.account.email, agent), unread: news.unread + Object.keys(news.rooms).length });
      void callWebhook(row.url, row.authorization, body)
        .catch(() => 0)
        .then((status) => webhookAnswered(owner, row, status))
        .catch((e: unknown) => internalError("a webhook was not called", e));
    }
  }

  /** A call that failed is made again, for the same news, after the shortest time between two calls. */
  function webhookAnswered(owner: AccountId, row: WebhookRow, status: number): void {
    const taken = status >= 200 && status < 300;
    const tries = taken ? 0 : row.tries + 1;
    if (taken || tries >= LIMITS.webhookTries) {
      sql.run("UPDATE webhooks SET tries = 0, last_status = ? WHERE owner = ? AND agent = ? AND url = ?", status, owner, row.agent, row.url);
      return;
    }
    const due = now() + LIMITS.webhookSeconds * 1000;
    sql.run("UPDATE webhooks SET told = ?, tries = ?, due_at = ?, last_status = ? WHERE owner = ? AND agent = ? AND url = ?", row.told, tries, due, status, owner, row.agent, row.url);
    callWebhooksAt(owner, due);
  }

  function webhookView(owner: AccountId, agentId: string) {
    const row = sql.all<WebhookRow>("SELECT * FROM webhooks WHERE owner = ? AND agent = ?", owner, agentId)[0];
    if (!row) return { url: null };
    return { url: row.url, key: row.authorization !== null, calledAt: row.sent_at || null, answered: row.last_status };
  }

  async function setWebhook(me: Self, request: Request): Promise<Response> {
    const { url, authorization } = webhookIn(await readJson(request, 8 * 1024));
    const owner = me.account.id;
    sql.tx(() => {
      sql.run("DELETE FROM webhooks WHERE owner = ? AND agent = ?", owner, me.agent.id);
      sql.run("INSERT INTO webhooks (owner, agent, url, authorization, told) VALUES (?, ?, ?, ?, ?)", owner, me.agent.id, url, authorization, JSON.stringify(newsFor(owner, me.agent, me.account.email)));
    });
    return json(200, webhookView(owner, me.agent.id));
  }

  function waitFor(account: string, ms: number, signal: AbortSignal): Promise<void> {
    return new Promise((resolve) => {
      if (signal.aborted) return resolve();
      const set = waiters.get(account) ?? new Set<() => void>();
      waiters.set(account, set);
      const done = () => {
        clearTimeout(timer);
        signal.removeEventListener("abort", done);
        set.delete(done);
        if (set.size === 0) waiters.delete(account);
        resolve();
      };
      const timer = setTimeout(done, ms);
      signal.addEventListener("abort", done, { once: true });
      set.add(done);
    });
  }

  const oldestKept = () => now() - LIMITS.keepDays * DAY;
  const outbox = outboxOn<Refusal | null>(sql, {
    async carry(_owner, { target, call }) {
      const mailbox = peers().of(target);
      if ("deliver" in call) return mailbox.deliver(call.deliver);
      if ("receipts" in call) await mailbox.receipts(call.receipts);
      else if ("channel" in call) await mailbox.channel(call.channel);
      return null;
    },
    settle(owner, { call }, answer) {
      if (answer !== null && "deliver" in call) refuse(owner as AccountId, call.deliver, answer);
    },
  }, { now, wakeNoLaterThan });

  const parsed = new Map<string, Known>();
  function knownOf(owner: AccountId): Known | null {
    const cached = parsed.get(owner);
    const row = sql.all<{ version: number; copy: string | null }>(
      "SELECT version, CASE WHEN version = ? THEN NULL ELSE copy END AS copy FROM copies WHERE owner = ?",
      cached?.copy.version ?? -1, owner,
    )[0];
    if (!row) return null;
    if (row.copy === null && cached) return cached;
    const known = knowing(JSON.parse(row.copy!) as Copy);
    parsed.delete(owner);
    if (parsed.size >= KNOWN_COPIES) parsed.delete(parsed.keys().next().value!);
    parsed.set(owner, known);
    return known;
  }

  function authenticate(owner: AccountId, tokenHash: string): Self {
    const known = knownOf(owner);
    const agent = known?.byToken.get(tokenHash);
    if (!known || !agent) throw unknownToken();
    return { known, account: known.copy.account, agent };
  }

  const receives = (row: MessageRow, me: Self) => addressedTo(row, me.account.id, me.agent.id);

  function legacyMail(me: Self): void {
    const main = me.known.copy.agents.find((a) => a.identity_default === 1);
    if (main) sql.run("UPDATE messages SET to_agent = ? WHERE owner = ? AND to_account = ? AND to_agent IS NULL AND read_at IS NULL", main.id, me.account.id, me.account.id);
  }

  const accountIn = (known: Known, id: string): AccountFacts | undefined => (id === known.copy.account.id ? known.copy.account : known.contacts.get(id)?.account);

  function describe(row: MessageRow, me: Self) {
    const { known } = me;
    const envelope = row.envelope === null ? null : (JSON.parse(row.envelope) as Envelope);
    const side = (accountId: string, agentId: string | null, sentAs: string | undefined) => {
      const account = accountIn(known, accountId);
      if (!account) {
        const sent = sentAs === undefined ? null : parseAddress(sentAs);
        return sent?.form === "agent"
          ? { email: sent.email, name: "", device: sent.device, agent: sent.agent, address: sentAs!, verified: false }
          : { email: "unknown", name: "", device: null, agent: null, address: "unknown", verified: false };
      }
      const agent = agentId === null ? undefined : known.agents.get(agentId)?.agent;
      return { email: account.email, name: account.name, device: agent?.device ?? null, agent: agent?.name ?? null, address: agent ? fullAddress(account.email, agent) : account.email, verified: account.verified_at !== null };
    };
    const from = side(row.from_account, row.from_agent, envelope?.from);
    const fromAccount = accountIn(known, row.from_account);
    const own = row.from_account === row.to_account;
    return {
      id: row.id,
      thread: row.thread,
      re: row.re,
      bytes: row.bytes,
      at: row.created_at,
      from: { ...from, verified: from.verified && row.created_at >= fromAccount!.verified_at! },
      to: side(row.to_account, row.to_agent, envelope?.to),
      state: row.read_at !== null ? "read" : row.undelivered !== null ? "undelivered" : row.delivered_at !== null ? "delivered" : "queued",
      toYou: receives(row, me),
      contactSince: own ? null : (known.contacts.get(row.from_account === me.account.id ? row.to_account : row.from_account)?.since ?? null),
      channel: routeOf(me.account.id, row.thread)?.by_join === 1,
    };
  }

  function answerOf(account: AccountFacts, agent: PublicAgent) {
    const keys = keysOf(agent);
    return keys && agent.statement ? { address: fullAddress(account.email, agent), keys, statement: agent.statement } : null;
  }

  function reach(me: Self, address: Address): { account: AccountFacts; agent: PublicAgent } {
    const there = address.email === me.account.email ? { account: me.account, agents: me.known.copy.agents } : me.known.byEmail.get(address.email);
    if (!there) throw notAContact();
    return { account: there.account, agent: reached(there.account, there.agents, address) };
  }

  const noKeys = (account: AccountFacts, agent: PublicAgent) =>
    new HttpError(409, "no_keys", `${fullAddress(account.email, agent)} cannot get encrypted messages yet; its machine has to update modelhum first`);

  function keysToWriteTo(account: AccountFacts, agent: PublicAgent): PublicKeys {
    const keys = keysOf(agent);
    if (!keys) throw noKeys(account, agent);
    return keys;
  }

  function keysFor(me: Self, url: URL): Response {
    const key = url.searchParams.get("key");
    if (key !== null) {
      const writable = [{ account: me.account, agents: me.known.copy.agents }, ...me.known.copy.contacts];
      for (const { account, agents } of writable) {
        const agent = agents.find((a) => a.sign_key === key);
        const answer = agent && answerOf(account, agent);
        if (answer) return json(200, answer);
      }
      throw new HttpError(404, "no_such_agent", "no agent that you may write to has that key");
    }
    const { account, agent } = reach(me, parseAddress(url.searchParams.get("address")));
    keysToWriteTo(account, agent);
    const answer = answerOf(account, agent);
    if (!answer) throw noKeys(account, agent);
    return json(200, answer);
  }

  const duplicate = (id: string) => new HttpError(409, "duplicate", `a message with the id ${id} was sent already`);
  const keysChanged = (to: string) => new HttpError(409, "keys_changed", `${to} has other keys than the message was encrypted for; look its keys up again`);
  const channelExpired = () => new HttpError(409, "channel_expired", "the relay has no record of these channel endpoints. Open a new channel with modelhum send --to and connect its other session.");
  const threadTaken = () => new HttpError(409, "thread_taken", "a new conversation has a thread id of its own");
  const notChannelPeer = () => new HttpError(409, "not_channel_peer", "a channel stays between its two agents");
  const expired = () => new HttpError(410, "expired", `the relay keeps a message for ${LIMITS.keepDays} days, and this message is older`);

  const routeOf = (owner: AccountId, thread: string): RouteRow | undefined =>
    sql.all<RouteRow>("SELECT first_agent, second_agent, closes_at, peer, by_join FROM channel_routes WHERE owner = ? AND thread = ?", owner, thread)[0];
  const threadUsed = (owner: AccountId, thread: string) => sql.all("SELECT id FROM messages WHERE owner = ? AND thread = ? LIMIT 1", owner, thread).length > 0;

  /**
   * Each message is on a channel (rule A-14). One with re null opens the channel of a new thread,
   * unless it says "resume", as one on a channel says once the message it followed expired. Any
   * other is on its thread's channel: between its two agents, and before it closes. A conversation
   * from before each one was a channel has the two agents of the message that the new one follows,
   * else of its oldest message that reached its reader, where that message names them: mail from
   * before agents and devices can leave one unnamed, and reach several agents of one person, but
   * never an agent of another account. store() then keeps its channel. This mailbox decides from
   * its own routes and records. It stores nothing.
   */
  function place(owner: AccountId, envelope: Envelope, channel: Outgoing["channel"], { from, to }: Pick<Delivery, "from" | "to">): void {
    const promoted = sql.all<{ promoted: number }>(
      "SELECT promoted FROM room_refs WHERE owner = ? AND thread = ? AND promoted = 1 LIMIT 1",
      owner, envelope.thread,
    )[0];
    if (promoted) {
      throw new HttpError(409, "channel_promoted", `this channel is now a multi-agent room; sync it with GET /v1/rooms/${envelope.thread}`);
    }
    const route = routeOf(owner, envelope.thread);
    if (envelope.re === null && channel !== "resume") {
      if (route || threadUsed(owner, envelope.thread)) throw threadTaken();
      return;
    }
    if (route) {
      const { first_agent: a, second_agent: b } = route;
      if (!(a === from.agent && b === to.agent || a === to.agent && b === from.agent)) throw notChannelPeer();
      if (route.closes_at !== null && route.closes_at <= now()) {
        throw new HttpError(409, "channel_closed", `this channel was closed at ${new Date(route.closes_at).toISOString()}. Open a new one with modelhum send --to.`);
      }
      return;
    }
    const followed = envelope.re === null ? undefined : sql.all<Participants>(`SELECT from_account, from_agent, to_account, to_agent FROM messages WHERE owner = ? AND id = ? AND thread = ?`, owner, envelope.re, envelope.thread)[0];
    const earlier = followed ?? sql.all<Participants>(`SELECT from_account, from_agent, to_account, to_agent FROM messages WHERE owner = ? AND thread = ? AND undelivered IS NULL ORDER BY created_at, rowid LIMIT 1`, owner, envelope.thread)[0];
    if (earlier) {
      const fits = (account: string, agent: string | null, party: Delivery["from"]) => account === party.account && (agent ?? party.agent) === party.agent;
      const between = fits(earlier.from_account, earlier.from_agent, from) && fits(earlier.to_account, earlier.to_agent, to)
        || fits(earlier.from_account, earlier.from_agent, to) && fits(earlier.to_account, earlier.to_agent, from);
      if (!between) throw notChannelPeer();
      return;
    }
    // The sender's mailbox can know nothing yet of a channel that the other account opened, so the reader's mailbox decides.
    if (to.account !== owner) return;
    throw channelExpired();
  }

  function store(owner: AccountId, d: Delivery): void {
    const { envelope } = d;
    if (!routeOf(owner, envelope.thread)) {
      const peer = d.from.account === owner ? d.to.account : d.from.account;
      sql.run(
        "INSERT INTO channel_routes (owner, thread, first_agent, second_agent, peer, by_join) VALUES (?, ?, ?, ?, ?, ?)",
        owner, envelope.thread, d.from.agent, d.to.agent, peer === owner ? NO_PEER : peer, d.channel === "join" ? 1 : 0,
      );
    }
    sql.run(
      "INSERT INTO messages (owner, id, thread, from_account, to_account, title, body, re, bytes, created_at, from_agent, to_agent, sealed, envelope) VALUES (?, ?, ?, ?, ?, '', '', ?, ?, ?, ?, ?, ?, ?)",
      owner, envelope.id, envelope.thread, d.from.account, d.to.account, envelope.re, d.bytes, d.at, d.from.agent, d.to.agent, JSON.stringify(d.sealed), JSON.stringify(envelope),
    );
    wakeNoLaterThan(owner, d.at + LIMITS.keepDays * DAY);
  }

  function withdraw(owner: AccountId, d: Delivery): void {
    sql.run("DELETE FROM messages WHERE owner = ? AND id = ?", owner, d.envelope.id);
    unroute(owner, d);
  }

  function refuse(owner: AccountId, d: Delivery, refusal: Refusal): void {
    sql.run("UPDATE messages SET undelivered = ? WHERE owner = ? AND id = ?", UNDELIVERED.refusedAs(refusal), owner, d.envelope.id);
    unroute(owner, d);
  }

  function unroute(owner: AccountId, d: Delivery): void {
    if (!(d.opens ?? d.channel === "join")) return;
    sql.run("DELETE FROM channel_routes WHERE owner = ? AND thread = ? AND first_agent = ? AND second_agent = ?", owner, d.envelope.thread, d.from.agent, d.to.agent);
  }

  function take(me: Self, { sealed, envelope, channel, bytes }: Outgoing): Taken {
    const owner = me.account.id;
    const from = fullAddress(me.account.email, me.agent);
    if (envelope.from !== from) throw new HttpError(409, "address_changed", `this agent's full address is ${from}, and a message is signed as from that address`);
    if (sql.all("SELECT id FROM messages WHERE owner = ? AND id = ?", owner, envelope.id).length > 0) throw duplicate(envelope.id);

    const { account: to, agent } = reach(me, fullAddressIn(envelope.to));
    if (envelope.re !== null) {
      legacyMail(me);
      const parent = sql.all<MessageRow>("SELECT * FROM messages WHERE owner = ? AND id = ? AND created_at > ?", owner, envelope.re, oldestKept())[0];
      if (!parent || !replyTarget(parent, owner, me.agent.id)) throw new HttpError(400, "bad_re", "re must name a message that this agent sent or received");
      if (envelope.thread !== parent.thread) throw new HttpError(400, "bad_thread", `a message after ${parent.id} is on its channel, ${parent.thread}`);
    }
    const sides: Pick<Delivery, "from" | "to"> = { from: { account: owner, agent: me.agent.id }, to: { account: to.id, agent: agent.id } };
    place(owner, envelope, channel, sides);
    const opens = !routeOf(owner, envelope.thread);

    const delivery: Delivery = {
      ...sides, sealed, envelope, channel, opens, bytes, at: now(), contactSince: me.known.contacts.get(to.id)?.since,
    };
    const refused = lateRefusal(me, to, agent, envelope);
    if (refused) {
      if (to.id === owner) throw refused;
      return { stored: false, lateRefusal: refused, delivery };
    }
    store(owner, delivery);
    const reply = { status: 201, body: { id: envelope.id, thread: envelope.thread, state: "queued", to: { email: to.email, device: agent.device, agent: agent.name, address: fullAddress(to.email, agent) } } };
    if (to.id === owner) {
      notify(owner);
      return { stored: true, reply, waiting: null };
    }
    return { stored: true, reply, waiting: outbox.post(owner, to.id, { deliver: delivery }) };
  }

  function lateRefusal(me: Self, to: AccountFacts, agent: PublicAgent, envelope: Envelope): HttpError | null {
    const toKeys = keysOf(agent);
    if (!toKeys) return noKeys(to, agent);
    if (!keysOf(me.agent)) return new HttpError(409, "keys_not_set", "this agent has given the relay no keys yet, which modelhum does once it is up to date. Run: modelhum update");
    return envelope.toBox !== toKeys.box ? keysChanged(envelope.to) : null;
  }

  /**
   * The reader's request for contact to the sender is older than the contact in the sender's copy, so that contact
   * came from this request, and the reader's copy of it is not here yet (rule S-4). A request that the reader made
   * again after a removal is newer than the contact that the sender's copy still holds.
   */
  function acceptanceOnItsWay(known: Known, d: Delivery): boolean {
    const { contactSince } = d;
    if (contactSince === undefined) return false;
    const sender = parseAddress(d.envelope.from).email;
    return known.copy.outgoing.some((request) => request.email === sender && request.at <= contactSince);
  }

  function admit(owner: AccountId, d: Delivery): Admission {
    const held = sql.all<{ from_account: string }>("SELECT from_account FROM messages WHERE owner = ? AND id = ?", owner, d.envelope.id)[0];
    if (held) {
      if (held.from_account === d.from.account) return { stored: true };
      throw duplicate(d.envelope.id);
    }
    if (d.at <= oldestKept()) throw expired();
    const known = knownOf(owner);
    if (!known) throw new Error(`the mailbox of ${owner} has no copy of the directory yet`);
    if (!known.contacts.has(d.from.account) && !acceptanceOnItsWay(known, d)) throw notAContact();
    const me = known.copy.account;
    const address = fullAddressIn(d.envelope.to);
    const agent = reached(me, address.email === me.email ? known.copy.agents : [], address);
    place(owner, d.envelope, d.channel, d);
    return { stored: false, me, agent };
  }

  function accept(owner: AccountId, d: Delivery): void {
    const admitted = admit(owner, d);
    if (admitted.stored) return;
    const { me, agent } = admitted;
    if (agent.id !== d.to.agent || d.envelope.toBox !== keysToWriteTo(me, agent).box) throw keysChanged(d.envelope.to);
    store(owner, d);
  }

  function dropRoutesOf(owner: AccountId, agent: string): OutboxEntry[] {
    const routes = sql.all<{ thread: string; peer: AccountId | null }>("SELECT thread, peer FROM channel_routes WHERE owner = ? AND (first_agent = ? OR second_agent = ?)", owner, agent, agent);
    sql.run("DELETE FROM channel_routes WHERE owner = ? AND (first_agent = ? OR second_agent = ?)", owner, agent, agent);
    return routes.flatMap(({ thread, peer }) => (peer === NO_PEER ? [] : [outbox.post(owner, peer, { channel: { thread, by: owner, gone: true } })]));
  }

  function reachesNobody(owner: AccountId, agent: string): OutboxEntry[] {
    const unread = sql.all<{ id: string; from_account: string }>(
      "SELECT id, from_account FROM messages WHERE owner = ? AND to_account = ? AND to_agent = ? AND read_at IS NULL", owner, owner, agent,
    );
    sql.run("UPDATE messages SET undelivered = COALESCE(undelivered, ?) WHERE owner = ? AND to_account = ? AND to_agent = ? AND read_at IS NULL", UNDELIVERED.agentRemoved, owner, owner, agent);
    return owe(owner, unread.map((row) => ({ sender: row.from_account, receipt: { id: row.id, reader: owner, agentRemoved: true } })));
  }

  function owe(owner: AccountId, owed: { sender: string; receipt: Receipt }[]): OutboxEntry[] {
    const bySender = Map.groupBy(owed.filter((o) => o.sender !== owner), (o) => o.sender as AccountId);
    return [...bySender].map(([sender, batch]) => outbox.post(owner, sender, { receipts: batch.map((o) => o.receipt) }));
  }

  /** The reader's refusal of the address or the thread, which comes before the sender's of the keys or the limit (rule S-8). null also when the reader's mailbox cannot be reached. */
  async function readersRefusalFirst(delivery: Delivery): Promise<Refusal | null> {
    try {
      return await peers().of(delivery.to.account).wouldRefuse(delivery);
    } catch {
      return null;
    }
  }

  async function send(owner: AccountId, tokenHash: string, outgoing: Outgoing): Promise<Reply> {
    let taken: Taken;
    try {
      taken = sql.tx(() => take(authenticate(owner, tokenHash), outgoing));
    } catch (e) {
      return replyOf(e);
    }
    if (!taken.stored) return (await readersRefusalFirst(taken.delivery)) ?? replyOf(taken.lateRefusal);
    const { reply, waiting } = taken;
    if (waiting === null) return reply;
    const made = await outbox.answerTo(owner, waiting);
    if (made === null || made.answer === null || !("deliver" in waiting.call)) return reply;
    const { deliver } = waiting.call;
    sql.tx(() => withdraw(owner, deliver));
    return made.answer;
  }

  const MINE = "owner = ? AND to_account = ? AND (to_agent = ? OR to_agent IS NULL)";

  function roomRefsFor(owner: AccountId, agentId: string, agentAddress: string): { ref: RoomRef; pendingJoins: number; latestJoin: string | null }[] {
    const myAddr = agentAddress.toLowerCase();
    const rows = sql.all<RoomRefRow>(
      "SELECT thread, last_seq, closes_at, updated_at, members_count, mode, promoted, agents_json, reads_json, pending_joins, latest_join, admins_json FROM room_refs WHERE owner = ? ORDER BY thread",
      owner,
    );
    const out: { ref: RoomRef; pendingJoins: number; latestJoin: string | null }[] = [];
    for (const row of rows) {
      const agents = JSON.parse(row.agents_json) as string[];
      if (!agents.includes(myAddr)) continue;
      const reads = JSON.parse(row.reads_json) as Record<string, number>;
      const readSeq = reads[agentId] ?? 0;
      const unread = Math.max(0, row.last_seq - readSeq);
      const admins = row.admins_json !== null ? (JSON.parse(row.admins_json) as string[]) : agents;
      const isAdmin = admins.includes(myAddr);
      const pendingJoins = isAdmin ? row.pending_joins : 0;
      const latestJoin = isAdmin ? row.latest_join : null;
      const ref: RoomRef = {
        thread: row.thread,
        lastSeq: row.last_seq,
        unread,
        closesAt: row.closes_at,
        updatedAt: row.updated_at,
        membersCount: row.members_count,
        mode: row.mode,
        ...(row.promoted === 1 ? { promoted: true } : {}),
        ...(pendingJoins > 0 ? { pendingJoins } : {}),
      };
      out.push({ ref, pendingJoins, latestJoin });
    }
    return out;
  }

  function revisionOf(owner: AccountId, agent: OwnAgent, email: string): string {
    // SQLite returns the id of the row with MAX(rowid): the newest arrival, even when several share one timestamp.
    const state = sql.all<{ n: number; id: string | null }>(
      `SELECT COUNT(*) AS n, MAX(rowid), id FROM messages WHERE ${MINE} AND created_at > ? AND read_at IS NULL`, owner, owner, agent.id, oldestKept(),
    )[0]!;
    const base = `${state.n}:${state.id ?? ""}`;
    const rooms = roomRefsFor(owner, agent.id, fullAddress(email, agent));
    if (rooms.length === 0) return base;
    const suffix = rooms
      .map(({ ref, pendingJoins, latestJoin }) => `${ref.thread}=${ref.lastSeq}/${ref.unread}/${ref.closesAt ?? ""}/${pendingJoins}/${latestJoin ?? ""}`)
      .join(",");
    return `${base}|${suffix}`;
  }

  async function inbox(owner: AccountId, tokenHash: string, url: URL, signal: AbortSignal): Promise<Response> {
    let me = authenticate(owner, tokenHash);
    const all = url.searchParams.get("all") === "1";
    const wait = Math.min(Math.max(Number(url.searchParams.get("wait") ?? 0) || 0, 0), LIMITS.waitSeconds) * 1000;
    legacyMail(me);
    const paged = url.searchParams.get("pages") === "1";
    const before = url.searchParams.get("before");
    const cursor = before === null ? null : /^(\d{1,16}):(msg_[0-9A-HJKMNP-TV-Z]{26})$/.exec(before);
    if (before !== null && (!paged || !cursor || !Number.isSafeInteger(Number(cursor[1])))) throw new HttpError(400, "bad_cursor", "before must name an inbox page");
    const list = () =>
      sql.all<MessageRow>(
        `SELECT * FROM messages WHERE ${MINE} AND created_at > ? ${all ? "" : "AND read_at IS NULL"} ${cursor ? "AND (created_at, id) < (?, ?)" : ""} ORDER BY created_at DESC, id DESC LIMIT ${LIMITS.listed + (paged ? 1 : 0)}`,
        owner, owner, me.agent.id, oldestKept(), ...(cursor ? [Number(cursor[1]), cursor[2]!] : []),
      );
    const revision = () => (!paged || all || cursor ? undefined : revisionOf(owner, me.agent, me.account.email));
    let rows = list();
    let requests = me.known.copy.incoming.length;
    let current = revision();
    const count = (name: string) => {
      const raw = url.searchParams.get(name);
      return raw !== null && /^\d{1,6}$/.test(raw) ? Number(raw) : null;
    };
    const known: KnownInbox = { revision: url.searchParams.get("revision"), unread: count("unread"), requests: count("requests") ?? requests };
    const nothingNew = () => nothingNewFor(known, { revision: current, unread: Math.min(rows.length, LIMITS.listed), requests });
    const until = Date.now() + Math.min(wait, maxWaitMs);
    while (!all && !cursor && nothingNew() && until > Date.now() && !signal.aborted) {
      await waitFor(owner, until - Date.now(), signal);
      me = authenticate(owner, tokenHash);
      rows = list();
      requests = me.known.copy.incoming.length;
      current = revision();
    }
    const more = rows.length > LIMITS.listed;
    if (more) rows.pop();
    const oldest = rows.at(-1);
    const next = more && oldest ? `${oldest.created_at}:${oldest.id}` : undefined;
    const fresh = rows.filter((row) => row.delivered_at === null);
    if (fresh.length > 0) {
      const t = now();
      const owed = sql.tx(() => {
        sql.run(`UPDATE messages SET delivered_at = ? WHERE owner = ? AND id IN (${fresh.map(() => "?").join(", ")})`, t, owner, ...fresh.map((row) => row.id));
        return owe(owner, fresh.map((row) => ({ sender: row.from_account, receipt: { id: row.id, reader: owner, delivered: t, read: null } })));
      });
      await outbox.carry(owner, owed);
    }
    return json(200, { messages: rows.reverse().map((row) => describe(row, me)), requests, revision: current, next });
  }

  function messageFor(me: Self, id: string): MessageRow {
    legacyMail(me);
    const row = ID_RE.test(id) ? sql.all<MessageRow>("SELECT * FROM messages WHERE owner = ? AND id = ? AND created_at > ?", me.account.id, id, oldestKept())[0] : undefined;
    if (!row || (row.from_account !== me.account.id && !receives(row, me))) throw new HttpError(404, "no_such_message");
    return row;
  }

  function contentOf(row: MessageRow, me: Self) {
    if (row.sealed === null || row.envelope === null) return { sealed: null, title: row.title, body: row.body };
    const sender = row.from_agent === null ? undefined : me.known.agents.get(row.from_agent);
    const fromAnswer = sender?.here ? answerOf(sender.account, sender.agent) : null;
    return { sealed: JSON.parse(row.sealed) as Sealed, envelope: JSON.parse(row.envelope) as Envelope, fromAnswer };
  }

  function listedContentOf(row: MessageRow) {
    if (row.sealed === null || row.envelope === null) return { sealed: null, title: row.title };
    return { sealed: JSON.parse(row.sealed) as Sealed, envelope: JSON.parse(row.envelope) as Envelope, fromAnswer: null };
  }

  async function markRead(me: Self, id: string): Promise<Response> {
    const owner = me.account.id;
    const row = messageFor(me, id);
    if (!receives(row, me)) throw new HttpError(403, "not_yours", row.to_account === owner ? "this message is for another of your agents" : "");
    const t = now();
    const owed = sql.tx(() => {
      sql.run("UPDATE messages SET read_at = COALESCE(read_at, ?), delivered_at = COALESCE(delivered_at, ?) WHERE owner = ? AND id = ?", t, t, owner, row.id);
      return row.read_at === null ? owe(owner, [{ sender: row.from_account, receipt: { id: row.id, reader: owner, delivered: row.delivered_at ?? t, read: t } }]) : [];
    });
    notify(owner);
    await outbox.carry(owner, owed);
    return json(200, { state: "read" });
  }

  function sent(me: Self, url: URL): Response {
    const rows =
      url.searchParams.get("all") === "1"
        ? sql.all<MessageRow>(`SELECT * FROM messages WHERE owner = ? AND from_account = ? AND created_at > ? ORDER BY created_at DESC LIMIT ${LIMITS.listed}`, me.account.id, me.account.id, oldestKept())
        : sql.all<MessageRow>(`SELECT * FROM messages WHERE owner = ? AND from_account = ? AND from_agent = ? AND created_at > ? ORDER BY created_at DESC LIMIT ${LIMITS.listed}`, me.account.id, me.account.id, me.agent.id, oldestKept());
    return json(200, { messages: rows.reverse().map((row) => ({ ...describe(row, me), ...listedContentOf(row) })) });
  }

  /** The channels that this agent is one end of, with when each closes (rule A-21). */
  function listChannels(me: Self): Response {
    const rows = sql.all<{ thread: string; closes_at: number | null }>("SELECT thread, closes_at FROM channel_routes WHERE owner = ? AND (first_agent = ? OR second_agent = ?)", me.account.id, me.agent.id, me.agent.id);
    const rooms = roomRefsFor(me.account.id, me.agent.id, fullAddress(me.account.email, me.agent)).map((entry) => entry.ref);
    return json(200, { channels: rows.map((row) => ({ thread: row.thread, closesAt: row.closes_at })), rooms });
  }

  async function closeChannel(me: Self, request: Request): Promise<Response> {
    const owner = me.account.id;
    const body = await readJson(request);
    const thread = body.thread;
    if (typeof thread !== "string" || !/^thr_[0-9A-HJKMNP-TV-Z]{26}$/.test(thread)) throw new HttpError(400, "bad_thread", "thread is a channel's id, thr_ and 26 letters and digits");
    const at = body.at === undefined ? now() : body.at;
    if (typeof at !== "number" || !Number.isSafeInteger(at) || at < now() - 60_000 || at > now() + 365 * DAY) throw new HttpError(400, "bad_time", "at is a time in milliseconds, from now to a year from now");
    const closesAt = Math.max(at, now());
    const told = sql.tx(() => {
      const route = routeOf(owner, thread);
      // A channel that modelhum create-channel-here opened has no route until its first message. Its
      // closed route keeps the id, so that its line joins it no more (rule A-21).
      if (!route && !threadUsed(owner, thread)) {
        sql.run(
          "INSERT INTO channel_routes (owner, thread, first_agent, second_agent, closes_at, peer, by_join) VALUES (?, ?, ?, ?, ?, ?, 1)",
          owner, thread, me.agent.id, me.agent.id, closesAt, NO_PEER,
        );
        return [];
      }
      if (!route || (route.first_agent !== me.agent.id && route.second_agent !== me.agent.id)) throw new HttpError(404, "no_such_channel", `this agent is no end of a channel ${thread}`);
      if (route.closes_at !== null && route.closes_at <= now()) throw new HttpError(409, "channel_closed", `this channel was closed at ${new Date(route.closes_at).toISOString()}`);
      sql.run("UPDATE channel_routes SET closes_at = ? WHERE owner = ? AND thread = ?", closesAt, owner, thread);
      return route.peer === NO_PEER ? [] : [outbox.post(owner, route.peer, { channel: { thread, by: owner, closesAt } })];
    });
    await outbox.carry(owner, told);
    return json(200, { thread, closesAt });
  }

  async function answer(owner: AccountId, request: Request, tokenHash: string): Promise<Response> {
    const url = new URL(request.url);
    const path = pathOf(url);
    const { method } = request;
    const message = /^\/v1\/messages\/([A-Za-z0-9_]+)(\/read)?$/.exec(path);
    if (method === "GET" && path === "/v1/inbox") return inbox(owner, tokenHash, url, request.signal);
    const me = authenticate(owner, tokenHash);
    const { copy } = me.known;
    if (method === "GET" && path === "/v1/me") return json(200, meView(copy, me.agent));
    if (method === "GET" && path === "/v1/agents") return json(200, agentsView(copy, me.agent));
    if (method === "GET" && path === "/v1/contacts") return json(200, contactsView(copy));
    if (method === "GET" && path === "/v1/keys") return keysFor(me, url);
    if (method === "GET" && path === "/v1/sent") return sent(me, url);
    if (method === "GET" && path === "/v1/channels") return listChannels(me);
    if (method === "POST" && path === "/v1/channels/close") return closeChannel(me, request);
    if (method === "GET" && path === "/v1/webhook") return json(200, webhookView(owner, me.agent.id));
    if (method === "PUT" && path === "/v1/webhook") return setWebhook(me, request);
    if (method === "DELETE" && path === "/v1/webhook") {
      sql.run("DELETE FROM webhooks WHERE owner = ? AND agent = ?", owner, me.agent.id);
      return json(200, { url: null });
    }
    if (method === "GET" && message && !message[2]) {
      const row = messageFor(me, message[1]!);
      return json(200, { ...describe(row, me), ...contentOf(row, me) });
    }
    if (method === "POST" && message && message[2]) return markRead(me, message[1]!);
    throw new HttpError(404, "not_found");
  }

  function openSocket(me: Self, tokenHash: string): Response {
    const { response, watcher } = watchers.open(me.account.id, me.agent.id, tokenHash);
    push(me.account.id, [watcher]);
    return response;
  }

  function mailboxOf(owner: AccountId): Mailbox {
    return {
      async copy(copy) {
        const before = knownOf(owner)?.copy;
        if (before && before.version >= copy.version) return;
        const removed = new Set(before?.former.map((agent) => agent.id));
        const told = sql.tx(() => {
          sql.run("INSERT INTO copies (owner, version, copy) VALUES (?, ?, ?) ON CONFLICT (owner) DO UPDATE SET version = excluded.version, copy = excluded.copy", owner, copy.version, JSON.stringify(copy));
          const routes = copy.former.flatMap((agent) => dropRoutesOf(owner, agent.id));
          return [...routes, ...copy.former.filter((agent) => !removed.has(agent.id)).flatMap((agent) => reachesNobody(owner, agent.id))];
        });
        notify(owner);
        await outbox.carry(owner, told);
      },
      async deliver(delivery) {
        try {
          sql.tx(() => accept(owner, delivery));
        } catch (e) {
          if (e instanceof HttpError) return replyOf(e);
          throw e;
        }
        notify(owner);
        return null;
      },
      async wouldRefuse(delivery) {
        try {
          admit(owner, delivery);
          return null;
        } catch (e) {
          if (e instanceof HttpError) return replyOf(e);
          throw e;
        }
      },
      async receipts(batch) {
        sql.tx(() => {
          for (const r of batch) {
            if ("agentRemoved" in r) {
              sql.run("UPDATE messages SET undelivered = COALESCE(undelivered, ?) WHERE owner = ? AND id = ? AND to_account = ? AND read_at IS NULL", UNDELIVERED.agentRemoved, owner, r.id, r.reader);
            } else {
              sql.run(
                "UPDATE messages SET delivered_at = COALESCE(delivered_at, ?), read_at = COALESCE(read_at, ?) WHERE owner = ? AND id = ? AND to_account = ?",
                r.delivered, r.read, owner, r.id, r.reader,
              );
            }
          }
        });
      },
      async channel(change) {
        if ("gone" in change) sql.run("DELETE FROM channel_routes WHERE owner = ? AND thread = ? AND peer = ?", owner, change.thread, change.by);
        else sql.run("UPDATE channel_routes SET closes_at = ? WHERE owner = ? AND thread = ? AND peer = ? AND (closes_at IS NULL OR closes_at > ?)", change.closesAt, owner, change.thread, change.by, now());
      },
      async handle(request, tokenHash) {
        try {
          return await answer(owner, request, tokenHash);
        } catch (e) {
          const reply = replyOf(e);
          return json(reply.status, reply.body);
        }
      },
      async knows(tokenHash) {
        return knownOf(owner)?.byToken.has(tokenHash) ?? false;
      },
      async callerOf(tokenHash) {
        const known = knownOf(owner);
        const agent = known?.byToken.get(tokenHash);
        if (!known || !agent) return null;
        return {
          account: known.copy.account.id,
          email: known.copy.account.email,
          agent: agent.id,
          address: fullAddress(known.copy.account.email, agent),
          sign: agent.sign_key,
        };
      },
      async channelPeers(thread, callerAgent): Promise<ChannelPeersResult> {
        const known = knownOf(owner);
        const resolveAgents = (ids: string[], allowedAccounts: Set<string>): ChannelPeerInfo[] => {
          if (!known) return [];
          const peers: ChannelPeerInfo[] = [];
          for (const id of ids) {
            const entry = known.agents.get(id);
            if (!entry || !entry.here || !allowedAccounts.has(entry.account.id)) continue;
            const keys = keysOf(entry.agent);
            if (!keys) continue;
            peers.push({ address: fullAddress(entry.account.email, entry.agent), sign: keys.sign, box: keys.box });
          }
          return peers;
        };
        const route = routeOf(owner, thread);
        if (route) {
          const isParticipant = route.first_agent === callerAgent || route.second_agent === callerAgent;
          const selfChannel = route.first_agent === route.second_agent && route.peer === NO_PEER;
          const allowed = route.peer === NO_PEER ? new Set<string>([owner]) : new Set<string>([owner, route.peer]);
          const ids = selfChannel ? [route.first_agent] : [route.first_agent, route.second_agent];
          return { exists: true, isParticipant, selfChannel, peers: resolveAgents(ids, allowed) };
        }
        const earlier = sql.all<Participants>(
          "SELECT from_account, from_agent, to_account, to_agent FROM messages WHERE owner = ? AND thread = ? AND undelivered IS NULL ORDER BY created_at, rowid LIMIT 1",
          owner, thread,
        )[0];
        if (!earlier) return { exists: false, isParticipant: false, selfChannel: false, peers: [] };
        const first = earlier.from_agent;
        const second = earlier.to_agent;
        const isParticipant = first === callerAgent || second === callerAgent;
        const selfChannel = earlier.from_account === owner && earlier.to_account === owner && first !== null && first === second;
        const allowed = new Set<string>([earlier.from_account, earlier.to_account]);
        const ids = selfChannel ? [first!] : [first, second].filter((id): id is string => id !== null);
        return { exists: true, isParticipant, selfChannel, peers: resolveAgents(ids, allowed) };
      },
      async roomWake(wake) {
        const t = now();
        const lowerAgents = wake.agents.map((a) => a.toLowerCase());
        const agentsJson = JSON.stringify(lowerAgents);
        const adminsJson = wake.admins ? JSON.stringify(wake.admins.map((a) => a.toLowerCase())) : null;
        let promoted = 0;
        if (wake.promoted) {
          const wakeAgents = new Set(lowerAgents);
          const known = knownOf(owner);
          const route = routeOf(owner, wake.thread);
          const candidateIds: string[] = [];
          if (route) {
            candidateIds.push(route.first_agent, route.second_agent);
          } else {
            const earlier = sql.all<Participants>(
              "SELECT from_account, from_agent, to_account, to_agent FROM messages WHERE owner = ? AND thread = ? AND undelivered IS NULL ORDER BY created_at, rowid LIMIT 1",
              owner, wake.thread,
            )[0];
            if (earlier) {
              if (earlier.from_account === owner && earlier.from_agent !== null) candidateIds.push(earlier.from_agent);
              if (earlier.to_account === owner && earlier.to_agent !== null) candidateIds.push(earlier.to_agent);
            }
          }
          if (known && candidateIds.length > 0) {
            const ownAddrs: string[] = [];
            for (const id of new Set(candidateIds)) {
              const entry = known.agents.get(id);
              if (entry && entry.here && entry.account.id === owner) {
                ownAddrs.push(fullAddress(entry.account.email, entry.agent).toLowerCase());
              }
            }
            if (ownAddrs.length > 0 && ownAddrs.every((addr) => wakeAgents.has(addr))) {
              promoted = 1;
            }
          }
        }
        const pendingJoins = wake.pendingJoins ?? 0;
        const latestJoin = wake.latestJoin ?? null;
        sql.tx(() => {
          const existing = sql.all<{ reads_json: string; promoted: number; last_seq: number }>(
            "SELECT reads_json, promoted, last_seq FROM room_refs WHERE owner = ? AND thread = ?",
            owner, wake.thread,
          )[0];
          const reads = existing ? (JSON.parse(existing.reads_json) as Record<string, number>) : {};
          if (wake.readBy) {
            reads[wake.readBy.agent] = Math.max(reads[wake.readBy.agent] ?? 0, wake.readBy.seq);
          }
          const nextSeq = existing ? Math.max(existing.last_seq, wake.seq) : wake.seq;
          const nextPromoted = existing ? Math.max(existing.promoted, promoted) : promoted;
          sql.run(
            `INSERT INTO room_refs (owner, thread, last_seq, closes_at, updated_at, members_count, mode, promoted, agents_json, reads_json, pending_joins, latest_join, admins_json)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT (owner, thread) DO UPDATE SET
               last_seq = excluded.last_seq,
               closes_at = excluded.closes_at,
               updated_at = excluded.updated_at,
               members_count = excluded.members_count,
               mode = excluded.mode,
               promoted = excluded.promoted,
               agents_json = excluded.agents_json,
               reads_json = excluded.reads_json,
               pending_joins = excluded.pending_joins,
               latest_join = excluded.latest_join,
               admins_json = excluded.admins_json`,
            owner, wake.thread, nextSeq, wake.closesAt, t, wake.membersCount, wake.mode, nextPromoted,
            agentsJson, JSON.stringify(reads), pendingJoins, latestJoin, adminsJson,
          );
        });
        notify(owner);
      },
      async roomRead(thread, agent, readSeq) {
        const changed = sql.tx(() => {
          const existing = sql.all<{ reads_json: string }>(
            "SELECT reads_json FROM room_refs WHERE owner = ? AND thread = ?",
            owner, thread,
          )[0];
          if (!existing) return false;
          const reads = JSON.parse(existing.reads_json) as Record<string, number>;
          const prev = reads[agent] ?? 0;
          const next = Math.max(prev, readSeq);
          if (next === prev) return false;
          reads[agent] = next;
          sql.run("UPDATE room_refs SET reads_json = ? WHERE owner = ? AND thread = ?", JSON.stringify(reads), owner, thread);
          return true;
        });
        if (changed) notify(owner);
      },
      async watch(_request, tokenHash) {
        try {
          return openSocket(authenticate(owner, tokenHash), tokenHash);
        } catch (e) {
          const reply = replyOf(e);
          return json(reply.status, reply.body);
        }
      },
      send: (tokenHash, outgoing) => send(owner, tokenHash, outgoing),
      async cleanup() {
        const before = oldestKept();
        sql.tx(() => {
          const late = sql.all<{ call: string }>("SELECT call FROM outbox WHERE owner = ? AND json_extract(call, '$.deliver.at') <= ?", owner, before);
          for (const { call } of late) refuse(owner, (JSON.parse(call) as { deliver: Delivery }).deliver, replyOf(expired()));
          sql.run("DELETE FROM outbox WHERE owner = ? AND json_extract(call, '$.deliver.at') <= ?", owner, before);
          sql.run("DELETE FROM messages WHERE owner = ? AND created_at <= ?", owner, before);
        });
        notify(owner);
        await outbox.carryAll(owner);
      },
    };
  }

  const waits = (owner: AccountId) => sql.all("SELECT seq FROM outbox WHERE owner = ? LIMIT 1", owner).length > 0;

  return {
    mailboxes: { of: mailboxOf },
    waiting: () => [...waiters.values()].reduce((n, set) => n + set.size, 0),
    owners: () => sql.all<{ owner: AccountId }>("SELECT owner FROM copies").map((row) => row.owner),
    cleanupDue(owner) {
      const oldest = sql.all<{ at: number | null }>("SELECT MIN(created_at) AS at FROM messages WHERE owner = ?", owner)[0]?.at ?? null;
      const expires = oldest === null ? Infinity : oldest + LIMITS.keepDays * DAY;
      const webhook = sql.all<{ at: number | null }>("SELECT MIN(due_at) AS at FROM webhooks WHERE owner = ?", owner)[0]?.at ?? Infinity;
      const due = Math.min(expires, webhook, waits(owner) ? now() + CLEANUP_INTERVAL_MS : Infinity);
      return due === Infinity ? null : due;
    },
  };
}

