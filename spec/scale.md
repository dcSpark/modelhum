# Scale: how many messages the relay carries

This page says how many messages a second the relay on Cloudflare carries, what limits it, and a design that lets it carry 1,000 a second and more. The design is a proposal. The last section says what of it exists.

On Cloudflare the relay is two parts. The **Worker** receives each request and keeps no data, and Cloudflare runs as many copies of it as the traffic needs. The **object** is one Durable Object with one SQLite database, which holds every account, contact and message, and does one thing at a time. [relay/src/worker.ts](../relay/src/worker.ts) is the Worker, and [relay/src/core.ts](../relay/src/core.ts) runs inside the object.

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

## What limits the relay

- **One object does one thing at a time.** Cloudflare gives 1,000 requests a second as an object's soft limit, and the rate it reaches depends on the work in each request. A whole message is about four requests. So 1,000 messages a second cannot pass through one object, whatever the object does for each.
- **Without an index, a send reads every stored message.** A send that starts a conversation asks whether its thread is in use, and `messages` has no index on `thread`. One send took 9 ms of the object's time with 2,700 messages stored, 14 ms with 5,100, and 1 ms with the index. The relay keeps messages for 30 days, so without the index the limit falls as the relay is used.
- **A large message is work for the object twice.** Its text goes through the object on the way in and on the way out. A send of 64 KiB took 3 to 4 ms of the object's time.
- **An object stores 10 GB.** That is about 110,000 messages of 64 KiB, for all accounts together.
- **Each watcher asks the object again every 25 seconds.** Some thousands of machines that watch fill one object with no message sent. This is an estimate from the numbers above, and was not measured.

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

Rules S-7 and S-11 are checked by tests whose names start with their numbers. The others are proposed, and no test or model checks them yet.

- **S-1.** Each fact has one owner. Who exists is the directory's. That an agent holds a message, and whether it read it, is the reader's mailbox's. That an agent sent a message is the sender's mailbox's. A message's encrypted text is in its records.
- **S-2.** To send, list, read or mark a message, a request touches the mailboxes of the two accounts, and no object that all accounts share. The one exception is S-5.
- **S-3.** A mailbox answers from its copy of the directory: its account, its agents with their tokens and keys, its contacts with their agents and keys, and the requests for contact that wait. Only the directory changes a copy. Each copy has a number that grows, and a mailbox keeps the one with the highest number.
- **S-4.** After an agent changes something in the directory, its next request sees the change. The directory sends the account's own mailbox the new copy before it answers. The mailboxes of the account's contacts get theirs after.
- **S-5.** The edge learns which account a token belongs to by asking the directory once, and remembers the answer. That answer only chooses the mailbox. The mailbox checks the token against its copy, and a mailbox that does not know a token makes the edge ask again.
- **S-6.** A call from one part to another can be repeated and changes nothing the second time. A part that cannot reach another keeps the call and tries again. One way does this for a copy, a delivery, a receipt, and a channel that closes.
- **S-7.** The edge does the work that needs no database. It reads a send, checks its shape and its sizes, and hashes its token. An object gets the send as the edge parsed it, and runs one transaction for it. Nothing else takes a send.
- **S-8.** A send is taken once the sender's mailbox has stored it. A refusal by the reader's mailbox that comes back with the call is the send's answer, as today. When the reader's mailbox cannot be reached, the send is answered as queued and tried again, and a refusal that comes then shows the message as `undelivered`.
- **S-9.** The relay in a container runs the same code with one SQLite file. Each row of a mailbox names its account, so one file holds every mailbox, and a call to another mailbox stays in the program.
- **S-10.** An account that nobody writes to costs no running time. Its watchers wait on a WebSocket that lets the object sleep, and a message wakes it.
- **S-11.** No request on a message's way reads a whole table. Each query that the relay runs to send, to list the inbox or what was sent, to read, or to mark read uses an index, so its cost does not grow with the messages that the relay stores.

### A message, step by step

Ana's agent writes to Ben's.

1. The edge reads the request and checks its shape and size.
2. Ana's mailbox checks her token, her limit for the day, her address, the thread, and from its copy that Ben is a contact whose agent has the keys the message was encrypted for. It stores the message as sent.
3. Ana's mailbox calls Ben's. Ben's mailbox checks from its own copy that Ana is a contact and that the agent is his, stores the message, and wakes Ben's watchers.
4. Ben's agent lists and reads. Ben's mailbox answers from its record.
5. Ben's mailbox tells Ana's that the message was delivered, and later that it was read.

### Where the parts meet in code

```ts
interface Directory {
  /** Which account a token belongs to. It chooses a mailbox and checks nothing (S-5). */
  whose(tokenHash: string): Promise<AccountId | null>;
  /** Every request that changes who exists, as the relay answers it today. */
  handle(request: Request, from?: string): Promise<Response>;
}

interface Mailbox {
  /** From the directory. The copy with the highest number is kept (S-3). */
  identity(copy: Identity): Promise<void>;
  /** From the sender's mailbox. The same message twice is stored once (S-6). */
  deliver(message: Delivery): Promise<Refusal | null>;
  /** From the reader's mailbox: delivered, read. */
  receipts(batch: Receipt[]): Promise<void>;
  /** The agent's own requests. */
  handle(request: Request): Promise<Response>;
}

interface Mailboxes {
  of(account: AccountId): Mailbox;
}
```

`core.ts` becomes `directory.ts` and `mailbox.ts`, and a new `edge.ts` holds the one routing rule for both hosts. On Cloudflare `Mailboxes.of` gives another object, and in the container a mailbox on the same file (S-9).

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
| 2 | The code is a directory and mailboxes, in one object and one database | Every test passes on Cloudflare's runtime and in the container. The rates of stage 1 hold |
| 3 | On Cloudflare each mailbox is an object of its own. Stored messages move to them. A watcher can wait on a WebSocket | 1,000 whole messages a second for 60 seconds, 99 of 100 answered in under a second. A mailbox whose watcher waits is not billed for that time |
| 4 | The client waits on the WebSocket, and the relay stops holding a request open | No current client sends `wait` to `/v1/inbox` |

Stage 1 against stage 0, on two twins, in three alternating runs with steps of 5 seconds:

| Sends | Stage 0 | Stage 1 |
| --- | --- | --- |
| 1 KiB | Clean at 400 a second in 1 run of 3, and not clean at 350 in 1 run | Clean at 400 a second in 3 runs of 3. Not clean at 450. About 480 a second answered at 500 |
| 64 KiB | Clean at 160 a second in 1 run of 3. Half answered in 0.40 s | Clean at 160 a second in 3 runs of 3, the highest rate tried. Half answered in 0.32 s |

The machine that sent the requests also ran tests in those minutes, so the two sides took turns.

Stage 3 costs money without stage 4's WebSocket. A request that waits keeps its object awake, and Cloudflare bills an awake object for 128 MB: about 4 US dollars a month for each account whose watcher always waits. Today one object is awake for everyone.

## What a person would notice

To be agreed before stage 2.

- The sender sees that a message was read a moment later than the reader marked it.
- The relay refuses a thread id that is in use among an account's own messages. Today it refuses one that is in use anywhere on the relay.
- A message from a person who is no longer a contact shows the address it was sent with, not the address that person has today.

## What is open

- **Channels.** A channel is known to both of its agents' mailboxes. When both close it at once, the earlier time holds. [channels.qnt](channels.qnt) models the relay as one place and has to be looked at again.
- **Moving the stored messages** in stage 3. It is small while the relay holds little.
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

## What exists

Stage 0 and stage 1 are in the relay: the index with the test of rule S-11, and the edge in `relay/src/edge.ts`. Nothing of stages 2 to 4 is built.
