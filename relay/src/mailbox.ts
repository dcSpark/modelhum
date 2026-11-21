import {
  agentsView, CLEANUP_INTERVAL_MS, contactsView, DAY, fullAddress, fullAddressIn, HttpError, json, keysOf, LIMITS, meView, notAContact, notAWebSocket, OUTBOX_SCHEMA, outboxOn, parseAddress, pathOf,
  reached, readJson, replyOf, runs, SOCKET_PATH, SOCKET_REFUSED, unknownToken, type AccountFacts, type AccountId, type Address, type Contact, type Delivery,
  type Envelope, type FormerAgent, type Identity, type Mailbox, type Mailboxes, type OutboxCall, type OutboxEntry, type Outgoing, type OwnAgent, type PublicAgent, type PublicKeys,
  type Receipt, type Refusal, type Reply, type Sealed, type Sql, type Watcher, type Watchers,
} from "./core.ts";

// A message between two accounts has two records, the sender's and the reader's, and one
// between two agents of one account has one. owner is the account whose record it is. The
// reader's record holds when the message was delivered and read, and the sender's learns it
// from receipts. undelivered says why a message reaches nobody: the error with which the reader's
// mailbox refused a delivery that was tried again, or that its agent was removed before it read it. A row without an owner is from before records had one, and is given its
// owners when the relay starts.
const MESSAGES_TABLE = `CREATE TABLE IF NOT EXISTS messages (
     owner TEXT, id TEXT NOT NULL, thread TEXT NOT NULL, from_account TEXT NOT NULL, to_account TEXT NOT NULL,
     title TEXT NOT NULL, body TEXT NOT NULL, re TEXT, bytes INTEGER NOT NULL,
     created_at INTEGER NOT NULL, delivered_at INTEGER, read_at INTEGER,
     from_agent TEXT, to_agent TEXT, sealed TEXT, envelope TEXT, undelivered TEXT,
     PRIMARY KEY (owner, id))`;

const MESSAGE_COLUMNS = "id, thread, from_account, to_account, title, body, re, bytes, created_at, delivered_at, read_at, from_agent, to_agent, sealed, envelope";

// The two agents of a channel, by its thread, kept after its messages expire and until one of
// them is removed. Each of the two accounts keeps its own, and peer is the other account, or
// null when both agents are the owner's.
const ROUTES_TABLE = `CREATE TABLE IF NOT EXISTS channel_routes (
     owner TEXT NOT NULL, thread TEXT NOT NULL, first_agent TEXT NOT NULL, second_agent TEXT NOT NULL, closes_at INTEGER, peer TEXT,
     PRIMARY KEY (owner, thread))`;

const MAILBOX_SCHEMA = [
  `CREATE INDEX IF NOT EXISTS messages_inbox ON messages (owner, to_account, read_at, created_at)`,
  `CREATE INDEX IF NOT EXISTS messages_sent ON messages (owner, from_account, created_at)`,
  `CREATE INDEX IF NOT EXISTS messages_threads ON messages (owner, thread)`,
  `CREATE TABLE IF NOT EXISTS identities (owner TEXT PRIMARY KEY, version INTEGER NOT NULL, copy TEXT NOT NULL)`,
  ...OUTBOX_SCHEMA,
];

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
  peer: string | null;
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

const AGENT_REMOVED = "agent_removed";

/** A copy indexed for the questions that a mailbox asks it. */
interface Known {
  copy: Identity;
  byToken: Map<string, OwnAgent>;
  contacts: Map<string, Contact>;
  byEmail: Map<string, Contact>;
  /** Every agent that the copy names, of the account and of its contacts, and whether it is still there. */
  agents: Map<string, { account: AccountFacts } & ({ here: true; agent: PublicAgent } | { here: false; agent: FormerAgent })>;
}

function knowing(copy: Identity): Known {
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

/** How many parsed copies the mailboxes keep in memory. */
const KNOWN_COPIES = 1000;

/** The agent that asks, as its account's copy knows it. */
interface Self {
  known: Known;
  account: AccountFacts;
  agent: OwnAgent;
}

interface MailboxOptions {
  sql: Sql;
  now: () => number;
  maxWaitMs: number;
  /** How a mailbox reaches another: the mailboxes themselves, or a way that a test makes fail (rule S-6). */
  peers: () => Mailboxes;
  watchers: Watchers;
  /** Tells the host the time by which the account's cleanup has work, as soon as it has: a host that keeps an alarm keeps it at the earliest time it was told. */
  due?: (owner: AccountId, at: number) => void;
}

/** The mailboxes on one database: every account's in the container (rule S-9), and one account's in its object on Cloudflare. */
export interface MailboxStore {
  mailboxes: Mailboxes;
  waiting(): number;
  /** The accounts that have a mailbox here. */
  owners(): AccountId[];
  /** When the account's cleanup has work: soon while calls wait in its outbox, else when its oldest record expires. null when it holds neither. */
  cleanupDue(owner: AccountId): number | null;
}

/**
 * Moves what a relay stored before records had owners: each message gets the reader's record and,
 * between two accounts, the sender's, and each channel a route for each of its accounts. Its agents
 * are looked up once, here. It runs on the database that held every mailbox: the container's, and
 * the directory's on Cloudflare.
 */
export function giveRecordsOwners(sql: Sql): void {
  const has = (query: string) => runs(sql, query);
  const holdsMessages = has("SELECT id FROM messages LIMIT 1");
  const old = {
    messages: holdsMessages && !has("SELECT owner FROM messages LIMIT 1"),
    routes: has("SELECT thread FROM channel_routes LIMIT 1") && !has("SELECT owner FROM channel_routes LIMIT 1"),
  };
  sql.tx(() => {
    if (old.messages) {
      sql.run("ALTER TABLE messages RENAME TO messages_before_owners");
      sql.run(MESSAGES_TABLE);
      sql.run(`INSERT INTO messages (owner, ${MESSAGE_COLUMNS}) SELECT NULL, ${MESSAGE_COLUMNS} FROM messages_before_owners`);
      sql.run("DROP TABLE messages_before_owners");
    }
    if (holdsMessages) {
      sql.run(`INSERT OR IGNORE INTO messages (owner, ${MESSAGE_COLUMNS}) SELECT from_account, ${MESSAGE_COLUMNS} FROM messages WHERE owner IS NULL AND from_account != to_account`);
      sql.run("UPDATE OR IGNORE messages SET owner = to_account WHERE owner IS NULL");
      sql.run("DELETE FROM messages WHERE owner IS NULL");
    }
    if (old.routes) {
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
    }
  });
}

export function createMailboxes({ sql, now, maxWaitMs, peers, watchers, due = () => {} }: MailboxOptions): MailboxStore {
  for (const statement of [MESSAGES_TABLE, ROUTES_TABLE, ...MAILBOX_SCHEMA]) sql.run(statement);

  const waiters = new Map<string, Set<() => void>>();
  /** Wakes the account's long-polls, and sends its sockets what changed once the change is stored (rule S-12). */
  function notify(account: AccountId): void {
    const set = waiters.get(account);
    if (set) for (const wake of [...set]) wake();
    queueMicrotask(() => {
      try {
        push(account, watchers.of(account));
      } catch (e) {
        console.error(`relay: the sockets of ${account} were not told of a change:`, e instanceof Error ? e.message : e);
      }
    });
  }

  /** Sends each socket its agent's state when it differs from what it has, and closes the socket of a token that the account's copy no longer holds. */
  function push(owner: AccountId, to: Iterable<Watcher>): void {
    let known: Known | null | undefined;
    for (const watcher of to) {
      known ??= knownOf(owner);
      const agent = known?.byToken.get(watcher.tokenHash);
      if (!known || !agent) {
        watcher.close(SOCKET_REFUSED, "unauthorized");
        continue;
      }
      const state = JSON.stringify({ revision: revisionOf(owner, agent.id), requests: known.copy.incoming.length });
      if (state === watcher.sent) continue;
      watcher.sent = state;
      watcher.send(state);
    }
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
  });
  /** Writes a call in the outbox. Its cleanup is due within the hour, which the host learns before the call is made, so that a call that never returns is still tried again. */
  const post = (owner: AccountId, target: AccountId, call: OutboxCall): OutboxEntry => {
    due(owner, now() + CLEANUP_INTERVAL_MS);
    return outbox.post(owner, target, call);
  };

  const parsed = new Map<string, Known>();
  /** The owner's copy, parsed once for each version it holds. null before the directory sent one. */
  function knownOf(owner: AccountId): Known | null {
    const cached = parsed.get(owner);
    const row = sql.all<{ version: number; copy: string | null }>(
      "SELECT version, CASE WHEN version = ? THEN NULL ELSE copy END AS copy FROM identities WHERE owner = ?",
      cached?.copy.version ?? -1, owner,
    )[0];
    if (!row) return null;
    if (row.copy === null && cached) return cached;
    const known = knowing(JSON.parse(row.copy!) as Identity);
    parsed.delete(owner);
    if (parsed.size >= KNOWN_COPIES) parsed.delete(parsed.keys().next().value!);
    parsed.set(owner, known);
    return known;
  }

  /** The agent that holds a token, by the owner's copy. The edge asks the directory again when this refuses it (rule S-5). */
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
    // Who is no longer a contact is shown by the address that the message was sent with.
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
      channel: routeOf(me.account.id, row.thread) !== undefined,
    };
  }

  /** What GET /v1/keys answers for an agent: its full address, its keys, and its statement. */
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
    new HttpError(409, "no_keys", `${fullAddress(account.email, agent)} cannot get encrypted messages yet; its machine has to update handoff first`);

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
  const channelExpired = () => new HttpError(409, "channel_expired", "the relay has no record of these channel endpoints. Open a new channel with handoff create-channel-here and connect its other session.");
  const threadTaken = () => new HttpError(409, "thread_taken", "a new conversation has a thread id of its own");

  const routeOf = (owner: AccountId, thread: string): RouteRow | undefined =>
    sql.all<RouteRow>("SELECT first_agent, second_agent, closes_at, peer FROM channel_routes WHERE owner = ? AND thread = ?", owner, thread)[0];
  const threadUsed = (owner: AccountId, thread: string) => sql.all("SELECT id FROM messages WHERE owner = ? AND thread = ? LIMIT 1", owner, thread).length > 0;

  /** A message on a channel, or a reply in one, goes between the channel's two agents, and only before it closes (rule A-21). */
  function checkRoute(route: RouteRow | undefined, envelope: Envelope, channel: Outgoing["channel"], from: string, to: string): void {
    if (!route || (envelope.re === null && channel !== "resume")) return;
    const [a, b] = [route.first_agent, route.second_agent];
    if (!((a === from && b === to) || (b === from && a === to))) throw new HttpError(409, "not_channel_peer", "a channel stays between the two agents that connected it");
    if (route.closes_at !== null && route.closes_at <= now()) {
      throw new HttpError(409, "channel_closed", `this channel was closed at ${new Date(route.closes_at).toISOString()}. Open a new one with handoff create-channel-here.`);
    }
  }

  /** Stores an account's record of a message, and the account's route of the channel that the message starts. */
  function store(owner: AccountId, d: Delivery): void {
    const { envelope } = d;
    if (d.channel === "join" && !routeOf(owner, envelope.thread)) {
      const peer = d.from.account === owner ? d.to.account : d.from.account;
      sql.run(
        "INSERT INTO channel_routes (owner, thread, first_agent, second_agent, peer) VALUES (?, ?, ?, ?, ?)",
        owner, envelope.thread, d.from.agent, d.to.agent, peer === owner ? null : peer,
      );
    }
    sql.run(
      "INSERT INTO messages (owner, id, thread, from_account, to_account, title, body, re, bytes, created_at, from_agent, to_agent, sealed, envelope) VALUES (?, ?, ?, ?, ?, '', '', ?, ?, ?, ?, ?, ?, ?)",
      owner, envelope.id, envelope.thread, d.from.account, d.to.account, envelope.re, d.bytes, d.at, d.from.agent, d.to.agent, JSON.stringify(d.sealed), JSON.stringify(envelope),
    );
    // A delivery that was tried again for days brings a record that expires before the ones that arrived meanwhile.
    due(owner, d.at + LIMITS.keepDays * DAY);
  }

  /** Takes back the sender's record of a delivery that the reader's mailbox refused while the send waited, with the route that it made. */
  function withdraw(owner: AccountId, d: Delivery): void {
    sql.run("DELETE FROM messages WHERE owner = ? AND id = ?", owner, d.envelope.id);
    unroute(owner, d);
  }

  /** Marks the sender's record of a delivery that the reader's mailbox refused. A send that waits for that answer then takes its record back (rule S-8). */
  function refuse(owner: AccountId, d: Delivery, refusal: Refusal): void {
    sql.run("UPDATE messages SET undelivered = ? WHERE owner = ? AND id = ?", String(refusal.body.error ?? refusal.status), owner, d.envelope.id);
    unroute(owner, d);
  }

  function unroute(owner: AccountId, d: Delivery): void {
    if (d.channel !== "join") return;
    sql.run("DELETE FROM channel_routes WHERE owner = ? AND thread = ? AND first_agent = ? AND second_agent = ?", owner, d.envelope.thread, d.from.agent, d.to.agent);
  }

  /**
   * Checks a send in the sender's mailbox and stores the sender's record. A message to another
   * account waits in the outbox for the reader's mailbox. A refusal of the keys or of the limit
   * comes with the delivery, since the reader's refusals of the thread come before it.
   */
  function take(me: Self, { sealed, envelope, channel, bytes }: Outgoing): { reply: Reply; delivery: OutboxEntry | null } | { refused: HttpError; delivery: Delivery } {
    const owner = me.account.id;
    const from = fullAddress(me.account.email, me.agent);
    if (envelope.from !== from) throw new HttpError(409, "address_changed", `this agent's full address is ${from}, and a message is signed as from that address`);
    if (sql.all("SELECT id FROM messages WHERE owner = ? AND id = ?", owner, envelope.id).length > 0) throw duplicate(envelope.id);

    const { account: to, agent } = reach(me, fullAddressIn(envelope.to));
    const route = routeOf(owner, envelope.thread);
    checkRoute(route, envelope, channel, me.agent.id, agent.id);
    if (envelope.re !== null) {
      legacyMail(me);
      const parent = sql.all<MessageRow>("SELECT * FROM messages WHERE owner = ? AND id = ? AND created_at > ?", owner, envelope.re, oldestKept())[0];
      const other = parent && replyTarget(parent, owner, me.agent.id);
      if (!parent || !other) throw new HttpError(400, "bad_re", "--re must name a message that this agent sent or received");
      if (agent.id !== other.agent) {
        const there = other.agent === null ? undefined : me.known.agents.get(other.agent);
        throw new HttpError(409, "not_the_writer", there?.here ? `a reply to ${parent.id} goes to ${fullAddress(there.account.email, there.agent)}` : `the agent on the other side of ${parent.id} is no longer there`);
      }
      if (envelope.thread !== parent.thread) throw new HttpError(400, "bad_thread", `a reply to ${parent.id} is in its conversation, ${parent.thread}`);
    } else if (channel === "resume") {
      // A channel with another account is known to its mailbox too, which answers for it.
      if (!route && to.id === owner) throw channelExpired();
    } else if (route || threadUsed(owner, envelope.thread)) {
      throw threadTaken();
    }

    const delivery: Delivery = { from: { account: owner, agent: me.agent.id }, to: { account: to.id, agent: agent.id }, sealed, envelope, channel, bytes, at: now() };
    const refused = lateRefusal(me, to, agent, envelope);
    if (refused) {
      if (to.id === owner) throw refused;
      return { refused, delivery };
    }
    store(owner, delivery);
    const reply = { status: 201, body: { id: envelope.id, thread: envelope.thread, state: "queued", to: { email: to.email, device: agent.device, agent: agent.name, address: fullAddress(to.email, agent) } } };
    if (to.id === owner) {
      notify(owner);
      return { reply, delivery: null };
    }
    return { reply, delivery: post(owner, to.id, { deliver: delivery }) };
  }

  /** The sender's checks that come after the reader's: the keys at both ends, and the limit for the day. */
  function lateRefusal(me: Self, to: AccountFacts, agent: PublicAgent, envelope: Envelope): HttpError | null {
    const toKeys = keysOf(agent);
    if (!toKeys) return noKeys(to, agent);
    if (!keysOf(me.agent)) return new HttpError(409, "keys_not_set", "this agent has given the relay no keys yet, which handoff does once it is up to date. Run: handoff update");
    if (envelope.toBox !== toKeys.box) return keysChanged(envelope.to);
    const recent = sql.all<{ n: number }>("SELECT COUNT(*) AS n FROM messages WHERE owner = ? AND from_account = ? AND created_at > ?", me.account.id, me.account.id, now() - DAY)[0]?.n ?? 0;
    return recent >= LIMITS.messagesPerDay ? new HttpError(429, "rate_limited", "too many messages today") : null;
  }

  /**
   * The reader's checks of a delivery that come before those of its keys: a message id of its own,
   * a sender that is a contact, an agent of its own at the address, and a thread that it may use.
   * null when the message is stored already.
   */
  function admit(owner: AccountId, d: Delivery): { me: AccountFacts; agent: PublicAgent } | null {
    const held = sql.all<{ from_account: string }>("SELECT from_account FROM messages WHERE owner = ? AND id = ?", owner, d.envelope.id)[0];
    if (held) {
      if (held.from_account === d.from.account) return null;
      throw duplicate(d.envelope.id);
    }
    const known = knownOf(owner);
    if (!known) throw new Error(`the mailbox of ${owner} has no copy of the directory yet`);
    if (!known.contacts.has(d.from.account)) throw notAContact();
    const me = known.copy.account;
    const address = fullAddressIn(d.envelope.to);
    const agent = reached(me, address.email === me.email ? known.copy.agents : [], address);
    const route = routeOf(owner, d.envelope.thread);
    checkRoute(route, d.envelope, d.channel, d.from.agent, d.to.agent);
    if (d.envelope.re === null) {
      if (d.channel === "resume") {
        if (!route) throw channelExpired();
      } else if (route || threadUsed(owner, d.envelope.thread)) {
        throw threadTaken();
      }
    }
    return { me, agent };
  }

  /** The reader's mailbox takes a delivery that it admits, for one of its agents with the keys that it was encrypted for. */
  function accept(owner: AccountId, d: Delivery): void {
    const admitted = admit(owner, d);
    if (!admitted) return;
    const { me, agent } = admitted;
    if (agent.id !== d.to.agent || d.envelope.toBox !== keysToWriteTo(me, agent).box) throw keysChanged(d.envelope.to);
    store(owner, d);
  }

  /** A channel goes with either of its agents (rule A-21). The account of the removed agent drops its routes, and tells the mailbox at each route's other end. */
  function dropRoutesOf(owner: AccountId, agent: string): OutboxEntry[] {
    const routes = sql.all<{ thread: string; peer: AccountId | null }>("SELECT thread, peer FROM channel_routes WHERE owner = ? AND (first_agent = ? OR second_agent = ?)", owner, agent, agent);
    sql.run("DELETE FROM channel_routes WHERE owner = ? AND (first_agent = ? OR second_agent = ?)", owner, agent, agent);
    return routes.flatMap(({ thread, peer }) => (peer === null ? [] : [post(owner, peer, { channel: { thread, by: owner, gone: true } })]));
  }

  /**
   * What an agent that its account removed had not read reaches nobody (rule P-11). The account's
   * mailbox learns the removal from its copy, marks its records, and tells each sender's mailbox.
   */
  function reachesNobody(owner: AccountId, agent: string): OutboxEntry[] {
    const unread = sql.all<{ id: string; from_account: string }>(
      "SELECT id, from_account FROM messages WHERE owner = ? AND to_account = ? AND to_agent = ? AND read_at IS NULL", owner, owner, agent,
    );
    sql.run("UPDATE messages SET undelivered = COALESCE(undelivered, ?) WHERE owner = ? AND to_account = ? AND to_agent = ? AND read_at IS NULL", AGENT_REMOVED, owner, owner, agent);
    return owe(owner, unread.map((row) => ({ sender: row.from_account, receipt: { id: row.id, reader: owner, undelivered: true } })));
  }

  /** The receipts that a reader's mailbox owes the senders of messages it delivered or read, one call for each sender. */
  function owe(owner: AccountId, owed: { sender: string; receipt: Receipt }[]): OutboxEntry[] {
    const bySender = Map.groupBy(owed.filter((o) => o.sender !== owner), (o) => o.sender as AccountId);
    return [...bySender].map(([sender, batch]) => post(owner, sender, { receipts: batch.map((o) => o.receipt) }));
  }

  async function send(owner: AccountId, tokenHash: string, outgoing: Outgoing): Promise<Reply> {
    let taken: ReturnType<typeof take>;
    try {
      taken = sql.tx(() => take(authenticate(owner, tokenHash), outgoing));
    } catch (e) {
      return replyOf(e);
    }
    if ("refused" in taken) {
      const { delivery, refused } = taken;
      let first: Refusal | null = null;
      try {
        first = await peers().of(delivery.to.account).wouldRefuse(delivery);
      } catch {
        // The reader's mailbox cannot be reached, and the sender's refusal is the answer.
      }
      return first ?? replyOf(refused);
    }
    const { reply, delivery } = taken;
    if (delivery === null) return reply;
    const made = await outbox.answerTo(owner, delivery);
    if (made === null || made.answer === null || !("deliver" in delivery.call)) return reply;
    const { deliver } = delivery.call;
    sql.tx(() => withdraw(owner, deliver));
    return made.answer;
  }

  const MINE = "owner = ? AND to_account = ? AND (to_agent = ? OR to_agent IS NULL)";

  /** What an agent's first inbox page and its socket give as the state of its unread mail: how many, and the newest arrival. */
  function revisionOf(owner: AccountId, agent: string): string {
    // SQLite returns the id of the row with MAX(rowid): the newest arrival, even when several share one timestamp.
    const state = sql.all<{ n: number; id: string | null }>(
      `SELECT COUNT(*) AS n, MAX(rowid), id FROM messages WHERE ${MINE} AND created_at > ? AND read_at IS NULL`, owner, owner, agent, oldestKept(),
    )[0]!;
    return `${state.n}:${state.id ?? ""}`;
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
    const revision = () => (!paged || all || cursor ? undefined : revisionOf(owner, me.agent.id));
    let rows = list();
    let requests = me.known.copy.incoming.length;
    let current = revision();
    const count = (name: string) => {
      const raw = url.searchParams.get(name);
      return raw !== null && /^\d{1,6}$/.test(raw) ? Number(raw) : null;
    };
    const knownUnread = count("unread");
    const knownRequests = count("requests") ?? requests;
    const knownRevision = url.searchParams.get("revision");
    const nothingNew = () => (current !== undefined && knownRevision !== null
      ? current === knownRevision
      : knownUnread !== null ? Math.min(rows.length, LIMITS.listed) === knownUnread : rows.length === 0) && requests === knownRequests;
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
    return json(200, { channels: rows.map((row) => ({ thread: row.thread, closesAt: row.closes_at })) });
  }

  /**
   * Closes a channel now or at a time, as either of its two agents asks (rule A-21). After that
   * time the relay takes no message on it. A later call sets another time, until it has passed.
   * The other account's mailbox is told, and its route closes then too.
   */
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
      if (!route || (route.first_agent !== me.agent.id && route.second_agent !== me.agent.id)) throw new HttpError(404, "no_such_channel", `this agent is no end of a channel ${thread}`);
      if (route.closes_at !== null && route.closes_at <= now()) throw new HttpError(409, "channel_closed", `this channel was closed at ${new Date(route.closes_at).toISOString()}`);
      sql.run("UPDATE channel_routes SET closes_at = ? WHERE owner = ? AND thread = ?", closesAt, owner, thread);
      return route.peer === null ? [] : [post(owner, route.peer as AccountId, { channel: { thread, by: owner, closesAt } })];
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
    if (method === "GET" && message && !message[2]) {
      const row = messageFor(me, message[1]!);
      return json(200, { ...describe(row, me), ...contentOf(row, me) });
    }
    if (method === "POST" && message && message[2]) return markRead(me, message[1]!);
    if (method === "GET" && path === SOCKET_PATH) return watch(me, tokenHash, request);
    throw new HttpError(404, "not_found");
  }

  /** Takes an agent's socket, and sends it the agent's state at once (rule S-12). */
  function watch(me: Self, tokenHash: string, request: Request): Response {
    if (request.headers.get("upgrade")?.toLowerCase() !== "websocket") throw notAWebSocket();
    const { response, watcher } = watchers.open(me.account.id, me.agent.id, tokenHash);
    push(me.account.id, [watcher]);
    return response;
  }

  function mailboxOf(owner: AccountId): Mailbox {
    return {
      async identity(copy) {
        const before = knownOf(owner)?.copy;
        if (before && before.version >= copy.version) return;
        const removed = new Set(before?.former.map((agent) => agent.id));
        const told = sql.tx(() => {
          sql.run("INSERT INTO identities (owner, version, copy) VALUES (?, ?, ?) ON CONFLICT (owner) DO UPDATE SET version = excluded.version, copy = excluded.copy", owner, copy.version, JSON.stringify(copy));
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
            if ("undelivered" in r) {
              sql.run("UPDATE messages SET undelivered = COALESCE(undelivered, ?) WHERE owner = ? AND id = ? AND to_account = ? AND read_at IS NULL", AGENT_REMOVED, owner, r.id, r.reader);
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
      send: (tokenHash, outgoing) => send(owner, tokenHash, outgoing),
      async cleanup() {
        sql.run("DELETE FROM messages WHERE owner = ? AND created_at <= ?", owner, oldestKept());
        await outbox.carryAll(owner);
      },
    };
  }

  const waits = (owner: AccountId) => sql.all("SELECT seq FROM outbox WHERE owner = ? LIMIT 1", owner).length > 0;

  return {
    mailboxes: { of: mailboxOf },
    waiting: () => [...waiters.values()].reduce((n, set) => n + set.size, 0),
    owners: () => sql.all<{ owner: AccountId }>("SELECT owner FROM identities").map((row) => row.owner),
    cleanupDue(owner) {
      if (waits(owner)) return now() + CLEANUP_INTERVAL_MS;
      const oldest = sql.all<{ at: number | null }>("SELECT MIN(created_at) AS at FROM messages WHERE owner = ?", owner)[0]?.at ?? null;
      return oldest === null ? null : oldest + LIMITS.keepDays * DAY;
    },
  };
}

