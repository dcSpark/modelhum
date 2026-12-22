import { LIMITS, type Directory, type Mailboxes, type RelayOptions, type RoomDirectory, type Rooms } from "./core.ts";
import { createDirectory, prepareDirectory } from "./directory.ts";
import { createMailboxes, giveSendersRecords } from "./mailbox.ts";
import { createRooms } from "./room.ts";
import { socketWatchers, type SocketWatchers } from "./websocket.ts";

export interface Parts {
  directory: Directory & RoomDirectory;
  mailboxes: Mailboxes;
  rooms: Rooms;
  cleanup(): Promise<void>;
  waiting(): number;
  watchers: SocketWatchers;
}

export function createParts(options: RelayOptions): Parts {
  const { sql } = options;
  const now = options.now ?? Date.now;
  prepareDirectory(sql);
  giveSendersRecords(sql);
  const watchers = socketWatchers();
  const store = createMailboxes({
    grokStorageKey: options.grokStorageKey, grokFetch: options.grokFetch, waitUntil: options.waitUntil,
    sql, now, maxWaitMs: options.maxWaitMs ?? LIMITS.waitSeconds * 1000, peers: () => peers, watchers,
  });
  const peers = (options.reachMailboxes ?? ((mailboxes: Mailboxes) => mailboxes))(store.mailboxes);
  const directory = createDirectory(options, peers);
  const roomStore = createRooms({ sql, now, mailboxes: peers, accounts: directory });
  return {
    directory,
    mailboxes: store.mailboxes,
    rooms: roomStore.rooms,
    waiting: store.waiting,
    watchers,
    async cleanup() {
      const swept = Promise.all(store.owners().map((owner) => store.mailboxes.of(owner).cleanup()));
      const sweptRooms = Promise.all(roomStore.roomIds().map((roomId) => roomStore.rooms.of(roomId).cleanup()));
      await directory.cleanup();
      await swept;
      await sweptRooms;
    },
  };
}
