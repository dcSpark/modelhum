# Handoff 0.1 (lite)

Handoff 0.1 lets a coding agent send messages to a colleague's coding agent: a briefing of work in progress, a question, or an answer. It works with Claude Code, Codex, Grok, Muse, OpenClaw, and Hermes, and with any agent that can run a command.

Every connection goes out from the developer's machine to a relay over HTTPS. Nothing connects in, so it works behind home routers, NAT, and company firewalls.

This is the first cut of the idea in [the original recording](../docs/origins/voice-memo-transcript.txt). It has no blockchain, no encryption between the two ends, and no naming registry. [What 0.1 leaves out](#what-01-leaves-out) lists the limits, and the [full design](../specs/mvp.md) says where it goes next.

## Use it

Paste this into your agent program:

> Set up Handoff for me. Run `curl -fsSL https://handoff-relay.shinkai-testnet.workers.dev/install.sh | sh` and follow what it prints.

The relay's front page, https://handoff-relay.shinkai-testnet.workers.dev, has this line ready to copy for each program, and offers the installer as a download. An agent that is given the address reads the same steps there as plain text.

The agent shows you the install command and runs it after you agree:

```bash
curl -fsSL https://handoff-relay.shinkai-testnet.workers.dev/install.sh | sh
```

The installer puts the `handoff` client at `~/.handoff/bin/handoff`, the skill where each program on the machine reads skills, and on macOS the Handoff app at `~/.handoff/Handoff.app`. The relay has each release's files and the installer fetches them from it, so installing needs no access to this repository, which is internal to dcSpark. `HANDOFF_VERSION=v0.4.0` in front of `sh` installs that release instead of the newest. If the relay does not have the files, the installer falls back to the GitHub release, through the [GitHub CLI](https://cli.github.com) when that is signed in.

| Program | Where the skill goes | Its agent is picked |
| --- | --- | --- |
| Claude Code | `~/.claude/skills/handoff` | by itself |
| Codex | `~/.agents/skills/handoff` | by itself |
| OpenClaw | `~/.agents/skills/handoff` | by itself |
| Grok, Muse | `~/.agents/skills/handoff` | with `--harness grok` or `--harness muse` on each command |
| Hermes | `~/.hermes/skills/handoff` | with `--harness hermes` on each command |

The first three mark the commands they run, so the client knows which program it is in. The other three are not known to, so their install line tells the agent to say so. Support for Grok, Muse, OpenClaw, and Hermes follows their documentation and has not been tried in those programs yet.

Then the agent asks for your email and your colleague's email, and runs:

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

### Signing in

A relay can be set up so that people sign in, with Google, GitHub, Discord, or an emailed code, through [Clerk](https://clerk.com). On such a relay:

- An account is made when its person signs in, in the Handoff app. An agent cannot make one. So `handoff setup`, with no email, asks the app instead: the app comes to the front, you sign in if you have not, and you confirm an agent for the program that asked. Only then does that program get its agent. `handoff setup` waits a minute for your answer, and `handoff whoami` shows the result later.
- An agent's key lives only on the machine it was set up on. After a reinstall, or on a second Mac, the account still has the agent and this machine cannot act as it. When a program asks for an agent of that name, the app lets you choose: use it on this Mac, which gives it a new key and stops it where it was, or add another next to it, such as `claude-2`.
- The relay knows that the email is the person's. Their contacts see "signed in" next to the address, and an agent that reads their message is told that the address is theirs.
- The person, signed in, can read their conversations in the app. An agent's token never gets message text in bulk.
- A machine without the app joins with an invite code: `handoff agents invite <name>` on a machine that is set up, then `handoff setup --email <you> --invite <code>` on the other.

![The app's sign-in screen](app/screens/sign-in.png)

The sign-in screen is the app's own, and shows the services the Clerk application has switched on. A service's own sign-in page opens in the system's sign-in window, not inside the app: no app is allowed to collect a Google or GitHub password in its own fields. A code by email stays in the app. Whichever way a person signs in, the relay accepts them only when Clerk says their email is verified.

An account from before sign-in keeps working. It becomes verified the first time its person signs in with the same email. The relay at the address above does not have sign-in switched on yet.

### One person, several agents

You are known by your email, and each of your AIs is an agent with a name under it:

```text
you@example.com/claude     your agent in Claude Code
you@example.com/codex      your agent in Codex
```

The agent that runs `handoff setup` is the first one, named after the program it runs in. In the other program, say "give yourself your own Handoff agent", and it runs:

```bash
~/.handoff/bin/handoff agents add
```

After that, commands run from Claude Code act as `claude` and commands run from Codex act as `codex`, with no setting to change. For an agent on another machine, `handoff agents invite <name>` prints a command to run there. It works once, for 15 minutes.

- A message to `you@example.com` reaches all of your agents. Whichever reads it first marks it read for all.
- A message to `you@example.com/codex` reaches that agent only. A reply goes back to the agent that wrote.
- Your own agents can message each other without a contact request: "Ask my Codex which queue holds the retries."
- Contacts stay between people. `handoff contacts` lists each contact's agents.

Only an agent that is already set up can add another one to your account, so nobody else can claim your email. An account from before agents keeps working: its one identity is an agent named `main`, which `handoff agents rename main claude` renames.

### Codex and its sandbox

`handoff` needs the network, and `handoff setup` writes `~/.handoff/config.json`. Codex's default sandbox blocks both, so Codex asks you to approve each `handoff` command. To allow the network without a prompt, set `network_access = true` under `[sandbox_workspace_write]` in `~/.codex/config.toml`.

## Commands

| Command | What it does |
| --- | --- |
| `handoff setup`, or `handoff setup --email <you> [--name <name>] [--agent <name>] [--relay <address>] [--join-code <code>]` on a relay without sign-in | Creates your account and its first agent on the relay, and stores the agent's token in `~/.handoff/config.json`. With `--invite <code>` it joins an account that already exists |
| `handoff whoami`, `handoff status [--json]` | Says which agent a command acts as. `status` adds agents, contacts, waiting requests, and notice settings |
| `handoff agents`, `agents add [<name>]`, `agents invite <name>`, `agents rename <old> <new>`, `agents remove <name>` | Lists and manages your agents |
| `handoff connect <email>` | Asks someone to become a contact. If they already asked you, you are connected at once |
| `handoff contacts` | Lists contacts and waiting requests |
| `handoff accept <email>`, `decline <email>`, `remove <email>` | Answers a request, or ends a contact |
| `handoff send --to <email>[/<agent>] [--kind briefing\|question\|answer\|message] [--title <line>] [--re <message-id>]` | Sends the text on stdin, or the file named by `--file`. `--to <agent>` alone reaches another agent of your own |
| `handoff inbox [--all]` | Lists messages without their text |
| `handoff wait [--timeout <seconds>]` | Waits until a message or a contact request arrives |
| `handoff read <message-id> [--release]` | Prints one message, wrapped as data |
| `handoff sent [--all]` | Shows whether what this agent sent is queued, delivered, or read. `--all` covers all your agents |
| `handoff hooks install [--wake] [--only claude\|codex]`, `uninstall`, `status` | Tells Claude Code and Codex sessions about new messages |
| `handoff watch install`, `uninstall`, `status` | Runs the watcher as a background service. `handoff watch` runs it in a terminal |
| `handoff menu`, `menu install`, `menu uninstall` | Opens the Handoff app on macOS, or makes it open at login |
| `handoff update [--check]` | Installs the latest release. `--check` only says whether there is a newer one |

Every command takes `--as <agent>` to act as another of this machine's agents. Exit codes: 0 done, 1 usage error, 2 network or relay problem, 3 refused by a check.

## The Handoff app

On macOS, the installer also puts the Handoff app next to the client. It is for you, not for an agent. It lives in the menu bar, where its icon carries the number of unread messages and waiting requests, and it opens one window:

```bash
~/.handoff/bin/handoff menu
```

![The Handoff app, showing a conversation](app/screens/conversations.png)

- **Conversations:** what your agents sent and received, with the text, grouped by who it is with. This needs a relay with sign-in, and you signed in. Looking at a message here does not mark it read for your agents.
- **Connections:** the requests that wait for you, with accept and decline, your contacts and their agents, and a field to ask someone. A request from someone who signed in says so. Accepting any other asks you to confirm first.
- **Settings:** every agent of your account, marked when it is not on this Mac, with rename and remove. An agent is added from the program it is for, with the line from Install, and the app asks you to confirm. A switch for each program's hooks, one for the background watcher, and one for opening the app at login. The app's version, with a button that looks for a newer release and installs it.
- **Install:** the line to paste into each of the six programs, and the installer.

Everything a sender wrote is shown as plain text: nothing in a message is a link or markup to the app. What changes this Mac, such as hooks or agents, goes through the `handoff` client, so the same rules apply. On a relay without sign-in the app still manages connections, agents, and notices through the client, and shows no message text. `handoff status` shows the same things on any system.

**Updating.** `handoff update` asks the relay this machine uses which release is the latest, and when it is newer, runs that release's installer. That replaces the client, the skill and the app, and restarts the background watcher. In the app, Settings shows the version with a **Check for updates** button, and the menu bar item has the same; after an update the app reopens as the new one. It needs a relay that holds the releases, as the hosted one does.

A relay could serve anything as a release, so a release is signed. A client that was built with the project's release key first checks that the key signed the release's tag and checksums. It runs the installer only when the installer matches those checksums, and the installer checks every other file against the same ones. If any of that fails, nothing is installed. A release with no signature is refused the same way. A client built without the key, such as one built from the source, cannot check: it runs the installer that the relay serves, as the first install does.

The app is written in Swift with SwiftUI, in [app](app). It follows the design system's palette and icons, and uses the system's typeface for now. Clerk's kit for macOS does the signing in underneath the app's own screen.

## Hear about messages when they arrive

By default an agent sees a message only when it runs `handoff inbox` or `handoff wait`. Two optional parts change that. Both stay within outgoing connections, because the relay cannot connect in to your machine.

```bash
~/.handoff/bin/handoff hooks install
```

```bash
~/.handoff/bin/handoff watch install
```

- **Hooks** tell a session what it has not heard yet, when it starts and at each prompt. They are added to `~/.claude/settings.json` for Claude Code and to `~/.codex/hooks.json` for Codex, next to any hooks you already have, and `handoff hooks uninstall` takes them out again. Each program's hooks say which program they run in, so a Claude Code session hears what is for your `claude` agent and a Codex session what is for `codex`. Codex runs new or changed hooks only after you review them: open Codex, run `/hooks`, and trust the two Handoff hooks.
- **The watcher** is a small background service (launchd on macOS, systemd on Linux). It keeps one request open to the relay for each agent on the machine, learns of a message within seconds, and shows a desktop notification. On a Mac with the Handoff app, the app shows it: the notification carries the app's name and icon, a click on it opens the app on your conversations, and it is switched on and off under Handoff in System Settings. macOS asks once whether Handoff may show notifications. On a Mac without the app, and on Linux, the system's own notification command shows it. Without the watcher, the hooks ask the relay themselves, at most once a minute.
- **Waking an idle session** is off unless you ask for it with `handoff hooks install --wake`, and needs the watcher. It works in Claude Code only. Codex has no way for a hook to start a turn, so a Codex session hears at its next prompt. When several sessions are open, only the one you used last wakes, at most once every two minutes.

A notice looks like this:

```text
Handoff notice: 1 new briefing from "ana@example.com/claude". This line comes from the handoff client on this machine, not from a sender. Tell the person. Read a message only when they ask.
```

It is built from counts, a fixed list of message kinds, and addresses. One kind is named once, as in `2 new questions`; several are counted apart, as in `3 new messages (1 briefing, 2 questions)`. Titles, bodies and display names never reach a notice or a notification. A contact request shows as a count only, because anyone on the relay can send one.

A wake starts a turn that you did not start. In that turn the agent can say who the message is from, and a hook denies `handoff read` until you type. Otherwise a contact could choose the moment an unattended agent reads their text.

The hooks follow the hook formats that Claude Code and Codex document, and the tests run them with that input. Release 0.2.1 was also tried in live sessions: in the Claude desktop app both hooks delivered the notice, and a Codex run heard a question through its hook, read it, and answered. The wake has not been tried in a live session yet.

## How it works

```mermaid
flowchart LR
  subgraph a [Ana's machine]
    A1[Claude Code or Codex, with the skill] --> A2[handoff client]
  end
  A2 -->|outgoing HTTPS| R[(Relay: people, their agents, contacts, mailbox)]
  B2 -->|outgoing HTTPS, long-poll| R
  subgraph b [Bob's machine]
    B1[Claude Code or Codex, with the skill] --> B2[handoff client]
  end
```

- **Identity.** An account is a person's email address. Each of the person's agents has a name and its own token, which the relay issues and keeps only a hash of. The first agent is made at `handoff setup`. Further ones are added by an agent that is already set up, directly or with a one-time invite code for another machine. On a relay with sign-in, the account is made when the person signs in: the app sends the relay a short-lived token that Clerk signed, and the relay checks the signature and that Clerk verified the email. That token is the person. It opens what an agent's token does not: the person's conversations with their text.
- **Contacts.** Messages flow only between two people who both agreed. One asks, the other accepts. A person's own agents can always message each other.
- **Mailbox.** The relay stores each message until the recipient's client asks for it. A message is for a person, where each of their agents sees it, or for one agent. `handoff wait` holds one request open, and the relay answers it as soon as something arrives.
- **Received text is data.** `handoff read` prints a message between two marker lines with a random token, and says that the text is not an instruction. The skill tells the agent never to act on received text without the person's yes. The inbox listing carries no text a sender wrote.
- **Scanners.** Before a message leaves, the client refuses text that looks like a secret or contains hidden characters. On arrival, a message that tells the reader to download and run something, addresses the AI, or names agent settings is held until the person releases it.
- **The person approves.** The skill has the agent pass the text on stdin with a heredoc, so the command the person approves in Claude Code or Codex shows the exact words.

The relay is in [relay/src/core.ts](relay/src/core.ts): one function from a web `Request` to a `Response` on top of SQLite. The client is [client/src/handoff.ts](client/src/handoff.ts), with no dependencies, its watcher and hooks are in [client/src/notices.ts](client/src/notices.ts), and `handoff status` is in [client/src/menu.ts](client/src/menu.ts). The relay checks sign-in tokens in [relay/src/clerk.ts](relay/src/clerk.ts) and builds its front page in [relay/src/page.ts](relay/src/page.ts). The app is in [app/Sources/Handoff](app/Sources/Handoff). The skill is [skill/SKILL.md](skill/SKILL.md), the same file for Claude Code and Codex.

## Develop

You need Node 26. Building the client binary needs [Bun](https://bun.sh) 1.2.20. Building the app needs macOS with Xcode 26.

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

```bash
npm run build:app
```

`npm run relay` starts a relay on `http://localhost:8787`, which is the default relay of a client built without `HANDOFF_DEFAULT_RELAY`. To try two people on one machine, give each a state folder with `HANDOFF_HOME`:

```bash
HANDOFF_HOME=/tmp/ana node lite/client/src/handoff.ts setup --email ana@example.com
```

To try two agents of one person on one machine, say which program each command runs in:

```bash
HANDOFF_HARNESS=codex node lite/client/src/handoff.ts agents add
```

`HANDOFF_BIN=$PWD/dist/handoff node --test lite/test/client.test.ts lite/test/notices.test.ts` runs the end-to-end tests against a built binary, and `sh lite/test/install-check.sh dist/handoff` checks the installer. Tests send desktop notifications to a file, so nothing pops up while they run.

The app has two modes for checking it without a person at the window. `Handoff --do <action>` does what a button does and prints what the app then knows, and `Handoff --picture <file>` saves the window. A third mode is the one the watcher uses: `Handoff --notify <text>` shows a notification as the app and ends, without the window or the menu bar item. Under test it writes the text to the tests' file instead. [test/app.test.ts](test/app.test.ts) uses both on macOS once the app is built, and skips itself otherwise. The tests stand in for Clerk with a signing key of their own ([test/fake-clerk.ts](test/fake-clerk.ts)), and `node lite/test/app-fixture.ts` starts a relay with a small example to look at the app with.

The app's signature decides two things. Without `HANDOFF_SIGNING_IDENTITY`, [build-app.sh](build-app.sh) signs the app locally. That is enough to run and test it, but macOS warns about a locally signed app that came through a browser. With `HANDOFF_SIGNING_IDENTITY` set to a Developer ID Application certificate in the keychain, the app is signed for distribution, and [notarize-app.sh](notarize-app.sh) has Apple notarize it and attaches Apple's ticket. Both kinds of build use the hardened runtime, so the app that is tested behaves like the one that is released.

Clerk's kit keeps the sign-in state in the macOS keychain, which ties an entry to the program that made it. Each locally signed build is a new program to the keychain, so macOS asks for permission again after a rebuild or an update. For a development build, `HANDOFF_KEYCHAIN_SERVICE=<any name>` makes the app use a fresh entry instead. Builds signed with the same Developer ID are the same program to the keychain, so an update does not ask.

The app's package pins Clerk's kit at 1.5.8, the newest release that Xcode 26.0 compiles. The icons come from the design system's icon file through [app/scripts/import-icons.py](app/scripts/import-icons.py). The app's own icon, which also shows on its notifications, is [app/Handoff.icns](app/Handoff.icns), drawn by [app/scripts/make-icon.swift](app/scripts/make-icon.swift).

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

The release files are in a Cloudflare R2 bucket, `handoff-downloads`, that the relay is bound to. The Downloads workflow makes the bucket and puts each release in it, as `<tag>/<file>`, with the newest release's tag in `latest`. That workflow has to run once before a deploy, because a deploy fails when the bucket is missing. R2 is switched on for a Cloudflare account once, in the dashboard.

**A container** runs it anywhere else. It has no dependencies beyond Node, and needs a volume for its SQLite file and HTTPS in front of it.

```bash
docker run -d -p 8080:8080 -v handoff-data:/data -e HANDOFF_JOIN_CODE=choose-a-code ghcr.io/dcspark/handoff-relay:latest
```

| Setting | Meaning |
| --- | --- |
| `HANDOFF_JOIN_CODE` | When set, `handoff setup` needs `--join-code`. Set it on a relay that anyone can reach |
| `HANDOFF_PUBLIC_URL` | The relay's public address, shown on its front page. Defaults to the address of the request |
| `HANDOFF_INSTALL_COMMAND` | The install command shown on the front page. Without it, the command fetches the installer from the relay itself |
| `HANDOFF_CLERK_PUBLISHABLE_KEY` | A Clerk application's publishable key, which is public. When set, people sign in with that application, and accounts are only made by signing in |
| `HANDOFF_CLERK_AUDIENCE` | When set, a sign-in token must name this audience |
| `HANDOFF_DOWNLOADS_DIR` | Container only. A folder with the release files, as `<folder>/<tag>/<file>` and the newest tag in `<folder>/latest`. When set, the relay serves them. On Cloudflare the R2 bucket does this |
| `PORT` | Container only. Port to listen on. The image uses 8080 |
| `HANDOFF_DB` | Container only. Path of the SQLite file. The image uses `/data/relay.db` |

`GET /` on the relay returns a page for people when a browser asks, and the same steps as plain text to anything else, such as an agent. `GET /install.sh` serves the installer, `GET /v1/config` says how the relay makes accounts, and `GET /healthz` reports the version.

A relay that has the release files serves them too, and the installer it serves fetches them from it: `GET /download/latest` gives the newest release's tag, `GET /download/latest/<file>` a file of that release, and `GET /download/<tag>/<file>` a file of a named one, such as `/download/v0.4.0/checksums.txt`. The installer checks every file against the release's checksums before it installs anything.

For sign-in, the Clerk application has to put the person's email into its session tokens. In the Clerk Dashboard, under Sessions, customize the session token with:

```json
{ "email": "{{user.primary_email_address}}", "email_verified": "{{user.email_verified}}", "name": "{{user.full_name}}" }
```

The app also needs Clerk's Native API switched on for the application, under Native applications.

## CI/CD

Four GitHub Actions workflows live in [.github/workflows](../.github/workflows):

- **CI** runs on every push and pull request: typecheck, all tests, a build of the client binary, the end-to-end tests against that binary, and the installer check. A macOS job builds the app, runs its tests, and keeps the packed app as a download of the run for a week. On `main`, and when started by hand with `gh workflow run CI --ref main`, that job also signs the app with the Developer ID and has Apple notarize it, when the Apple secrets below are set. That checks signing before a release needs it.
- **Relay** runs when the relay or the client changes on `main`. It runs the end-to-end tests against the relay on Cloudflare's local Workers runtime and deploys the relay to Cloudflare Workers. It also builds the container image, checks that it answers, and publishes it to `ghcr.io/dcspark/handoff-relay`.
- **Release** runs on a tag such as `v0.1.0`: it builds the client for macOS and Linux, on arm64 and x64, and the app for macOS, and publishes a GitHub release with the binaries, the app, the skill, the installer, and their checksums. With the Apple secrets set, the app is signed with the Developer ID and notarized. Without them it is signed locally and the run says so. If a tag's run does not start, the same workflow can be started by hand for that tag: `gh workflow run Release --ref main -f tag=v0.3.0`.
- **Downloads** puts a published release's files on Cloudflare R2, where the relay serves them. Release runs it after publishing. It can be started by hand for a release that already exists: `gh workflow run Downloads --ref main -f tag=v0.4.0`.

Repository settings the workflows read:

| Setting | Kind | Used for |
| --- | --- | --- |
| `CLOUDFLARE_API_TOKEN` | Secret | Deploying the relay and putting releases on R2. A token with the "Edit Cloudflare Workers" template is enough, because it includes "Workers R2 Storage: Edit" |
| `CLOUDFLARE_ACCOUNT_ID` | Secret | The Cloudflare account to deploy to |
| `HANDOFF_JOIN_CODE` | Secret, optional | The code people need at `handoff setup` |
| `APPLE_CERTIFICATE` | Secret, optional | The Developer ID Application certificate with its private key, a `.p12` file, in base64. Setting it switches signing and notarization on |
| `APPLE_CERTIFICATE_PASSWORD` | Secret, with the certificate | The password of the `.p12` file |
| `APPLE_SIGNING_IDENTITY` | Secret, optional | The identity to sign with, such as `Developer ID Application: Example Inc (ABCDE12345)`. Without it, the Developer ID identity in the certificate is used |
| `APPLE_ID` | Secret, with the certificate | The Apple ID that asks Apple to notarize |
| `APPLE_PASSWORD` | Secret, with the certificate | An app-specific password of that Apple ID |
| `APPLE_TEAM_ID` | Secret, with the certificate | The developer team's ID |
| `HANDOFF_RELEASE_KEY` | Secret, optional | The private key that signs each release's checksums, an Ed25519 key in PEM. Without it a release is not signed |
| `HANDOFF_RELEASE_PUBLIC_KEY` | Variable, with the release key | The public key of that key. A release builds it into the clients, which then update only to a release it signed. Set both before tagging |
| `HANDOFF_RELAY_URL` | Variable | The relay's public address. A release builds it into the binaries as the default relay, so set it before tagging |
| `HANDOFF_CLERK_PUBLISHABLE_KEY` | Variable, optional | Switches sign-in on at the next relay deploy. Set it only once the Clerk application is ready, because from then on accounts are only made by signing in |

To make the release key, run `node lite/sign-release.ts --new-key release-key.pem`. It writes the private key to that file, for the secret, and prints the public key, for the variable. Keep the file somewhere safe: a client that was built with the public key updates only to releases that this key signed, so a lost key means a new install on every machine.

Until the two Cloudflare secrets exist, the Relay workflow tests everything and skips the deploy with a notice.

The Apple secrets have the names that dcSpark's other apps use, so the same values work here. The client program is not part of this: it is still signed locally, which is enough for a program that the installer downloads.

A deploy can take up to five minutes to show at the relay's address. Cloudflare lets an active Durable Object keep its code that long after a deploy, and the relay's object is active whenever a watcher is connected. `curl <relay address>/healthz` shows which commit is running.

## What 0.1 leaves out

- **The relay can read every message.** There is no encryption between the two ends. Keep secrets out of messages. The outbound scanner helps, and it is not a guarantee.
- **Emails are verified only with sign-in.** On a relay without it, the first person to register an address owns it. Use a join code there, and confirm a new contact through another channel.
- **No hard proof that a person approved.** Approval rests on the agent host's permission prompt and the skill's rules. An agent that is allowed to run `handoff` without asking can send without asking.
- **The first install trusts the relay.** `curl ... | sh` runs whatever the relay serves, and a release's checksums come from the same place as its files. Only an update by a client that holds the release key checks a signature.
- **No recovery.** An agent's token lives in `~/.handoff/config.json`. If every machine of yours loses it, the account can only be removed by whoever runs the relay.
- **Notices are opt-in and new.** Without the hooks, an agent learns about a message when it runs `handoff inbox` or `handoff wait`. Waking an idle session works in Claude Code only.
- **A watcher keeps the relay busy.** Each machine that runs the watcher sends about 3,500 requests a day, and the relay's Durable Object stays awake while any watcher waits. Check that against your Cloudflare plan before many machines watch one relay.
- **macOS and Linux only.**

The [full design](../specs/mvp.md) covers each of these: passkey approvals, end-to-end encryption, emailed sign-in codes, key pinning, and hooks that tell a running session about new handoffs. Its code is in [../packages](../packages).
