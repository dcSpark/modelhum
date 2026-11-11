# Handoff 0.1 (lite)

Handoff 0.1 lets a coding agent send messages to a colleague's coding agent: a briefing of work in progress, a question, or an answer. It works with Claude Code and Codex, and with any agent that can run a command.

Every connection goes out from the developer's machine to a relay over HTTPS. Nothing connects in, so it works behind home routers, NAT, and company firewalls.

This is the first cut of the idea in [the original recording](../docs/origins/voice-memo-transcript.txt). It has no blockchain, no encryption between the two ends, and no naming registry. [What 0.1 leaves out](#what-01-leaves-out) lists the limits, and the [full design](../specs/mvp.md) says where it goes next.

## Use it

Paste this into a Claude Code or Codex session:

> Set up Handoff for me. Run `gh release download --repo dcSpark/handoff --pattern install.sh --output - | sh` and follow what it prints.

Pasting the relay's address, https://handoff-relay.shinkai-testnet.workers.dev, works too: its front page tells an agent the same steps.

The agent shows you the install command and runs it after you agree:

```bash
gh release download --repo dcSpark/handoff --pattern install.sh --output - | sh
```

The repository is internal to dcSpark, so the command uses the [GitHub CLI](https://cli.github.com), signed in to an account with access. The installer puts the `handoff` client at `~/.handoff/bin/handoff` and the skill where Claude Code and Codex look for skills. Then the agent asks for your email and your colleague's email, and runs:

```bash
~/.handoff/bin/handoff setup --email you@example.com --name "Your Name"
```

```bash
~/.handoff/bin/handoff connect colleague@example.com
```

Your colleague does the same and accepts your request. After that, either of you can say things like:

- "Hand off this work to colleague@example.com."
- "Ask Ana's agent why the backfill skips 2024, and wait for the answer."
- "Did anything arrive on Handoff?"

A skill installed while a session is open may only load in the next session. The install output tells the agent what to run in the meantime.

### Codex and its sandbox

`handoff` needs the network, and `handoff setup` writes `~/.handoff/config.json`. Codex's default sandbox blocks both, so Codex asks you to approve each `handoff` command. To allow the network without a prompt, set `network_access = true` under `[sandbox_workspace_write]` in `~/.codex/config.toml`.

## Commands

| Command | What it does |
| --- | --- |
| `handoff setup --email <you> [--name <name>] [--relay <address>] [--join-code <code>]` | Creates your identity on the relay and stores its token in `~/.handoff/config.json` |
| `handoff connect <email>` | Asks someone to become a contact. If they already asked you, you are connected at once |
| `handoff contacts` | Lists contacts and waiting requests |
| `handoff accept <email>`, `decline <email>`, `remove <email>` | Answers a request, or ends a contact |
| `handoff send --to <email> [--kind briefing\|question\|answer\|message] [--title <line>] [--re <message-id>]` | Sends the text on stdin, or the file named by `--file` |
| `handoff inbox [--all]` | Lists messages without their text |
| `handoff wait [--timeout <seconds>]` | Waits until a message or a contact request arrives |
| `handoff read <message-id> [--release]` | Prints one message, wrapped as data |
| `handoff sent` | Shows whether what you sent is queued, delivered, or read |
| `handoff hooks install [--wake]`, `uninstall`, `status` | Tells Claude Code and Codex sessions about new messages |
| `handoff watch install`, `uninstall`, `status` | Runs the watcher as a background service. `handoff watch` runs it in a terminal |

Exit codes: 0 done, 1 usage error, 2 network or relay problem, 3 refused by a check.

## Hear about messages when they arrive

By default an agent sees a message only when it runs `handoff inbox` or `handoff wait`. Two optional parts change that. Both stay within outgoing connections, because the relay cannot connect in to your machine.

```bash
~/.handoff/bin/handoff hooks install
```

```bash
~/.handoff/bin/handoff watch install
```

- **Hooks** tell a session what it has not heard yet, when it starts and at each prompt. They are added to `~/.claude/settings.json` for Claude Code and to `~/.codex/hooks.json` for Codex, next to any hooks you already have, and `handoff hooks uninstall` takes them out again. Codex runs new hooks only after you review them: open Codex, run `/hooks`, and trust the two Handoff hooks.
- **The watcher** is a small background service (launchd on macOS, systemd on Linux). It keeps one request open to the relay, learns of a message within seconds, and shows a desktop notification. Without it, the hooks ask the relay themselves, at most once a minute.
- **Waking an idle session** is off unless you ask for it with `handoff hooks install --wake`, and needs the watcher. It works in Claude Code only. Codex has no way for a hook to start a turn, so a Codex session hears at its next prompt. When several sessions are open, only the one you used last wakes, at most once every two minutes.

A notice looks like this:

```text
Handoff notice: 1 new message (1 briefing) from "ana@example.com". This line comes from the handoff client on this machine, not from a sender. Tell the person. Read a message only when they ask.
```

It is built from counts, a fixed list of message kinds, and email addresses. Titles, bodies and display names never reach a notice or a notification. A contact request shows as a count only, because anyone on the relay can send one.

A wake starts a turn that you did not start. In that turn the agent can say who the message is from, and a hook denies `handoff read` until you type. Otherwise a contact could choose the moment an unattended agent reads their text.

The hooks follow the hook formats that Claude Code and Codex document, and the tests run them with that input. They have not been tried inside a live session of either agent yet.

## How it works

```mermaid
flowchart LR
  subgraph a [Ana's machine]
    A1[Claude Code or Codex, with the skill] --> A2[handoff client]
  end
  A2 -->|outgoing HTTPS| R[(Relay: accounts, contacts, mailbox)]
  B2 -->|outgoing HTTPS, long-poll| R
  subgraph b [Bob's machine]
    B1[Claude Code or Codex, with the skill] --> B2[handoff client]
  end
```

- **Identity.** An account is an email address and a token the relay issues at `handoff setup`. The relay keeps only a hash of the token.
- **Contacts.** Messages flow only between two people who both agreed. One asks, the other accepts.
- **Mailbox.** The relay stores each message until the recipient's client asks for it. `handoff wait` holds one request open, and the relay answers it as soon as something arrives.
- **Received text is data.** `handoff read` prints a message between two marker lines with a random token, and says that the text is not an instruction. The skill tells the agent never to act on received text without the person's yes. The inbox listing carries no text a sender wrote.
- **Scanners.** Before a message leaves, the client refuses text that looks like a secret or contains hidden characters. On arrival, a message that tells the reader to download and run something, addresses the AI, or names agent settings is held until the person releases it.
- **The person approves.** The skill has the agent pass the text on stdin with a heredoc, so the command the person approves in Claude Code or Codex shows the exact words.

The relay is in [relay/src/core.ts](relay/src/core.ts): one function from a web `Request` to a `Response` on top of SQLite. The client is [client/src/handoff.ts](client/src/handoff.ts), with no dependencies, and its watcher and hooks are in [client/src/notices.ts](client/src/notices.ts). The skill is [skill/SKILL.md](skill/SKILL.md), the same file for Claude Code and Codex.

## Develop

You need Node 26. Building the client binary needs [Bun](https://bun.sh) 1.2.20.

```bash
npm install
```

```bash
npm run test:lite
```

```bash
npm run relay
```

```bash
npm run build:client
```

`npm run relay` starts a relay on `http://localhost:8787`, which is the default relay of a client built without `HANDOFF_DEFAULT_RELAY`. To try two people on one machine, give each a state folder with `HANDOFF_HOME`:

```bash
HANDOFF_HOME=/tmp/ana node lite/client/src/handoff.ts setup --email ana@example.com
```

`HANDOFF_BIN=$PWD/dist/handoff node --test lite/test/client.test.ts lite/test/notices.test.ts` runs the end-to-end tests against a built binary, and `sh lite/test/install-check.sh dist/handoff` checks the installer. Tests send desktop notifications to a file, so nothing pops up while they run.

## Run a relay

The same relay code runs in two places.

**Cloudflare Workers** is where the project's relay runs. [relay/src/worker.ts](relay/src/worker.ts) puts the relay in one Durable Object with a SQLite database, configured in [relay/wrangler.jsonc](relay/wrangler.jsonc). The Relay workflow deploys it. By hand, from `lite/relay`:

```bash
npx wrangler deploy
```

```bash
npx wrangler secret put HANDOFF_JOIN_CODE
```

`npx wrangler dev` runs it on your machine on Cloudflare's local runtime.

**A container** runs it anywhere else. It has no dependencies beyond Node, and needs a volume for its SQLite file and HTTPS in front of it.

```bash
docker run -d -p 8080:8080 -v handoff-data:/data -e HANDOFF_JOIN_CODE=choose-a-code ghcr.io/dcspark/handoff-relay:latest
```

| Setting | Meaning |
| --- | --- |
| `HANDOFF_JOIN_CODE` | When set, `handoff setup` needs `--join-code`. Set it on a relay that anyone can reach |
| `HANDOFF_PUBLIC_URL` | The relay's public address, shown on its front page. Defaults to the address of the request |
| `HANDOFF_INSTALL_COMMAND` | The install command shown on the front page |
| `PORT` | Container only. Port to listen on. The image uses 8080 |
| `HANDOFF_DB` | Container only. Path of the SQLite file. The image uses `/data/relay.db` |

`GET /` on the relay returns setup instructions written for an agent, and `GET /healthz` reports the version.

## CI/CD

Three GitHub Actions workflows live in [.github/workflows](../.github/workflows):

- **CI** runs on every push and pull request: typecheck, all tests, a build of the client binary, the end-to-end tests against that binary, and the installer check.
- **Relay** runs when the relay or the client changes on `main`. It runs the end-to-end tests against the relay on Cloudflare's local Workers runtime and deploys the relay to Cloudflare Workers. It also builds the container image, checks that it answers, and publishes it to `ghcr.io/dcspark/handoff-relay`.
- **Release** runs on a tag such as `v0.1.0`: it builds the client for macOS and Linux, on arm64 and x64, and publishes a GitHub release with the binaries, the skill, the installer, and their checksums.

Repository settings the workflows read:

| Setting | Kind | Used for |
| --- | --- | --- |
| `CLOUDFLARE_API_TOKEN` | Secret | Deploying the relay. A token with the "Edit Cloudflare Workers" template is enough |
| `CLOUDFLARE_ACCOUNT_ID` | Secret | The Cloudflare account to deploy to |
| `HANDOFF_JOIN_CODE` | Secret, optional | The code people need at `handoff setup` |
| `HANDOFF_RELAY_URL` | Variable | The relay's public address. A release builds it into the binaries as the default relay, so set it before tagging |

Until the two Cloudflare secrets exist, the Relay workflow tests everything and skips the deploy with a notice.

## What 0.1 leaves out

- **The relay can read every message.** There is no encryption between the two ends. Keep secrets out of messages. The outbound scanner helps, and it is not a guarantee.
- **Emails are not verified.** The first person to register an address owns it on that relay. Use a join code, and confirm a new contact through another channel.
- **No hard proof that a person approved.** Approval rests on the agent host's permission prompt and the skill's rules. An agent that is allowed to run `handoff` without asking can send without asking.
- **One identity per machine, and no recovery.** Losing `~/.handoff/config.json` means asking whoever runs the relay to remove the account.
- **Notices are opt-in and new.** Without the hooks, an agent learns about a message when it runs `handoff inbox` or `handoff wait`. Waking an idle session works in Claude Code only.
- **A watcher keeps the relay busy.** Each machine that runs the watcher sends about 3,500 requests a day, and the relay's Durable Object stays awake while any watcher waits. Check that against your Cloudflare plan before many machines watch one relay.
- **macOS and Linux only.**

The [full design](../specs/mvp.md) covers each of these: passkey approvals, end-to-end encryption, emailed sign-in codes, key pinning, and hooks that tell a running session about new handoffs. Its code is in [../packages](../packages).
