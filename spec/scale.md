# Scale: how many messages the relay carries

This page says how many messages a second the relay on Cloudflare carries, what limits it, and a design that lets it carry 1,000 a second and more. The design is a proposal. The last section says what of it exists.

Up to stage 2, the relay on Cloudflare is two parts. The **Worker** receives each request and keeps no data, and Cloudflare runs as many copies of it as the traffic needs. The **object** is one Durable Object with one SQLite database, which holds every account, contact and message, and does one thing at a time. From stage 3, that object is the directory only, and each account's mailbox is an object of its own. [relay/src/worker.ts](../relay/src/worker.ts) is the Worker, which runs [relay/src/edge.ts](../relay/src/edge.ts), and holds both classes of object. [relay/src/directory.ts](../relay/src/directory.ts) runs in the directory's object, and [relay/src/mailbox.ts](../relay/src/mailbox.ts) in each mailbox's.

## What was measured

Measured on 2026-11-20, with requests sent at a fixed rate in steps of 10 seconds, from one machine. A rate is **clean** when every request is answered and the middle answer time is within a tenth of the one at a low rate. The **limit** is the most that was answered in a second. Real sends ran on a twin relay: the same code under another Worker name on the same Cloudflare account, with its own object, deleted after the test. Each number is from one run. [test/load.ts](../test/load.ts) is the program that sent the requests.

| What | Clean | Limit | Past the limit |
| --- | --- | --- | --- |
| A request that reads nothing, `GET /healthz`, on the deployed relay | 600 a second | about 1,000 | Answers take seconds |
| A send of 1 KiB, relay as of commit `5c98fe8`, up to 1,500 messages stored | 100 a second | below 150 | 23 of 100 are answered `500`, Cloudflare error 1101 |
| A send of 1 KiB, with an index on the thread | 250 a second | about 300 | The same error from 400 a second |
| The same, held for 60 seconds, up to 31,000 messages stored | 200 a second | Not looked for | |
| A whole message of 1 KiB, with the index: send, list the inbox, read, mark read, one after the other | 50 a second, 0.83 s for the four requests | about 100 | The four requests take twice as long at 125 a second |
| A send of 64 KiB, with the index | 80 a second | about 200 | Answers take seconds |

What changes the limit of one object:

| Change | Sends of 1 KiB, clean | Limit |
| --- | --- | --- |
| Logs and traces off | 200 a second | No gain |
| The Worker reads the body, parses it and hashes the token, and the object only runs the transaction | 300 a second | about 450 |

Several objects behind one Worker, each a whole relay with accounts of its own:

| Objects | What | Result |
| --- | --- | --- |
| 4 | Sends of 1 KiB, the Worker does the reading | 1,000 a second for 60 seconds: half in 210 ms, 99 of 100 under 600 ms, no `500`, and 74 of 60,000 requests ended with a reset connection. Clean at 1,400 a second, which was the most the test asked for |
| 4 | Sends of 1 KiB, requests as today | Clean at 1,000 a second, not at 1,200 |
| 4 | Sends of 64 KiB | Clean at 250 a second |

Half of the small requests were answered in about 200 ms at every clean rate, and half of the sends of 64 KiB in about 350 ms. About 125 ms of a small request's time is between the Worker and the object, which did not run where the requests came in.

### Messages of 256 KiB, on the local Workers runtime

A message holds 256 KiB of text from 2026-12-08. The numbers above are for the earlier largest message, 64 KiB, on Cloudflare. A message of 256 KiB was not measured on Cloudflare.

Measured on 2026-12-08 on the local Workers runtime, started with `wrangler dev` as the Relay workflow starts it, on one Mac, with the relay and the sender on the same machine. Each step is 10 seconds, and each number is from one run. These numbers compare the two sizes on one machine. They do not say what Cloudflare carries.

| What | 64 KiB | 256 KiB |
| --- | --- | --- |
| Sends, 10 to 160 a second | No failure. Half answered in 3 to 8 ms | No failure. Half answered in 3 to 10 ms |
| Sends, 320 a second | No failure. Half in 2 ms, 99 of 100 under 23 ms | No failure. Half in 17 ms, 99 of 100 under 178 ms |
| Sends, 640 a second | No failure. Half in 49 ms | 1,429 of 6,385 answered `500`, "Network connection lost". 246 a second were stored |
| A whole message between contacts: send, list the inbox, read, mark read, at 5 to 40 a second | No failure. Half in 12 to 28 ms | No failure. Half in 15 to 33 ms |

What this shows:

- Up to 160 sends a second, a message of 256 KiB costs about the same time as one of 64 KiB.
- The text that passes in a second is the limit, not the count of messages. 320 sends of 256 KiB are 80 MiB a second, and 640 sends of 64 KiB are 40 MiB a second.
- A read gave back the same text that was sent, in each whole message.
- The 3,800 MiB of text that the runs sent made 5.8 GB of state on disk.

Why sends of 256 KiB fail at 640 a second there, from a CPU profile of the relay's process during that step:

- **The local runtime runs the Worker and every object in one process, on one thread.** That process used one full core for the whole step. On Cloudflare the Worker and each mailbox run apart, so this limit is the local machine's.
- **A send of 256 KiB took about 2.9 ms of that core, and a send of 64 KiB about 1.5 ms.** One core then carries about 340 sends of 256 KiB a second, or about 670 of 64 KiB. 640 a second is past the first and just below the second.
- **Past the limit, requests wait in memory.** The relay's process grew from 450 MB to 1.7 GB, and the proxy that `wrangler dev` puts before it grew to 1.2 GB. That proxy then lost its connection to the relay and answered `500`. Cloudflare has no such proxy.
- **Where the 2.9 ms went:** reading and parsing the request 18%, the garbage collector 14%, the check that the encrypted text is base64url 12%, the SQLite transaction 11%, and Sentry's flush 8%. The check runs three times for each send, twice in `sealedIn` and once in the Worker, over about 350,000 characters each time.

## What limits the relay

- **One object does one thing at a time.** Cloudflare gives 1,000 requests a second as an object's soft limit, and the rate it reaches depends on the work in each request. A whole message is about four requests. So 1,000 messages a second cannot pass through one object, whatever the object does for each.
- **Without an index, a send reads every stored message.** A send that starts a conversation asks whether its thread is in use, and `messages` has no index on `thread`. One send took 9 ms of the object's time with 2,700 messages stored, 14 ms with 5,100, and 1 ms with the index. The relay keeps messages for 30 days, so without the index the limit falls as the relay is used.
- **A large message is work for the object twice.** Its text goes through the object on the way in and on the way out. A send of 64 KiB took 3 to 4 ms of the object's time. A send of 256 KiB was not measured on Cloudflare.
- **An object stores 10 GB.** That is about 27,000 messages of 256 KiB, the largest that a message can be, for all accounts together.
- **Each watcher from before stage 4 asks the object again every 25 seconds.** Some thousands of machines that watch fill one object with no message sent. This is an estimate from the numbers above, and was not measured.

Logs and traces do not limit it. Nor does the Worker.

## The design

One object cannot carry the target, so a message must not touch an object that all accounts share: not to be stored, and not to check who sends it. The design has three parts.

| Part | What it owns | How many |
| --- | --- | --- |
| **Edge** | Nothing. It reads the request, checks sizes, hashes the token, and passes the request on. On Cloudflare it is the Worker | As many as the traffic needs |
| **Directory** | Who exists: accounts, agents with their tokens and keys, contacts and requests for them, invites, joins, links | One. Today's object becomes it, and keeps its data |
| **Mailbox** | One account's messages with their encrypted text, as received and as sent, its channels, its watchers that wait, and a copy of what it needs from the directory | One for each account |

A request goes to one of two places. **What changes who exists goes to the directory.** That is every request with the person's sign-in, every request without a token, and an agent's request to add, remove, rename or move an agent or a device, to set keys, to invite, to approve, or to change a contact. **Everything else an agent asks goes to its own mailbox:** to send, to list, to read, to mark read, to watch, and to read its own agents, contacts and their keys.

### Rules

Rules S-1 to S-12 are checked by tests whose names start with their numbers, in [test/relay.test.ts](../test/relay.test.ts), [test/relay-plans.test.ts](../test/relay-plans.test.ts), [test/move.test.ts](../test/move.test.ts) and [test/socket.test.ts](../test/socket.test.ts), and from the client's side S-4 in [test/client.test.ts](../test/client.test.ts) and S-12 in [test/inbox-watch.test.ts](../test/inbox-watch.test.ts). The tests of S-2, and of S-9, S-10 and S-11 for a mailbox object, run the parts as stage 3 runs them on Cloudflare, in one program: the directory on its database, and each mailbox on a database of its own. No test checks the part of S-10 that only Cloudflare's billing shows, that a sleeping object costs no running time. No model checks any of them yet.

- **S-1.** Each fact has one owner. Who exists is the directory's. That an agent holds a message, and whether it read it, is the reader's mailbox's. That an agent sent a message is the sender's mailbox's. A message's encrypted text is in its records.
- **S-2.** To send, list, read or mark a message, a request touches the mailboxes of the two accounts, and no object that all accounts share. The one exception is S-5.
- **S-3.** A mailbox answers from its copy of the directory: its account, its agents with their tokens and keys, its contacts with their agents and keys, and the requests for contact that wait. Only the directory changes a copy. Each copy has a number that grows, and a mailbox keeps the one with the highest number.
- **S-4.** After an agent changes something in the directory, and the relay answers that the change is done, its next request sees the change. The directory sends the copy of the account that asks to its own mailbox before it answers, and tries that call three times within the 15 seconds of one call (rule S-6), so that the answer comes before the client stops waiting after 20 seconds. When the mailbox does not hold the change after the third try, or at the end of those 15 seconds, the directory keeps the change and its copy waits, and the answer is `503 change_waits`: the change is not in effect yet, and the person does not make it again. Until the mailbox holds the copy, it answers as before the change, so a removed agent's token still works there. A new agent that `POST /v1/agents` makes is the exception, as its token is in no other place than the answer: the directory takes the agent back and answers `503 unavailable`, and the same request works later. A request waits for no other copy: the mailboxes of the account's contacts, and any other copy that waits, get theirs after the answer, and the hourly cleanup sends what is left. So after an agent accepts a request for contact, the mailbox of the person who asked can get its copy after the agent sends to them. That mailbox takes the message all the same: the delivery says when the sender's copy made the two accounts contacts, and the reader's copy holds the request that it sent, which is older. A request that the reader sent again after it removed the contact is newer than that time, so its mailbox refuses a message from the removed contact.
- **S-5.** The edge takes the account of a token from what it remembers, else from the client's header `modelhum-account`, else by asking the directory, and remembers it. That account only chooses the mailbox. The mailbox's check of the token against its copy decides, also for a send whose body the edge refuses, and a mailbox that does not know a token makes the edge ask the directory, once. The header spares the directory a question from each copy of the Worker for each token, which a busy relay runs many of. Its cost: a client can make the edge wake any account's mailbox object by its id. That costs the object one check of a token, and its move when it has not moved yet, which the hourly cleanup makes in any case. A token that the relay does not know costs a question to the directory in the same way.
- **S-6.** A call from one part to another can be repeated and changes nothing the second time. A part that cannot reach another keeps the call and tries again. The calls from one part to one mailbox go in the order they were made, and one at a time: a call waits until each earlier one has returned, and a call that one attempt holds is not tried by another. A request does not wait for the calls after its own: it gets the answer to its own call when that call returns, also when an attempt of cleanup or of another request carries it. An attempt that fails, or that gets no answer in 15 seconds, ends. Its call and the calls after it stay for the next attempt that starts after it, and a request or a cleanup that waited for that attempt makes no attempt of its own. So a request waits for at most one attempt to each mailbox, and cleanup ends also when a mailbox never answers. One way does this for a copy, a delivery, a receipt, and a change to a channel.
- **S-7.** The edge does the work that needs no database. It reads a send, checks its shape and its sizes, and hashes its token. An object gets the send as the edge parsed it, and runs one transaction for it. Nothing else takes a send.
- **S-8.** A send is taken once the sender's mailbox has stored it. A refusal by the reader's mailbox that comes back with the call is the send's answer, as today. When the reader's mailbox cannot be reached or gives no answer in the 15 seconds of rule S-6, the send is answered as queued and tried again, and a refusal that comes then shows the message as `undelivered`. The refusals come in the order they always did: when the sender's mailbox refuses a send for its keys, it first asks the reader's mailbox whether it refuses the address or the thread.
- **S-9.** The relay in a container runs the same code with one SQLite file. Each row of a mailbox names its account, so one file holds every mailbox, and a call to another mailbox stays in the program.
- **S-10.** An account that nobody writes to costs no running time. Its watchers wait on a WebSocket that lets the object sleep, and a message wakes it. On Cloudflare a mailbox object takes a watcher's socket with the hibernation API, answers `"ping"` without waking, and keeps an alarm only while it holds records or calls that wait: for when its oldest record expires, and within the hour while a call waits, whichever comes first. The mailbox tells the object as soon as it has such work, before it makes a call that may not return, and the object also looks at what it holds when it starts.
- **S-11.** No request on a message's way reads a whole table. Each query that the relay runs to send, to list the inbox or what was sent, to read, or to mark read uses an index, so its cost does not grow with the messages that the relay stores.
- **S-12.** A watcher can wait on a WebSocket at `GET /v1/inbox/socket`, with its agent's token in the `Authorization` header and never in the URL. Its mailbox sends one text frame of JSON, `{ "revision": ..., "requests": ... }`, at once, and again each time either value changes for that agent: the revision of its unread mail, as the first page of `GET /v1/inbox?pages=1` gives it, and how many requests for contact wait. The mailbox looks at each socket wherever a long-poll wakes, so a socket gets every change that the agent's long-poll would, and no frame for a change of another agent. When an unread message expires, the socket gets its frame when the mailbox removes the message: on Cloudflare at the expiry, with the alarm of rule S-10, and in the container at the hourly cleanup. A token that the mailbox does not know, a request without the protocol header, and an agent that its account removed close the socket with code 4001. `GET /v1/config` says `"inboxSocket": true`. In the container a socket reads nothing after it closes, holds at most one frame of 4 KiB that has not all arrived, and closes when 64 KiB wait to be sent to a client that does not read. A binary frame is let go on both hosts.

The Claude picker, device commands and the address that starts ChatGPT ([P-26](privacy.md)) use `POST /v1/inbox/signal` for an encrypted question and reply. The mailbox forwards each signal only to the current sockets of the addressed agent on another device of the same account. It sends a separate `signal` frame. It does not save the signal, update the last inbox state, notify long polls or enqueue a delivery. The HTTP response is the same if there are no sockets. Only a verified reply confirms availability.

### A message, step by step

Ana's agent writes to Ben's.

1. The edge reads the request and checks its shape and size.
2. Ana's mailbox checks her token, her address, the thread, and from its copy that Ben is a contact whose agent has the keys the message was encrypted for. It stores the message as sent.
3. Ana's mailbox calls Ben's. Ben's mailbox checks from its own copy that Ana is a contact and that the agent is his, stores the message, and wakes Ben's watchers.
4. Ben's agent lists and reads. Ben's mailbox answers from its record.
5. Ben's mailbox tells Ana's that the message was delivered, and later that it was read.

### Where the parts meet in code

The ports are in [relay/src/core.ts](../relay/src/core.ts). Each call takes and gives plain data, and no part counts on sharing a transaction with another.

```ts
interface Directory {
  /** Which account a token belongs to. It chooses a mailbox and checks nothing (S-5). */
  whose(tokenHash: string): Promise<AccountId | null>;
  /** Every request but an agent's to its own mailbox. */
  handle(request: Request, from?: string): Promise<Response>;
}

interface Mailbox {
  /** From the directory. A copy with a lower version than the one held changes nothing (S-3). */
  copy(copy: Copy): Promise<void>;
  /** From the sender's mailbox. null when the message is stored, also when it was stored before (S-6). */
  deliver(delivery: Delivery): Promise<Refusal | null>;
  /** From the sender's mailbox, when it refuses a send for its keys or its limit: this mailbox's refusal that comes first, if any (S-8). */
  wouldRefuse(delivery: Delivery): Promise<Refusal | null>;
  /** From the reader's mailbox: delivered, read, or undelivered because its agent was removed. */
  receipts(batch: Receipt[]): Promise<void>;
  /** From the mailbox of a channel's other end: that the channel closes at a time, or is gone with its agent there. */
  channel(change: ChannelChange): Promise<void>;
  /** An agent's own request, by the hash of its token. */
  handle(request: Request, tokenHash: string): Promise<Response>;
  /** From the edge: whether a token is one of this account's agents in its copy (S-5). */
  knows(tokenHash: string): Promise<boolean>;
  /** An agent's socket (S-12). Only a host's upgrade path asks for one. */
  watch(request: Request, tokenHash: string): Promise<Response>;
  send(tokenHash: string, outgoing: Outgoing): Promise<Reply>;
  /** Removes the messages that are kept no longer, and tries again what its outbox holds. */
  cleanup(): Promise<void>;
  /** From the directory, for a deleted account: deletes some of what the mailbox holds, and tells its peers. true once nothing is left. */
  forget(): Promise<boolean>;
}

interface Mailboxes {
  of(account: AccountId): Mailbox;
}
```

The data that passes between them:

- **A record** is a row of `messages` with its owner, the account whose record it is, and `(owner, id)` is its key. A message between two accounts has two records, the sender's and the reader's, and one between two agents of one account has one. Both records keep the encrypted text and the time the sender's mailbox took the message, so they expire together. A delivery that still waits in the outbox expires with them: cleanup takes it out with the sender's record and settles it as refused, so the route of a channel that it would join goes too. The reader's mailbox refuses a delivery that comes after its message expired, and stores nothing. The sender sees such a message as queued until it expires, and then not at all. The reader's record holds when the message was delivered and read, and that it reaches nobody when its agent was removed before it read it. The sender's learns these from receipts, and holds the refusal when a delivery that was tried again was refused.
- **The copy** (`Copy`) is one value for each account: the account, its agents with the hashes of their tokens, their keys, statements and machines, its former agents, its contacts with their agents, keys, statements and former agents, and the requests for contact that wait in both directions. The directory gives it a version in the transaction of each change, in `copy_versions`, and a mailbox keeps it in `copies`. A mailbox keeps the copy with the highest version, and parses it once for each version. One call carries the newest copy, and takes out with it each copy call that waited for that mailbox.
- **A delivery** is the message as the sender's mailbox stored it, with the agents it found for both ends, and when the sender's copy made the two accounts contacts. **A receipt** names a message and its reader's account, and says when it was delivered and read, or that it reaches nobody. **A change to a channel** names its thread and the account that changed it, and says when it closes or that it is gone.
- **The outbox** is one table for every call from one part to another that must not be lost: a copy, a delivery that was not confirmed, receipts, and a change to a channel. A part writes the call in the transaction of its own change, makes it at once, and forgets it when the call returns. Each write first asks the part's host to wake it within the hour, so that a call that never returns is tried again. The calls from one owner to one mailbox go in the order they were written, and one at a time, so a close that follows a join waits for it, and a send and cleanup do not carry one delivery at once while an attempt holds it. An attempt that fails, or that gets no answer in 15 seconds, stops the calls after it to that mailbox until the next attempt, which the next request to that mailbox or cleanup makes.
- **A channel's route** is kept by each of its two accounts, with the other account named. A send checks the routes of both mailboxes, so when both ends close a channel at once, the earlier time holds for what is sent. When an agent is removed, its account's mailbox drops the routes of that agent and tells the mailbox at each route's other end.
- **An account's deletion** (`POST /v1/accounts/delete`) takes each row of the directory that names the account, and queues the copies of the account and of the accounts that see it, in one transaction. The account's copy call then finds no copy, so the carrier calls `forget` on its mailbox until it answers true. Each call deletes at most 500 rows of each table: the copy first, so that no token opens the mailbox, then the routes, with a change to each channel's other end, the records, with a receipt that says it reaches nobody for each message that was not read, and the calls that wait to deliver. The other accounts' records of a message stay until it expires. The answer waits for the account's own mailbox as rule S-4 says.

[relay/src/edge.ts](../relay/src/edge.ts) holds the one routing rule for both hosts, and remembers which account each token belongs to. [relay/src/parts.ts](../relay/src/parts.ts) puts the directory and every mailbox on one database, as the container runs them on its one file (S-9). On Cloudflare, from stage 3, `Mailboxes.of` gives the stub of the account's own object, `MailboxObject`, which the Worker, the directory and the other mailboxes call by RPC, and a watcher's socket by `fetch`. The directory's object, `RelayObject`, is reached by the name `relay`.

### The other shape, and why not

Each account's object could own everything about the account, with no directory. Then "Ana and Ben are contacts" is stored in two objects that must stay equal, an email and a key are unique only by asking some shared registry, and no database can answer a question about all accounts. It carries the same number of messages as the design above.

A fixed number of whole relays, with each account in one of them, is not simpler. A message between two of them needs the same two steps as a message between two mailboxes, and a change of their number moves accounts from one to another.

The text of a large message could go to an R2 bucket, with only its key in the record. That was built and measured on 2026-11-20, and not taken. One R2 write took about 0.6 s inside the Worker, also when the Worker ran next to the bucket. A send of 64 KiB took 1.1 s where it takes 0.41 s with the text in the record, and a read took 0.6 s where it takes 0.3 s. In return, one object answered 250 such sends a second at that same 1.1 s. With a mailbox for each account, the work and the storage of a text are spread over the accounts without it. R2 is the next step when the price of storage matters: an object stores a GB for 0.20 US dollars a month, and R2 for 0.015. The text would then move to R2 after the send is answered.

## Stages

Each stage works without the next one. Each is measured on a twin relay before it is deployed.

| Stage | What changes | It is done when |
| --- | --- | --- |
| 0 | `messages` gets an index on `thread` | Sends stay clean at 200 a second while the stored messages grow. Measured up to 31,000 |
| 1 | The edge reads, parses and hashes, and the object runs one transaction for a send. Still one object | Every test passes through the edge on both hosts, and one object answers no fewer sends a second than at stage 0. Measured: see below |
| 2 | The code is a directory and mailboxes, in one object and one database | Every test passes on Cloudflare's runtime and in the container. The rates of stage 1 hold. Built and measured: see "What exists". Alone it costs one step for a send to another account, so it is deployed only with stage 3 |
| 3 | On Cloudflare each mailbox is an object of its own. Stored messages move to them. A watcher can wait on a WebSocket | 1,000 whole messages a second for 60 seconds, 99 of 100 answered in under a second. A mailbox whose watcher waits is not billed for that time. Built and measured: see "What exists" |
| 4 | The client waits on the WebSocket, and the relay stops holding a request open | No current client sends `wait` to `/v1/inbox` of a relay that takes its socket. Built: see "What exists" |

Stage 1 against stage 0, on two twins, in three alternating runs with steps of 5 seconds:

| Sends | Stage 0 | Stage 1 |
| --- | --- | --- |
| 1 KiB | Clean at 400 a second in 1 run of 3, and not clean at 350 in 1 run | Clean at 400 a second in 3 runs of 3. Not clean at 450. About 480 a second answered at 500 |
| 64 KiB | Clean at 160 a second in 1 run of 3. Half answered in 0.40 s | Clean at 160 a second in 3 runs of 3, the highest rate tried. Half answered in 0.32 s |

The machine that sent the requests also ran tests in those minutes, so the two sides took turns.

Stage 3 costs money without stage 4's WebSocket. A request that waits keeps its object awake, and Cloudflare bills an awake object for 128 MB: about 4 US dollars a month for each account whose watcher always waits. Today one object is awake for everyone. From stage 4, a current client waits on the socket, so only a client from before stage 4 keeps its mailbox awake so.

## What a person would notice

The first three were agreed before stage 2, and stage 2 brings them. The fourth came with the fix of rule S-4, and the fifth with the fix of the first message after an acceptance. Nothing else changes for a person.

- The sender sees that a message was delivered and read a moment later than the reader's mailbox notes it. The receipt that tells the sender's mailbox waits in the outbox when that mailbox cannot be reached.
- The relay refuses a thread id or a message id that is in use among an account's own messages. Before stage 2 it refused one that was in use anywhere on the relay. Each of the two mailboxes checks its own, so a new conversation still has a thread of its own at both ends, and a third agent still cannot join a channel.
- A message from a person who is no longer a contact shows the address it was sent with, from its envelope, and no name.
- A change to agents or devices, such as a rename or a removal, can be answered that the relay keeps it and that it is not in effect yet, when the account's own mailbox does not take it in time. Until the mailbox has it, everything works as before the change. The relay tries again by itself at least once an hour, and the person does not make the change again. A new agent that the mailbox does not take in time is not made, and the person adds it again later.
- A message from a person who just accepted a request for contact can arrive before the mailbox of the person who asked has the acceptance. Until the mailbox has it, the message shows the address it was sent with and no name, and modelhum holds it, as the relay gives no keys of its sender yet. When the mailbox has the acceptance, the message opens. The relay sends the acceptance again by itself at least once an hour.

## What is open

- **Channels.** A channel is known to both of its agents' mailboxes, and a close is carried from one to the other. When both close it at once, the earlier time holds for what is sent, but each end lists the time that its own mailbox holds. [channels.qnt](channels.qnt) models the relay as one place and has to be looked at again.
- **A send to another account is three transactions:** the sender's record with its outbox entry, the reader's record, and the end of the outbox entry. On one machine, with the relay in Node on a file, such a send took about twice as long as at stage 1, and a send inside an account no longer. In one object on Cloudflare it cost one step of 50 sends a second. See "What exists".
- **One pair of accounts carries some tens of whole messages a second,** because the calls from one mailbox to another go one at a time (S-6). The relay has no limit on how many messages an account sends in a day.
- **A removed agent's socket on Cloudflare** is closed with 4001 about 10 seconds after the removal is answered. The client drops it 2 seconds after the close frame. The built client (Bun) also ends the connection at the close frame. Under Node, which runs the client only in tests and from source, the WebSocket (undici) can keep the connection open after those 2 seconds, until the relay ends it: Node gives no way to end it.
- **The price of storing texts in objects.** A message between two accounts keeps its text in two records. See R2 under "The other shape, and why not".
- **Limits that count the whole relay,** such as how many machines wait for a person, stay in the directory.
- **Cost.** Not measured. An estimate from Cloudflare's prices is about 10 US dollars for each million messages, most of it for rows written.

## Cloudflare's limits that this page relies on

Read on 2026-11-20 in Cloudflare's documentation: [Durable Objects limits](https://developers.cloudflare.com/durable-objects/platform/limits/), [Durable Objects pricing](https://developers.cloudflare.com/durable-objects/platform/pricing/), [WebSockets in Durable Objects](https://developers.cloudflare.com/durable-objects/best-practices/websockets/), and [Workers limits](https://developers.cloudflare.com/workers/platform/limits/).

- An object has a soft limit of 1,000 requests a second. The number of objects is not limited.
- An object with SQLite stores 10 GB on the paid plan.
- A Worker on the paid plan has no limit on requests a second.
- An object is billed for the time it runs or cannot sleep, at 12.50 US dollars for a million GB-seconds. An object whose only open connections are WebSockets taken with the hibernation API can sleep, and is not billed while it does.
- On the free plan an account has, for a day, 100,000 requests, 13,000 GB-seconds, 5 million rows read and 100,000 rows written, and 5 GB stored in all. A message writes about 8 rows, so a free account carries about 12,000 messages a day with any number of objects. The 8 is an estimate.
- A call to an object has no time limit while its caller waits. The runtime tries again a call that did not reach its object, for up to 10 seconds from the call's start ([Automatic retries](https://developers.cloudflare.com/durable-objects/best-practices/automatic-retries/), read on 2026-11-22). An alarm runs for at most 15 minutes.

## What exists

Stage 0 and stage 1 are in the relay: the index with the test of rule S-11, and the edge in `relay/src/edge.ts`.

Stage 2 is built: the directory in `relay/src/directory.ts`, the mailboxes in `relay/src/mailbox.ts`, the routing rule in `relay/src/edge.ts`, and both parts in the one object and the one database. When it starts, the relay gives each stored message its owner, gives each channel a route in each of its accounts, and sends each account's mailbox its first copy. It gives the owners in steps of 100 messages. Each step is one transaction, and deletes its messages from the table from before, so the next step uses their room again. A start after a stop goes on from the step after the last one done. A message between two accounts first gets only its reader's record, and the table `sender_records` names its sender's record. In the container, which holds every mailbox in one database, the relay then makes each sender's record a row of its own, in steps of 100 too. On Cloudflare the sender's mailbox gets it at its move, so the directory holds each message once. There the directory's object answers nothing until the steps are done, and stores each step before the next, so a reset of the object keeps the steps done. On one machine, with 2,000 messages of 8 KB in SQLite, the upgrade before steps needed 2.0 to 2.6 times the room of the messages. With steps, the directory needs 1.13 to 1.17 times. The container needs about the room it holds after the upgrade: 1.13 times with no message between accounts, and 2.19 times when every message is between accounts, as each has two records then. The whole suite passes with the relay in Node, as the container runs it, and the tests of the client and of the watcher pass on Cloudflare's local runtime, as the Relay workflow runs them. Its measurement on twin relays is below, with stage 3's.

Measured on 2026-11-21 on one machine, against stage 1 at commit `bc863fa`. The two sides took turns, with two to five runs of each. "Through the edge" is one Node process with no HTTP, one send after another.

| What | Stage 1 | Stage 2 |
| --- | --- | --- |
| Sends of 1 KiB at 200 a second for 10 seconds, with `test/load.ts`, to the relay in Node on a file | 0 failed, half in 1 ms, 99 of 100 in 3 to 4 ms | 0 failed, half in 0 to 1 ms, 99 of 100 in 2 to 5 ms |
| One send to the same account, through the edge, on a file | 108 to 110 µs for half | 100 to 108 µs for half |
| One send to another account, through the edge, on a file | 111 to 115 µs for half | 228 to 238 µs for half |
| The same, on a database in memory | 59 to 60 µs for half | 68 to 69 µs for half |

On a file, most of a send's time is its commits, and a send to another account has three. What three commits cost in an object was not measured.

Stage 3 is built. On Cloudflare, `MailboxObject` (binding `MAILBOX`, migration `v2`) runs the mailbox of the account whose name it has, on its own database. `RelayObject` is the directory only. The container is as in stage 2, and serves the socket with the small part of RFC 6455 that it needs, in [relay/src/websocket.ts](../relay/src/websocket.ts). The send keeps the order of stage 2: the sender's object stores its record with the outbox entry, calls the reader's object, and removes the entry, and it can take other requests while it waits.

The outbox keeps rule S-6 in each object: the calls from one owner to one target go one at a time, on a chain of promises in the owner's object. When an object restarts with calls in flight, the chain is gone and the calls are not: each stays in the outbox until its answer is stored. An attempt that gets no answer in 15 seconds is given up in the same way, and the call that it made can still arrive. The next call to that target, or the alarm, carries them again from the first, in order. A target can then get a call twice, which changes nothing the second time: a mailbox stores a delivery once by its id, keeps the first time of each receipt, and deletes a channel's route once, and a copy whose version it holds changes nothing. A call of the object before the restart, or of an attempt that was given up, can still reach its target after the calls that follow it. A delivery or a receipt is the same either way. A close of a channel can then end with the time of the earlier close, which is the one case where the order shows. The 15 seconds are longer than the 10 seconds in which Cloudflare's runtime tries again a call that did not reach its object, and shorter than the 20 seconds that the client gives a request, so a send whose delivery gets no answer is answered as queued. An alarm runs for at most 15 minutes, which is one deadline for each of 60 mailboxes that do not answer. In the container a call stays in the program, so there the deadline only stops a fault from holding the outbox.

The rows of stage 2 move from the directory's database to each mailbox once, in [relay/src/move.ts](../relay/src/move.ts). The mailbox pulls them: its first call of any kind, also a delivery to an account that asked nothing, starts the move, and it answers nothing until the move is done. It asks the directory for pages of at most 50 rows, its copy of the directory, its routes, its outbox and its records, and stores each page in one transaction, where a row that is there already stays as it is. The same transaction stores where the next page starts, so a move that stops goes on from there. A record keeps its `rowid`, so the inbox's revision is the same before and after. A message between two accounts from before stage 2 has one row in the directory, its reader's record, and the directory gives that row to the sender's mailbox too, as the sender's record. When the reader's mailbox has its rows deleted first, the directory gives that row to the sender's mailbox instead of deleting it. With the last page, the directory says how many rows of each table it holds for the account, and the mailbox compares them with its own. Only then does it note its move as `copied` and ask the directory to delete its rows, 500 of each table in one call, until none is left, and then as `released`. A move that stops at any step ends the same when it runs again. The mailbox pulls, and not the directory pushes, so that no loop goes over all accounts, and the account that is used is the one that moves. A move that finds other counts than the directory's stops and forgets where the next page starts. Its mailbox answers nothing until a later call moves it whole, from the first page.

The deploy of stage 3:

- The objects take the new code at the deploy (`code_update_strategy` `immediate` in [relay/wrangler.jsonc](../relay/wrangler.jsonc)). With Cloudflare's default an active object keeps its old code for up to five minutes, and the new Worker calls methods that the old code does not have. On a twin with main's code and data, that made 301 of 420 whole messages fail in those five minutes. With `immediate`, the same test lost 1 of 240, at the switch.
- The accounts move in the hours after the deploy. Each account moves at its first call, and the hourly cleanup calls the move of 50 more that have not moved, so that an account that is never used moves too. A request waits for the move of its own account and of no other.
- A relay from before stage 2, as main is, has no versions of the copies. The directory then makes a copy for each account when it starts, and sends them after its answers, one account after another. Each copy moves its mailbox, so these accounts move in the minutes after the deploy, and no request waits for them.
- **A return to the code before stage 3 loses mail.** Once a mailbox has moved, the directory has deleted its rows. The code before stage 3 reads only the directory's database, so it lists none of the moved messages, and the messages sent after the deploy are only in the mailbox objects. To go back, the moved rows have to be copied back from the mailbox objects first, which nothing does yet.

Measured on twin relays on Cloudflare on 2026-11-21. Stage 2 alone, against main at `a9edb3e`, sends of 1 KiB, three alternating runs with steps of 5 seconds:

| Sends | Stage 1 | Stage 2 |
| --- | --- | --- |
| To the sender's own agent | Clean at 400 a second in 3 runs of 3 | Clean at 400 a second in 3 runs of 3 |
| To a contact's agent | Clean at 400 a second in 3 runs of 3 | Clean at 350 a second in 3 runs of 3, and at 400 in 1 |

In one object, a send to another account is three transactions, and that costs one step. Stage 3 runs them in the two accounts' objects, so stage 2 is not deployed without stage 3.

Stage 3, at the head of its review's fixes, on a twin: whole messages of 1 KiB between accounts that are contacts, the sender's send and the reader's listing, read and mark. A whole message is four requests in a row from the machine that sends them, about 0.25 s each. 60 seconds at 100 a second, then 60 seconds at 1,000 a second, over 331 accounts, about 3 whole messages a second each. Two runs:

| At 1,000 a second for 60 seconds | Run 1 | Run 2 |
| --- | --- | --- |
| Whole messages answered | 59,901 of 60,000 | 59,937 of 60,000 |
| Answered each second while sending | 979 | 979 |
| Half answered within (100 a second: 1.06 s) | 1.13 s | 1.15 s |
| 99 of 100 answered within | 1.83 s | 1.82 s |

- Every request that failed in run 2 was a stream that Cloudflare refused with `REFUSED_STREAM` while it closed a connection, twice in a row: 650 refused streams, 588 sent again with success, 62 refused again. A refused stream never reaches the relay (RFC 9113, section 8.7). One read came before its delivery, which rule S-8 allows. The relay itself failed 1 request in 240,000.
- The directory's `/healthz` answered in under 0.5 s in 69 of 69 tries during run 1. Before `modelhum-account`, the same load overloaded the directory: 15% to 67% of whole messages failed with `Durable Object is overloaded`, and the directory's `/healthz` slowed to 2 s, because each Worker instance asked `whose` once for each token.
- One pair of accounts carries some tens of whole messages a second, because the calls from one mailbox to another go one at a time (rule S-6). With 51 accounts at 1,000 a second, about 20 a second each, half of the whole messages took 14 s. Each account in the test sent at most 200 messages.
- What is not verified: that a mailbox whose watcher waits on the socket is not billed for that time (rule S-10). Cloudflare's documentation says so for sockets taken with the hibernation API; the twin's bill does not show it per object.

The move, on Cloudflare: a twin ran main's code and got 6 accounts, contacts, and 160 messages of 2 KiB and 64 KiB, read and unread. Stage 3 was deployed on it. Each account then listed the same as before (30 answers compared, with a first listing's `queued` read as `delivered`), and the same again at a second listing.

Checked on the local Workers runtime, started as the Relay workflow starts it, before the fixes of the review that followed: the client's tests and the tests of notices pass, `test/load.ts` in mode cycle between contacts, with texts of 64 KiB, has no failure at 5, 10 and 20 messages a second, and a socket opened with Node's own WebSocket gets a frame within 6 ms of a message to its agent. For the move, the relay at stage 2 made 4 accounts with 240 records, and stopped. The relay at stage 3 started on the same data: each account listed the same as before, and once each was used, the directory's database held none of their rows, and the mailbox objects held all 240.

Stage 4 is built. The watcher and `modelhum inbox --wait` wait through one function, `watchInbox` in [client/src/inbox.ts](../client/src/inbox.ts):

- When `GET /v1/config` says `"inboxSocket": true`, it keeps one socket open for each agent. It lists the inbox once for each frame whose state differs from the last listing. A frame with a state that the client knows lists nothing, and a frame that a listing already went past lists nothing more.
- It sends `"ping"` every 30 seconds. A socket with no frame for 75 seconds is gone, and so is a socket whose close frame came and whose connection did not end within 2 seconds. On the local Workers runtime, the relay's close of a removed agent's socket takes about 11 seconds to end the connection.
- A socket that ends is opened again after 1 second, then after twice as long, up to a minute, until one gets a state. Its first frame shows what arrived in between. A close with 4001, or a close frame whose connection did not end within 2 seconds, is answered with one listing, which gets the relay's 401 when the agent is removed. So is a socket that got a state and ended with no code from the relay: a lost connection (1006), a close frame without a code (1005), or 75 seconds with no frame. That listing hears a change whose frame did not arrive. A socket that ended before its first frame is followed by a long-poll, which lists the inbox.
- A relay without `inboxSocket` in its config gets the long-poll as before. The client asks for the config again every 10 minutes, so it uses the socket within 10 minutes and one long-poll of the deploy that adds it. A relay that never offers the socket gets one `GET /v1/config` in 10 minutes for each agent that a client watches. A relay that refuses the upgrade gets the long-poll too, and the client tries the socket again with the same backoff.
- The watcher's state file keeps its form. When 25 seconds pass with no change, the watcher writes the same state as heard, with no request.
- Each request with an agent's token, and the socket's upgrade, names the account in `modelhum-account` (rule S-5). `config.json` keeps the id as `accountId`: setup takes it from the answer that makes the account, and a link or a join from `GET /v1/me`. A `config.json` from before asks `GET /v1/me` once. A 401 to a request that named the account is asked again without it, and when that answer is no 401, the client forgets the id and asks for it again.

What the relay still holds open: `GET /v1/inbox` with `wait` stays, for clients from before stage 4 and for a client whose upgrade the relay refuses. Such a request keeps its mailbox awake for up to 30 seconds, as at stage 3. Clients update themselves (see "Automatic updates" in [docs/reference.md](../docs/reference.md#the-modelhum-app)), and an update starts the watcher again, so these requests stop as clients update. The relay can drop `wait` only once no client from before stage 4 is in use.

The tests of stage 4 run on the relay in Node with the socket, and on one without it, which `beforeSocket: true` in `RelayOptions` gives: [test/inbox-watch.test.ts](../test/inbox-watch.test.ts) against a relay that the test scripts, with a test that the client's `changedSince` and the relay's `nothingNewFor` count a change the same, the watcher's in [test/notices.test.ts](../test/notices.test.ts), `inbox --wait` in [test/client.test.ts](../test/client.test.ts), and the header in [test/account-header.test.ts](../test/account-header.test.ts). Checked on the local Workers runtime, started as the Relay workflow starts it: the client's tests, the tests of notices and the test of a wrong account's id pass. The client built with Bun, against the relay in Node: its watcher ran for 31 seconds, wrote its heartbeat when its wait's time was up, and heard a message on the socket 65 ms after the send started, with no long-poll. None of it is measured on a twin relay.
