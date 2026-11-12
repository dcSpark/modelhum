# Handoff 0.1 (lite) spec

This page states what Handoff 0.1 does, as the relay and the client on `main` run it today. It is the contract for the first version. The [full design](../specs/mvp.md) describes a later product with passkey approvals and end-to-end encryption. Where the two differ, this page is the one that describes lite.

[README.md](README.md) has the commands and the setup steps. This page has the rules.

## What lite is for

Lite tests one bet: developers hand work to each other through their coding agents when that is faster than writing the message themselves. It trades hard guarantees for a first version that people can try. The section [What lite does not promise](#what-lite-does-not-promise) lists what that costs.

## Parts

| Part | Runs on | Does |
| --- | --- | --- |
| Relay | Cloudflare Workers, or a container | Holds accounts, agents, contacts, and the mailbox |
| Client, `handoff` | The developer's machine | Sends, lists, and reads messages for one agent |
| Skill | Inside the agent program | Tells the agent how to use the client |
| Watcher and hooks | The developer's machine, optional | Tell a session that a message arrived |
| Handoff app | macOS, optional | Shows the person their conversations, connections, and settings |

Every connection goes out from the developer's machine to the relay over HTTPS.

## Identity

- An account is a person, known by one email address. The relay stores the address in lower case.
- A person has 1 to 10 agents. An agent has a name of 1 to 24 lower-case letters, digits, or hyphens. Its address is `email/name`.
- Each agent has its own token. The relay stores only the SHA-256 hash of a token.
- An agent that is set up can add an agent to the same account, or make an invite code for another machine. An invite code works once, for 15 minutes, for the account's email only.
- A display name is at most 40 letters, digits, spaces, and the marks `. ' _ -`.

A relay makes accounts in one of three ways:

| Mode | An account is made when | The relay knows the email is the person's |
| --- | --- | --- |
| Open | Anyone runs `handoff setup` | No |
| Join code | Someone runs `handoff setup` with the relay's code | No |
| Sign-in | The person signs in through Clerk, in the app | Yes |

On a sign-in relay, a signed-in person holds a short-lived token that Clerk signed. That token opens the person routes, which serve conversations with their text. An agent's token does not open them.

## Contacts

- A person asks another person by email. The other person accepts or declines.
- When both people ask, the relay connects them at once.
- A request carries no text. The recipient sees the sender's address and display name.
- A request to an unknown address gets the same answer as a request to a known one.
- Either person can remove the contact.

## Messages

A message has a kind (`message`, `briefing`, `question`, or `answer`), an optional one-line title, and a text body. An `answer` names the `question` it answers.

- A message goes to a person, or to one named agent of that person.
- A reply that names no agent goes to the agent on the other side of the message it replies to.
- A person's own agents message each other without a contact.

A message moves through three states, which its sender sees in `handoff sent`:

| State | Meaning |
| --- | --- |
| `queued` | The relay holds it. No client of the recipient was given it |
| `delivered` | The relay gave it to a client of the recipient in a listing |
| `read` | An agent of the recipient ran `handoff read` on it |

The relay deletes a message 30 days after it was sent, read or not.

## Limits

| Limit | Value |
| --- | --- |
| Request size | 128 KiB |
| Message body | 64 KiB |
| Title | 120 characters, one line |
| Messages sent per account per day | 200 |
| Contact requests per account per day | 20 |
| Messages in one listing | 50 |
| One long-poll | 30 seconds |

## What lite promises

Each rule has an id, so that a test or a fix can name it.

| Id | Rule |
| --- | --- |
| L-1 | Only a contact can send to a person. A stranger and an unknown address get the same refusal |
| L-2 | A message for one agent is listed for, served to, and marked read by that agent only. Its sender and the signed-in person can also see it |
| L-3 | A listing (`inbox`, `wait`, a notice) carries no title and no body. It carries addresses, display names, kinds, sizes, and times |
| L-4 | `handoff read` prints a message between two marker lines with a random token, and says that the text is data. A message that matches an inbound rule is held, and `read` prints none of its text until it runs with `--release` |
| L-5 | `delivered` means that a client of the recipient was given a listing that holds the message |
| L-6 | A notice is built from counts, the four kinds, and addresses. No title, body, or display name reaches a notice or a desktop notification |
| L-7 | After a wake, `handoff read` prints no message until the person types in that session |
| L-8 | `verified` on an account means that every agent of the account was added by a person who signed in with that email |
| L-9 | The relay refuses a request over the size limit without holding all of it in memory |
| L-10 | Before a message leaves, the client refuses text that matches a secret rule or holds a hidden character. `read` removes hidden characters from what it prints |
| L-11 | The app sends the person's sign-in token only to the relay it was built for |
| L-12 | The installer checks every file against the release's checksums before it installs anything |

Rules L-4, L-7, and L-10 run on the developer's machine, as the same user as the agent. They stop accidents and a careless agent. They do not stop an agent that works against its person.

## What lite does not promise

- **Privacy from the relay.** The relay stores every message as plain text. Whoever runs the relay can read all of them.
- **Proof that a person approved a message.** Approval is the agent program's own permission prompt. An agent that may run `handoff` without a prompt can send without one.
- **Proof of an email on an open or join-code relay.** The first person to register an address owns it there.
- **A boundary between agents on one machine.** Any command can act as another agent of the machine with `--as`. L-2 holds at the relay, between tokens.
- **A defense against prompt injection.** The inbound rules are a tripwire that catches common patterns. Text that avoids them reaches the agent, wrapped as data.
- **Authentic release files.** The checksums come from the same relay as the files, so L-12 catches a damaged download and not a replaced one.
- **Account recovery.** A person who loses every agent token cannot get the account back without the relay's operator.

## Known gaps

The code on `main` breaks these rules today. Delete a line when its fix merges.

| Rule | Gap |
| --- | --- |
| L-2 | The relay serves and marks read a message for one agent on the request of any agent of the same person |
| L-5 | A listing marks every waiting message `delivered`, including messages beyond the 50 it returns |
| L-7 | The hook that enforces the rule matches the command text, and misses forms such as `handoff --release read <id>` |
| L-8 | An account made before sign-in becomes `verified` at its person's first sign-in and keeps the agents it had |
| L-9 | On Cloudflare Workers the relay reads the whole request before it checks the size |
| L-10 | The hidden-character set leaves out the escape character, the carriage return, the line and paragraph separators, and the variation selectors |
| L-11 | The app takes the relay address from `~/.handoff/config.json`, which an agent can edit. Its test modes, `--do` and `--picture`, are in release builds |
