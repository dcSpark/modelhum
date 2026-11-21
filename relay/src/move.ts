import { DIRECTORY, olderRelayLeft, type AccountId, type Mailboxes, type Sql, type SqlValue } from "./core.ts";

const TABLES = [
  { name: "copies", key: "owner", columns: ["owner", "version", "copy"] },
  { name: "channel_routes", key: "thread", columns: ["owner", "thread", "first_agent", "second_agent", "closes_at", "peer"] },
  { name: "outbox", key: "seq", columns: ["seq", "owner", "target", "call"] },
  {
    name: "messages",
    key: "id",
    columns: ["rowid", "owner", "id", "thread", "from_account", "to_account", "title", "body", "re", "bytes", "created_at", "delivered_at", "read_at", "from_agent", "to_agent", "sealed", "envelope", "undelivered"],
  },
] as const;

export type MovedTable = (typeof TABLES)[number]["name"];

type Row = Record<string, SqlValue>;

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

/** Each call reads or deletes a bounded number of rows, and can be repeated. */
export interface StoredMailboxes {
  page(account: AccountId, from: MoveCursor | null): Promise<MovePage>;
  /** Deletes some of the account's rows. true once none is left. */
  release(account: AccountId): Promise<boolean>;
}

/**
 * A record is less than 100 KiB in base64 with its envelope, so a page stays under 5 MiB, well below
 * the 32 MiB of a Workers RPC call: https://developers.cloudflare.com/workers/runtime-apis/rpc/#limitations
 */
const PAGE_ROWS = 50;
const RELEASE_ROWS = 500;

const ACCOUNT_ID = /^acc_[0-9A-HJKMNP-TV-Z]{26}$/;

const countsOf = (sql: Sql, account: AccountId, tables: Set<MovedTable>) =>
  Object.fromEntries(TABLES.map(({ name }) => [name, tables.has(name) ? sql.all<{ n: number }>(`SELECT COUNT(*) AS n FROM ${name} WHERE owner = ?`, account)[0]!.n : 0])) as Record<MovedTable, number>;

export interface StoredRows extends StoredMailboxes {
  unmoved(limit: number): AccountId[];
}

export function storedMailboxes(sql: Sql, { pageRows = PAGE_ROWS, releaseRows = RELEASE_ROWS } = {}): StoredRows {
  const kept = new Set<MovedTable>(TABLES.filter(({ name }) => olderRelayLeft(sql, `SELECT owner FROM ${name} LIMIT 1`)).map(({ name }) => name));
  const checked = (account: AccountId) => {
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

export const MOVES_PER_CLEANUP = 50;

export async function moveSome(stored: StoredRows, move: (account: AccountId) => Promise<void>, limit = MOVES_PER_CLEANUP): Promise<void> {
  const accounts = stored.unmoved(limit);
  const done = await Promise.allSettled(accounts.map(move));
  done.forEach((result, i) => {
    if (result.status === "rejected") console.error(`relay: the mailbox of ${accounts[i]} did not move:`, result.reason instanceof Error ? result.reason.message : result.reason);
  });
}

const MOVES_TABLE = "CREATE TABLE IF NOT EXISTS moves (owner TEXT PRIMARY KEY, state TEXT NOT NULL)";

/** Where a mailbox's move is once it has a row in moves: its copy is confirmed, or the directory has also deleted its rows. */
const MOVE_STATE = { copied: "copied", released: "released" } as const;

export async function moveMailbox(sql: Sql, account: AccountId, from: StoredMailboxes): Promise<void> {
  sql.run(MOVES_TABLE);
  let move = sql.all<{ state: (typeof MOVE_STATE)[keyof typeof MOVE_STATE] }>("SELECT state FROM moves WHERE owner = ?", account)[0];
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
    sql.run("INSERT INTO moves (owner, state) VALUES (?, ?)", account, MOVE_STATE.copied);
    move = { state: MOVE_STATE.copied };
  }
  if (move.state === MOVE_STATE.copied) {
    while (!(await from.release(account)));
    sql.run("UPDATE moves SET state = ? WHERE owner = ?", MOVE_STATE.released, account);
  }
}

/** Starts each account's move once, and again after a failure. The function that it gives waits for the move. */
export function eachMovedOnce(move: (account: AccountId) => Promise<void>): (account: AccountId) => Promise<void> {
  const moves = new Map<AccountId, Promise<void>>();
  return (account) => {
    let moving = moves.get(account);
    if (!moving) {
      moving = move(account);
      moves.set(account, moving);
      moving.catch(() => moves.delete(account));
    }
    return moving;
  };
}

export function movedFirst(mailboxes: Mailboxes, moved: (account: AccountId) => Promise<void>): Mailboxes {
  return {
    of(account) {
      const box = mailboxes.of(account);
      const first = <A extends unknown[], R>(call: (...args: A) => Promise<R>) => async (...args: A): Promise<R> => {
        await moved(account);
        return call(...args);
      };
      return {
        copy: first(box.copy),
        deliver: first(box.deliver),
        wouldRefuse: first(box.wouldRefuse),
        receipts: first(box.receipts),
        channel: first(box.channel),
        handle: first(box.handle),
        watch: first(box.watch),
        send: first(box.send),
        cleanup: first(box.cleanup),
      };
    },
  };
}
