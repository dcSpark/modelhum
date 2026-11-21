// Stage 3 on Cloudflare moves each account's mailbox out of the directory's database, where
// stage 2 kept every mailbox, into the account's own object, once. The mailbox pulls its rows in
// pages, confirms the copy by counting them, and only then has the directory delete its rows. It
// answers nothing before, and its first call of any kind starts the move.

import { DIRECTORY, runs, type AccountId, type Mailboxes, type Sql, type SqlValue } from "./core.ts";
import { giveRecordsOwners } from "./mailbox.ts";

/** The tables of a mailbox, in the order a move copies them, each paged by the key of its rows within an account. */
const TABLES = [
  { name: "identities", key: "owner", columns: ["owner", "version", "copy"] },
  { name: "channel_routes", key: "thread", columns: ["owner", "thread", "first_agent", "second_agent", "closes_at", "peer"] },
  { name: "outbox", key: "seq", columns: ["seq", "owner", "target", "call"] },
  {
    name: "messages",
    key: "id",
    // A record keeps its rowid, by which the inbox's revision names the newest arrival.
    columns: ["rowid", "owner", "id", "thread", "from_account", "to_account", "title", "body", "re", "bytes", "created_at", "delivered_at", "read_at", "from_agent", "to_agent", "sealed", "envelope", "undelivered"],
  },
] as const;

export type MovedTable = (typeof TABLES)[number]["name"];

type Row = Record<string, SqlValue>;

/** Where the next page of a move starts: a table, by its index in TABLES, and the key of the last row copied from it. */
export interface MoveCursor {
  table: number;
  after: SqlValue;
}

export interface MovePage {
  pieces: { table: MovedTable; rows: Row[] }[];
  /** null after the last page. */
  next: MoveCursor | null;
  /** With the last page: how many rows of each table the directory holds for the account. */
  held: Record<MovedTable, number> | null;
}

/** What a mailbox asks the directory in its move. Each call reads or deletes a bounded number of rows, and can be repeated. */
export interface StoredMailboxes {
  page(account: AccountId, from: MoveCursor | null): Promise<MovePage>;
  /** Deletes some of the account's rows. true once none is left. */
  release(account: AccountId): Promise<boolean>;
}

/**
 * The rows that a page holds at most. A record holds up to 64 KiB of text, which is less than
 * 100 KiB in base64 with its envelope, so a page stays under 5 MiB: a bounded part of the
 * object's memory, and well below the 32 MiB of an RPC call.
 */
const PAGE_ROWS = 50;
const RELEASE_ROWS = 500;

const ACCOUNT_ID = /^acc_[0-9A-HJKMNP-TV-Z]{26}$/;

const countsOf = (sql: Sql, account: AccountId, tables: Set<MovedTable>) =>
  Object.fromEntries(TABLES.map(({ name }) => [name, tables.has(name) ? sql.all<{ n: number }>(`SELECT COUNT(*) AS n FROM ${name} WHERE owner = ?`, account)[0]!.n : 0])) as Record<MovedTable, number>;

/** The directory's side of the moves. */
export interface StoredRows extends StoredMailboxes {
  /** At most limit accounts whose rows the directory still holds. */
  unmoved(limit: number): AccountId[];
}

/** The mailboxes' rows that the directory's database holds from stage 2, which their mailboxes take from it. */
export function storedMailboxes(sql: Sql, { pageRows = PAGE_ROWS, releaseRows = RELEASE_ROWS } = {}): StoredRows {
  giveRecordsOwners(sql);
  const kept = new Set<MovedTable>(TABLES.filter(({ name }) => runs(sql, `SELECT owner FROM ${name} LIMIT 1`)).map(({ name }) => name));
  const checked = (account: AccountId) => {
    // The directory's own calls wait in the outbox too, under another owner.
    if (!ACCOUNT_ID.test(account)) throw new Error(`no mailbox is moved for ${account}`);
    return account;
  };
  return {
    async page(account, from) {
      checked(account);
      const pieces: MovePage["pieces"] = [];
      let room = pageRows;
      let cursor: MoveCursor | null = from ?? { table: 0, after: null };
      while (cursor && room > 0) {
        const { name, key, columns }: (typeof TABLES)[number] = TABLES[cursor.table]!;
        const after = cursor.after === null ? [] : [cursor.after];
        const rows: Row[] = kept.has(name)
          ? sql.all<Row>(`SELECT ${columns.join(", ")} FROM ${name} WHERE owner = ? ${after.length > 0 ? `AND ${key} > ?` : ""} ORDER BY ${key} LIMIT ${room}`, account, ...after)
          : [];
        if (rows.length > 0) pieces.push({ table: name, rows });
        room -= rows.length;
        cursor = room === 0 ? { table: cursor.table, after: rows.at(-1)![key]! } : cursor.table + 1 < TABLES.length ? { table: cursor.table + 1, after: null } : null;
      }
      return { pieces, next: cursor, held: cursor === null ? countsOf(sql, account, kept) : null };
    },
    async release(account) {
      checked(account);
      for (const name of kept) sql.run(`DELETE FROM ${name} WHERE rowid IN (SELECT rowid FROM ${name} WHERE owner = ? LIMIT ${releaseRows})`, account);
      return [...kept].every((name) => sql.all(`SELECT owner FROM ${name} WHERE owner = ? LIMIT 1`, account).length === 0);
    },
    unmoved(limit) {
      const found = new Set<AccountId>();
      for (const name of kept) {
        for (const { owner } of sql.all<{ owner: AccountId }>(`SELECT DISTINCT owner FROM ${name} WHERE owner != ? LIMIT ${limit}`, DIRECTORY)) {
          if (found.size < limit && ACCOUNT_ID.test(owner)) found.add(owner);
        }
      }
      return [...found];
    },
  };
}

/** How many mailboxes each hourly cleanup moves, so that every account moves in the hours after the deploy, also one that is never used, with no loop over all accounts. */
export const MOVES_PER_CLEANUP = 50;

/** Starts the move of at most limit of the accounts whose rows the directory still holds. A mailbox's cleanup moves it first, then removes what expired and carries its outbox. */
export async function moveSome(stored: StoredRows, mailboxes: Mailboxes, limit = MOVES_PER_CLEANUP): Promise<void> {
  const accounts = stored.unmoved(limit);
  const done = await Promise.allSettled(accounts.map((account) => mailboxes.of(account).cleanup()));
  done.forEach((result, i) => {
    if (result.status === "rejected") console.error(`relay: the mailbox of ${accounts[i]} did not move:`, result.reason instanceof Error ? result.reason.message : result.reason);
  });
}

// released is 0 once the copy is confirmed, and 1 once the directory deleted its rows.
const MOVES_TABLE = "CREATE TABLE IF NOT EXISTS moves (owner TEXT PRIMARY KEY, released INTEGER NOT NULL)";

/**
 * Moves an account's rows from the directory into its mailbox's database, and returns at once when
 * they were moved. Each step goes from what the steps before left, so a move that stopped at any
 * step ends the same when it runs again: a page is copied in one transaction, and a row that is
 * there already is left as it is.
 */
export async function moveMailbox(sql: Sql, account: AccountId, from: StoredMailboxes): Promise<void> {
  sql.run(MOVES_TABLE);
  let move = sql.all<{ released: number }>("SELECT released FROM moves WHERE owner = ?", account)[0];
  if (!move) {
    let page: MovePage | null = null;
    do {
      const { pieces }: MovePage = (page = await from.page(account, page?.next ?? null));
      sql.tx(() => {
        for (const { table, rows } of pieces) {
          const { columns } = TABLES.find(({ name }) => name === table)!;
          for (const row of rows) {
            sql.run(`INSERT OR IGNORE INTO ${table} (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`, ...columns.map((column) => row[column] ?? null));
          }
        }
      });
    } while (page.next !== null);
    const held = page.held!;
    const copied = countsOf(sql, account, new Set(TABLES.map(({ name }) => name)));
    const differ = TABLES.filter(({ name }) => copied[name] !== held[name]).map(({ name }) => `${name}: ${copied[name]} of ${held[name]}`);
    if (differ.length > 0) throw new Error(`the move of the mailbox of ${account} copied other rows than the directory holds (${differ.join(", ")})`);
    sql.run("INSERT INTO moves (owner, released) VALUES (?, 0)", account);
    move = { released: 0 };
  }
  if (move.released === 0) {
    while (!(await from.release(account)));
    sql.run("UPDATE moves SET released = 1 WHERE owner = ?", account);
  }
}

/** The mailboxes of a host where each answers only once its account's rows are moved: each call waits for the move, which the first call starts, and the next call starts again after a failure. */
export function movedFirst(mailboxes: Mailboxes, move: (account: AccountId) => Promise<void>): Mailboxes {
  const moves = new Map<AccountId, Promise<void>>();
  const moved = (account: AccountId): Promise<void> => {
    let moving = moves.get(account);
    if (!moving) {
      moving = move(account);
      moves.set(account, moving);
      moving.catch(() => moves.delete(account));
    }
    return moving;
  };
  return {
    of(account) {
      const box = mailboxes.of(account);
      const first = <A extends unknown[], R>(call: (...args: A) => Promise<R>) => async (...args: A): Promise<R> => {
        await moved(account);
        return call(...args);
      };
      return {
        identity: first(box.identity),
        deliver: first(box.deliver),
        wouldRefuse: first(box.wouldRefuse),
        receipts: first(box.receipts),
        channel: first(box.channel),
        handle: first(box.handle),
        send: first(box.send),
        cleanup: first(box.cleanup),
      };
    },
  };
}
