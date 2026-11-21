import { LIMITS, type Directory, type Mailboxes, type RelayOptions } from "./core.ts";
import { createDirectory, prepareDirectory } from "./directory.ts";
import { createMailboxes, giveRecordsOwners } from "./mailbox.ts";
import { socketWatchers, type SocketWatchers } from "./websocket.ts";

/** The relay's parts in the container: the directory and the mailbox of every account on one database, which call each other in the program (rule S-9). */
export interface Parts {
  directory: Directory;
  mailboxes: Mailboxes;
  /** Removes what the relay keeps no longer, and tries again each call that waits in the outbox. */
  cleanup(): Promise<void>;
  /** How many requests wait for mail. */
  waiting(): number;
  watchers: SocketWatchers;
}

export function createParts(options: RelayOptions): Parts {
  const { sql } = options;
  prepareDirectory(sql);
  giveRecordsOwners(sql);
  const watchers = socketWatchers();
  const store = createMailboxes({ sql, now: options.now ?? Date.now, maxWaitMs: options.maxWaitMs ?? LIMITS.waitSeconds * 1000, peers: () => peers, watchers });
  const peers = (options.between ?? ((mailboxes: Mailboxes) => mailboxes))(store.mailboxes);
  const directory = createDirectory(options, peers);
  return {
    directory,
    mailboxes: store.mailboxes,
    waiting: store.waiting,
    watchers,
    async cleanup() {
      // Each mailbox removes its expired messages as it is called, before any call waits.
      const swept = Promise.all(store.owners().map((owner) => store.mailboxes.of(owner).cleanup()));
      await directory.cleanup();
      await swept;
    },
  };
}
