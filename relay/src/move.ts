import { DIRECTORY, internalError, olderRelayLeft, type AccountId, type Mailboxes, type Sql, type SqlValue } from "./core.ts";

const TABLES = [
  { name: "copies", key: "owner", columns: ["owner", "version", "copy"] },
  { name: "channel_routes", key: "thread", columns: ["owner", "thread", "first_agent", "second_agent", "closes_at", "peer", "by_join"] },
  { name: "outbox", key: "seq", columns: ["seq", "owner", "target", "call"] },
  {
    name: "messages",
    key: "id",
    columns: ["rowid", "owner", "id", "thread", "from_account", "to_account", "title", "body", "re", "bytes", "created_at", "delivered_at", "read_at", "from_agent", "to_agent", "sealed", "envelope", "undelivered"],
  },
] as const;

export type MovedTable = (typeof TABLES)[number]["name"];

type Row = Record<string, SqlValue>;

/** The mailbox keeps it in its database, so it names the table, and not the table's place in TABLES. */
export interface MoveCursor {
  table: MovedTable;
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

/** A sender's record that the directory keeps only as its reader's row (see sender_records in mailbox.ts): that row, with the sender as its owner. */
const SENDER_RECORD = TABLES.find(({ name }) => name === "messages")!.columns.map((column) => (column === "owner" ? "s.owner AS owner" : `m.${column} AS ${column}`)).join(", ");
const SENDER_RECORDS = "sender_records s JOIN messages m ON m.owner = s.reader AND m.id = s.id WHERE s.owner = ?";

export function storedMailboxes(sql: Sql, { pageRows = PAGE_ROWS, releaseRows = RELEASE_ROWS } = {}): StoredRows {
  const kept = new Set<MovedTable>(TABLES.filter(({ name }) => olderRelayLeft(sql, `SELECT owner FROM ${name} LIMIT 1`)).map(({ name }) => name));
  const sendersWait = olderRelayLeft(sql, "SELECT owner FROM sender_records LIMIT 1");
  const checked = (account: AccountId) => {
    if (!ACCOUNT_ID.test(account)) throw new Error(`no mailbox is moved for ${account}`);
    return account;
  };
  const rowsOf = (account: AccountId, { name, key, columns }: (typeof TABLES)[number], after: SqlValue[], room: number): Row[] => {
    const own = kept.has(name) ? sql.all<Row>(`SELECT ${columns.join(", ")} FROM ${name} WHERE owner = ? ${after.length > 0 ? `AND ${key} > ?` : ""} ORDER BY ${key} LIMIT ${room}`, account, ...after) : [];
    if (name !== "messages" || !sendersWait) return own;
    const senders = sql.all<Row>(`SELECT ${SENDER_RECORD} FROM ${SENDER_RECORDS} ${after.length > 0 ? "AND s.id > ?" : ""} ORDER BY s.id LIMIT ${room}`, account, ...after);
    return [...own, ...senders].sort((a, b) => (String(a.id) < String(b.id) ? -1 : 1)).slice(0, room);
  };
  const heldFor = (account: AccountId) => {
    const held = countsOf(sql, account, kept);
    if (sendersWait) held.messages += sql.all<{ n: number }>(`SELECT COUNT(*) AS n FROM ${SENDER_RECORDS}`, account)[0]!.n;
    return held;
  };
  return {
    async page(account, from) {
      checked(account);
      const pieces: MovePage["pieces"] = [];
      let room = pageRows;
      let cursor: MoveCursor | null = from ?? { table: TABLES[0].name, after: null };
      while (cursor && room > 0) {
        const at = TABLES.findIndex(({ name }) => name === cursor!.table);
        if (at < 0) throw new Error(`no table ${cursor.table} is moved`);
        const table: (typeof TABLES)[number] = TABLES[at]!;
        const rows = rowsOf(account, table, cursor.after === null ? [] : [cursor.after], room);
        if (rows.length > 0) pieces.push({ table: table.name, rows });
        room -= rows.length;
        cursor = room === 0 ? { table: table.name, after: rows.at(-1)![table.key]! } : at + 1 < TABLES.length ? { table: TABLES[at + 1]!.name, after: null } : null;
      }
      return { pieces, next: cursor, held: cursor === null ? heldFor(account) : null };
    },
    async release(account) {
      checked(account);
      return sql.tx(() => {
        if (sendersWait) {
          const waiting = sql.all<{ owner: AccountId; id: string }>(`SELECT owner, id FROM sender_records WHERE reader = ? LIMIT ${releaseRows}`, account);
          for (const { owner, id } of waiting) {
            sql.run("UPDATE OR IGNORE messages SET owner = ? WHERE owner = ? AND id = ?", owner, account, id);
            sql.run("DELETE FROM sender_records WHERE owner = ? AND id = ?", owner, id);
          }
          if (waiting.length === releaseRows) return false;
          sql.run(`DELETE FROM sender_records WHERE rowid IN (SELECT rowid FROM sender_records WHERE owner = ? LIMIT ${releaseRows})`, account);
        }
        for (const name of kept) sql.run(`DELETE FROM ${name} WHERE rowid IN (SELECT rowid FROM ${name} WHERE owner = ? LIMIT ${releaseRows})`, account);
        const left = sendersWait ? [...kept, "sender_records"] : [...kept];
        return left.every((name) => sql.all(`SELECT owner FROM ${name} WHERE owner = ? LIMIT 1`, account).length === 0);
      });
    },
    unmoved(limit) {
      const found = new Set<AccountId>();
      for (const name of sendersWait ? [...kept, "sender_records"] : kept) {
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
    if (result.status === "rejected") internalError("a mailbox did not move", result.reason, `the mailbox of ${accounts[i]} did not move`);
  });
}

const MOVES_TABLE = "CREATE TABLE IF NOT EXISTS moves (owner TEXT PRIMARY KEY, state TEXT NOT NULL)";

/** The page that a move pulls next. The row is written with the page before it, so a move that stops goes on from there. */
const MOVE_PAGES_TABLE = "CREATE TABLE IF NOT EXISTS move_pages (owner TEXT PRIMARY KEY, next TEXT NOT NULL)";

/** Where a mailbox's move is once it has a row in moves: its copy is confirmed, or the directory has also deleted its rows. */
const MOVE_STATE = { copied: "copied", released: "released" } as const;

export async function moveMailbox(sql: Sql, account: AccountId, from: StoredMailboxes): Promise<void> {
  sql.run(MOVES_TABLE);
  sql.run(MOVE_PAGES_TABLE);
  let move = sql.all<{ state: (typeof MOVE_STATE)[keyof typeof MOVE_STATE] }>("SELECT state FROM moves WHERE owner = ?", account)[0];
  if (!move) {
    const kept = sql.all<{ next: string }>("SELECT next FROM move_pages WHERE owner = ?", account)[0];
    let next: MoveCursor | null = kept ? (JSON.parse(kept.next) as MoveCursor) : null;
    let differ: string[] | null = null;
    while (differ === null) {
      const page: MovePage = await from.page(account, next);
      differ = sql.tx(() => {
        for (const { table, rows } of page.pieces) {
          const { columns } = TABLES.find(({ name }) => name === table)!;
          for (const row of rows) {
            sql.run(`INSERT OR IGNORE INTO ${table} (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`, ...columns.map((column) => row[column] ?? null));
          }
        }
        if (page.next !== null) {
          sql.run("INSERT INTO move_pages (owner, next) VALUES (?, ?) ON CONFLICT (owner) DO UPDATE SET next = excluded.next", account, JSON.stringify(page.next));
          return null;
        }
        sql.run("DELETE FROM move_pages WHERE owner = ?", account);
        const held = page.held!;
        const copied = countsOf(sql, account, new Set(TABLES.map(({ name }) => name)));
        const differing = TABLES.filter(({ name }) => copied[name] !== held[name]).map(({ name }) => `${name}: ${copied[name]} of ${held[name]}`);
        if (differing.length === 0) sql.run("INSERT INTO moves (owner, state) VALUES (?, ?)", account, MOVE_STATE.copied);
        return differing;
      });
      next = page.next;
    }
    if (differ.length > 0) throw new Error(`the move of the mailbox of ${account} copied other rows than the directory holds (${differ.join(", ")})`);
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
        reserveUpload: first(box.reserveUpload),
        refundUpload: first(box.refundUpload),
        copy: first(box.copy),
        deliver: first(box.deliver),
        wouldRefuse: first(box.wouldRefuse),
        receipts: first(box.receipts),
        channel: first(box.channel),
        handle: first(box.handle),
        knows: first(box.knows),
        callerOf: first(box.callerOf),
        channelPeers: first(box.channelPeers),
        roomWake: first(box.roomWake),
        roomRead: first(box.roomRead),
        watch: first(box.watch),
        send: first(box.send),
        cleanup: first(box.cleanup),
        forget: first(box.forget),
      };
    },
  };
}
