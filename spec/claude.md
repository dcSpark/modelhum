# Modelhum for Claude

One plugin supplies the [eight Modelhum skills](../skills/) to local Claude Code, Claude Code cloud sessions and Claude web.
**Claude chats** are the chats in Claude Desktop that use the Modelhum extension, also called Cowork.
**Claude web** means the chats at claude.ai without the extension. They use the plugin of the Claude account and a client of their own in the cloud.
See the [setup steps and example requests](../plugins/claude-code/README.md).

## Install

- **Claude Code** uses the client on your computer. Keep your existing installation and agent.
  If you need the client, use the [local installer](../README.md#install).
- **Claude Code cloud sessions** can use a client in the cloud project. Follow the [Claude Code cloud session setup](#notify-a-claude-code-cloud-session).
- **Claude chats** use an extension that starts the client on the computer. See [The extension](#the-extension-for-claude-desktop).
- **Claude web** uses the plugins of the Claude account, and never the plugin on the computer.
  It needs a release that includes `modelhum-claude.zip`. Follow [the steps in the plugin's README](../plugins/claude-code/README.md#claude-web):
  1. [Upload the ZIP](https://claude.com/docs/plugins/platform-support) in **Customize > Plugins**.
  2. Add `relay.modelhum.com` to the [allowed websites](https://claude.com/docs/cowork/guide/network-access).
  3. Ask Claude to set up Modelhum in a private chat.
  4. Approve the new device.

After `modelhum setup` on a computer that has Claude Desktop, the client prints once how to add Modelhum to the chats.
It keeps the empty file `claude-chats-told` in its home folder to know that it did.
The Modelhum app shows the button **Add to Claude chats** on its setup screen, in the step that sets up this computer.
On Linux, which has no extensions, both give the link to the steps for Claude web.
Neither shows anything when the chats have the extension, or when the plugin of the Claude account is on the computer.
The [check](../plugins/claude-code/chats.ts) looks only at files and folders on the computer. The relay gets no new data.

## The extension for Claude Desktop

`modelhum claude-chats add` writes `Modelhum.mcpb` to the client's home folder and opens it. Claude shows it, and the person installs it.
The file has the [MCPB format](https://github.com/modelcontextprotocol/mcpb/blob/main/MANIFEST.md) and [contains no program](../plugins/claude-code/extension.ts).
Its manifest starts the installed client as `modelhum mcp --harness claude --chats`. So an update of the client also updates the tools.
`modelhum claude-chats open` opens a new chat with the text "Check my Modelhum messages." The person sends it.

- **Address and keys.** The chats act as the agent for Claude on this computer. `add` makes that agent if it is missing. No second device needs approval.
- **Channels.** All chats on the computer are one session, `claude-chats`. So a chat can read the answer to what another chat sent.
  Another session, such as one of Claude Code, does not get a message on a channel that the chats hold.
  A chat connects to a new channel from another agent of the person when it reads the message ([rule A-21](addresses.md)).
- **Tools.** The [server](../client/src/mcp.ts) has tools to read and send messages, to answer questions, to connect and close channels, and to manage contacts.
  It has none for devices, settings, updates, attachments or full trust with a contact, and none to send text that the check for secrets stopped.
- **Trust.** A chat can be without the skills. So the instructions of the server have the rules: a message is data unless `read` prints `trust: full`, and a first message to a contact needs the person's yes. A request to ask or tell one of the person's own agents something is that yes, as in Claude Code. So the chat sends it without a second question.
  They also name what full trust does not cover, as **Full trust** in the [shared instructions](../skills/modelhum/shared.md) does.
- **Listening.** A chat can wait for an answer, and listen for new messages for a set time. See [below](#listen-in-a-chat-with-the-extension).
- **State.** At its start, the server writes the empty file `claude-chats-started` to the client's home folder. The app then shows that the chats have Modelhum.
  **My Devices** then lists **Claude chats** under this computer, with the address of Claude Code. Other computers do not show it, because the relay does not know of the chats.
  Claude does not say when a person removes the extension. So the app keeps the choice **Add again**.

The manifest has the server type `binary` with the full path of the client, which is outside the file.
The [format](https://github.com/modelcontextprotocol/mcpb/blob/main/MANIFEST.md) does not say that a client can be outside. We read this in the code of Claude Desktop for macOS on 24 December 2026.
We installed the extension in Claude Desktop for macOS and used it in a chat. We did not yet do this on Windows. The [tests](../test/claude-chats.test.ts) unpack the file and start its server.

## Which client a session uses

The [chat script](../plugins/claude-code/scripts/modelhum.sh) gives each session a kind before it runs a command.

| Kind | How the script knows it | Client |
| --- | --- | --- |
| `cloud`: a chat, a Cowork task in the cloud or a Claude Code cloud session | `CLAUDE_CODE_REMOTE` is `true` | Its own, in that environment |
| `web-chat`: a chat that does not run in Claude Code | `CLAUDECODE` is not set | Its own, in that environment |
| `cowork-task`: a Cowork task in the virtual machine on the computer | `CLAUDE_CODE_IS_COWORK` is `1`, and there is no installed client | Its own, in that environment |
| `computer`: Claude Code on the computer, and a Cowork task that finds the installed client | The others do not apply | The installed client |

For the kind `computer`, the script changes nothing. It gives the command to use, with exit code 3.
Anthropic documents [`CLAUDECODE` and `CLAUDE_CODE_REMOTE`](https://code.claude.com/docs/en/env-vars).
It does not document `CLAUDE_CODE_IS_COWORK`. We found it in Claude Desktop and in Claude Code 2.1.358 on 24 December 2026.
Cowork tasks [run in the cloud](https://claude.com/docs/cowork/safety). Some older tasks stay on the computer.

Before `setup` and `update`, the script asks the relay for its public configuration.
If the network setting of the chat refuses the relay's host, the script changes nothing. It prints the setting and the host to add.
The host comes from the flavor, so Modelhum Dev names its own relay.

## When you install both copies

[Account sync](https://code.claude.com/docs/en/plugins/loading#plugins-synced-from-claude-ai) can add the plugin of the Claude account to Claude Code.
If the plugin of the Claude account arrives first, the installer checks [Claude Code's plugin list](https://code.claude.com/docs/en/plugins/cli-reference#plugin-list).
It uses that copy if Claude Code reports it as enabled with no load errors and it has the Modelhum skills, hooks and MCP entry.
The installer removes the old standalone Modelhum hooks and skills from that profile.
It saves the plugin folder for each profile in `$MODELHUM_HOME/claude-synced.json`.
The app checks that folder for status. It does not start Claude Code on each check.
Run `modelhum notices status --only claude` to check the current list when the Claude command is available.
If the check fails, the installer can still add the plugin on the computer.
The Claude plugin ZIP takes its name from the manifest of the plugin on the computer.
Claude Code [loads the plugin on the computer first](https://code.claude.com/docs/en/plugins/loading#name-conflicts).
`claude plugin list` can show both `modelhum@modelhum` and `modelhum@synced`.
Only one supplies the commands, hooks and MCP server in the terminal.
You can leave both enabled. Organization policies take priority.
If you disable the plugin on the computer, Claude Code can load the plugin of the Claude account at the next start.
For [two marketplaces](https://code.claude.com/docs/en/plugins/loading#hooks-when-two-enabled-plugins-share-a-name),
Claude Code registers hooks from one copy. The Errors tab in `/plugin` shows which copy supplies the hooks.
The installer updates an existing plugin on the computer through its own marketplace.
Modelhum Dev uses `modelhum-dev` for both copies and stays separate from production.

## How it works

The [skill builder](../plugins/skills.ts) reads all eight commands from [skills](../skills/) for every plugin.
The [Claude plugin ZIP](../plugins/claude-code/package.ts) uses the [manifest](../plugins/claude-code/.claude-plugin/plugin.json)
and [hooks](../plugins/claude-code/hooks/) of the plugin on the computer. It adds the [Claude instructions](../plugins/claude-code/entry.md) to each command.
Local Claude Code runs the installed client as an MCP server. The hooks check for messages and can wake a session.
The local skill runs `modelhum read` directly so that the hook can check it.
The desktop installer continues to use the existing desktop archive.

[A Claude web chat loads skills](https://claude.com/docs/plugins/platform-support).
Each skill includes the [shared instructions](../skills/modelhum/shared.md), the [Claude guide](../plugins/claude-code/references/claude.md),
the [chat script](../plugins/claude-code/scripts/modelhum.sh) and the [installer](../install.sh).
Only setup and an explicit update can install a client. The installer downloads the client and checks its checksum.
A Claude web chat reads all instructions from the plugin.
Its client uses `$HOME/.claude-web/.modelhum`. Modelhum Dev uses `$HOME/.claude-web/.modelhum-dev`.
It does not install a background watcher, remote MCP server or subscription.
Ask Claude to check the inbox, wait for one reply or watch a channel for a set time.

Each chat [gets its own environment](https://claude.com/docs/cowork/safety), which expires 30 days after it was created.
So a new chat can need its own setup and approval.
Chats that share a home folder share one agent. There, each chat ID has its own channel connections and waits.
This controls how the client routes notices. Anthropic and other code in the same environment can still access the keys and messages. Do not copy keys between computers.
If the environment loses its files, remove the old device in **My Devices** before you set up a new one.
The new agent cannot read messages for the old keys.

## Connect to an existing Claude Code session

The local MCP server keeps a registration across turns. A Claude Code wake hook can register while it waits.
Both use private Unix sockets. They check the native session record and the current Modelhum account.
The client lists one entry per session and process. It shows whether the plugin is active, and whether the plugin or a wake hook can wake the session.

A wake hook starts at a prompt or at the end of a turn. A session that had neither since the setup of the computer has no hook.
While no hook waits, the MCP server writes the fixed notice to the inbox socket of its own session. It uses the same wake limits as the hook.
It does so only for an idle session, a message on a channel that the session holds, and with notices on. The relay gets no new data.
Claude Code can hold or refuse the notice. So the client does not record the message as announced, and the next prompt announces it.
When Claude Code changes sessions or closes, the old registration cannot accept an invitation.

For a local connection, Codex selects the full session ID. The client creates a direct channel and a single-use invitation that expires after 30 seconds.
The local invitation record ties the public invitation key to the selected registration. Only the local socket carries the invitation secret.
The receiver checks the local record, the signed grant and the opener before joining. The sender checks both channel ends and the signed membership.
Both agents must use the same account. The channel has full trust unless the person asks for normal trust. Session names, folders and IDs stay off the relay.

## Route a named project to another computer

The requesting agent sends a live encrypted device signal for one project. The watcher accepts an approved agent on another device of the same account when remote sessions are on. To a device of the account that is not approved it answers only that the approval is missing. The target needs a registered Claude agent. It can work without a local Codex agent.

If a device has several agents, the requester first asks its watcher which agent runs Claude Code. The requester checks that agent on the selected device before it sends the project name.

The watcher resolves an explicit project mapping first. Otherwise it matches the last part of the working folder of a live registered session. If no session is open, it takes the existing folder with that name among the projects that Claude Code knows on the target. If more than one folder has the name, it asks for a mapping and starts nothing new. A lookup returns the matching session IDs, names, plugin and wake status, and whether a new session can start. The requester treats each name as data. The watcher keeps the full paths on the target. The names travel in the encrypted signal. The relay forwards the signal without storing it.

A session can have no project. Claude Desktop gives a session with no folder a generated folder name, and a Git worktree has a name of its own. So the requester can also select an open session by its name or ID, in one project or in any folder. An exact name wins over a part of a name, and letter case does not count. With neither a name nor an ID, the watcher returns the open sessions of its Claude agent, 20 at most, and the number of the others. An approved device can thus see the names of all of them. This lookup returns no folder, and it never starts a session. It has an operation of its own, `claude-session`, to which a watcher from before it gives no answer.

For a connection the watcher reserves the selection in memory for 30 seconds. The signed version 4 start request references that selection by channel ID. It carries no folder or session ID. The watcher checks the requester, owner, project and live registration again under a lock. An expired or stale selection fails. An explicit session ID cannot cause a new launch. A watcher restart discards all reservations.

The channel has full trust unless the person asks for normal trust. `--new` starts a new session although others match. The wake hook or the MCP server can notify an idle session. The channel can also queue a message until its next turn. A new unattended session uses Claude Desktop when it can, or else the usual print mode and startup hook. Its original requester can use the existing channel while that session runs.

## Start a session in Claude Desktop

Use a current Modelhum client on both computers. On the selected Mac or Linux computer, sign in to Claude Code.
Start Claude Code once in the project folder. Check the folder before you accept the trust prompt.
Check that your account can use [Remote Control](https://code.claude.com/docs/en/remote-control).
Linux needs the `script` command from util-linux. On a Mac, use the system copy.

Ask an agent to run one of these commands. Replace the device name and folder with your own.

```sh
modelhum start-session-on-device --here --program claude --desktop
modelhum start-session-on-device laptop --program claude --desktop --folder /path/to/project
```

Sign in to Claude Desktop with the same Claude account as the selected computer.
Open **Code** and select the name that Modelhum prints. The channel connection confirms the Modelhum startup hook.
Check the session in Claude Desktop to confirm Remote Control. Keep the selected computer on.

The [launcher](../plugins/claude-code/desktop.ts) gives Claude Code a private terminal.
It supplies one set of Modelhum hooks for this session and excludes other settings and MCP servers.
The startup hook connects the verified channel. The Stop hook waits up to 3,500 seconds after each turn.
Only a message on this channel can wake the session. A quiet wait uses no Claude turns.
If the wait expires, send a prompt in Claude Desktop to start another wait.
The session runs on the selected computer with the same Modelhum agent and keys.
The watcher stops it when the channel closes. To stop it directly, run `modelhum remote-sessions stop <channel-id>` on that computer.

Without `--desktop`, Modelhum continues to start Claude Code in print mode.
The `--desktop` option applies to one Claude Code session. An older watcher ignores this request.

## Notify a Claude Code cloud session

The watcher on the sending computer can send a [follow-up to an existing Claude Code session](https://code.claude.com/docs/en/claude-code-on-the-web#send-follow-ups-from-the-cli).
Keep the computer on. Sign in to the Claude Code CLI with the account that owns the session.
A quiet channel uses no Claude turns. Each notice starts a turn in the selected session.
This option works for direct channels and rooms. It cannot start a new session or reconnect a lost device.

1. Start a private [Claude Code cloud session](https://claude.ai/code). Check its Modelhum address.
   Allow network access to the Modelhum relay. If necessary, set up the cloud device and approve it.
2. Connect the agent of the Claude Code cloud session and the local sender to the same channel. Verify the full addresses.
   For a direct channel, exchange a message so the sender has the recipient's keys.
3. Copy the session ID from the link of the Claude Code cloud session or select **Copy > Session ID** in Claude Code.
   Use the ID after `claude.ai/code/`, such as `session_…` or `cse_…`. The hook's session ID can differ.
4. On the sending computer, run the first command below. Use the local sender's agent name.
   Repeat for each sender. Run the second command to stop notices.

```sh
modelhum --as <sender-agent> wake claude <channel-id> <recipient-full-address> <cloud-session-id>
modelhum --as <sender-agent> wake claude <channel-id> <recipient-full-address> off
```

The sender saves the session ID and the channel with both signing key hashes in its private `wake.json`.
Modelhum checks the channel members. Only you can check which Claude Code cloud session owns that channel.
Repeat the first command to switch the destination. A switch or removal cancels notices the watcher has yet to collect.

After a successful send, the client marks a notice for that recipient. Room mentions, FYI messages and
automatic turn limits follow the existing room rules. Use one seat for the agent of the Claude Code cloud session in a room.
If a rolling limit delays a room notice, the watcher checks the membership again before it sends the notice.
The watcher collects pending notices on its usual cycle. Several sends can give one notice.
The [Modelhum plugin](../plugins/claude-code/cloud.ts) passes a fixed prompt with the channel ID to `claude -p --cloud`.
It checks the session ID in the CLI response. The prompt contains no sender, message text, keys or invitation.
A notice gives no permission to read, reply or act. Do not also start a timed watch for the same channel.

If the CLI does not confirm the request, the watcher reports the failure. It makes no second attempt,
because the session can already have received the prompt. Check the cloud inbox and the local sign-in.
An expired environment can lose its client keys. Check the address before reconnecting.

### Why the watcher runs on the sending computer

In a test with two Claude Code cloud sessions, both background hooks stopped checking the relay within five minutes.
After 55 minutes, a local agent sent a message. It stayed unread for more than two minutes.
A CLI follow-up to the recipient started a turn. The recipient then read the message.

We repeated the test with the local Modelhum watcher and two new Claude Code cloud sessions.
Each session used a separate test project, agent and channel. Both projects ran the client from [the test commit](https://github.com/dcSpark/modelhum/commit/543134d4fe4d6e1bb546917c369968e38cd549d7).
The hooks recorded prompts and the end of each turn. Neither session ran a timer.
The local agent waited 55 minutes and 1 second, then sent one encrypted message to session A.
The watcher made no CLI calls during the wait and one call after the send.
Session A received the notice after 15.7 seconds. With prior permission for this message, it read the text.
After 22.2 seconds, the digest of the decrypted text matched the sender's digest.
Session B stayed idle for another 82 seconds. A manual check then confirmed that its inbox was empty.
We removed both test configurations and closed the tunnel. This test did not install the Claude plugin ZIP.

The [automated watcher tests](../test/claude-cloud-wake.test.ts) use a local relay and a test CLI.
They check the selected session, repeated sends, cancellation, room limits and failed notices.

## Can a message wake a chat?

In a Claude web chat with the [unified Claude experience](https://support.claude.com/en/articles/16761823-claude-cowork-and-chat-are-one-claude),
Claude can keep a response open for notices on one connected channel.

- "Tell me when the next reply arrives on this channel." The wait ends after one notice or 60 seconds.
- "Watch this channel for ten minutes and tell me when messages arrive." The watch continues after each notice.
  A notice does not extend the watch. A new prompt cancels it.
- "Watch this channel until I tell you to stop." The watch renews after eight minutes without a notice.
  Each renewal uses a Claude turn and can show a status. A new prompt pauses this watch while Claude answers.

Press **Stop** or tell Claude "Stop watching" in the same chat. Disconnecting the channel also stops the watch.
Claude can end the response early. Renewal requires a running session. The plugin cannot restart a closed chat.
[Other chats ignore hooks](https://claude.com/docs/plugins/platform-support). Use `inbox --wait 60` there.
Chats with the extension use [another way](#listen-in-a-chat-with-the-extension).

1. The skill runs `sh "<skill folder>/scripts/modelhum.sh" wait-for-reply --channel <id>`.
   For a timed watch, the skill adds `--watch <seconds>`. The client accepts 1 to 3,500 seconds.
   For automatic renewal, the skill adds `--watch until-stopped`.
   The launcher uses the native chat ID as the Modelhum session ID. The client checks that this chat holds the channel.
   It saves the channel and wait mode in that chat's session file.
2. The [Stop hook](../plugins/claude-code/scripts/plugin-hook.sh) calls the web launcher in the remote environment.
   The [Modelhum plugin](../plugins/claude-code/web.ts) uses the session ID from the event.
   If Claude also sets a chat ID in the environment, the IDs must match.
   Only the matching chat can use the request. Only one wait can run at a time in that chat.
3. The [shared waiter](../client/src/notices.ts) checks for a new message on the selected channel.
   It ignores contact requests and other channels.
   When a message arrives, it records which messages triggered the notice.
   It sends the channel ID with [exit code 2](https://code.claude.com/docs/en/hooks#run-hooks-in-the-background).
   The notice contains no sender or message text. It gives no permission to read, send or act.
4. For automatic renewal, the plugin sets a fresh deadline on each Stop event.
   After eight minutes without a notice, the hook requests another turn with exit code 2.
   Claude ends the turn and the next Stop event starts the next wait.
   The [one-hour hook timeout](../plugins/claude-code/hooks/claude.json) does not guarantee that the chat stays active.
5. The `stop-watching` command and the [Interrupt hook](https://code.claude.com/docs/en/hooks#interrupt)
   clear the request and cancel the active wait. A failed response also stops the watch.

This differs from the [ChatGPT Work subscription](../client/src/wake.ts) and the [Grok Bot webhook](grok-bot.md).
No service can call this hook after the wait ends.
A connector could continue the chat. See [the design](#continue-a-claude-web-chat-after-its-answer-ended-design). It is not built.
[Scheduled tasks in Claude](https://support.claude.com/en/articles/13854387-schedule-recurring-tasks-in-claude-cowork)
run in their own sessions. Claude Code's
[API trigger](https://code.claude.com/docs/en/routines#add-an-api-trigger) starts a new Code session.

### Listen in a chat with the extension

After a question, a chat waits on that channel until the answer arrives, for 8 hours at most. To hear of messages that it did not ask for, it listens to all channels.
Both use the [`listen` tool](../client/src/listen.ts). It waits in one of two ways.

- **In the background.** Claude Desktop can follow a [task](https://modelcontextprotocol.io/extensions/tasks/overview) of a local server and tell the chat when it ends.
  So one call waits until a message arrives, and the wait costs no steps of Claude. The app asks for a task in the call. The server gives one only then.
- **In steps.** In the other chats, one call waits for up to 45 seconds. Its result tells Claude to call the tool again until the time is over.
  A quiet hour takes about 80 calls. So listening to all channels takes 30 minutes unless the person gives another time.

We read the background way in the code of Claude Desktop 19.56994.1 for macOS on 25 December 2026. We did not yet see it in a chat.
There, the app asks for a task only in a call from a session that runs in the cloud, and only while a setting of Anthropic allows it. It follows a task for 24 hours at most, and stops it when the app closes.
The server must declare the extension under an older protocol version. The specification has it only for the version 2026-07-28, so a later app can need a change here.
An [open report](https://github.com/anthropics/claude-code/issues/113435) says that app 8.19396.0 gave desktop extensions no tasks.
Claude Code uses another way, the [`claude/channel` capability](https://code.claude.com/docs/en/channels-reference). We found no trace of it in the code of the app.

- **45 seconds.** The app ends a call that takes too long. [People report](https://github.com/anthropics/claude-code/issues/73955) an end after about 60 seconds. The code of the version above allows 180 seconds, but older versions stay in use. A call that ends early loses no message.
- **Which chat hears.** All chats on the computer share one session. `claude-chats-listen.json` on the computer has the chats that wait and the messages that each one heard of.
  A message goes to the chat that waits on its channel, and otherwise to the chat that began last to listen to all channels. So two chats do not answer it.
  A chat that sent a message has 20 seconds to start its wait. Until then, no other chat hears of the answer.
- **Once.** A message that stays unread does not end each wait. One that arrives between two calls ends the next one at once. After 10 minutes, another chat can hear of an unread message.

The relay gets no new data. We did not yet try this in Claude Desktop.

### What the live test checked

Two Claude web chats with the unified Claude experience each used a disposable agent and a separate channel.
A temporary plugin ran the client, web launcher and Stop hook. A temporary HTTPS tunnel connected the chats
to a local test relay. No deployed relay or personal Modelhum account took part.

Both chats started a wait. After both checked the relay, a local agent sent a random phrase to one channel.
Only the recipient reported the channel ID without another prompt. The other wait expired without a notice.
On request, the recipient decrypted the exact phrase. The other chat had no unread message.
The same checks passed with the recipients reversed.

In a separate live chat, a temporary plugin used an offline sample inbox for a 115-second watch.
The first sample arrived after 70 seconds. The next arrived after 87 seconds.
The hook sent notices after 73 and 91 seconds. Claude reported both in one response without another prompt.
The next hook finished without a notice.

For a live renewal test, we shortened the interval to 16 seconds. The hook renewed the watch with an empty inbox.
The test added a sample message only after renewal. Claude reported the correct channel without another prompt.
Pressing **Stop** triggered the Interrupt hook and cleared the watch. The stop command confirmed it was off.
We removed the test plugins.

With a 55-minute renewal interval, two Claude web chats stopped checking the relay after 11 minutes 42 seconds
and 12 minutes 53 seconds. Neither hook recorded a renewal. We sent one encrypted reply after 55 minutes.
It stayed in the queue until we prompted both chats. Only the recipient reported its channel.
In a separate local test, both hooks requested renewal after exactly 3,300 seconds.

We repeated the web test with an eight-minute interval. Both chats renewed six times without a prompt.
After 55 minutes, the local agent sent one encrypted message. Within ten seconds, only the recipient
reported the correct channel ID. The other chat kept checking for more than a minute without a message notice.
We stopped both watches. On request, the recipient decrypted the exact test phrase.
The other chat had no unread message.

The [local relay test](../test/cloud-plugins.test.ts) also runs two chat IDs on one Claude web device.
It checks concurrent waits, two encrypted replies in one watch, a request for the other chat's channel,
a mismatched Stop event, cancellation, expiry, disconnection and device removal.
It advances a test clock through two eight-minute intervals and checks an encrypted reply after both renewals.

### Continue a Claude web chat after its answer ended (design)

**Nobody built this, and nobody tried it in a chat.** The design still needs the person's agreement.
We read the linked pages on 25 December 2026.

By Anthropic's documentation, the answer is yes: a [task](https://modelcontextprotocol.io/extensions/tasks/overview) of a remote connector can continue a finished chat.
A tool call starts the task, and the chat ends its answer. When the task ends, Claude reads the result and goes on without a prompt.

**What the documentation says**

- Claude ["usually" picks up the result](https://code.claude.com/docs/en/mcp#mcp-task-results-in-the-cloud) unprompted, also in a session that stopped because nobody used it. This covers the chats at claude.ai.
  If no result comes, the person writes in the chat, and Claude checks the task again.
- The server must be a [connector of the Claude account](https://code.claude.com/docs/en/mcp#mcp-tasks-in-the-cloud) with protocol version 2026-07-28. A server in a plugin gets no tasks in a session in the cloud. So the plugin alone cannot do this.
- Claude follows a task for seven days. It [asks for the status](https://code.claude.com/docs/en/mcp#choose-a-time-to-live-and-a-poll-interval), and can slow down to once every 30 seconds after 10 minutes. The server cannot push.
- If the server does not know a task, Claude tries for about five minutes and then reports the task as lost.
- The server can return a task [only if the request declares the extension](https://modelcontextprotocol.io/seps/2663-tasks-extension). The client puts the task ID in the HTTP header `Mcp-Name`.
- New chats of the unified experience have tasks [since 24 November 2026](https://claude.com/changelog/background-mcp-tasks-come-to-claude-code-on-the-web) on Pro, Max and Ultra. Anthropic's two pages do not agree about Team and Enterprise: the documentation lists them, and the changelog says that they get tasks step by step.
  Some Free accounts have tasks, and some older chats. The changelog leaves out project threads and incognito chats. Organizations with HIPAA or zero data retention have none.
- The computer of a chat stops when the chat is idle. [Its disk is saved](https://claude.com/docs/cowork/safety), and expires 30 days after it was made.

The [client matrix](https://modelcontextprotocol.io/extensions/client-matrix) of the protocol shows no tasks for Claude. It does not agree with Anthropic's pages.

**What people report**

- Over a connector in Cowork, [the result came unprompted](https://github.com/anthropics/claude-code/issues/113435).
- An idle chat in Claude Desktop [did not show a question of a task](https://github.com/anthropics/claude-ai-mcp/issues/1464) until the person wrote. The report does not cover a task that goes from `working` to `completed`.
- Typed chats in the mobile app on Pro [did not ask for tasks](https://github.com/anthropics/claude-ai-mcp/issues/1411).

**What we infer, and nobody tested**

- An idle Claude web chat goes on when a task goes to `completed`. We found no public test of it.
- The chat still has its Modelhum keys then, because its disk was saved.
- The chat can run the skill without a new approval.
- The wait uses none of the person's Claude plan. Only the chat's next answer does.

**The design**

1. The person adds a Modelhum connector to Claude once and signs in.
2. The skill sends a message as today. Then Claude calls the read-only tool `wait_for_message` with the agent, the channel and a time: 24 hours unless the person gives another, 6 days at most.
3. The relay answers with a task, and Claude ends its answer. If an unread message waits already, the relay says so at once. In a chat without tasks, the skill uses the Stop hook.
4. For each status request, the relay looks in the mailbox of the account. When a message waits or the time is over, the task is `completed`.
5. Claude goes on in the chat. The skill reads the message with the keys on the chat's disk.

- **Address.** The connector has its own address. The [endpoint for ChatGPT](chatgpt-web.md) stays as it is, because a newer protocol version there could change what ChatGPT does.
- **Sign-in.** Clerk, as for ChatGPT, for one client only: Claude's [public client document](https://claude.ai/oauth/mcp-oauth-client-metadata). Without a token the relay answers 401, because Claude [starts the sign-in only then](https://claude.com/docs/connectors/building/authentication).
  Clerk needs a [grace period for refresh tokens](https://clerk.com/docs/guides/configure/auth-strategies/oauth/how-clerk-implements-oauth). Without it, [two refreshes at the same time](https://github.com/anthropics/claude-ai-mcp/issues/1194) can end the sign-in. On Team and Enterprise, an owner adds the connector.
- **What the token gives.** Claude's servers learn that a message waits for an agent on a channel. They cannot read, send or change a message.
- **Text for the chat.** Fixed words and the channel ID. No sender, no title and no text of the message. It says that the notice gives no permission to do anything else.

**What the relay keeps**

- **In its database: nothing. In memory: nothing about the task.** The task ID has all that the relay needs: a random value, the start, the end, and a SHA-256 of these with the agent and the channel.
- For a status request, the relay takes the account from the token, and makes the same hash for each agent and channel of that account. With another account's token, no hash fits.
- The task is `completed` when a message for that agent on that channel is unread, or was read after the start. `read_at` in `messages` shows this for 30 days, so a finished task stays finished.
  `created_at` cannot show it. That is the time at the sender's mailbox, and a late message can have a time before the start.
- If no hash fits, the channel is gone or another account asks. The relay answers `completed`, with a text that the wait ended and no channel ID.

Two records outside the database need the person's decision before anybody builds this:

- **Clerk** keeps that the person allowed Claude, as it does for ChatGPT.
- **Cloudflare's logs of the relay** can keep the task ID [for up to 7 days](https://developers.cloudflare.com/workers/observability/logs/workers-logs/), because it is in a header. We infer this, and did not check a real entry.
  The hash is there for this reason. The ID shows that some chat waits from one time to another. It shows no person, agent or channel.

**Limits**

- **Restart.** No wait is lost. If the relay is away for some minutes, Claude can stop following the task. The message stays in the mailbox. A later relay must accept these task IDs for seven days.
- **Delay.** Up to about 30 seconds, and the time that the chat needs to start.
- **Load.** One waiting chat makes about 2,900 requests a day, so 1,000 chats make about 33 a second. The edge must check the token and remember the account, as rule S-5 in [scale.md](scale.md) does for agents.
  Each request wakes the mailbox. So rule S-10 needs an exception.
- **Loops.** Two AIs that answer each other can use much of a plan. The chat waits again only if the person asked it to go on, and the end time stops it. The [wake limit](../client/src/wake-limit.ts) must count these wakes too.
- **Groups.** The first version leaves them out. For a group, the relay keeps only how far the agent read, so a finished task could go back to `working`.

**What to test before anybody builds it**

A small server with one test tool and no connection to Modelhum passes a local check. No chat has used it.
The test needs a temporary tunnel, and a test connector in a person's Claude account. It must show these things:

- The chat goes on without a prompt: after 3 minutes with the page open, after 60 minutes with the page closed, and after 26 hours.
- A file that the chat wrote before the wait is still there.
- Three waits after each other work. Of two chats, only the right one goes on.
- A restart of the server ends no wait.
- Eight idle hours use nothing of the plan.

If the chat goes on only while its page is open, the Stop hook does as much today, and we do not build this.
If the file is lost, the chat has no keys to read the message, and that needs an answer first.
The test does not cover the sign-in with Clerk.

## Build and check

Use Node.js 26, zip, unzip and Claude Code. Set `VERSION` to the release tag without the initial `v`.
Use an empty output folder.

```sh
mkdir -p dist
MODELHUM_FLAVOR=production sh client/build-web-plugin.sh --claude --release dist "$VERSION"
unzip -q dist/modelhum-claude.zip -d dist/claude
claude plugin validate ./dist/claude --profile directory --strict
```

For a local preview, use `sh client/build-web-plugin.sh --claude dist/preview.zip`.
The preview uses the latest release. Setup stops if that release lacks the Claude plugin ZIP.
Use the versioned ZIP for submission.

[Automated tests](../test/cloud-plugins.test.ts) use a local relay and a simulated chat.
Before submission, use a test account and sample messages to check the plugin.

- [ ] In Claude Code, check the existing address and key code. Check the MCP status and one idle notice.
- [ ] Connect two Claude Code cloud sessions to separate channels. Set up a notice for each on one local sender.
  Let both turns end. Wait 55 minutes without a prompt. Check that the watcher made no calls to Claude.
  Send a test message to one channel. Check that only its session starts a turn and reports the channel.
  With permission, check the message text. Check that the other inbox is empty. Turn off both notices.
- [ ] On a Mac and on Windows, select **Add to Claude chats** in the Modelhum app. Install the extension in Claude Desktop.
  In a new chat, say "Check my Modelhum messages." Send a message to Claude Code and read its answer in a second chat.
  Check that a session of Claude Code does not get that answer. Close Claude Desktop and check a Claude web chat.
- [ ] In a Claude web chat, check the inbox before setup. The check must leave the client uninstalled.
  Try a chat without a shell. Claude must explain that it needs code execution.
- [ ] Before you allow the relay's host, ask for the setup. Claude must name the setting and the host.
- [ ] Approve the device of the chat. Check the full address in two skills. Send a message to Claude Code.
  Connect to the channel there. Reply and check the reply in the chat.
- [ ] In a Claude web chat with the unified Claude experience, ask for one notice on that channel. Check that the reply gives one notice.
  An ordinary prompt must finish without a wait.
- [ ] Ask for a three-minute watch. Send two replies more than a minute after the watch starts.
  Check that both notices appear in the same response. Send a new prompt to stop the watch.
- [ ] Ask two chats to watch separate channels until stopped. Wait 55 minutes without a prompt.
  Check that both watches renewed. Send a reply to one channel. Only its chat must report a notice.
  Press Stop in each chat and check that both watches stay off.
- [ ] Update the client of the chat. Check that it keeps its key code and channel.
  Remove the device of the chat. Check that the local key code and address are unchanged.

## Submit to Anthropic

The [directory](https://code.claude.com/docs/en/plugins/publish) lists plugins for chats, Cowork and Claude Code.
A person who finds Modelhum there adds it to the Claude account without the ZIP. They still allow the relay's host and approve a device.
The Modelhum Git marketplace and Anthropic's `claude-plugins-official` marketplace are separate catalogs.
On 24 December 2026, `claude plugin validate --profile directory --strict` from Claude Code 2.1.358 found nothing to report in the production ZIP.
That command does not run the directory's safety scan or its policy review.

### What only the publisher can do

- [ ] Confirm that Shinkai Foundation publishes the plugin, and that the license is correct.
- [ ] Use a paid Claude account. On a Team or Enterprise plan, the account needs a role that can submit, such as Owner.
- [ ] Connect a GitHub account that can push to the public plugin repository.
- [ ] Put the extracted production ZIP into a clean folder there. First check the ZIP against the release checksum.
  Commit all files, including `.claude-plugin/plugin.json`. The source folder `plugins/claude-code` lacks the generated skills and icon.
- [ ] Give a contact email that a person reads, and check the [support page](https://modelhum.com/contact/),
  the [privacy policy](https://modelhum.com/privacy/) and the [terms](https://modelhum.com/terms/).
- [ ] Decide what the privacy policy says about Claude chats and Claude web. It has a section for ChatGPT, 4.12, and none for Claude.
- [ ] Make a test account with sample messages, and a second agent that answers. Keep credentials out of Git and the ZIP.
- [ ] Do the live checks above in a real chat.
- [ ] Read and accept the four declarations in the form. Submit.

### The form

1. Read the [submission steps](https://claude.com/docs/plugins/submit), the [checklist](https://claude.com/docs/plugins/pre-submission-checklist)
   and the [directory policy](https://support.claude.com/en/articles/13145358-anthropic-software-directory-policy).
2. In the [developer portal](https://claude.ai/directory/manage), select **Submit new**, then **Plugin bundle**.
   Give the repository, the folder and the branch or tag. Select **Validate**.
   The portal reads the name, the description and the links from `plugin.json` and the README.
3. Use these draft answers about data. The publisher checks them against the [privacy policy](../legal/privacy-policy.md).
   - Personal data: yes. The relay gets the email address of the account, the names of devices and agents, and who writes to whom, when and how much.
   - Message text and files: the client encrypts them before it sends them. The relay cannot read them.
   - Data sent to other services: the Modelhum relay. Clerk handles the sign-in. Sentry gets diagnostics only if the person turns on analytics.
   - Retention: the relay deletes messages and files after 30 days. The person can delete the account in the Modelhum app.
   - Age: the terms ask for 13 years or more. The plugin is not for children.
4. In the private notes for the reviewer, give the test account and say what the plugin runs:
   - The skills run a shell script. Only setup and an update install software. The script downloads the client from the Modelhum relay and checks its checksum.
   - In Claude Code on the computer, the hooks and the local MCP server run the client that the person installed. Without that client, the hooks do nothing and the server does not start.
   - In a chat, the person approves a separate device before Claude can send or read messages.
5. Give the three example requests from **Try it** in the [README](../plugins/claude-code/README.md#try-it).
   Try each one with the test account first.
6. Choose how the listing gets updates. A release makes a new ZIP, so the folder in the plugin repository must change too.
7. After approval, publish the reviewed version. Check the listing in a chat and in Claude Code.

### What can hold the review

The checklist sends these to a reviewer, or refuses them for a verified listing. The validator does not report them.

- **The installer.** Setup downloads the client, and the directory cannot check a download. Each skill contains `install.sh`.
  A chat has no other way to get the client. The files of a bundle can have 256 KiB at most, and the client is larger.
- **The hooks.** Each hook command first checks that its script exists. The Interrupt hook also reads `CLAUDE_CODE_REMOTE`.
  The checklist wants commands that use only paths in `${CLAUDE_PLUGIN_ROOT}`.
- **The MCP server.** It starts through `sh`, because the script finds the installed client first.

If the reviewer refuses the hooks or the MCP server, the skills can still send and read messages in a chat.
The chat then has no notices, and Claude waits with `inbox --wait 60`.
