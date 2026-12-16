import { createVerifier, TokenError, webhookHolds, type Person } from "./clerk.ts";
import {
  answerWithin, AT, agentHashOf, agentsView, agentView, base64urlBytes, bearerOf, CALL_DEADLINE_MS, checkProtocol, CLEANUP_INTERVAL_MS, contactsView, DAY, DIRECTORY, FIRST_AGENT, fullAddress,
  HOW_TO_UPDATE, HttpError, internalError, json, parseJsonObject, readText, KEY_BYTES, keysOf, LIMITS, NoAnswer, OUTBOX_SCHEMA, outboxOn, parseAgent, parseDevice, parseEmail, parseWord, pathOf, personView, readJson, replyOf, SEALED_BYTES, signatureHolds, olderRelayLeft, sha256Hex, signsIn,
  updateRequired, type AccountFacts, type AccountId, type Agent, type Directory, type FormerAgent, type Copy, type Mailboxes, type OwnAgent, type PublicAgent,
  type PublicKeys, type RelayOptions, type RoomDirectory, type Sql, type SqlValue, type Statement,
} from "./core.ts";
import { createMcp, isMcpPath, type McpCall } from "./mcp.ts";
import { agentVerifier, checkProof, mailTool } from "./mcp-mail.ts";
import { isSetup } from "./mcp-wire.ts";
import { DOWNLOAD_PREFIX } from "./downloads.ts";
import { clientOf } from "./flavor.ts";
import { giveRecordsOwners } from "./mailbox.ts";
import { createWakes, type Subscriber } from "./wakes.ts";
import { installPrompts, landingHtml, landingText, linkHtml, PROCESSOR_HINTS, visitorOf, type PageFacts } from "./page.ts";

const AGENT_TABLES = [
  `CREATE TABLE IF NOT EXISTS agents (
     id TEXT PRIMARY KEY, account TEXT NOT NULL, device TEXT NOT NULL, name TEXT NOT NULL,
     token_hash TEXT NOT NULL UNIQUE, created_at INTEGER NOT NULL, old INTEGER NOT NULL DEFAULT 0,
     identity_default INTEGER NOT NULL DEFAULT 0, device_default INTEGER NOT NULL DEFAULT 0,
     sign_key TEXT, box_key TEXT, machine TEXT,
     UNIQUE (account, device, name))`,
  `CREATE UNIQUE INDEX IF NOT EXISTS agents_identity_default ON agents (account) WHERE identity_default = 1`,
  `CREATE UNIQUE INDEX IF NOT EXISTS agents_device_default ON agents (account, device) WHERE device_default = 1`,
];

const INVITES_TABLE = `CREATE TABLE IF NOT EXISTS agent_invites (
     code_hash TEXT PRIMARY KEY, account TEXT NOT NULL, device TEXT, expires_at INTEGER, made_at INTEGER NOT NULL, maker TEXT NOT NULL)`;

// A computer's request to join an account with an invite (rule A-13), which the invite's maker
// approves or declines. For encrypted invitations the existing proof column holds the sealed
// request until approval. Legacy rows hold public keys and a proof. An approved row holds what the computer
// collects once: the statement and signature of the approval, the signer's address and keys
// as JSON, the new agent's id, and its token, which is kept only until then.
const JOINS_TABLE = `CREATE TABLE IF NOT EXISTS join_requests (
     id TEXT PRIMARY KEY, invite TEXT NOT NULL, account TEXT NOT NULL, machine TEXT NOT NULL,
     device TEXT NOT NULL, agent TEXT NOT NULL, program TEXT, sign TEXT NOT NULL, box TEXT NOT NULL,
     proof TEXT NOT NULL, asked_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, state TEXT NOT NULL,
     statement TEXT, signature TEXT, signer TEXT, token TEXT, made TEXT)`;

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS accounts (
     id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE, name TEXT NOT NULL,
     token_hash TEXT NOT NULL UNIQUE, created_at INTEGER NOT NULL,
     verified_at INTEGER, clerk_sub TEXT)`,
  ...AGENT_TABLES,
  `CREATE TABLE IF NOT EXISTS former_agents (
     id TEXT PRIMARY KEY, account TEXT NOT NULL, device TEXT NOT NULL, name TEXT NOT NULL, removed_at INTEGER NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS former_agents_of ON former_agents (account)`,
  `CREATE TABLE IF NOT EXISTS copy_versions (account TEXT PRIMARY KEY, version INTEGER NOT NULL)`,
  INVITES_TABLE,
  JOINS_TABLE,
  `CREATE TABLE IF NOT EXISTS link_requests (
     code_hash TEXT PRIMARY KEY, poll_hash TEXT NOT NULL UNIQUE,
     agents TEXT NOT NULL, device TEXT NOT NULL, chosen INTEGER NOT NULL, machine TEXT NOT NULL,
     expires_at INTEGER NOT NULL, answer TEXT, account TEXT, placed TEXT, collected TEXT, caller TEXT, analytics INTEGER)`,
  `CREATE TABLE IF NOT EXISTS link_misses (account TEXT NOT NULL, at INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS contact_requests (
     id TEXT PRIMARY KEY, from_account TEXT NOT NULL, to_email TEXT NOT NULL,
     state TEXT NOT NULL, created_at INTEGER NOT NULL, closed_at INTEGER)`,
  `CREATE INDEX IF NOT EXISTS contact_requests_to ON contact_requests (to_email, state)`,
  `CREATE INDEX IF NOT EXISTS contact_requests_from ON contact_requests (from_account, state)`,
  `CREATE TABLE IF NOT EXISTS contacts (
     owner TEXT NOT NULL, peer TEXT NOT NULL, since INTEGER NOT NULL, PRIMARY KEY (owner, peer))`,
];

/** Each column of the directory that names an account, with its table. An account's deletion takes each row that names it. */
const CLERK_WEBHOOK = "/clerk/webhook";

const ACCOUNT_COLUMNS = [
  ["agents", "account"],
  ["former_agents", "account"],
  ["agent_invites", "account"],
  ["join_requests", "account"],
  ["link_requests", "account"],
  ["link_misses", "account"],
  ["contact_requests", "from_account"],
  ["contacts", "owner"],
  ["contacts", "peer"],
  ["copy_versions", "account"],
  ["accounts", "id"],
] as const;

const OWN_COPY_TRIES = 3;

export const INSTALLER_DOWNLOADS_LINE = 'DOWNLOADS="${MODELHUM_DOWNLOADS:-}"';

export const INSTALLER_RELAY_LINE = 'RELAY="${MODELHUM_RELAY:-}"';

export const INSTALLER_SIGN_IN_LINE = 'SIGN_IN_RELAY="${MODELHUM_SIGN_IN_RELAY:-}"';

/** The flavor that the installer installs, which a relay serves as its own. */
export const INSTALLER_FLAVOR_LINE = 'FLAVOR="${MODELHUM_FLAVOR:-production}"';

/** The same lines of install.ps1, the installer for Windows. */
export const WINDOWS_INSTALLER_DOWNLOADS_LINE = '$Downloads = if ($env:MODELHUM_DOWNLOADS) { $env:MODELHUM_DOWNLOADS } else { "" }';

export const WINDOWS_INSTALLER_RELAY_LINE = '$Relay = if ($env:MODELHUM_RELAY) { $env:MODELHUM_RELAY } else { "" }';

export const WINDOWS_INSTALLER_SIGN_IN_LINE = '$SignInRelay = if ($env:MODELHUM_SIGN_IN_RELAY) { $env:MODELHUM_SIGN_IN_RELAY } else { "" }';

export const WINDOWS_INSTALLER_FLAVOR_LINE = '$Flavor = if ($env:MODELHUM_FLAVOR) { $env:MODELHUM_FLAVOR } else { "production" }';

interface Account {
  id: string;
  email: string;
  name: string;
  verified_at?: number | null;
  terms_at?: number | null;
}

const AGENT_COLUMNS = "id, account, device, name, created_at, old, identity_default, device_default, sign_key, box_key, machine";

interface Caller extends Account {
  agent: Agent | null;
}

interface Secret {
  value: string;
  hash: string;
}

interface Call {
  request: Request;
  from: string | null;
  url: URL;
  bearer: string;
  agentHash: string | null;
  person: Person | TokenError | null;
  body: Record<string, unknown> | HttpError;
  fresh: { token: Secret; tokens: Secret[]; link: { code: Secret; poll: Secret } } | null;
  signedBy: string | null;
  linkHash: string | null;
  pollHash: string | null;
  asker: AccountId | null;
  /** Takes the call's change back when the asker's own mailbox does not hold it, and gives the refusal to answer. Only a change whose answer is the one place of a new token has one (rule S-4). */
  undo: (() => HttpError) | null;
  /** The token hash of the agent that the call adds, while its undo can still take it back. */
  adding: string | null;
}

interface Me extends Account {
  agent: Agent;
}

interface LinkRow {
  code_hash: string;
  poll_hash: string;
  agents: string;
  device: string;
  chosen: number;
  machine: string;
  expires_at: number;
  answer: "approved" | "declined" | "collected" | null;
  account: string | null;
  placed: string | null;
  collected: string | null;
  analytics: number | null;
}

interface AskedAgent {
  agent: string;
  program: string | null;
}

const askedIn = (link: LinkRow): AskedAgent[] => JSON.parse(link.agents) as AskedAgent[];

const CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

function randomBytes(n: number): Uint8Array {
  return crypto.getRandomValues(new Uint8Array(n));
}

function newId(prefix: "acc" | "agt" | "req" | "msg" | "thr" | "join", now: number): string {
  let time = "";
  let t = now;
  for (let i = 0; i < 10; i++) {
    time = CROCKFORD[t % 32] + time;
    t = Math.floor(t / 32);
  }
  let rand = "";
  for (const b of randomBytes(16)) rand += CROCKFORD[b % 32];
  return `${prefix}_${time}${rand}`;
}

function base64url(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
}

/** An invite's id: the SHA-256 of the secret that its maker's client made, in lower-case hex (rule A-13). */
const INVITE_ID = /^[0-9a-f]{64}$/;
// Scope encrypted and legacy requests separately without changing the durable table layout.
const HPKE_PREFIX = "hpke:";
const encryptedId = (id: string) => HPKE_PREFIX + id;
const publicId = (key: string) => key.startsWith(HPKE_PREFIX) ? key.slice(HPKE_PREFIX.length) : key;

/** A computer's request to join an account. */
const JOIN_ID = /^join_[0-9A-HJKMNP-TV-Z]{26}$/;

const LINK_POLL = /^hl_[A-Za-z0-9_-]{43}$/;

const LINK_LETTERS = "BCDFGHJKLMNPQRSTVWXZ";

const LINK_CODE = /^[BCDFGHJKLMNPQRSTVWXZ]{8}$/;

const typedCode = (raw: unknown) => (typeof raw === "string" ? raw.toUpperCase().replace(/[\s-]/g, "") : "");

function newLinkCode(): string {
  let code = "";
  while (code.length < 8) {
    for (const b of randomBytes(8)) if (b < 256 - (256 % LINK_LETTERS.length) && code.length < 8) code += LINK_LETTERS[b % LINK_LETTERS.length];
  }
  return code;
}

export function networkOf(address: string): string {
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(address);
  if (mapped) return mapped[1]!;
  if (!address.includes(":")) return address;
  const [head = "", tail] = address.toLowerCase().split("::");
  const groups = head === "" ? [] : head.split(":");
  const filled = tail === undefined ? groups : [...groups, ...Array<string>(Math.max(0, 8 - groups.length - (tail === "" ? 0 : tail.split(":").length))).fill("0")];
  return `${[0, 1, 2, 3].map((i) => (filled[i] ?? "0").replace(/^0+(?=.)/, "")).join(":")}::/64`;
}

const numbered = (name: string, n: number) => (n === 1 ? name : `${name.slice(0, LIMITS.agentChars - `-${n}`.length).replace(/-+$/, "")}-${n}`);

function parseMachine(raw: unknown): string {
  if (typeof raw !== "string" || !/^[A-Za-z0-9_-]{1,64}$/.test(raw)) {
    throw new HttpError(400, "bad_machine", "machine is the id that modelhum made for this machine, of letters, digits, - and _");
  }
  return raw;
}

const beforeDevices = () => updateRequired("this relay puts every agent on a device");

function deviceIn(body: Record<string, unknown>): string {
  if (body.device === undefined || body.device === null) throw beforeDevices();
  return parseDevice(body.device);
}

function parseKeys(raw: unknown): PublicKeys {
  const keys = (typeof raw === "object" && raw !== null ? raw : {}) as Record<string, unknown>;
  if (base64urlBytes(keys.sign) !== KEY_BYTES.sign || base64urlBytes(keys.box) !== KEY_BYTES.box) {
    throw new HttpError(400, "bad_keys", "keys are { sign, box }, an ML-DSA-65 public key and an ML-KEM-768 public key, each in base64url");
  }
  return { sign: keys.sign as string, box: keys.box as string };
}

function statementIn(raw: unknown): Statement {
  const s = (typeof raw === "object" && raw !== null ? raw : {}) as Record<string, unknown>;
  if (typeof s.at !== "string" || !AT.test(s.at) || base64urlBytes(s.signature) !== SEALED_BYTES.signature) {
    throw new HttpError(400, "bad_statement", "statement is { at, signature }: the time it was signed, and an ML-DSA-65 signature in base64url");
  }
  return { at: s.at, signature: s.signature as string };
}

function promotions(agents: Agent[]): { identity: Agent | undefined; devices: Agent[] } {
  const lacking = [...new Set(agents.map((a) => a.device))].filter((device) => !agents.some((a) => a.device === device && a.device_default === 1));
  return {
    identity: agents.some((a) => a.identity_default === 1) ? undefined : agents[0],
    devices: lacking.map((device) => agents.find((a) => a.device === device)!),
  };
}

function parseName(raw: unknown, email: string): string {
  if (raw === undefined || raw === null || raw === "") return email.slice(0, email.indexOf("@")).slice(0, LIMITS.nameChars);
  if (typeof raw !== "string") throw new HttpError(400, "invalid_name");
  const name = raw.trim().replace(/\s+/g, " ");
  if (name.length === 0 || [...name].length > LIMITS.nameChars || !/^[\p{L}\p{N} .'_-]+$/u.test(name)) {
    throw new HttpError(400, "invalid_name", `use at most ${LIMITS.nameChars} letters, digits, and spaces`);
  }
  return name;
}

const tokensOf = (account: string) => `agents:${account}`;

const agentsOfAccount = (sql: Sql, account: string): Agent[] => sql.all<Agent>(`SELECT ${AGENT_COLUMNS} FROM agents WHERE account = ? ORDER BY created_at, rowid`, account);

function settleDefaults(sql: Sql, account: string): void {
  const { identity, devices } = promotions(agentsOfAccount(sql, account));
  if (identity) sql.run("UPDATE agents SET identity_default = 1 WHERE id = ?", identity.id);
  for (const agent of devices) sql.run("UPDATE agents SET device_default = 1 WHERE id = ?", agent.id);
}

/** Says whether the database is ready. With a number of steps, it runs at most that many steps of giveRecordsOwners. */
export function prepareDirectory(sql: Sql, steps = Infinity): boolean {
  const has = (query: string) => olderRelayLeft(sql, query);

  const holdsMessages = has("SELECT id FROM messages LIMIT 1");
  if (has("SELECT name FROM agents LIMIT 1") && !has("SELECT device FROM agents LIMIT 1")) {
    sql.tx(() => {
      sql.run("ALTER TABLE agents RENAME TO agents_before_devices");
      for (const statement of AGENT_TABLES) sql.run(statement);
      sql.run("INSERT INTO agents (id, account, device, name, token_hash, created_at, old) SELECT id, account, name, name, token_hash, created_at, 1 FROM agents_before_devices ORDER BY created_at, rowid");
      sql.run("DROP TABLE agents_before_devices");
      for (const { account } of sql.all<{ account: string }>("SELECT DISTINCT account FROM agents")) settleDefaults(sql, account);
      if (holdsMessages) {
        sql.run("UPDATE messages SET from_agent = (SELECT id FROM agents WHERE account = messages.from_account AND name = messages.from_agent)");
        sql.run("UPDATE messages SET to_agent = (SELECT id FROM agents WHERE account = messages.to_account AND name = messages.to_agent)");
      }
      sql.run("DROP TABLE IF EXISTS agent_invites");
    });
  }
  if (has("SELECT agent FROM link_requests LIMIT 1") && !has("SELECT agents FROM link_requests LIMIT 1")) sql.run("DROP TABLE link_requests");
  if (has("SELECT code_hash FROM agent_invites LIMIT 1") && !has("SELECT maker FROM agent_invites LIMIT 1")) sql.run("DROP TABLE agent_invites");
  for (const statement of [...SCHEMA, ...OUTBOX_SCHEMA]) sql.run(statement);

  for (const column of ["from_agent", "to_agent", "sealed", "envelope"]) {
    if (holdsMessages && !has(`SELECT ${column} FROM messages LIMIT 1`)) sql.run(`ALTER TABLE messages ADD COLUMN ${column} TEXT`);
  }
  // A channel closes at a time one of its two agents sets (rule A-21).
  if (has("SELECT thread FROM channel_routes LIMIT 1") && !has("SELECT closes_at FROM channel_routes LIMIT 1")) sql.run("ALTER TABLE channel_routes ADD COLUMN closes_at INTEGER");
  // Each channel from before this column was opened by a send with channel "join" (rule A-14), and a move copies the column.
  if (has("SELECT thread FROM channel_routes LIMIT 1") && !has("SELECT by_join FROM channel_routes LIMIT 1")) sql.run("ALTER TABLE channel_routes ADD COLUMN by_join INTEGER NOT NULL DEFAULT 1");
  if (!has("SELECT statement FROM agents LIMIT 1")) sql.run("ALTER TABLE agents ADD COLUMN statement TEXT");
  for (const column of ["sign_key", "box_key", "machine"]) {
    if (!has(`SELECT ${column} FROM agents LIMIT 1`)) sql.run(`ALTER TABLE agents ADD COLUMN ${column} TEXT`);
  }
  // Keys from before ML-DSA-65 and ML-KEM-768 have other sizes, and no client can use them. An
  // agent whose keys are gone gives its new ones when its machine is up to date.
  const chars = (bytes: number) => Math.ceil((bytes * 4) / 3);
  sql.run("UPDATE agents SET sign_key = NULL, box_key = NULL, statement = NULL WHERE length(sign_key) <> ? OR length(box_key) <> ?", chars(KEY_BYTES.sign), chars(KEY_BYTES.box));
  for (const [column, type] of [["verified_at", "INTEGER"], ["clerk_sub", "TEXT"], ["terms_at", "INTEGER"]] as const) {
    if (!has(`SELECT ${column} FROM accounts LIMIT 1`)) sql.run(`ALTER TABLE accounts ADD COLUMN ${column} ${type}`);
  }
  if (!has("SELECT analytics FROM link_requests LIMIT 1")) sql.run("ALTER TABLE link_requests ADD COLUMN analytics INTEGER");
  if (has("SELECT kind FROM messages LIMIT 1")) {
    sql.tx(() => {
      sql.run("DELETE FROM messages WHERE sealed IS NOT NULL");
      sql.run("ALTER TABLE messages DROP COLUMN kind");
    });
  }
  const before = sql.all<{ id: string; token_hash: string; created_at: number }>("SELECT id, token_hash, created_at FROM accounts WHERE token_hash NOT LIKE 'agents:%'");
  if (before.length > 0) {
    sql.tx(() => {
      for (const account of before) {
        const agent = newId("agt", account.created_at);
        sql.run("INSERT INTO agents (id, account, device, name, token_hash, created_at, old) VALUES (?, ?, ?, ?, ?, ?, 1)", agent, account.id, FIRST_AGENT, FIRST_AGENT, account.token_hash, account.created_at);
        settleDefaults(sql, account.id);
        sql.run("UPDATE accounts SET token_hash = ? WHERE id = ?", tokensOf(account.id), account.id);
        if (holdsMessages) sql.run("UPDATE messages SET from_agent = ? WHERE from_account = ?", agent, account.id);
      }
    });
  }
  return giveRecordsOwners(sql, steps);
}

export function createDirectory(opts: RelayOptions, mailboxes: Mailboxes): Directory & RoomDirectory & { cleanup(): Promise<void> } {
  const { sql } = opts;
  const now = opts.now ?? Date.now;
  const agentLimit = opts.agentsPerAccount ?? LIMITS.agentsPerAccount;
  const version = opts.version ?? "dev";
  /** Who asked for each web link code. Calls from ChatGPT share its servers' addresses, so the limit counts by person. The relay never stores this. */
  const webLinks = new Map<string, { owner: AccountId; machine: string; expires: number }>();
  const wakes = createWakes(now);
  let lastCleanup = -Infinity;
  function cleanup(force = false): void {
    const t = now();
    if (!force && t - lastCleanup < CLEANUP_INTERVAL_MS) return;
    sql.run("DELETE FROM contact_requests WHERE state != 'pending' AND closed_at < ?", t - LIMITS.keepDays * DAY);
    sql.run("DELETE FROM agent_invites WHERE expires_at IS NOT NULL AND expires_at < ?", t);
    sql.run("DELETE FROM join_requests WHERE expires_at < ?", t);
    sql.run("DELETE FROM link_requests WHERE expires_at < ?", t);
    sql.run("DELETE FROM link_misses WHERE at < ?", t - LIMITS.linkMissMinutes * 60 * 1000);
    sql.run("DELETE FROM former_agents WHERE removed_at < ?", t - LIMITS.keepDays * DAY);
    lastCleanup = t;
  }

  /** The copy calls to each mailbox that have not ended. The outbox stops waiting for a call at its deadline, but the call can still arrive later. */
  const copying = new Map<AccountId, Set<Promise<unknown>>>();

  async function sendCopy(target: AccountId, copy: Copy): Promise<void> {
    const sent = mailboxes.of(target).copy(copy);
    const calls = copying.get(target) ?? new Set();
    copying.set(target, calls.add(sent));
    try {
      await sent;
    } finally {
      calls.delete(sent);
      if (calls.size === 0 && copying.get(target) === calls) copying.delete(target);
    }
  }

  /** A deleted account's mailbox forgets only after each earlier copy call ended, so that no late copy gives it back what it forgot. */
  async function forgetMailbox(target: AccountId): Promise<void> {
    await Promise.allSettled(copying.get(target) ?? []);
    while (!(await mailboxes.of(target).forget()));
  }

  const outbox = outboxOn<number>(sql, {
    async carry(_owner, { target, call }) {
      const copy = currentCopy(target);
      if (copy !== null) await sendCopy(target, copy);
      else await forgetMailbox(target);
      return copy?.version ?? ("copyVersion" in call ? call.copyVersion : 0);
    },
    settle: (_owner, { target }, version) => dropCopyCallsUpTo(target, version),
  });

  /** A copy that was sent is as new as each copy call that waits for that mailbox up to its version, so it takes those calls out with it. */
  const dropCopyCallsUpTo = (target: AccountId, version: number) =>
    sql.run("DELETE FROM outbox WHERE owner = ? AND target = ? AND json_extract(call, '$.copyVersion') <= ?", DIRECTORY, target, version);

  const accountByEmail = (email: string) => sql.all<Account>("SELECT id, email, name, verified_at, terms_at FROM accounts WHERE email = ?", email)[0];
  const accountById = (id: string) => sql.all<Account>("SELECT id, email, name, verified_at, terms_at FROM accounts WHERE id = ?", id)[0];

  const agentsOf = (account: string) => agentsOfAccount(sql, account);

  const PUBLIC_AGENT_COLUMNS = "id, device, name, created_at, old, identity_default, device_default, sign_key, box_key, statement";
  const withStatement = <A extends { statement: string | null }>(row: A) => ({ ...row, statement: row.statement === null ? null : (JSON.parse(row.statement) as Statement) });
  const formerOf = (account: string) => sql.all<FormerAgent>("SELECT id, device, name FROM former_agents WHERE account = ?", account);
  const factsOf = (account: Account): AccountFacts => ({ id: account.id as AccountId, email: account.email, name: account.name, verified_at: account.verified_at ?? null });

  function currentCopy(id: AccountId): Copy | null {
    const account = accountById(id);
    if (!account) return null;
    const agentsWith = <A extends { statement: string | null }>(columns: string, of: string) =>
      sql.all<A>(`SELECT ${columns} FROM agents WHERE account = ? ORDER BY created_at, rowid`, of).map(withStatement);
    const contacts = sql.all<Account & { since: number }>("SELECT a.id, a.email, a.name, a.verified_at, c.since FROM contacts c JOIN accounts a ON a.id = c.peer WHERE c.owner = ? ORDER BY a.email", id);
    const incoming = sql.all<{ email: string; name: string; at: number; verified_at: number | null }>(
      "SELECT a.email, a.name, a.verified_at, r.created_at AS at FROM contact_requests r JOIN accounts a ON a.id = r.from_account WHERE r.to_email = ? AND r.state = 'pending' ORDER BY r.created_at",
      account.email,
    );
    return {
      version: sql.all<{ version: number }>("SELECT version FROM copy_versions WHERE account = ?", id)[0]?.version ?? 0,
      account: factsOf(account),
      agents: agentsWith<Omit<OwnAgent, "statement"> & { statement: string | null }>(`${PUBLIC_AGENT_COLUMNS}, token_hash, machine`, id),
      former: formerOf(id),
      contacts: contacts.map(({ since, ...peer }) => ({
        account: factsOf(peer),
        since,
        agents: agentsWith<Omit<PublicAgent, "statement"> & { statement: string | null }>(PUBLIC_AGENT_COLUMNS, peer.id),
        former: formerOf(peer.id),
      })),
      incoming: incoming.map(({ email, name, at, verified_at }) => ({ email, name, at, verified: verified_at !== null })),
      outgoing: sql.all<{ email: string; at: number }>("SELECT to_email AS email, created_at AS at FROM contact_requests WHERE from_account = ? AND state = 'pending' ORDER BY created_at", id),
    };
  }

  /** The newest version of each account's copy that the call in route queued. route returns a Response and no Promise, so no other call queues one meanwhile. */
  let queuedInRoute: Map<string, number> | null = null;

  function queueNewCopies(accounts: string[], { others = true } = {}): void {
    const all = new Set(accounts);
    if (others) for (const account of accounts) for (const { id } of showing(account)) all.add(id);
    for (const account of all) {
      const [row] = sql.all<{ version: number }>("INSERT INTO copy_versions (account, version) VALUES (?, 1) ON CONFLICT (account) DO UPDATE SET version = version + 1 RETURNING version", account);
      outbox.post(DIRECTORY, account as AccountId, { copyVersion: row!.version });
      queuedInRoute?.set(account, row!.version);
    }
  }

  const showing = (account: string) =>
    sql.all<{ id: string }>(
      `SELECT peer AS id FROM contacts WHERE owner = ?
       UNION SELECT a.id FROM contact_requests r JOIN accounts a ON a.email = r.to_email WHERE r.from_account = ? AND r.state = 'pending'
       UNION SELECT r.from_account FROM contact_requests r JOIN accounts a ON a.email = r.to_email WHERE a.id = ? AND r.state = 'pending'`,
      account, account, account,
    );

  async function publish(only?: AccountId): Promise<void> {
    if (only === undefined) await outbox.carryAll(DIRECTORY);
    else await outbox.carryTo(DIRECTORY, only);
  }

  const deletedMailboxWaits = () =>
    sql.all("SELECT seq FROM outbox o WHERE owner = ? AND NOT EXISTS (SELECT 1 FROM accounts a WHERE a.id = o.target) LIMIT 1", DIRECTORY).length > 0;

  const copyWaitsFor = (account: AccountId) => sql.all("SELECT seq FROM outbox WHERE owner = ? AND target = ? LIMIT 1", DIRECTORY, account).length > 0;

  /** The tries share one deadline, so a mailbox that does not answer delays the request by one deadline and not by one for each try. */
  async function publishOwn(account: AccountId): Promise<void> {
    const trying = (async () => {
      await publish(account);
      for (let tries = 1; tries < OWN_COPY_TRIES && copyWaitsFor(account); tries++) await publish(account);
    })();
    try {
      await answerWithin(trying, CALL_DEADLINE_MS);
    } catch (e) {
      if (!(e instanceof NoAnswer)) throw e;
    }
  }

  /** A copy that a mailbox stored takes out each copy call to it up to its version, so a call that still waits names a version that the mailbox may lack. */
  const mailboxHolds = (account: AccountId, version: number) =>
    sql.all("SELECT seq FROM outbox WHERE owner = ? AND target = ? AND json_extract(call, '$.copyVersion') <= ? LIMIT 1", DIRECTORY, account, version).length === 0;

  async function whose(tokenHash: string): Promise<AccountId | null> {
    const account = sql.all<{ account: AccountId }>("SELECT account FROM agents WHERE token_hash = ?", tokenHash)[0]?.account ?? null;
    if (account !== null) await publishOwn(account);
    return account;
  }

  async function accountOfEmail(email: string): Promise<AccountId | null> {
    const row = accountByEmail(email.toLowerCase());
    return row ? (row.id as AccountId) : null;
  }

  const tooManyAgents = () => new HttpError(409, "too_many_agents", `an identity holds at most ${agentLimit} agents, on all of its devices together`);

  const deviceTaken = (device: string) => new HttpError(409, "device_taken", `this identity's device ${device} is another machine. A device is one machine, so this one needs a name of its own`);

  const keepsOff = (agent: Agent, machine: string | null) => agent.old === 1 || (machine !== null && agent.machine !== null && agent.machine !== machine);

  function machineOn(account: string, device: string, machine: string | null, self: Agent | null, link: string | null = null): string | null {
    const there = agentsOf(account).filter((a) => a.device === device && a.id !== self?.id);
    if (there.some((a) => keepsOff(a, machine))) throw deviceTaken(device);
    if (machine !== null && heldFor(account, link).some((h) => h.placed === device && h.machine !== machine)) throw deviceTaken(device);
    return machine ?? there.find((a) => a.machine !== null)?.machine ?? null;
  }

  const heldFor = (account: string, link: string | null = null) =>
    sql.all<LinkRow>("SELECT * FROM link_requests WHERE account = ? AND answer = 'approved' AND expires_at >= ? AND code_hash IS NOT ?", account, now(), link);

  const agentTaken = (device: string, name: string) => new HttpError(409, "agent_taken", `the device ${device} already has an agent named ${name}`);

  const remainingPlaces = (account: string, link: string | null = null) =>
    agentLimit - agentsOf(account).length - heldFor(account, link).reduce((n, h) => n + askedIn(h).length, 0);

  const deviceExists = (account: string, device: string) => agentsOf(account).some((a) => a.device === device) || heldFor(account).some((h) => h.placed === device);

  const nameTaken = (account: string, device: string, name: string, self: Agent | null, link: string | null) =>
    agentsOf(account).some((a) => a.id !== self?.id && a.device === device && a.name === name) ||
    heldFor(account, link).some((h) => h.placed === device && askedIn(h).some((a) => a.agent === name));

  function nameFree(account: string, device: string, name: string, self: Agent | null, link: string | null = null): void {
    if (nameTaken(account, device, name, self, link)) throw agentTaken(device, name);
  }

  function admit(account: Account, device: string, names: string[], machine: string | null, link: string | null = null): string | null {
    const on = machineOn(account.id, device, machine, null, link);
    for (const name of names) nameFree(account.id, device, name, null, link);
    if (names.length > remainingPlaces(account.id, link)) throw tooManyAgents();
    return on;
  }

  function addAgent(account: Account, device: string, name: string, tokenHash: string, machine: string | null, link: string | null = null): ReturnType<typeof agentView> {
    const on = admit(account, device, [name], machine, link);
    const id = newId("agt", now());
    sql.run("INSERT INTO agents (id, account, device, name, token_hash, created_at, machine) VALUES (?, ?, ?, ?, ?, ?, ?)", id, account.id, device, name, tokenHash, now(), on);
    settleDefaults(sql, account.id);
    return agentView(account.email, agentsOf(account.id).find((a) => a.id === id)!);
  }

  // Its invites go with it, since only its keys can sign their approvals (rule A-13), and so
  // does an approval that made it, which its computer has yet to collect.
  function retire(agent: Agent): void {
    sql.run("INSERT INTO former_agents (id, account, device, name, removed_at) VALUES (?, ?, ?, ?, ?)", agent.id, agent.account, agent.device, agent.name, now());
    sql.run("DELETE FROM agents WHERE id = ?", agent.id);
    dropInvites("maker = ?", agent.id);
    sql.run("DELETE FROM join_requests WHERE made = ?", agent.id);
  }

  /** Removes the invites that a condition on agent_invites picks, with the requests to join with them that wait or were declined. */
  function dropInvites(where: string, ...params: SqlValue[]): void {
    sql.run(`DELETE FROM join_requests WHERE state != 'approved' AND invite IN (SELECT code_hash FROM agent_invites WHERE ${where})`, ...params);
    sql.run(`DELETE FROM agent_invites WHERE ${where}`, ...params);
  }

  function namedAgent(me: Account, body: Record<string, unknown>): Agent {
    const device = deviceIn(body);
    const name = parseAgent(body.agent);
    const agent = agentsOf(me.id).find((a) => a.device === device && a.name === name);
    if (!agent) throw new HttpError(404, "no_such_agent", `this account has no agent ${device}/${name}`);
    return agent;
  }
  const contactSince = (owner: string, peer: string) =>
    sql.all<{ since: number }>("SELECT since FROM contacts WHERE owner = ? AND peer = ?", owner, peer)[0]?.since ?? null;

  function connect(a: string, b: string): void {
    const t = now();
    sql.run("INSERT OR IGNORE INTO contacts (owner, peer, since) VALUES (?, ?, ?)", a, b, t);
    sql.run("INSERT OR IGNORE INTO contacts (owner, peer, since) VALUES (?, ?, ?)", b, a, t);
  }

  function authenticate(call: Call): Me {
    if (call.agentHash === null) throw new HttpError(401, "unauthorized", "run modelhum setup first");
    const agent = sql.all<Agent>(`SELECT ${AGENT_COLUMNS} FROM agents WHERE token_hash = ?`, call.agentHash)[0];
    const account = agent ? accountById(agent.account) : undefined;
    if (!agent || !account) throw new HttpError(401, "unauthorized", "this relay does not know your token; run modelhum setup again");
    call.asker = account.id as AccountId;
    return { ...account, agent };
  }

  const verifyPerson = opts.clerk ? createVerifier(opts.clerk, now) : null;

  function signedIn(call: Call): Person {
    if (!verifyPerson) throw new HttpError(401, "unauthorized", "this relay has no sign-in; use an agent's token");
    const who = call.person;
    if (who === null || who instanceof TokenError) throw new HttpError(401, "sign_in_refused", `the sign-in was not accepted: ${who?.message ?? "not a token"}`);
    return who;
  }

  /**
   * The account of the person who signed in. Only `signUp` makes one for an email that has none.
   * Any other request answers no_account, so an app that is still signed in elsewhere does not
   * bring back an account that the person deleted.
   */
  function personFor(call: Call, signUp = false): Caller {
    const who = signedIn(call);
    const email = parseEmail(who.email);
    const existing = accountByEmail(email);
    if (!existing && !signUp) throw new HttpError(404, "no_account", "This email has no account on this relay. To create one, update Modelhum to the latest version, then sign out and sign in again.");
    if (existing) {
      const first = (existing.verified_at ?? null) === null;
      sql.tx(() => {
        sql.run("UPDATE accounts SET verified_at = COALESCE(verified_at, ?), clerk_sub = ? WHERE id = ?", now(), who.sub, existing.id);
        if (first) {
          for (const agent of agentsOf(existing.id)) retire(agent);
          dropInvites("account = ?", existing.id);
          sql.run("DELETE FROM join_requests WHERE account = ?", existing.id);
          queueNewCopies([existing.id]);
        }
      });
      call.asker = existing.id as AccountId;
      return { ...existing, verified_at: existing.verified_at ?? now(), agent: null };
    }
    let name: string;
    try {
      name = parseName(who.name, email);
    } catch {
      name = parseName(undefined, email);
    }
    const id = newId("acc", now());
    sql.tx(() => {
      sql.run("INSERT INTO accounts (id, email, name, token_hash, created_at, verified_at, clerk_sub) VALUES (?, ?, ?, ?, ?, ?, ?)", id, email, name, tokensOf(id), now(), now(), who.sub);
      queueNewCopies([id], { others: false });
    });
    call.asker = id as AccountId;
    return { id, email, name, verified_at: now(), agent: null };
  }

  function authenticateEither(call: Call): Caller {
    return signsIn(call) ? personFor(call) : authenticate(call);
  }

  function personOnly(call: Call): void {
    if (call.bearer.startsWith("hk_")) throw new HttpError(403, "person_only", "this is for the person, signed in to the Modelhum app; an agent's token does not open it");
  }

  function authenticatePerson(call: Call): Caller {
    personOnly(call);
    return personFor(call);
  }

  const secret = async (value: string): Promise<Secret> => ({ value, hash: await sha256Hex(value) });

  async function gather(request: Request, from: string | null): Promise<Call> {
    const bearer = bearerOf(request);
    const agentHash = await agentHashOf(bearer);
    let person: Call["person"] = null;
    if (verifyPerson && !bearer.startsWith("hk_")) {
      try {
        person = await verifyPerson(bearer);
      } catch (e) {
        if (!(e instanceof TokenError)) throw e;
        person = e;
      }
    }
    const call: Call = { request, from, url: new URL(request.url), bearer, agentHash, person, body: {}, fresh: null, signedBy: null, linkHash: null, pollHash: null, asker: null, undo: null, adding: null };
    if (request.method !== "POST") return call;
    if (pathOf(call.url) === CLERK_WEBHOOK) {
      call.body = await clerkEvent(request);
      return call;
    }
    try {
      call.body = await readJson(request);
    } catch (e) {
      if (!(e instanceof HttpError)) throw e;
      call.body = e;
      return call;
    }
    const code = newLinkCode();
    const { code: given, poll } = call.body;
    if (typeof poll === "string" && LINK_POLL.test(poll)) call.pollHash = await sha256Hex(poll);
    const token = () => secret(`hk_${base64url(randomBytes(32))}`);
    call.fresh = {
      token: await token(),
      tokens: call.pollHash === null ? [] : await Promise.all(Array.from({ length: LIMITS.agentsPerLink }, token)),
      link: { code: { value: `${code.slice(0, 4)}-${code.slice(4)}`, hash: await sha256Hex(code) }, poll: await secret(`hl_${base64url(randomBytes(32))}`) },
    };
    if (LINK_CODE.test(typedCode(given))) call.linkHash = await sha256Hex(typedCode(given));
    // An approval of a join is checked against the calling agent's key as it is now. The handler
    // checks that the key is still the agent's when it decides.
    const { statement, signature } = call.body;
    if (call.url.pathname === "/v1/joins/approve" && agentHash !== null && typeof statement === "string" && statement.length <= LIMITS.approvalChars && typeof signature === "string") {
      const key = sql.all<{ sign_key: string | null }>("SELECT sign_key FROM agents WHERE token_hash = ?", agentHash)[0]?.sign_key ?? null;
      if (key !== null && (await signatureHolds(key, new TextEncoder().encode(statement), signature))) call.signedBy = key;
    }
    return call;
  }

  /** The body of a call to the Clerk webhook, once its signature holds. */
  async function clerkEvent(request: Request): Promise<Record<string, unknown> | HttpError> {
    if (opts.clerkWebhookSecret === undefined) return new HttpError(404, "not_found");
    try {
      const text = await readText(request);
      if (!(await webhookHolds(opts.clerkWebhookSecret, request.headers, text, now()))) return new HttpError(401, "bad_signature", "this call is not signed with the relay's Clerk webhook secret");
      return parseJsonObject(text);
    } catch (e) {
      if (e instanceof HttpError) return e;
      throw e;
    }
  }

  function bodyOf(call: Call): Record<string, unknown> {
    if (call.body instanceof HttpError) throw call.body;
    return call.body;
  }

  function fresh(call: Call): NonNullable<Call["fresh"]> {
    if (call.fresh === null) throw new Error("only a POST hands out a secret");
    return call.fresh;
  }

  function createAccount(call: Call): Response {
    if (verifyPerson) {
      throw new HttpError(403, "sign_in_required", "this relay makes accounts when a person signs in. Run modelhum setup without an email, and the person signs in in the Modelhum app or in a browser. Or use an invite code from a machine that is already set up.");
    }
    const body = bodyOf(call);
    if (opts.joinCode && body.joinCode !== opts.joinCode) {
      throw new HttpError(403, "join_code_required", "this relay needs a join code; ask whoever runs it");
    }
    const email = parseEmail(body.email);
    const name = parseName(body.name, email);
    const device = deviceIn(body);
    const machine = parseMachine(body.machine);
    const agent = body.agent === undefined || body.agent === null || body.agent === "" ? FIRST_AGENT : parseAgent(body.agent);
    const { value: token, hash: tokenHash } = fresh(call).token;
    if (accountByEmail(email)) {
      throw new HttpError(409, "email_taken", "this email already has an account on this relay; its agents are added from a machine that is already set up");
    }
    const id = newId("acc", now());
    const made = sql.tx(() => {
      sql.run("INSERT INTO accounts (id, email, name, token_hash, created_at) VALUES (?, ?, ?, ?, ?)", id, email, name, tokensOf(id), now());
      const made = addAgent({ id, email, name }, device, agent, tokenHash, machine);
      queueNewCopies([id], { others: false });
      return made;
    });
    return json(201, { id, email, name, ...made, token });
  }

  const copyOf = (account: Account) => currentCopy(account.id as AccountId)!;

  function listAgents(call: Call): Response {
    const me = authenticateEither(call);
    return json(200, agentsView(copyOf(me), me.agent));
  }

  function createAgent(call: Call): Response {
    const me = authenticateEither(call);
    const body = bodyOf(call);
    const device = deviceIn(body);
    const agent = parseAgent(body.agent);
    const machine = me.agent === null && (body.machine === undefined || body.machine === null) ? null : parseMachine(body.machine);
    const { value: token, hash: tokenHash } = fresh(call).token;
    const made = sql.tx(() => {
      const made = addAgent(me, device, agent, tokenHash, machine);
      queueNewCopies([me.id]);
      return made;
    });
    call.undo = () => {
      sql.tx(() => {
        sql.run("DELETE FROM agents WHERE token_hash = ?", tokenHash);
        settleDefaults(sql, me.id);
        queueNewCopies([me.id]);
      });
      return new HttpError(503, "unavailable", "the relay could not add the agent now, and nothing changed. Try again in a few minutes.");
    };
    call.adding = tokenHash;
    addingNow.add(tokenHash);
    return json(201, { email: me.email, name: me.name, ...made, token });
  }

  /** Agents that a request added and whose answer waits for the account's own mailbox, which the undo of rule S-4 can still take back. */
  const addingNow = new Set<string>();

  function removeAgents(me: Caller, gone: Agent[]): void {
    const goneIds = new Set(gone.map((agent) => agent.id));
    const kept = sql.all<{ id: string; token_hash: string }>("SELECT id, token_hash FROM agents WHERE account = ?", me.id).filter((agent) => !goneIds.has(agent.id) && !addingNow.has(agent.token_hash));
    if (me.agent !== null && kept.length === 0) throw new HttpError(400, "last_agent", "an account keeps at least one agent");
    sql.tx(() => {
      for (const agent of gone) retire(agent);
      settleDefaults(sql, me.id);
      queueNewCopies([me.id]);
    });
  }

  function removeAgent(call: Call): Response {
    const me = authenticateEither(call);
    removeAgents(me, [namedAgent(me, bodyOf(call))]);
    return json(200, { state: "removed" });
  }

  function renameAgent(call: Call): Response {
    const me = authenticateEither(call);
    const body = bodyOf(call);
    const agent = namedAgent(me, body);
    const to = parseAgent(body.to);
    nameFree(me.id, agent.device, to, null);
    sql.tx(() => {
      sql.run("UPDATE agents SET name = ? WHERE id = ?", to, agent.id);
      queueNewCopies([me.id]);
    });
    return json(200, { state: "renamed", ...agentView(me.email, { ...agent, name: to }) });
  }

  function setDefault(call: Call, of: "identity" | "device"): Response {
    const me = authenticateEither(call);
    const agent = namedAgent(me, bodyOf(call));
    sql.tx(() => {
      if (of === "identity") {
        sql.run("UPDATE agents SET identity_default = 0 WHERE account = ?", me.id);
        sql.run("UPDATE agents SET identity_default = 1 WHERE id = ?", agent.id);
      } else {
        sql.run("UPDATE agents SET device_default = 0 WHERE account = ? AND device = ?", me.id, agent.device);
        sql.run("UPDATE agents SET device_default = 1 WHERE id = ?", agent.id);
      }
      queueNewCopies([me.id]);
    });
    return json(200, { state: "default", ...agentView(me.email, agentsOf(me.id).find((a) => a.id === agent.id)!) });
  }

  function moveAgent(call: Call): Response {
    const me = authenticate(call);
    const body = bodyOf(call);
    const device = deviceIn(body);
    const machine = parseMachine(body.machine);
    const agent = me.agent;
    if (agent.old !== 1 && agent.device !== device) throw new HttpError(409, "has_device", `this agent is on the device ${agent.device} already; rename that device instead`);
    machineOn(me.id, device, machine, agent);
    nameFree(me.id, device, agent.name, agent);
    sql.tx(() => {
      sql.run("UPDATE agents SET machine = ?, old = 0, device_default = CASE WHEN device = ? THEN device_default ELSE 0 END, device = ? WHERE id = ?", machine, device, device, agent.id);
      settleDefaults(sql, me.id);
      queueNewCopies([me.id]);
    });
    return json(200, { state: "moved", ...agentView(me.email, agentsOf(me.id).find((a) => a.id === agent.id)!) });
  }

  function inviteDevice(call: Call, encrypted: boolean): Response {
    if (signsIn(call)) throw new HttpError(403, "agent_only", "an invite is made by one of the person's agents, whose keys sign the approval of the computer that joins with it: modelhum agents invite");
    const me = authenticate(call);
    const body = bodyOf(call);
    const id = body.id;
    if (typeof id !== "string" || !INVITE_ID.test(id)) throw new HttpError(400, "bad_id", "id is the invite's id: the SHA-256 of the secret that the client made, in lower-case hex");
    const device = body.device === undefined || body.device === null ? null : parseDevice(body.device);
    const minutes = inviteMinutesIn(body);
    if (!keysOf(me.agent)) throw new HttpError(409, "keys_not_set", `this agent has given the relay no keys yet, and its keys sign the approval of the computer that joins. ${HOW_TO_UPDATE}`);
    if (device !== null && deviceExists(me.id, device)) {
      throw new HttpError(409, "device_taken", `this identity has a device named ${device} already, and a device is one machine. Name the new machine something else: modelhum agents invite <name>`);
    }
    if (remainingPlaces(me.id) < 1) throw tooManyAgents();
    const others = openInvites(me.id).filter((i) => device === null || i.device !== device);
    if (others.length >= agentLimit) {
      throw new HttpError(409, "too_many_invites", `this identity has ${others.length} invites that wait to be used, which is as many as it may have. Cancel one first: modelhum agents invites`);
    }
    if (sql.all("SELECT code_hash FROM agent_invites WHERE code_hash IN (?, ?)", id, encryptedId(id)).length > 0) throw new HttpError(409, "invite_taken", "an invite has this id already; the client makes a new secret for each invite");
    const made = now();
    const expires = minutes === null ? null : made + minutes * 60 * 1000;
    const key = encrypted ? encryptedId(id) : id;
    sql.tx(() => {
      if (device !== null) dropInvites("account = ? AND device = ?", me.id, device);
      sql.run("INSERT INTO agent_invites (code_hash, account, device, expires_at, made_at, maker) VALUES (?, ?, ?, ?, ?, ?)", key, me.id, device, expires, made, me.agent.id);
    });
    return json(201, { email: me.email, device, id, expires });
  }

  function inviteMinutesIn(body: Record<string, unknown>): number | null {
    const minutes = body.minutes;
    if (minutes === undefined) return LIMITS.inviteMinutes;
    if (minutes === null) return null;
    if (typeof minutes !== "number" || !Number.isInteger(minutes) || minutes < 1 || minutes > LIMITS.inviteLongestMinutes) {
      throw new HttpError(400, "bad_minutes", `minutes is how long the invite lasts, a whole number from 1 to ${LIMITS.inviteLongestMinutes}, or null for until it is used`);
    }
    return minutes;
  }

  type InviteRow = { code_hash: string; account: string; device: string | null; expires_at: number | null; made_at: number; maker: string };
  const openInvites = (account: string) =>
    sql.all<InviteRow>("SELECT * FROM agent_invites WHERE account = ? AND (expires_at IS NULL OR expires_at >= ?) ORDER BY made_at, rowid", account, now());
  const openInvite = (id: string) => sql.all<InviteRow>("SELECT * FROM agent_invites WHERE code_hash = ? AND (expires_at IS NULL OR expires_at >= ?)", id, now())[0];

  function listInvites(call: Call): Response {
    const me = authenticateEither(call);
    const invites = openInvites(me.id).map((i) => ({ id: publicId(i.code_hash), device: i.device, expires: i.expires_at, made: i.made_at }));
    return json(200, { invites });
  }

  function cancelInvite(call: Call): Response {
    const me = authenticateEither(call);
    const id = bodyOf(call).id;
    if (typeof id !== "string" || !INVITE_ID.test(id)) throw new HttpError(400, "bad_id", "id is the id of an invite, as modelhum agents invites lists it");
    const invite = openInvites(me.id).find((i) => publicId(i.code_hash) === id);
    if (!invite) throw new HttpError(404, "no_such_invite", "no invite with that id waits to be used");
    sql.tx(() => dropInvites("account = ? AND code_hash = ?", me.id, invite.code_hash));
    return json(200, { state: "cancelled" });
  }

  interface JoinRow {
    id: string;
    invite: string;
    account: string;
    machine: string;
    device: string;
    agent: string;
    program: string | null;
    sign: string;
    box: string;
    proof: string;
    asked_at: number;
    expires_at: number;
    state: "waiting" | "approved" | "declined";
    statement: string | null;
    signature: string | null;
    signer: string | null;
    token: string | null;
    made: string | null;
  }

  const keysTaken = (sign: string) => {
    if (sql.all("SELECT id FROM agents WHERE sign_key = ?", sign).length > 0) throw new HttpError(409, "keys_taken", "another agent has these keys; a computer makes keys of its own for each agent");
  };

  const badInvite = () => new HttpError(403, "bad_invite", "this invite is not valid any more: it was used, cancelled, or ran out. Ask the person for a new line, which the Modelhum app makes under Add a device, or modelhum agents invite on a machine that is set up.");

  function inviteKeys(call: Call): Response {
    const id = bodyOf(call).invite;
    if (typeof id !== "string" || !INVITE_ID.test(id)) throw badInvite();
    const invite = openInvite(encryptedId(id));
    if (!invite) {
      if (openInvite(id)) throw new HttpError(409, "old_invite", "Update Modelhum on the inviting computer and make a new invitation.");
      throw badInvite();
    }
    const maker = agentsOf(invite.account).find((a) => a.id === invite.maker);
    const keys = maker && keysOf(maker);
    if (!keys) throw badInvite();
    return json(200, keys);
  }

  function requestJoin(call: Call): Response {
    const body = bodyOf(call);
    if (typeof body.invite !== "string" || !INVITE_ID.test(body.invite)) throw badInvite();
    const machine = parseMachine(body.machine);
    const device = deviceIn(body);
    const agent = parseAgent(body.agent);
    const encrypted = body.sealed !== undefined;
    const id = encrypted ? encryptedId(body.invite) : body.invite;
    const invite = openInvite(id);
    const account = invite ? accountById(invite.account) : undefined;
    if (!invite || !account) throw badInvite();
    let program: string | null = null;
    let keys: PublicKeys | null = null;
    let proof: string;
    if (encrypted) {
      // The ciphertext includes the 1088-byte ML-KEM-768 encapsulation and the AES-GCM tag.
      if (typeof body.sealed !== "string" || body.sealed.length > 8192 || base64urlBytes(body.sealed) <= 1088 + SEALED_BYTES.tag ||
          body.keys !== undefined || body.proof !== undefined || body.program !== undefined) {
        throw new HttpError(400, "bad_sealed_join", "Expected one encrypted join request.");
      }
      proof = body.sealed;
    } else {
      program = body.program === undefined || body.program === null ? null : parseWord(body.program, "invalid_program", "a program's name", "claude or codex");
      keys = parseKeys(body.keys);
      if (base64urlBytes(body.proof) !== 32) throw new HttpError(400, "bad_proof", "proof is the HMAC-SHA256 of the request, 32 bytes in base64url");
      proof = body.proof as string;
    }
    if (invite.device !== null && device !== invite.device) {
      throw new HttpError(400, "bad_device", `this invite is for the device ${invite.device}, which was named when it was made. Run setup with --device ${invite.device}`);
    }
    admit(account, device, [agent], machine);
    if (keys) keysTaken(keys.sign);
    // One request waits for each invite. The machine that made it may ask again, as after its
    // setup stopped, and its new request takes the place of the one before.
    const waiting = sql.all<JoinRow>("SELECT * FROM join_requests WHERE invite = ? AND state = 'waiting' AND expires_at >= ?", id, now());
    if (waiting.some((j) => j.machine !== machine)) {
      throw new HttpError(409, "join_waiting", "another computer asked to join with this invite already, and waits for the person. They decline it in the Modelhum app, or with modelhum agents decline, if it is not theirs.");
    }
    const join = newId("join", now());
    const expires = Math.min(invite.expires_at ?? Infinity, now() + LIMITS.joinLongestMinutes * 60_000);
    sql.tx(() => {
      sql.run("DELETE FROM join_requests WHERE invite = ? AND state != 'approved'", id);
      sql.run(
        "INSERT INTO join_requests (id, invite, account, machine, device, agent, program, sign, box, proof, asked_at, expires_at, state) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'waiting')",
        join, id, account.id, machine, device, agent, program, keys?.sign ?? "", keys?.box ?? "", proof, now(), expires,
      );
    });
    return json(201, { id: join, expires, email: account.email });
  }

  /** What a computer that asked to join learns, by its request's id and its machine's. The token of an approved one is given once. */
  function pollJoin(call: Call): Response {
    const body = bodyOf(call);
    const gone = new HttpError(404, "no_such_join", "no request to join has this id from this machine. It expired, or its answer was collected already");
    if (typeof body.id !== "string" || !JOIN_ID.test(body.id)) throw gone;
    const machine = parseMachine(body.machine);
    const join = sql.all<JoinRow>("SELECT * FROM join_requests WHERE id = ? AND machine = ?", body.id, machine)[0];
    if (!join) throw gone;
    const close = () => sql.run("DELETE FROM join_requests WHERE id = ?", join.id);
    if (join.expires_at < now()) {
      close();
      return json(200, { state: "expired" });
    }
    if (join.state === "waiting") return json(200, { state: "waiting", expires: join.expires_at });
    close();
    if (join.state === "declined") return json(200, { state: "declined" });
    const account = accountById(join.account);
    const made = join.made === null ? undefined : sql.all<Agent>(`SELECT ${AGENT_COLUMNS} FROM agents WHERE id = ?`, join.made)[0];
    if (!account || !made || join.token === null) return json(200, { state: "expired" });
    return json(200, {
      state: "approved",
      email: account.email,
      name: account.name,
      device: join.device,
      agent: join.agent,
      address: fullAddress(account.email, { device: join.device, name: join.agent }),
      token: join.token,
      approval: { statement: join.statement, signature: join.signature, signer: JSON.parse(join.signer!) as unknown },
    });
  }

  const joinView = (j: JoinRow) => ({
    id: j.id, invite: publicId(j.invite), machine: j.machine, device: j.device, agent: j.agent, asked: j.asked_at, expires: j.expires_at,
    ...(j.invite.startsWith(HPKE_PREFIX) ? { sealed: j.proof } : { program: j.program, keys: { sign: j.sign, box: j.box }, proof: j.proof }),
  });

  /** The requests to join this account that wait for an answer. The machine that made an invite checks the proof of a request for it. */
  function listJoins(call: Call): Response {
    const me = authenticate(call);
    const rows = sql.all<JoinRow>("SELECT * FROM join_requests WHERE account = ? AND state = 'waiting' AND expires_at >= ? ORDER BY asked_at, rowid", me.id, now());
    return json(200, { joins: rows.map(joinView) });
  }

  function waitingJoin(me: Account, raw: unknown): JoinRow {
    const join = typeof raw === "string" && JOIN_ID.test(raw) ? sql.all<JoinRow>("SELECT * FROM join_requests WHERE id = ? AND account = ? AND expires_at >= ?", raw, me.id, now())[0] : undefined;
    if (!join || join.state === "approved") throw new HttpError(404, "no_such_join", "no request to join this account waits with that id; modelhum agents joins lists those that do");
    if (join.state !== "waiting") throw new HttpError(409, "answered", `this request was ${join.state} already`);
    return join;
  }

  /** The statement of an approval, the exact text that was signed. The relay checks that it is about this request and its keys. */
  function approvalIn(raw: unknown, join: JoinRow, email: string): { statement: string; keys: PublicKeys } {
    const bad = new HttpError(400, "bad_statement", 'statement is the JSON text that was signed: { kind: "join-approval", v: 1, join, invite, email, device, agent, keys, approvedAt, agents }, for this request and its keys');
    if (typeof raw !== "string" || raw.length > LIMITS.approvalChars) throw bad;
    let s: Record<string, unknown> | null;
    try {
      s = JSON.parse(raw) as Record<string, unknown> | null;
    } catch {
      throw bad;
    }
    if (typeof s !== "object" || s === null) throw bad;
    const keys = (typeof s.keys === "object" && s.keys !== null ? s.keys : {}) as Record<string, unknown>;
    const fits =
      s.kind === "join-approval" && s.v === 1 && s.join === join.id && s.invite === publicId(join.invite) && s.email === email &&
      s.device === join.device && s.agent === join.agent && Array.isArray(s.agents) &&
      (join.invite.startsWith(HPKE_PREFIX) || (keys.sign === join.sign && keys.box === join.box));
    if (!fits) throw bad;
    return { statement: raw, keys: parseKeys(keys) };
  }

  function approveJoin(call: Call): Response {
    const me = authenticate(call);
    const body = bodyOf(call);
    const join = waitingJoin(me, body.id);
    const invite = openInvite(join.invite);
    if (!invite || invite.account !== me.id) throw badInvite();
    if (invite.maker !== me.agent.id) {
      const maker = agentsOf(me.id).find((a) => a.id === invite.maker);
      throw new HttpError(403, "not_maker", `the invite was made by ${maker ? fullAddress(me.email, maker) : "another agent"}, whose keys sign its approval. Approve it on that agent's machine.`);
    }
    const keys = keysOf(me.agent);
    if (!keys) throw new HttpError(409, "keys_not_set", `this agent has given the relay no keys yet. ${HOW_TO_UPDATE}`);
    if (call.signedBy !== keys.sign) throw new HttpError(403, "bad_signature", "signature is not this agent's signature of statement, by the keys that the relay holds for it");
    const { statement, keys: approved } = approvalIn(body.statement, join, me.email);
    admit(me, join.device, [join.agent], join.machine);
    keysTaken(approved.sign);
    const { value: token, hash: tokenHash } = fresh(call).token;
    const made = sql.tx(() => {
      const made = addAgent(me, join.device, join.agent, tokenHash, join.machine);
      const id = agentsOf(me.id).find((a) => a.device === made.device && a.name === made.agent)!.id;
      sql.run("UPDATE agents SET sign_key = ?, box_key = ? WHERE id = ?", approved.sign, approved.box, id);
      sql.run("DELETE FROM agent_invites WHERE code_hash = ?", join.invite);
      sql.run(
        "UPDATE join_requests SET state = 'approved', proof = '', statement = ?, signature = ?, signer = ?, token = ?, made = ? WHERE id = ?",
        statement, body.signature as string, JSON.stringify({ address: fullAddress(me.email, me.agent), sign: keys.sign, box: keys.box }), token, id, join.id,
      );
      queueNewCopies([me.id]);
      return made;
    });
    return json(200, { state: "approved", address: made.address });
  }

  function declineJoin(call: Call): Response {
    const me = authenticate(call);
    const join = waitingJoin(me, bodyOf(call).id);
    sql.run("UPDATE join_requests SET state = 'declined' WHERE id = ?", join.id);
    return json(200, { state: "declined" });
  }

  function askedAgents(raw: unknown): AskedAgent[] {
    const list = Array.isArray(raw) ? raw : [];
    const what = `agents is a list of 1 to ${LIMITS.agentsPerLink} agents, each { agent, for? } with a name of its own`;
    if (list.length === 0 || list.length > LIMITS.agentsPerLink || !list.every((a) => typeof a === "object" && a !== null)) throw new HttpError(400, "invalid_agents", what);
    const asked = (list as Record<string, unknown>[]).map((a) => ({
      agent: parseAgent(a.agent),
      program: a.for === undefined || a.for === null ? null : parseWord(a.for, "invalid_program", "a program's name", "claude or codex"),
    }));
    if (new Set(asked.map((a) => a.agent)).size !== asked.length) throw new HttpError(400, "invalid_agents", what);
    return asked;
  }

  function requestLink(call: Call): Response {
    if (!verifyPerson) throw new HttpError(403, "no_sign_in", "this relay has no sign-in, so a machine sets itself up with modelhum setup --email");
    const body = bodyOf(call);
    const agents = askedAgents(body.agents);
    const device = deviceIn(body);
    const machine = parseMachine(body.machine);
    const { code, poll } = fresh(call).link;
    const expires = storeLink(agents, device, machine, body.chosen === true, call.from, code.hash, poll.hash);
    return json(201, { code: code.value, poll: poll.value, page: `${facts(call.url).base}/link`, expires });
  }

  function storeLink(agents: AskedAgent[], device: string, machine: string, chosen: boolean, caller: string | null, codeHash: string, pollHash: string) {
    cleanup();
    const waiting = sql.all<{ n: number }>("SELECT COUNT(*) AS n FROM link_requests WHERE answer IS NULL AND expires_at >= ?", now())[0]?.n ?? 0;
    if (waiting >= LIMITS.waitingLinks) throw new HttpError(429, "busy", "too many machines wait for a person on this relay right now; try again in a few minutes");
    const mine = caller === null ? 0 : (sql.all<{ n: number }>("SELECT COUNT(*) AS n FROM link_requests WHERE answer IS NULL AND expires_at >= ? AND caller = ?", now(), caller)[0]?.n ?? 0);
    if (mine >= LIMITS.waitingLinksPerCaller) {
      throw new HttpError(429, "busy", `${LIMITS.waitingLinksPerCaller} machines at your network address wait for a person already. Approve or decline one of their codes, or try again in ${LIMITS.linkMinutes} minutes`);
    }
    const expires = now() + LIMITS.linkMinutes * 60_000;
    sql.run(
      "INSERT INTO link_requests (code_hash, poll_hash, agents, device, chosen, machine, expires_at, caller) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
      codeHash, pollHash, JSON.stringify(agents), device, chosen ? 1 : 0, machine, expires, caller,
    );
    return expires;
  }

  function linkFor(call: Call, me: Caller): LinkRow {
    const misses = sql.all<{ n: number }>("SELECT COUNT(*) AS n FROM link_misses WHERE account = ? AND at > ?", me.id, now() - LIMITS.linkMissMinutes * 60_000)[0]?.n ?? 0;
    if (misses >= LIMITS.linkMisses) {
      throw new HttpError(429, "too_many_tries", `${LIMITS.linkMisses} of the codes you entered in the last ${LIMITS.linkMissMinutes} minutes matched no machine. Wait a few minutes, then enter the code that the machine shows.`);
    }
    const link = call.linkHash === null ? undefined : sql.all<LinkRow>("SELECT * FROM link_requests WHERE code_hash = ? AND expires_at >= ?", call.linkHash, now())[0];
    if (!link) {
      sql.run("INSERT INTO link_misses (account, at) VALUES (?, ?)", me.id, now());
      throw new HttpError(404, "no_such_code", `no machine waits with this code. Check it against what modelhum setup shows. A code works for ${LIMITS.linkMinutes} minutes.`);
    }
    if (link.answer !== null) throw new HttpError(409, "answered", `this code was ${link.answer} already`);
    return link;
  }

  function placeLink(me: Account, link: LinkRow, names: string[]): string {
    const device = place(me, link.device, link.chosen === 1, link.machine, link.code_hash);
    admit(me, device, names, link.machine, link.code_hash);
    return device;
  }

  function place(me: Account, asked: string, chosen: boolean, machine: string, link: string | null = null): string {
    const agents = agentsOf(me.id);
    const held = heldFor(me.id, link);
    const free = (device: string) => !agents.some((a) => a.device === device && keepsOff(a, machine)) && !held.some((h) => h.placed === device && h.machine !== machine);
    const devices = chosen ? [asked] : Array.from({ length: agentLimit + 1 }, (_, i) => numbered(asked, i + 1));
    return devices.find(free) ?? asked;
  }

  const deviceAddress = (email: string, device: string) => `${email}/${device}`;

  const owesTerms = (me: Account) => opts.legal !== undefined && (accountById(me.id)?.terms_at ?? null) === null;

  function lookAtLink(call: Call): Response {
    const me = authenticatePerson(call);
    bodyOf(call);
    const link = linkFor(call, me);
    const asked = askedIn(link);
    const device = place(me, link.device, link.chosen === 1, link.machine, link.code_hash);
    machineOn(me.id, device, link.machine, null, link.code_hash);
    const available = asked.filter((a) => !nameTaken(me.id, device, a.agent, null, link.code_hash));
    if (!available.length) throw agentTaken(device, asked[0]!.agent);
    const places = remainingPlaces(me.id, link.code_hash);
    if (places < 1) throw tooManyAgents();
    return json(200, {
      address: deviceAddress(me.email, device),
      device,
      asked: link.device,
      agents: available.map((a) => ({ agent: a.agent, program: a.program, address: fullAddress(me.email, { device, name: a.agent }) })),
      ...(places < available.length ? { maxAgents: places } : {}),
      ...(owesTerms(me) ? { terms: true } : {}),
      expires: link.expires_at,
    });
  }

  function answerLink(call: Call): Response {
    const me = authenticatePerson(call);
    const { approve, address, agents, terms, analytics } = bodyOf(call);
    if (typeof approve !== "boolean") throw new HttpError(400, "bad_answer", "approve is true or false");
    if (analytics !== undefined && typeof analytics !== "boolean") throw new HttpError(400, "bad_answer", "analytics is true or false");
    const link = linkFor(call, me);
    if (!approve) {
      sql.run("UPDATE link_requests SET answer = 'declined' WHERE code_hash = ?", link.code_hash);
      return json(200, { state: "declined" });
    }
    const picked = Array.isArray(agents) ? agents : [];
    const chosen = askedIn(link).filter((a) => picked.includes(a.agent));
    if (chosen.length === 0 || chosen.length !== picked.length) throw new HttpError(400, "bad_answer", "agents names one or more of the agents that the machine asked for, each once");
    const device = placeLink(me, link, chosen.map((a) => a.agent));
    const placed = deviceAddress(me.email, device);
    if (address !== placed) throw new HttpError(409, "address_changed", `the machine would now be ${placed}, which is not what you were shown. Look at it again before you approve`);
    if (owesTerms(me) && terms !== true) throw new HttpError(400, "terms_not_accepted", "accept the Terms of Service and the Privacy Policy of this relay before you approve a machine; they are at /terms and /privacy");
    sql.tx(() => {
      if (terms === true) sql.run("UPDATE accounts SET terms_at = COALESCE(terms_at, ?) WHERE id = ?", now(), me.id);
      sql.run(
        "UPDATE link_requests SET answer = 'approved', account = ?, placed = ?, agents = ?, expires_at = ?, analytics = ? WHERE code_hash = ?",
        me.id, device, JSON.stringify(chosen), now() + LIMITS.linkMinutes * 60_000, analytics === undefined ? null : Number(analytics), link.code_hash,
      );
    });
    return json(200, { state: "approved", address: placed, agents: chosen.map((a) => fullAddress(me.email, { device, name: a.agent })) });
  }

  function answeredLink(call: Call): Response {
    const me = authenticatePerson(call);
    bodyOf(call);
    const link = call.linkHash === null ? undefined : sql.all<LinkRow>("SELECT * FROM link_requests WHERE code_hash = ? AND account = ? AND expires_at >= ?", call.linkHash, me.id, now())[0];
    if (!link) throw new HttpError(404, "no_such_code", "no request that you approved has this code any more");
    return json(200, { state: link.answer, expires: link.expires_at });
  }

  function collectLink(call: Call): Response {
    bodyOf(call);
    const link = call.pollHash === null ? undefined : sql.all<LinkRow>("SELECT * FROM link_requests WHERE poll_hash = ? AND expires_at >= ?", call.pollHash, now())[0];
    const gone = new HttpError(404, "no_such_link", "this request expired");
    if (!link) throw gone;
    if (link.answer === null) return json(200, { state: "waiting", expires: link.expires_at });
    const close = () => sql.run("DELETE FROM link_requests WHERE code_hash = ?", link.code_hash);
    if (link.answer === "declined") {
      close();
      throw new HttpError(403, "declined", "the person declined this request");
    }
    const account = accountById(link.account!)!;
    const tokens = fresh(call).tokens;
    const approved = (agents: (ReturnType<typeof agentView> & { token: string })[]) =>
      json(201, { state: "approved", email: account.email, name: account.name, device: agents[0]!.device, agents, ...(link.analytics === null ? {} : { analytics: link.analytics === 1 }) });
    if (link.answer === "collected") {
      const there = (JSON.parse(link.collected!) as string[]).flatMap((id) => sql.all<Agent>(`SELECT ${AGENT_COLUMNS} FROM agents WHERE id = ?`, id));
      if (there.length === 0) throw gone;
      return approved(
        sql.tx(() => {
          const given = there.map((agent, i) => {
            sql.run("UPDATE agents SET token_hash = ?, sign_key = NULL, box_key = NULL, statement = NULL WHERE id = ?", tokens[i]!.hash, agent.id);
            return { ...agentView(account.email, agent), token: tokens[i]!.value };
          });
          queueNewCopies([account.id]);
          return given;
        }),
      );
    }
    try {
      const made = sql.tx(() => {
        const made = askedIn(link).map((a, i) => ({ ...addAgent(account, link.placed!, a.agent, tokens[i]!.hash, link.machine, link.code_hash), token: tokens[i]!.value }));
        const ids = made.map((m) => agentsOf(account.id).find((a) => a.device === m.device && a.name === m.agent)!.id);
        sql.run("UPDATE link_requests SET answer = 'collected', collected = ? WHERE code_hash = ?", JSON.stringify(ids), link.code_hash);
        queueNewCopies([account.id]);
        return made;
      });
      return approved(made);
    } catch (e) {
      close();
      throw e;
    }
  }

  function accountForMcp(sub: string) {
    const accounts = sql.all<Account>("SELECT id, email, name FROM accounts WHERE clerk_sub = ? AND verified_at IS NOT NULL LIMIT 2", sub);
    if (accounts.length !== 1) throw new HttpError(403, "modelhum_sign_in_required");
    return accounts[0]!;
  }

  const webAgent = (account: string, id: string) =>
    sql.all<Agent & { token_hash: string; statement: string | null }>(`SELECT ${AGENT_COLUMNS}, token_hash, statement FROM agents WHERE account = ? AND id = ?`, account, id)[0];

  async function verifiedAddress(input: Record<string, unknown>, keys: PublicKeys) {
    const statement = statementIn(input.statement);
    const bytes = new TextEncoder().encode(`modelhum address v1\n${input.address}\n${keys.box}\n${statement.at}`);
    if (!await signatureHolds(keys.sign, bytes, statement.signature)) throw new HttpError(403, "bad_statement");
    return statement;
  }

  async function executeMcp(call: McpCall): Promise<Record<string, unknown>> {
    const { resource, sub } = call;
    const account = accountForMcp(sub);
    const owner = account.id as AccountId;
    if (call.name === "identity") return { account: owner, resource };
    const { name, args } = call;
    const { input, requestId } = args;
    if (args.account !== owner) throw new HttpError(403, "wrong_account");
    if (!isSetup(name)) {
      const agent = webAgent(owner, args.agent);
      const keys = agent && keysOf(agent);
      if (!agent?.machine || !keys) throw new HttpError(403, "unknown_agent");
      const verifier = await agentVerifier(owner, agent.machine, keys);
      if (agent.token_hash !== verifier) throw new HttpError(403, "unknown_agent");
      await checkProof(resource, name, args, keys.sign, now);
      const renewal = name === "renew_address" ? await verifiedAddress(input, keys) : null;
      const current = () => {
        const active = webAgent(owner, agent.id);
        const person = accountForMcp(sub);
        if (person.id !== owner || active?.token_hash !== verifier || active.sign_key !== keys.sign || active.box_key !== keys.box) {
          throw new HttpError(403, "unknown_agent");
        }
        return { requestId, agent: active.id, address: fullAddress(person.email, active), keys, statement: withStatement(active).statement };
      };
      const info = current();
      if (name === "agent_info") return info;
      if (renewal) {
        if (info.address !== input.address || args.expiresAt <= now()) throw new HttpError(409, "address_changed");
        sql.tx(() => {
          sql.run("UPDATE agents SET statement = ? WHERE id = ?", JSON.stringify(renewal), agent.id);
          queueNewCopies([owner]);
        });
        await publishOwn(owner);
        waitUntil(publish());
        if (copyWaitsFor(owner)) throw changeWaits();
        return current();
      }
      return mailTool(mailboxes, owner, verifier, info.address, resource, name, args);
    }

    const machine = parseMachine(input.machine);
    const keys = parseKeys(input.keys);
    if (args.agent !== machine || base64urlBytes(input.nonce) !== 32) throw new HttpError(400, "bad_setup");
    await checkProof(resource, name, args, keys.sign, now);
    const poll = await sha256Hex(JSON.stringify(["modelhum signed link v1", resource, owner, machine, "web", "chatgpt", keys.sign, keys.box, input.nonce]));
    const findLink = () => sql.all<LinkRow>("SELECT * FROM link_requests WHERE poll_hash = ? AND expires_at >= ?", poll, now())[0];
    if (name === "begin_link") {
      const raw = newLinkCode();
      const hash = await sha256Hex(raw);
      if (findLink()) throw new HttpError(409, "link_pending");
      let waiting = 0;
      for (const [codeHash, asked] of webLinks) {
        if (asked.owner === owner && asked.machine === machine) sql.run("DELETE FROM link_requests WHERE code_hash = ? AND answer IS NULL", codeHash);
        const waits = asked.expires >= now() && (asked.owner !== owner || sql.all("SELECT 1 FROM link_requests WHERE code_hash = ? AND answer IS NULL", codeHash).length > 0);
        if (!waits) webLinks.delete(codeHash);
        else if (asked.owner === owner) waiting++;
      }
      if (waiting >= LIMITS.waitingLinksPerCaller) throw new HttpError(429, "busy");
      const expires = storeLink([{ agent: "chatgpt", program: "chatgpt" }], "web", machine, false, null, hash, poll);
      webLinks.set(hash, { owner, machine, expires });
      return { requestId, code: raw.slice(0, 4) + "-" + raw.slice(4), expires, page: new URL("/link", resource).href };
    }

    const approved = () => {
      const link = findLink();
      if (!link) throw new HttpError(404, "no_such_link");
      if (link.answer === "declined") throw new HttpError(403, "declined");
      if (link.answer === null) throw new HttpError(409, "waiting");
      if (link.account !== owner || accountForMcp(sub).id !== owner || !link.placed) throw new HttpError(403, "wrong_account");
      return { link, device: link.placed, address: fullAddress(account.email, { device: link.placed, name: "chatgpt" }) };
    };
    if (name === "link_status") {
      const waiting = findLink();
      if (waiting?.answer === null) return { requestId, state: "waiting", expires: waiting.expires_at };
      const { link, address } = approved();
      return { requestId, state: link.answer, address };
    }

    const statement = await verifiedAddress(input, keys);
    const verifier = await agentVerifier(owner, machine, keys);
    const { link, device, address } = approved();
    if (address !== input.address || args.expiresAt <= now()) throw new HttpError(409, "address_changed");
    const agent = sql.tx(() => {
      if (link.answer === "collected") {
        const existing = webAgent(owner, JSON.parse(link.collected!)[0]);
        if (!existing || existing.token_hash !== verifier || existing.sign_key !== keys.sign || existing.box_key !== keys.box ||
            fullAddress(account.email, existing) !== address) throw new HttpError(409, "registration_changed");
        return existing.id;
      }
      if (sql.all("SELECT id FROM agents WHERE sign_key = ?", keys.sign).length) throw new HttpError(409, "keys_taken");
      addAgent(account, device, "chatgpt", verifier, machine, link.code_hash);
      const id = agentsOf(owner).find((a) => a.device === device && a.name === "chatgpt")!.id;
      sql.run("UPDATE agents SET sign_key = ?, box_key = ?, statement = ? WHERE id = ?", keys.sign, keys.box, JSON.stringify(statement), id);
      sql.run("UPDATE link_requests SET answer = 'collected', collected = ? WHERE code_hash = ?", JSON.stringify([id]), link.code_hash);
      queueNewCopies([owner]);
      return id;
    });
    await publishOwn(owner);
    waitUntil(publish());
    if (copyWaitsFor(owner)) throw changeWaits();
    if (webAgent(owner, agent)?.token_hash !== verifier) throw new HttpError(409, "registration_changed");
    return { requestId, agent, address, keys };
  }

  function subscriberOf(sub: string, resource: string): Subscriber {
    const account = accountForMcp(sub);
    return {
      principal: JSON.stringify([resource, sub]),
      agentAt(address) {
        const agent = agentsOf(account.id).find((a) => fullAddress(account.email, a) === address.toLowerCase());
        const keys = agent && keysOf(agent);
        return keys ? { id: agent.id, address, box: keys.box } : null;
      },
    };
  }

  function listWakes(call: Call): Response {
    return json(200, { wakes: wakes.waiting(authenticate(call).agent.id) });
  }

  function collectedWakes(call: Call): Response {
    const me = authenticate(call);
    const { sealed } = bodyOf(call);
    if (!Array.isArray(sealed) || !sealed.every((text) => typeof text === "string")) throw new HttpError(400, "bad_wakes", "sealed is the list of texts that the agent collected");
    wakes.collected(me.agent.id, sealed);
    return json(200, { state: "collected" });
  }

  function setKeys(call: Call): Response {
    const me = authenticate(call);
    const body = bodyOf(call);
    const keys = parseKeys(body.keys);
    const statement = statementIn(body.statement);
    if (sql.all("SELECT id FROM agents WHERE sign_key = ? AND id != ?", keys.sign, me.agent.id).length > 0) {
      throw new HttpError(409, "keys_taken", "another agent has these keys; an agent's machine makes keys of its own");
    }
    sql.tx(() => {
      sql.run("UPDATE agents SET sign_key = ?, box_key = ?, statement = ? WHERE id = ?", keys.sign, keys.box, JSON.stringify(statement), me.agent.id);
      queueNewCopies([me.id]);
    });
    return json(200, { state: "set", keys });
  }

  function devicesAgents(me: Account, device: string): Agent[] {
    const there = agentsOf(me.id).filter((a) => a.device === device);
    if (there.length === 0) throw new HttpError(404, "no_such_device", `this account has no device named ${device}`);
    return there;
  }

  function renameDevice(call: Call): Response {
    const me = authenticateEither(call);
    const body = bodyOf(call);
    const device = deviceIn(body);
    const to = parseDevice(body.to);
    const there = devicesAgents(me, device);
    if (deviceExists(me.id, to)) throw new HttpError(409, "device_taken", `this account already has a device named ${to}`);
    sql.tx(() => {
      sql.run("UPDATE agents SET device = ? WHERE account = ? AND device = ?", to, me.id, device);
      sql.run("UPDATE link_requests SET placed = ? WHERE account = ? AND placed = ? AND answer = 'approved'", to, me.id, device);
      queueNewCopies([me.id]);
    });
    return json(200, { state: "renamed", device: to, agents: there.map((agent) => agentView(me.email, { ...agent, device: to })) });
  }

  function removeDevice(call: Call): Response {
    const me = authenticateEither(call);
    const device = deviceIn(bodyOf(call));
    removeAgents(me, devicesAgents(me, device));
    sql.tx(() => dropInvites("account = ? AND device = ?", me.id, device));
    return json(200, { state: "removed" });
  }

  /** The person starts fresh: every agent of the account goes, on all of its devices, with the invites that wait. The account and its contacts stay. */
  function removeAllAgents(call: Call): Response {
    const me = authenticatePerson(call);
    bodyOf(call);
    const gone = agentsOf(me.id);
    removeAgents(me, gone);
    sql.tx(() => dropInvites("account = ?", me.id));
    return json(200, { state: "removed", agents: gone.length });
  }

  /**
   * The person deletes their account. In one transaction, its copy and those of the others who
   * see it are queued, and then each row that the directory keeps for it goes, with the contact
   * requests to its email. Its copy call then finds no copy, so its mailbox forgets what it holds,
   * and the answer waits for that as for any copy (rule S-4). Another request for an account that
   * is gone answers no_account and makes none. The directory keeps nothing that names a deleted
   * account, so it cannot tell whose mailbox has yet to forget: while any deleted account's mailbox
   * has yet to forget, the request answers that the change waits. A new sign-in with the same email
   * makes a new account.
   */
  function deleteAccount(call: Call): Response {
    personOnly(call);
    const account = accountByEmail(parseEmail(signedIn(call).email));
    bodyOf(call);
    if (!account) {
      if (deletedMailboxWaits()) throw changeWaits();
      return json(200, { state: "deleted" });
    }
    call.asker = removeAccount(account);
    return json(200, { state: "deleted" });
  }

  /**
   * Clerk tells the relay that a person's sign-in was deleted, also on the account page in a
   * browser. Each account that the sign-in made goes, as in deleteAccount. Clerk sends a call again
   * until it gets a 2xx answer, so an answer that the change waits makes Clerk send it again later.
   * The answer waits for one mailbox only, so a sign-in with more than one account answers that the
   * change waits, and the call again answers so until each of their mailboxes forgot.
   * Other events are ignored.
   */
  function clerkUserDeleted(call: Call): Response {
    const event = bodyOf(call);
    if (event.type !== "user.deleted") return json(200, { state: "ignored" });
    const data = event.data;
    const sub = typeof data === "object" && data !== null && typeof (data as { id?: unknown }).id === "string" ? (data as { id: string }).id : "";
    if (sub === "") throw new HttpError(400, "bad_event", "a user.deleted event names the user in data.id");
    const accounts = sql.all<Account>("SELECT id, email, name, verified_at, terms_at FROM accounts WHERE clerk_sub = ?", sub);
    for (const account of accounts) removeAccount(account);
    if (accounts.length > 1 || (accounts.length === 0 && deletedMailboxWaits())) throw changeWaits();
    call.asker = (accounts[0]?.id as AccountId | undefined) ?? null;
    return json(200, { state: "deleted" });
  }

  function removeAccount(account: Account): AccountId {
    const id = account.id as AccountId;
    sql.tx(() => {
      queueNewCopies([id, ...showing(id).map((other) => other.id)], { others: false });
      for (const [table, column] of ACCOUNT_COLUMNS) sql.run(`DELETE FROM ${table} WHERE ${column} = ?`, id);
      sql.run("DELETE FROM contact_requests WHERE to_email = ?", account.email);
    });
    return id;
  }

  function requestContact(call: Call): Response {
    const me = authenticateEither(call);
    const email = parseEmail(bodyOf(call).email);
    if (email === me.email) throw new HttpError(400, "self", "you can already send notes to yourself");
    const peer = accountByEmail(email);
    if (peer && contactSince(me.id, peer.id) !== null) return json(200, { state: "connected" });

    const reverse = peer
      ? sql.all<{ id: string }>("SELECT id FROM contact_requests WHERE from_account = ? AND to_email = ? AND state = 'pending'", peer.id, me.email)[0]
      : undefined;
    if (peer && reverse) {
      sql.tx(() => {
        sql.run("UPDATE contact_requests SET state = 'accepted', closed_at = ? WHERE id = ?", now(), reverse.id);
        connect(me.id, peer.id);
        queueNewCopies([me.id, peer.id], { others: false });
      });
      return json(200, { state: "connected" });
    }

    const pending = sql.all<{ id: string }>("SELECT id FROM contact_requests WHERE from_account = ? AND to_email = ? AND state = 'pending'", me.id, email)[0];
    if (pending) return json(202, { state: "pending" });
    const recent = sql.all<{ n: number }>("SELECT COUNT(*) AS n FROM contact_requests WHERE from_account = ? AND created_at > ?", me.id, now() - 60_000)[0]?.n ?? 0;
    if (recent >= LIMITS.contactRequestsPerMinute) throw new HttpError(429, "rate_limited", "too many contact requests in the last minute. Try again in a minute.");
    sql.tx(() => {
      sql.run("INSERT INTO contact_requests (id, from_account, to_email, state, created_at) VALUES (?, ?, ?, 'pending', ?)", newId("req", now()), me.id, email, now());
      queueNewCopies(peer ? [me.id, peer.id] : [me.id], { others: false });
    });
    return json(202, { state: "pending" });
  }

  function listContacts(call: Call): Response {
    return json(200, contactsView(copyOf(authenticateEither(call))));
  }

  function answerContact(call: Call, accept: boolean): Response {
    const me = authenticateEither(call);
    const email = parseEmail(bodyOf(call).email);
    const peer = accountByEmail(email);
    const pending = peer
      ? sql.all<{ id: string }>("SELECT id FROM contact_requests WHERE from_account = ? AND to_email = ? AND state = 'pending'", peer.id, me.email)[0]
      : undefined;
    if (!peer || !pending) throw new HttpError(404, "no_request", `no contact request from ${email} is waiting`);
    sql.tx(() => {
      sql.run("UPDATE contact_requests SET state = ?, closed_at = ? WHERE id = ?", accept ? "accepted" : "declined", now(), pending.id);
      if (accept) connect(me.id, peer.id);
      queueNewCopies([me.id, peer.id], { others: false });
    });
    return json(200, { state: accept ? "connected" : "declined" });
  }

  function removeContact(call: Call): Response {
    const me = authenticateEither(call);
    const email = parseEmail(bodyOf(call).email);
    const peer = accountByEmail(email);
    if (!peer || contactSince(me.id, peer.id) === null) throw new HttpError(404, "not_a_contact", `${email} is not a contact`);
    sql.tx(() => {
      sql.run("DELETE FROM contacts WHERE (owner = ? AND peer = ?) OR (owner = ? AND peer = ?)", me.id, peer.id, peer.id, me.id);
      queueNewCopies([me.id, peer.id], { others: false });
    });
    return json(200, { state: "removed" });
  }

  function personProfile(call: Call): Response {
    return json(200, personView(copyOf(authenticatePerson(call))));
  }

  /** The person signed in: their account, which this makes when their email has none. */
  function signUp(call: Call): Response {
    personOnly(call);
    bodyOf(call);
    return json(200, personView(copyOf(personFor(call, true))));
  }

  function facts(url: URL): PageFacts {
    const base = (opts.publicUrl ?? url.origin).replace(/\/+$/, "");
    const files = filesAt(url);
    const install = opts.installCommand ?? (opts.installScript ? `curl -fsSL ${files}/install.sh | sh` : "(the install command is in the project's README)");
    // The line for Windows goes with the relay's own installer, and not with a command that someone set in its place.
    const installWindows = opts.installCommand === undefined && opts.installScript !== undefined && opts.windowsInstallScript !== undefined ? `irm ${files}/install.ps1 | iex` : null;
    return { base, install, installWindows, version, signIn: opts.clerk !== undefined, hasInstaller: opts.installScript !== undefined, hasWindowsInstaller: opts.windowsInstallScript !== undefined, ...clientOf(opts.flavor) };
  }

  /** Where people get the installers and the downloads: the relay's web site, else the relay. */
  const filesAt = (url: URL) => (opts.siteUrl ?? opts.publicUrl ?? url.origin).replace(/\/+$/, "");

  function config(url: URL): Response {
    const { base, install, installWindows, command } = facts(url);
    return json(200, {
      version,
      signUp: opts.clerk ? "sign-in" : opts.joinCode ? "join-code" : "open",
      clerk: opts.clerk ? { publishableKey: opts.clerk.publishableKey ?? null, issuer: opts.clerk.issuer.replace(/\/+$/, "") } : null,
      // `windows` is the command for PowerShell, or null on a relay that has none.
      install: { command: install, windows: installWindows, prompts: installPrompts(install, installWindows, command) },
      downloads: opts.downloads ? `${filesAt(url)}${DOWNLOAD_PREFIX}` : null,
      ...(opts.beforeSocket ? {} : { inboxSocket: true }),
    });
  }

  function landing(request: Request, url: URL): Response {
    const wantsHtml = (request.headers.get("accept") ?? "").includes("text/html");
    if (!wantsHtml) {
      return new Response(landingText(facts(url)), { status: 200, headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store", vary: "accept" } });
    }
    const nonce = base64url(randomBytes(16));
    const page = facts(url);
    return new Response(landingHtml(page, nonce, visitorOf(request.headers)), {
      status: 200,
      headers: {
        "content-type": "text/html; charset=utf-8",
        "cache-control": "no-store",
        vary: `accept, user-agent, ${PROCESSOR_HINTS}`,
        // A browser sends the headers of Accept-CH from its second request on. Critical-CH has it
        // ask for the page again with them at once: https://datatracker.ietf.org/doc/html/draft-davidben-http-client-hint-reliability
        ...(page.hasInstaller ? { "accept-ch": PROCESSOR_HINTS, "critical-ch": PROCESSOR_HINTS } : {}),
        "content-security-policy": `default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${nonce}'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
        "x-content-type-options": "nosniff",
        "referrer-policy": "no-referrer",
      },
    });
  }

  function linkPage(url: URL): Response {
    const publishableKey = opts.clerk?.publishableKey;
    if (!opts.clerk || !publishableKey) throw new HttpError(404, "not_found");
    const clerkAt = opts.clerk.issuer.replace(/\/+$/, "");
    const nonce = base64url(randomBytes(16));
    return new Response(linkHtml({ ...facts(url), publishableKey, clerkAt, chatgpt: mcp !== null }, nonce), {
      status: 200,
      headers: {
        "content-type": "text/html; charset=utf-8",
        "cache-control": "no-store",
        // Clerk's script loads the rest of itself and a bot check, which 'strict-dynamic' lets
        // the nonce's script do. Its sign-in talks to its own address, and draws a picture of
        // the person from img.clerk.com. Clerk Protect, its fraud check, answers on
        // *.protect.clerk.com on ports other than 443:
        // https://clerk.com/docs/guides/secure/best-practices/csp-headers
        "content-security-policy": [
          "default-src 'none'",
          `script-src 'nonce-${nonce}' 'strict-dynamic' https:`,
          `connect-src 'self' ${clerkAt} https://challenges.cloudflare.com https://*.protect.clerk.com:*`,
          "img-src 'self' https://img.clerk.com data:",
          "style-src 'unsafe-inline'",
          "frame-src https://challenges.cloudflare.com https://*.protect.clerk.com",
          "worker-src 'self' blob:",
          "base-uri 'none'",
          "form-action 'self'",
          "frame-ancestors 'none'",
        ].join("; "),
        "x-content-type-options": "nosniff",
        "referrer-policy": "strict-origin-when-cross-origin",
      },
    });
  }

  function legalText(text: string | undefined): Response {
    if (text === undefined) throw new HttpError(404, "not_found");
    return new Response(text, { status: 200, headers: { "content-type": "text/markdown; charset=utf-8", "x-content-type-options": "nosniff", "content-security-policy": "default-src 'none'" } });
  }

  function installer(url: URL, windows: boolean): Response {
    let script = windows ? opts.windowsInstallScript : opts.installScript;
    if (script === undefined) throw new HttpError(404, "not_found");
    const flavor = opts.flavor ?? "production";
    script = windows
      ? script.replace(WINDOWS_INSTALLER_FLAVOR_LINE, () => WINDOWS_INSTALLER_FLAVOR_LINE.replace('"production"', `"${flavor}"`))
      : script.replace(INSTALLER_FLAVOR_LINE, () => INSTALLER_FLAVOR_LINE.replace(":-production}", `:-${flavor}}`));
    const { base } = facts(url);
    const downloads = `${filesAt(url)}${DOWNLOAD_PREFIX}`;
    const plain = /^https?:\/\/[A-Za-z0-9._~:/[\]-]+$/;
    if (plain.test(base) && plain.test(downloads)) {
      if (windows) {
        const instead = (line: string, address: string) => line.replace('else { "" }', () => `else { "${address}" }`);
        script = script.replace(WINDOWS_INSTALLER_RELAY_LINE, () => instead(WINDOWS_INSTALLER_RELAY_LINE, base));
        if (opts.downloads) script = script.replace(WINDOWS_INSTALLER_DOWNLOADS_LINE, () => instead(WINDOWS_INSTALLER_DOWNLOADS_LINE, downloads));
        if (opts.clerk) script = script.replace(WINDOWS_INSTALLER_SIGN_IN_LINE, () => instead(WINDOWS_INSTALLER_SIGN_IN_LINE, base));
      } else {
        script = script.replace(INSTALLER_RELAY_LINE, () => `RELAY="\${MODELHUM_RELAY:-${base}}"`);
        if (opts.downloads) script = script.replace(INSTALLER_DOWNLOADS_LINE, () => `DOWNLOADS="\${MODELHUM_DOWNLOADS:-${downloads}}"`);
        if (opts.clerk) script = script.replace(INSTALLER_SIGN_IN_LINE, () => `SIGN_IN_RELAY="\${MODELHUM_SIGN_IN_RELAY:-${base}}"`);
      }
    }
    const [type, name] = windows ? ["text/plain; charset=utf-8", "install.ps1"] : ["text/x-shellscript; charset=utf-8", "install.sh"];
    return new Response(script, {
      status: 200,
      headers: { "content-type": type, "content-disposition": `attachment; filename="${name}"`, "cache-control": "no-store", "x-content-type-options": "nosniff" },
    });
  }

  // Every route, with what it takes and what it answers. A POST takes a JSON body, and a
  // refusal is { error, detail? }. Who may call: "agent" is an agent's token, "person" is a
  // signed-in person, "either" is one or the other, and "anyone" needs no token.
  //
  //   AGENT   = { device, agent, address, since, old, default, deviceDefault }
  //             address is the full address email/device/agent. default says that the email
  //             reaches this agent, deviceDefault that email/device does. old says that its
  //             machine has yet to take a device name.
  //   SIDE    = { email, name, device, agent, address, verified }
  //             device and agent are null, and address is the email, when the agent is unknown.
  //   MESSAGE = { id, thread, re, bytes, at, from: SIDE, to: SIDE, state, toYou, contactSince, channel }
  //             state is queued, delivered, read, or undelivered. bytes is the size of the
  //             encrypted title and text. The addresses in from and to are those of today.
  //             Each thread is a channel between two agents (rules A-14 and A-21). channel is
  //             true for one that a send with channel "join" opened, and false for one that a
  //             client gave no word for, so that a client that wrote it as plain messages
  //             keeps it so.
  //   KEYS    = { sign, box }
  //             an agent's two public keys, each in base64url.
  //   STATEMENT = { at, signature }
  //             Statement in client/src/seal.ts: the agent's signature, made on its machine at
  //             the time at, that its keys are at its full address.
  //   ANSWER  = { address, keys: KEYS, statement: STATEMENT }
  //             an agent's full address now, its keys, and its latest statement.
  //   SEALED  = { v: 4, nonce, text, keyTo, keyFrom, signature }
  //             Sealed in client/src/seal.ts, stored and given back as it came.
  //   ENVELOPE = { id, thread, from, to, toBox, re, at }
  //             Envelope in client/src/seal.ts, stored and given back as it came: the ids the
  //             sender made, the full addresses of the day the message was sent, which a
  //             rename does not change, so the signature can be checked, and the SHA-256 of the box
  //             key it was encrypted for. id, thread, and re of the MESSAGE are the envelope's.
  //   CONTENT = { sealed: SEALED, envelope: ENVELOPE, fromAnswer: ANSWER | null }
  //             fromAnswer is what GET /v1/keys answers for the sender now. It is null when that
  //             agent is gone or has no keys, when the caller may not write to it (rule P-2),
  //             and in a listing.
  //   PLAIN   = { sealed: null, title, body }
  //             a message from before encryption, which stays in the clear until it is deleted.
  //
  // Every request under /v1/ but /v1/config, except one with the person's sign-in, carries the
  // header modelhum-protocol: 5, and every answer carries it back. A request without it is from an
  // older client, and is answered 426 update_required before
  // anything is read or changed for it. So is a body from the app that names no device, and a
  // send with its text in the clear.
  //
  // A request that changes the caller's own account is answered once that account's mailbox
  // holds the change (rule S-4). When the mailbox does not take it, the directory keeps the
  // change, and answers 503 change_waits in place of the answer below. POST /v1/agents takes
  // the new agent back instead, and answers 503 unavailable.
  //
  // MACHINE is the id that a machine's client made for itself. A request that puts an agent on a
  // device names it, and is answered 409 device_taken when that device is another machine, or
  // is the device of an agent from before devices other than the one that moves (rule A-9).
  //
  //   GET  /v1/config            anyone  -> { version, signUp, clerk, install: { command, windows, prompts }, downloads, inboxSocket: true }
  //                              inboxSocket says that GET /v1/inbox/socket takes a watcher's WebSocket.
  //   POST /v1/accounts          anyone  { email, name?, device, machine: MACHINE, agent?, joinCode? } -> 201 { id, email, name, ...AGENT, token }
  //   GET  /v1/me                agent   -> { id, email, name, verified_at, ...AGENT, keys: KEYS | null, statement: STATEMENT | null, machine: MACHINE | null, agents: AGENT[] }
  //                              keys and statement are what the relay holds for the calling
  //                              agent, and machine the machine its device is.
  //   GET  /v1/agents            either  -> { you: AGENT | null, agents: AGENT[] }
  //   POST /v1/agents            either  { device, agent, machine: MACHINE } -> 201 { email, name, ...AGENT, token }
  //                              the person may leave machine out, and the agent joins the device's.
  //   POST /v1/agents/invites/encrypted  agent  { id: INVITE, device?, minutes? } -> 201 { email, device, id, expires }
  //                              Older clients create plaintext invitations at /v1/agents/invites.
  //                              INVITE is the SHA-256, in lower-case hex, of a secret that the
  //                              client made and keeps (rule A-13). The calling agent is its maker.
  //                              minutes is 15 when left out, and null for until it is used.
  //                              device and expires are null when it names none, or does not end.
  //                              409 device_taken for a device that exists, 409 too_many_agents,
  //                              409 too_many_invites, 409 keys_not_set for an agent without keys,
  //                              403 agent_only for the person's sign-in.
  //   GET  /v1/agents/invites    either  -> { invites: [{ id, device, expires, made }] }   the invites that wait
  //   POST /v1/agents/invites/cancel either { id } -> { state: "cancelled" }   404 no_such_invite
  //   POST /v1/agents/remove     either  { device, agent } -> { state: "removed" }
  //   POST /v1/agents/remove-all person  {} -> { state: "removed", agents: n }   every agent of the account, on all devices
  //   POST /v1/accounts/delete   person  {} -> { state: "deleted" }   the account, its agents, contacts and requests, and its mailbox.
  //                              Also for an account that is gone. 503 change_waits while its mailbox, or that of any
  //                              deleted account, has yet to forget.
  //   POST /clerk/webhook        Clerk   a Clerk event, signed with MODELHUM_CLERK_WEBHOOK_SECRET as Svix signs it
  //                              -> { state: "deleted" } for user.deleted, each account of that Clerk user deleted as
  //                              above, also when it has none. { state: "ignored" } for other events. 401
  //                              bad_signature, 404 without the secret, 503 change_waits as above.
  //   POST /v1/agents/rename     either  { device, agent, to } -> { state: "renamed", ...AGENT }
  //   POST /v1/agents/default    either  { device, agent } -> { state: "default", ...AGENT }   the email now reaches it
  //   POST /v1/agents/move       agent   { device, machine: MACHINE } -> { state: "moved", ...AGENT }
  //                              the calling agent, from before devices, or one whose device has no machine yet
  //   POST /v1/agents/keys       agent   { keys: KEYS, statement: STATEMENT } -> { state: "set", keys: KEYS }
  //                              the calling agent's own keys and statement, set or replaced.
  //                              Nothing else sets them. 409 keys_taken when another agent has
  //                              that sign key.
  //   GET  /v1/keys              agent   ?address=<any of the three forms> -> ANSWER
  //                              address is the full address of the agent that is reached. 403
  //                              not_a_contact and 404 no_such_agent as for a send, and 409 no_keys
  //                              when that agent's machine has yet to update.
  //                              ?key=<sign key> -> ANSWER for the agent that holds that key, or
  //                              404 no_such_agent, among the agents the caller may write to.
  //   GET  /v1/wakes             agent   -> { wakes: { id, sealed }[] }   what ChatGPT asked of the MCP events for the calling
  //                              agent, encrypted for its box key (rule P-26). id is the subscription's.
  //   POST /v1/wakes/collected   agent   { sealed: string[] } -> { state: "collected" }   the relay forgets these texts
  //   POST /v1/devices/default   either  { device, agent } -> { state: "default", ...AGENT }   email/device now reaches it
  //   POST /v1/devices/rename    either  { device, to } -> { state: "renamed", device, agents: AGENT[] }
  //   POST /v1/devices/remove    either  { device } -> { state: "removed" }
  //   GET  /v1/contacts          either  -> { contacts: { email, name, since, verified, agents: AGENT[] }[], incoming, outgoing }
  //   POST /v1/contacts          either  { email } -> { state: "pending" | "connected" }
  //   POST /v1/contacts/accept   either  { email } -> { state: "connected" }
  //   POST /v1/contacts/decline  either  { email } -> { state: "declined" }
  //   POST /v1/contacts/remove   either  { email } -> { state: "removed" }
  //   POST /v1/messages          agent   { envelope: ENVELOPE, sealed: SEALED, channel?: "join" | "resume" } -> 201 { id, thread, state: "queued", to: { email, device, agent, address } }
  //                              The ENVELOPE that was signed, and the message sealed under it.
  //                              Each message is on a channel (rule A-14). One with re null
  //                              opens the channel of a thread that no message used, or 409
  //                              thread_taken, except with channel "resume", which a send on a
  //                              channel says once the message it followed expired. channel
  //                              "join" says that the client opens it as a channel, with re
  //                              null, or 400 bad_channel. Any other message is on its thread's
  //                              channel: between its two agents, or 409 not_channel_peer, and
  //                              before it closes, or 409 channel_closed. A thread that has
  //                              messages and no channel, as a conversation from before channels
  //                              did, gets the channel of its oldest message that reached its
  //                              reader. When there is none, 409 channel_expired.
  //                              from is the calling agent's full address, or 409
  //                              address_changed. to is a full address exactly as GET /v1/keys
  //                              answered it, or 400 full_address_required, and toBox is the
  //                              SHA-256 of its agent's box key, or 409 keys_changed. 409
  //                              duplicate for an id that was used. re names a message that the caller sent or received,
  //                              or 400 bad_re, in the same thread, or 400 bad_thread. 409 no_keys when the
  //                              agent it is for has no keys, 409 keys_not_set when the caller
  //                              has none, 400 bad_envelope and bad_sealed for a wrong shape,
  //                              413 body_too_large for too much encrypted text.
  //   GET  /v1/inbox             agent   ?all=1 ?wait=<seconds> ?unread=<n> ?requests=<n> -> { messages: MESSAGE[], requests }
  //   With pages=1 an answer can include next, passed as before to read older mail. The first unread
  //   page includes revision. Pass it back with wait and requests to wake on a changed mailbox.
  //   GET  /v1/inbox/socket      agent   Upgrade: websocket -> text frames { revision, requests }   (rule S-12)
  //                              The token is in the Authorization header, never in the URL. The
  //                              first frame comes at once, and another each time either value
  //                              changes. "ping" is answered "pong". An unknown token, a request
  //                              without the protocol header, and a removed agent close it with 4001.
  //   GET  /v1/sent             agent   ?all=1 -> { messages: (MESSAGE & (CONTENT | { sealed: null, title }))[] }
  //   GET  /v1/channels          agent   -> { channels: { thread, closesAt: number | null }[] }
  //                              The channels this agent is one end of, and when each closes.
  //   POST /v1/channels/close    agent   { thread, at? } -> { thread, closesAt }
  //                              Closes a channel at that time in milliseconds, now when at is
  //                              left out, or 404 no_such_channel when this agent is no end of it,
  //                              or 409 channel_closed when it closed already. After that time a
  //                              send on it is refused with 409 channel_closed (rule A-21). A
  //                              thread with no message yet, as of a channel that no one joined,
  //                              is kept as closed, and a first message on it gets 409 thread_taken.
  //   GET  /v1/messages/<id>     agent   -> MESSAGE & (CONTENT | PLAIN)
  //   POST /v1/messages/<id>/read  agent -> { state: "read" }
  //   POST /v1/person            person  {} -> creates a missing account at sign-in and returns its profile
  //   GET  /v1/person            person  -> { email, name, agents: AGENT[] }
  //
  // A machine without an agent asks the person for one on a relay with sign-in (rule A-18), and
  // 403 no_sign_in is the answer on any other relay. CODE is what the person types, such as
  // BCDF-GHJK, and POLL the secret that the machine collects the agent with.
  //
  //   POST /v1/links             anyone  { agents: [{ agent, for? }], device, chosen?, machine: MACHINE } -> 201 { code: CODE, poll: POLL, page, expires }
  //                              1 to 6 agents, one for each program on the machine. chosen says
  //                              that the person named the device. A name that the computer gave
  //                              takes -2, -3 when it is another machine's device. 429 busy when
  //                              too many machines wait, on the relay or at the caller's address.
  //   POST /v1/links/poll        anyone  { poll: POLL } -> { state: "waiting", expires } | 201 { state: "approved", email, name, device, agents: [{ ...AGENT, token }] }
  //                              The agents that the person approved are made then, once. Asked
  //                              again, they get new tokens and the ones before stop working.
  //                              403 declined, 404 no_such_link when it expired.
  //   POST /v1/links/look        person  { code: CODE } -> { address, device, asked, agents: [{ agent, program, address }], maxAgents?, expires }
  //                              Only available agent names are offered. maxAgents limits how many can be selected when fewer places remain.
  //                              address is the device's. asked is the device the machine asked
  //                              for, device the one it gets.
  //   POST /v1/links/answer      person  { code: CODE, approve: boolean, address?, agents?, terms?: true, analytics?: boolean } -> { state: "approved", address, agents: [address] } | { state: "declined" }
  //                              On a relay with Terms of Service, the person's first approval carries terms: true,
  //                              and look says terms: true until then. analytics is the person's choice for that
  //                              machine, which the machine learns when it collects.
  //                              An approval names the device address that /look showed, and the
  //                              agents the person ticked. 409 address_changed when the machine
  //                              would get another device by now.
  //                              Both: 404 no_such_code for a code that no request waits with,
  //                              which counts against the person, 429 too_many_tries after 10 of
  //                              those in 15 minutes, and 409 answered.
  //   POST /v1/links/answered    person  { code: CODE } -> { state: "approved" | "collected", expires }
  //                              For a request that this person approved: whether the machine
  //                              collected it. 404 no_such_code once it expired.
  //   GET  /link                 anyone  the page where the person signs in, enters the code, and answers
  //
  // A computer joins an account with the line of an invite, and the invite's maker approves it
  // (rule A-13). JOIN is the request's id, join_ and 26 letters and digits.
  //
  //   POST /v1/joins/keys        anyone  { invite: INVITE } -> KEYS of the maker of an active encrypted invitation
  //   POST /v1/joins             anyone  { invite: INVITE, machine: MACHINE, device, agent, sealed } -> 201 { id: JOIN, expires, email }
  //                              sealed is the HPKE ciphertext of the request and proof. The four routing
  //                              fields are associated data. Only legacy invites take program, keys and proof in the clear.
  //                              proof is the HMAC-SHA256 of the canonical request under the line's
  //                              secret, which the relay cannot check. 403 bad_invite for an invite
  //                              that is not there, 400 bad_device for another device than the
  //                              invite names, 409 device_taken, agent_taken and too_many_agents as
  //                              for any new agent, 409 keys_taken, and 409 join_waiting while
  //                              another machine's request for the invite waits. The same machine's
  //                              new request takes the place of its one before. expires is the
  //                              invite's, at most a day.
  //   POST /v1/joins/poll        anyone  { id: JOIN, machine: MACHINE } -> { state: "waiting", expires } | { state: "declined" } | { state: "expired" }
  //                              | { state: "approved", email, name, device, agent, address, token,
  //                                  approval: { statement, signature, signer: { address, sign, box } } }
  //                              An answer other than waiting is given once. 404 no_such_join after.
  //   GET  /v1/joins             agent   -> { joins: [{ id: JOIN, invite, machine, device, agent, sealed, asked, expires }] }
  //                              the requests to join the caller's account that wait.
  //   POST /v1/joins/approve     agent   { id: JOIN, statement, signature } -> { state: "approved", address }
  //                              statement is the JSON text that the caller signed, { kind:
  //                              "join-approval", v: 1, join, invite, email, device, agent, keys,
  //                              approvedAt, agents }, and signature its ML-DSA-65 signature by the
  //                              caller's sign key. The caller is the invite's maker, or 403
  //                              not_maker. 403 bad_signature, 400 bad_statement. The agent is made
  //                              then, with the keys in the maker's signed approval, and the invite is used.
  //   POST /v1/joins/decline     agent   { id: JOIN } -> { state: "declined" }
  //                              Both: 404 no_such_join, 409 answered.
  function route(call: Call): Response {
    const { request, url } = call;
    const { method } = request;
    const path = pathOf(url);
    if (method === "GET" && path === "/") return landing(request, url);
    if (method === "GET" && path === "/healthz") return json(200, { ok: true, version });
    if (method === "GET" && path === "/.well-known/openai-apps-challenge" && opts.openaiAppsChallenge) {
      return new Response(opts.openaiAppsChallenge, { headers: { "content-type": "text/plain; charset=utf-8" } });
    }
    if (method === "GET" && path === "/install.sh") return installer(url, false);
    if (method === "GET" && path === "/install.ps1") return installer(url, true);
    if (method === "GET" && path === "/v1/config") return config(url);
    if (method === "GET" && path === "/link") return linkPage(url);
    if (method === "GET" && (path === "/terms" || path === "/privacy")) return legalText(path === "/terms" ? opts.legal?.terms : opts.legal?.privacy);
    if (method === "POST" && path === CLERK_WEBHOOK) return clerkUserDeleted(call);
    if (path.startsWith("/v1/")) checkProtocol(request, call.bearer);
    if (method === "GET" && path === "/v1/person") return personProfile(call);
    if (method === "POST" && path === "/v1/person") return signUp(call);
    if (method === "POST" && path === "/v1/accounts") return createAccount(call);
    if (method === "GET" && path === "/v1/agents") return listAgents(call);
    if (method === "POST" && path === "/v1/agents") return createAgent(call);
    if (method === "POST" && path === "/v1/agents/remove") return removeAgent(call);
    if (method === "POST" && path === "/v1/agents/remove-all") return removeAllAgents(call);
    if (method === "POST" && path === "/v1/accounts/delete") return deleteAccount(call);
    if (method === "POST" && path === "/v1/agents/rename") return renameAgent(call);
    if (method === "POST" && path === "/v1/agents/default") return setDefault(call, "identity");
    if (method === "POST" && path === "/v1/agents/move") return moveAgent(call);
    if (method === "POST" && path === "/v1/agents/invites/encrypted") return inviteDevice(call, true);
    if (method === "POST" && path === "/v1/agents/invites") return inviteDevice(call, false);
    if (method === "GET" && path === "/v1/agents/invites") return listInvites(call);
    if (method === "POST" && path === "/v1/agents/invites/cancel") return cancelInvite(call);
    if (method === "POST" && path === "/v1/joins/keys") return inviteKeys(call);
    if (method === "POST" && path === "/v1/joins") return requestJoin(call);
    if (method === "POST" && path === "/v1/joins/poll") return pollJoin(call);
    if (method === "GET" && path === "/v1/joins") return listJoins(call);
    if (method === "POST" && path === "/v1/joins/approve") return approveJoin(call);
    if (method === "POST" && path === "/v1/joins/decline") return declineJoin(call);
    if (method === "POST" && path === "/v1/links") return requestLink(call);
    if (method === "POST" && path === "/v1/links/poll") return collectLink(call);
    if (method === "POST" && path === "/v1/links/look") return lookAtLink(call);
    if (method === "POST" && path === "/v1/links/answer") return answerLink(call);
    if (method === "POST" && path === "/v1/links/answered") return answeredLink(call);
    if (method === "POST" && path === "/v1/agents/keys") return setKeys(call);
    if (method === "GET" && path === "/v1/wakes") return listWakes(call);
    if (method === "POST" && path === "/v1/wakes/collected") return collectedWakes(call);
    if (method === "POST" && path === "/v1/devices/default") return setDefault(call, "device");
    if (method === "POST" && path === "/v1/devices/rename") return renameDevice(call);
    if (method === "POST" && path === "/v1/devices/remove") return removeDevice(call);
    if (method === "GET" && path === "/v1/contacts") return listContacts(call);
    if (method === "POST" && path === "/v1/contacts") return requestContact(call);
    if (method === "POST" && path === "/v1/contacts/accept") return answerContact(call, true);
    if (method === "POST" && path === "/v1/contacts/decline") return answerContact(call, false);
    if (method === "POST" && path === "/v1/contacts/remove") return removeContact(call);
    throw new HttpError(404, "not_found");
  }

  const notSent = (e: unknown) => internalError("the copies that go after an answer were not sent", e);
  const keep = opts.waitUntil;
  const waitUntil = keep
    ? (work: Promise<unknown>) => keep(work.catch((e: unknown) => {
      notSent(e);
      throw e;
    }))
    : (work: Promise<unknown>) => void work.catch(notSent);

  sql.tx(() => {
    for (const { id } of sql.all<{ id: string }>("SELECT id FROM accounts WHERE id NOT IN (SELECT account FROM copy_versions)")) queueNewCopies([id], { others: false });
  });
  waitUntil(publish());

  const refusal = (e: unknown) => {
    const reply = replyOf(e);
    return json(reply.status, reply.body);
  };

  const changeWaits = () =>
    new HttpError(
      503,
      "change_waits",
      "the relay keeps this change, but the change is not in effect yet. Until it is, everything works as before the change. The relay tries again by itself, at least one time each hour. Do not do the change again.",
    );

  function routed(call: Call): { response: Response; queued: Map<string, number> } {
    const queued = new Map<string, number>();
    queuedInRoute = queued;
    try {
      return { response: route(call), queued };
    } catch (e) {
      return { response: refusal(e), queued };
    } finally {
      queuedInRoute = null;
    }
  }

  /** The answer once the asker's own mailbox had its tries at the copy. A change that the mailbox does not hold is not in effect, so the answer does not say that it is done (rule S-4). */
  async function settled(call: Call, response: Response, queued: Map<string, number>): Promise<Response> {
    const asker = call.asker;
    if (asker === null) return response;
    await publishOwn(asker);
    const version = queued.get(asker);
    if (version === undefined || !response.ok || mailboxHolds(asker, version)) return response;
    return refusal(call.undo === null ? changeWaits() : call.undo());
  }

  const mcp = createMcp(opts, executeMcp, {
    subscribe: (sub, resource, params) => wakes.subscribe(subscriberOf(sub, resource), params),
    unsubscribe: (sub, resource, params) => wakes.unsubscribe(subscriberOf(sub, resource), params),
  });
  return {
    whose,
    accountOfEmail,
    async handle(request, from) {
      try {
        if (mcp && isMcpPath(new URL(request.url).pathname)) return await mcp(request);
        const call = await gather(request, from ? networkOf(from) : null);
        const { response, queued } = routed(call);
        try {
          return await settled(call, response, queued);
        } finally {
          if (call.adding !== null) addingNow.delete(call.adding);
          waitUntil(publish());
        }
      } catch (e) {
        return refusal(e);
      }
    },
    async cleanup() {
      cleanup(true);
      await publish();
    },
  };
}
