import { LIMITS, type Directory, type Mailboxes, type RelayOptions } from "./core.ts";
import { createDirectory, prepareDirectory } from "./directory.ts";
import { createMailboxes, giveSendersRecords } from "./mailbox.ts";
import { socketWatchers, type SocketWatchers } from "./websocket.ts";

export interface Parts {
  directory: Directory;
  mailboxes: Mailboxes;
  cleanup(): Promise<void>;
  waiting(): number;
  watchers: SocketWatchers;
}

export function createParts(options: RelayOptions): Parts {
  const { sql } = options;
  prepareDirectory(sql);
  giveSendersRecords(sql);
  const watchers = socketWatchers();
  const store = createMailboxes({ sql, now: options.now ?? Date.now, maxWaitMs: options.maxWaitMs ?? LIMITS.waitSeconds * 1000, peers: () => peers, watchers });
  const peers = (options.reachMailboxes ?? ((mailboxes: Mailboxes) => mailboxes))(store.mailboxes);
  const directory = createDirectory(options, peers);
  return {
    directory,
    mailboxes: store.mailboxes,
    waiting: store.waiting,
    watchers,
    async cleanup() {
      const swept = Promise.all(store.owners().map((owner) => store.mailboxes.of(owner).cleanup()));
      await directory.cleanup();
      await swept;
    },
  };
}
