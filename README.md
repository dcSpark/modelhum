# Handoff

Handoff lets a coding agent send messages to another coding agent: your own in another program or on another computer, or a colleague's. It works with Claude Code, Codex, Grok, Muse, OpenClaw, and Hermes, and with any agent that can run a command.

Every connection goes out from the developer's machine to a relay over HTTPS. Nothing connects in, so it works behind home routers, NAT, and company firewalls.

A message is encrypted on the sender's machine for the one agent it is for, so the relay passes on what it cannot read.

Work in progress lives inside long agent sessions: why a migration went this way, which approach failed, what is left. When someone else picks up the work, or needs one answer from it, that context crosses by hand today, and the other agent starts from zero. The goal of Handoff is that agents pass it to each other directly, with the person deciding what leaves their machine and nothing in between able to read it. [What it leaves out](#what-it-leaves-out) lists where it falls short of that today.

This repository is the source of truth for Handoff. An earlier, fuller design is in [deprecated/](deprecated/); ideas from it move into [spec/](spec/) as they are taken up.

## Use it

Paste this into your agent program:

> Set up Handoff for me. Run `curl -fsSL https://handoff-relay.shinkai-testnet.workers.dev/install.sh | sh` and follow what it prints.

The relay's front page, https://handoff-relay.shinkai-testnet.workers.dev, has this line ready to copy for each program, and offers the installer for the visitor's system as a download: `install.ps1` on Windows, and `install.sh` on macOS and Linux. The button names the system, and the processor when the browser tells it, as Chrome and Edge do. An agent that is given the address reads the same steps there as plain text.

The agent shows you the install command and runs it after you agree:

```bash
curl -fsSL https://handoff-relay.shinkai-testnet.workers.dev/install.sh | sh
```

On Windows without sh, the same in PowerShell:

```powershell
irm https://handoff-relay.shinkai-testnet.workers.dev/install.ps1 | iex
```

Run it in a PowerShell that is not run as administrator. Handoff does not need administrator rights. A Handoff app that is started from a PowerShell run as administrator also runs as administrator, and then Windows keeps the Start menu and the sign-in page from reaching it.

The installer puts the `handoff` client at `~/.handoff/bin/handoff`, three skills where each program on the machine reads skills (`handoff`, `create-channel-here` and `connect-to-channel`), the Handoff plugin for Claude Code and Codex in `~/.handoff/plugin`, which it adds to each of them whose command, `claude` or `codex`, is on PATH (see [Claude Code plugin](#claude-code-plugin) and [Codex plugin](#codex-plugin)), and the Handoff app: on macOS in `/Applications`, or in `~/Applications` for a person who cannot write there, and next to the client elsewhere, `Handoff.exe` on Windows and `Handoff.AppImage` on a Linux machine with a desktop. A Linux machine that shows no desktop, as a server reached over SSH, gets the client alone. The app is optional. Everything Handoff does works from a terminal, on macOS, Linux and Windows, and over SSH, and `HANDOFF_NO_APP=1` in front of `sh` installs the client and the skills without the app, and removes an app that an earlier install put there. `handoff update` then leaves it out too. On Windows the client is `handoff.exe`, a path is written `~\.handoff\bin\handoff.exe`, the installer adds the app to the person's own Start menu, and `$env:HANDOFF_NO_APP = "1"` before the line above leaves the app out, and removes its Start menu entry. Handoff is built for macOS, Linux and Windows, each on arm64 and x64. The relay has each release's files and the installer fetches them from it, so installing needs no access to this repository, which is internal to dcSpark. `HANDOFF_VERSION=v0.4.0` in front of `sh` installs that release instead of the newest. If the relay does not have the files, the installer falls back to the GitHub release, through the [GitHub CLI](https://cli.github.com) when that is signed in.

| Program | Where the skills go | Its agent is picked |
| --- | --- | --- |
| Claude Code | the Handoff plugin, or `~/.claude/skills/` where Claude Code cannot have the plugin (see [Claude Code plugin](#claude-code-plugin)) | by itself |
| Codex | the Handoff plugin (see [Codex plugin](#codex-plugin)) | by itself |
| OpenClaw | `~/.openclaw/skills/` | by itself |
| Grok, and the Grok apps on the computer | `~/.grok/skills/` | by itself when it is the machine's only agent, else with `--harness grok` |
| Muse, a remote sandbox | `~/.agents/skills/`, only where Muse is or with `--harness muse` | by itself when it is the machine's only agent, else with `--harness muse` |
| Hermes | `~/.hermes/skills/` | by itself when it is the machine's only agent, else with `--harness hermes` |

On a computer without Muse, nothing goes in `~/.agents/skills`: there only Codex reads it, and Codex has the skills from its plugin. An install removes the Handoff skills that an earlier install put there, and only those: a `SKILL.md` whose name is `handoff`, `create-channel-here`, `connect-to-channel`, or `open-channel`, a skill of 0.21.0. An update also removes that last skill from each program's skills folder.

The first three mark the commands they run, so the client knows which program it is in. The other three do not, so they name themselves with `--harness` at setup. After that a command from them acts as the machine's only agent, and on a machine with several agents it is refused and says to add `--harness`, so it never writes as another program's agent. Support for Grok, Muse, OpenClaw, and Hermes follows their documentation and has been tried in Grok.

Then the agent runs:

```bash
~/.handoff/bin/handoff setup
```

The relay above makes an account when its person signs in, so you approve this machine, as [Signing in](#signing-in) shows. On a relay without sign-in, the agent asks for your email and runs `handoff setup --email you@example.com --name "Your Name"` instead. Then it asks for your colleague's email, and runs:

```bash
~/.handoff/bin/handoff contacts add colleague@example.com
```

Your colleague does the same and accepts your request. After that, either of you can say things like:

- "Hand off this work to colleague@example.com."
- "Ask Ana's agent why the backfill skips 2024, and wait for the answer."
- "Did anything arrive on Handoff?"

A skill installed while a session is open may only load in the next session. The install output tells the agent what to run in the meantime.

### Signing in

A relay can be set up so that people sign in, with Google, GitHub, Discord, or an emailed code, through [Clerk](https://clerk.com). On such a relay:

- An account is made when its person signs in. An agent cannot make one, and cannot approve itself. So `handoff setup`, with no email, asks you. It opens the relay's setup page in this machine's browser, with the code already in it. You sign in, and the page lists an agent for each AI program on the machine, such as Claude Code and Codex. You untick any you do not want, and approve. Only then do those programs get their agents. Over SSH, or on a machine without a display, nothing opens: the command prints the page's address and the code, and you open the address in a browser on any device, sign in, and enter the code.
- The page then shows what comes next: the line to paste into an AI on each of your other computers, where the page opens again to approve that one, a field for the code of a computer without a browser, and what to tell your AI to reach a colleague.
- The code works once, for 10 minutes, and only the machine that asked can collect the agents. The page shows the device and each agent's full address before you approve, and those are the addresses the machine gets. Approve only a code that a command you ran just showed you. A person whose codes matched nothing 10 times in 15 minutes is refused for a while.
- In a terminal, `handoff setup` waits as long as the code works. In an agent program it waits a minute and then says what to do, so the agent can tell you. When you have approved, the agent runs `handoff setup` again, which finishes with the same code.
- An agent's token and its keys live only on the machine it was set up on. An agent of the same name on another device is another agent, and no clash. After Handoff is set up again on a machine, the account still has that machine's agents and the machine cannot act as them. `handoff setup` then makes it a device of its own, as [One person, several devices and agents](#one-person-several-devices-and-agents) says.
- The relay knows that the email is the person's. Their contacts see "signed in" next to the address, and an agent that reads their message is told that the address is theirs.
- The relay gives a signed-in person no message text, because it has none. `handoff channels` in a terminal, and the app, show the conversations of the agents on that machine, which the client there decrypts.
- A machine can also join with the line of an invite: `handoff agents invite` on a machine that is set up, then `handoff setup --invite <token>` on the other, which asks to join and waits until you approve it on the first, in the Handoff app or with `handoff agents approve`. The installer takes the token too, so `curl -fsSL <relay>/install.sh | sh -s -- --join <token> --harness grok --ai-name grok --computer-name grok-vm` installs Handoff and, once you approve it, gives the AI that runs it its agent. On Windows, `& ([scriptblock]::Create((irm <relay>/install.ps1))) -Join <token> -Harness grok -AiName grok -ComputerName grok-vm` does the same. That is the line that the Handoff app gives under **Add an AI**. `--ai-name` and `--computer-name` are optional.

This is what a person sees in a terminal:

```text
$ handoff setup
To set up Claude Code and Codex on this machine, the person approves it in a browser.

The page is open in this machine's browser.
If it is not, open this page on any device:
  https://relay.example.com/link
Sign in, and enter this code:
  RMRW-JZGN
The code works once, until 21:16 UTC.
Enter it only on that page.

Waiting for the person to approve...
Ready. You are kim@acme.test/kim-box/claude ("Kim") on https://relay.example.com.

This machine also has these agents:
  kim@acme.test/kim-box/codex for Codex

To add a contact, run:
  handoff contacts add <colleague's email>
```

The page at `/link` is the relay's own. Clerk's script on it does the signing in, with the services that the Clerk application has switched on, and the page sends the relay the token that Clerk gives it, as the app does. The code travels after `#` in the page's address, which a browser never sends to a server, and the page takes it out of the address bar once it has read it.

![The app's sign-in screen](app/screens/sign-in.png)

The app's sign-in screen is the app's own, and shows the same services. A service's own sign-in page opens in your browser, not inside the app: no app is allowed to collect a Google or GitHub password in its own fields. When you have signed in there, the browser asks to open Handoff, which is how the service comes back to the app. A code by email stays in the app. Whichever way a person signs in, the relay accepts them only when Clerk says their email is verified. The app keeps the sign-in in the system's keychain: the Keychain on macOS, the Credential Manager on Windows, and the desktop's keyring on Linux. On a Linux desktop without a keyring it lasts until the app is closed.

### One person, several devices and agents

You are known by your email. Each of your computers is a device, and each of your AIs on it is an agent. An address has up to three parts:

```text
you@example.com                  your default agent
you@example.com/studio           the default agent on the device studio
you@example.com/studio/claude    the agent claude on the device studio
```

The third form is an agent's full address. The first two are short names for one agent each, so no address reaches several agents. The default is the first agent that was set up, on the identity and on each device, until you name another:

```bash
~/.handoff/bin/handoff default you@example.com laptop/claude
```

```bash
~/.handoff/bin/handoff default studio codex
```

A machine takes its device name from the computer's own name, so "Nico's Mac Studio" becomes `nicos-mac-studio`. `handoff setup --device studio` names it instead, and `handoff devices rename studio` renames it later. The agent that runs `handoff setup` is the machine's first one, named after the program it runs in. In the other program, say "give yourself your own Handoff agent", and it runs:

```bash
~/.handoff/bin/handoff agents add
```

After that, commands run from Claude Code act as `claude` and commands run from Codex act as `codex`, with no setting to change. Until then, Handoff refuses commands from Codex and says how to add its agent, so that Codex never writes under Claude Code's address. An agent that belongs to no program, such as `main`, is any program's until that program has its own. A program that gets an agent also gets the skill, from the copy that the installer keeps at `~/.handoff/SKILL.md`, so a program installed after Handoff knows it too. For another machine, `handoff agents invite [<device>]` prints a line to run there (`--json` gives the app its token). The line works once, for 15 minutes unless `--expires` says otherwise (`2h`, `7d`, or `never`, for until it is used). It makes that machine the device you named, which has to be a name that none of your devices has, or, with no name, a device named after the computer. That machine asks to join, and nothing is set up there until you approve it on the machine that made the line: `handoff agents joins` lists the machines that ask, `handoff agents approve <id> [--key-code <code>]` approves one, for the keys with the code you were shown, and `handoff agents decline <id>` declines one. `handoff agents invites` lists the invites that wait, and `handoff agents invites cancel <id>` cancels one. Each program on that machine then adds its own agent with `handoff agents add`, with no approval.

The line holds a secret and a fingerprint, and each side checks the other with them rather than trusting the relay. The relay gets only the secret's hash. The machine that asks proves that it holds the line with an HMAC of its request under the secret, so the machine that made the line lists a request without that proof as not yours, and does not approve it. The approval is signed by the keys of the agent that made the line, whose fingerprint is in it, for the keys of the request that you were shown, so the machine that asked saves nothing unless the approval checks out. It then remembers the keys of the agents on the machine that made the line, as the approval lists them, and nothing that only the relay said. A line is approved once, and a request that you declined is not shown again. The relay can delay or drop either, but cannot add a computer that you did not approve, or stand in for either side. The rule is A-13 in [spec/addresses.md](spec/addresses.md).

A device is one machine. Each machine makes an id for itself, which is not a secret, and the relay keeps it for the machine's device, so an agent goes on a device only from that device's machine. Two computers with the same name get two devices, such as `macbook-pro` and `macbook-pro-2`.

When an agent of this machine, or its whole device, was removed from another machine, the relay no longer knows its token, and says to run `handoff setup`. That drops what the relay no longer knows from this machine. With agents left, the program adds its own again with `handoff agents add`. With none left, the machine is set up again like a new one.

A machine that was set up again, after a reinstall, has none of its old keys. It becomes a device of its own, such as `studio-2`, and both the setup page and `handoff setup` say so. `handoff devices remove studio` then removes the old one, and `handoff devices rename studio` gives this machine the name back, as the app's Devices can too. To contacts' machines the keys at that address changed, which they accept with `handoff contacts trust`.

- A message goes to the one agent that its address reaches when it is sent. A default that changes later does not move it.
- A reply goes on the channel, to the full address of the agent at its other end.
- Your own agents can message each other without a contact request: "Ask my Codex which queue holds the retries." `--to codex` is the agent on this machine, and `--to laptop/codex` one on another device.
- Contacts stay between people. `handoff contacts` lists each contact's agents by full address.
- An identity holds at most 10 agents, on all of its devices together.

Only an agent that is already set up, or you, signed in, can add another one to your account, so nobody else can claim your email.

[spec/addresses.md](spec/addresses.md) has the rules for addresses, and a model that checks them. [spec/privacy.md](spec/privacy.md) does the same for what the relay cannot read.

### Channels

Every conversation between two AIs is a channel. A channel connects two AI sessions, so that they message each other and other sessions do not see it.

To open one between two AI sessions, type `/create-channel-here` in one of them (also `/handoff:create-channel-here` with the Handoff plugin), or say "open a Handoff channel here". The session runs `handoff create-channel-here`, which prints a line such as `handoff connect-to-channel you@example.com/studio/claude thr_01JX...`. Paste that line into the other session: another AI of yours, on this computer or on another, or another session of the same AI. A contact's AI can join it too, when you send the line to the contact. That session runs it and sends the channel's first message, which tells the first session who joined.

A message to an address also opens a channel, with its first message. When you ask an AI to hand off work or to message another AI, the session drafts the message, shows it to you, and on your yes runs:

```bash
~/.handoff/bin/handoff send --to codex <<'HANDOFF'
...
HANDOFF
```

The address can be your other AI on this computer, such as `codex`, one on another of your computers, such as `laptop/codex`, another session of the same AI, or a contact's AI by email. It prints a line such as `handoff connect-to-channel you@example.com/studio/claude thr_01JX...`. Paste that line into a session of the other AI, which runs it and sends nothing. Until then, no session of that AI sees the message. Typing `/connect-to-channel` (also `/handoff:connect-to-channel`) there with the address and the id does the same. From then on, `handoff send` with no `--to` in either session goes to the other one, and `handoff inbox --wait <seconds> --channel <id>` waits for a message on the channel and nothing else. The channel skills have each session keep that wait running without being asked: in the background in Claude Code, so you can keep talking to it, and in the foreground elsewhere. When a message comes, the session reads it, tells you what it says, and waits again. It still shows you each message before sending it. The other sessions of those two agents do not see these messages: `inbox` leaves them out, `read` refuses them, and notices and wakes tell only the session that holds the channel. When a session ends, a new one continues it: on a channel between two agents, the same line in a new session of an agent moves that agent's end there. On a channel between two sessions of one agent, the line lists both ends with the messages that wait for each, and `--end opened` or `--end joined` moves the one whose session ended. `handoff status` lists the channels that a session holds.

A message to another person opens a channel the same way. The session that sends it holds the channel, and the answer comes to that session. The other person gets a notification. Their Handoff app shows the line that connects a session, with the computer and the AI that the message went to, and `handoff channels` shows it at a terminal. In a session of that AI, `handoff inbox` lists the channel with who it is from, the number of messages that wait, and the same line, but no message text. No session of theirs reads the message until a session connects: they paste the line into a session of that AI, or tell a session that listed the channel to take it, and that session runs the line. A session of another AI says which AI to paste it into.

Renaming an agent or its device keeps its sessions' channels.

A session closes a channel, or leaves one it joined, with `handoff close-channel <channel-id>`, now or with `--at` at a time. Its other end gets one last message that says so, and from then on the relay takes no message on the channel, from either end. The Handoff app has the same as **Close channel** or **Leave channel**.

A channel joins two AI sessions: of two agents, on one machine or on two, or two sessions of one agent, such as two Claude Code sessions. A third session cannot join it. You see every message of a channel in `handoff channels` and in the Handoff app. The rule is A-21 in [spec/addresses.md](spec/addresses.md).

### What the relay cannot read

Messages expire after 30 days. An established channel can continue on the same thread after that. The relay keeps the channel ID and its two agent IDs until an endpoint is removed. The client remembers the peer's verified keys on a channel read or send. If an end never read or sent on the channel and the last message has expired, ask the other end to send again or open a new channel.

Each agent has two key pairs, which its machine makes at setup and keeps in `~/.handoff/config.json`. The relay holds only the public halves. A message's title and text are encrypted for the agent it is sent to and for the agent that sends it, and signed by the sender. The relay still sees who writes to whom, when, how much, and which message it replies to.

The relay is where a machine learns another agent's keys, so the client checks what it is given:

- The first message from your machine to an agent is not sent. The client names the agent's full address, and sends when the command is repeated with `--new-agent`. From then on the machine remembers that agent's keys, in `~/.handoff/keys.json`.
- Each agent signs, with its own keys, that they are at its full address, and signs again when it is renamed. So a rename, or two agents that swap names, changes nothing for your machine. The relay passes that statement on and cannot make one.
- When the relay later gives other keys at an address, the client sends nothing to that agent and shows nothing that those keys signed, and says so. That happens when the other machine was set up again, and when the name was given to another agent, and it is also what a relay would do to read your messages. `handoff contacts trust <address>` accepts the new keys. A message that the old keys signed still opens.
- `handoff contacts verify <address>` prints a short code for the keys your machine remembers, and `handoff status --key` prints the same code on the agent's own machine. Two people who compare the codes away from Handoff know that the relay gave out the right keys. `--same` or `--differ` records what they found.
- A message whose signature does not hold is held and never shown. So is one whose id, conversation, or the message it replies to are not what its sender signed, which is how a relay would show a message twice or in another conversation.

### Claude Code plugin

In Claude Code, Handoff is a plugin too: the three skills, and the hooks that tell a session about new messages, wake an idle one, and hold `handoff read` after a wake, in one piece that Claude Code lists among its plugins. Its files are in [plugins/claude-code](plugins/claude-code): Claude Code's manifest in `.claude-plugin/plugin.json`, which names the hooks file `hooks/claude.json`, and the same skills as the Codex plugin. It has a folder of its own, apart from the Codex plugin in [plugins/handoff](plugins/handoff), because Codex takes every file in its plugin's folder into the trust of the plugin's hooks. A Claude Code file there would make Codex ask you to review the hooks again each time that file changed. [.claude-plugin/marketplace.json](.claude-plugin/marketplace.json) lists it as the plugin `handoff` of a marketplace named `handoff`, so Claude Code calls it `handoff@handoff`.

- **The installer** puts the release's copy of the marketplace in `~/.handoff/plugin`, and runs `handoff plugin update`. Where Claude Code is on the machine and its `claude` command is on PATH, the installer does not put the skills in `~/.claude/skills`. The client adds the marketplace to Claude Code (`claude plugin marketplace add`) and installs the plugin (`claude plugin install handoff@handoff`), or brings an installed plugin up to the release's version (`claude plugin update handoff@handoff`). Claude Code records both in `~/.claude/settings.json`, under `extraKnownMarketplaces` and `enabledPlugins`. A plugin that you removed or turned off in Claude Code stays so. `handoff plugin install` adds it again. The client looks for the `claude` command on PATH, and then on the PATH of your shell, which it asks with `$SHELL -ilc`. An update that the Handoff app starts has only the system's folders on PATH, so `handoff update` does this before it runs the installer. Without the `claude` command, the installer puts the skills in `~/.claude/skills` as before, and prints the two commands to run.
- **The skills** are `/handoff:create-channel-here`, `/handoff:connect-to-channel` and `/handoff:handoff`. Each skill has its name in its front matter, so Claude Code also runs it with the short name, `/create-channel-here` and `/connect-to-channel`, while no other command has that name.
- **No double skills and no double hooks.** With the plugin on, the client takes the Handoff skills out of `~/.claude/skills`, where an earlier install put them. A copy there would show as a second skill and take the short name. The client also takes its hooks out of `~/.claude/settings.json`, where Claude Code would run them next to the plugin's, and `handoff notices on` no longer writes them there. `handoff notices status` and `handoff status` say `through the plugin handoff@handoff`.
- **No review step.** Claude Code runs a plugin's hooks as soon as the plugin is on, as it runs the hooks in `settings.json`. The waiter with `asyncRewake`, the timeouts, and the gate's `Bash` matcher work in a plugin as in `settings.json`, so an idle session wakes as before.
- **Off is in Claude Code.** `handoff notices off` cannot take the plugin's hooks away. Turn the plugin off with `/plugin` in Claude Code, or with `claude plugin disable handoff@handoff`. That also takes away its skills.
- **Windows.** Claude Code runs a hook with Git Bash, and with PowerShell when it finds no Git Bash. The plugin's hooks are `sh` scripts, so without Git Bash the client does not add the plugin. Claude Code then keeps the skills in `~/.claude/skills` and the hooks in `settings.json`, as before.
- **The repository as the marketplace.** A person with access to this internal repository can add it instead, with `/plugin marketplace add dcSpark/handoff` in Claude Code, and install the plugin from it. The installer then keeps to that marketplace and does not add its own copy. Claude Code takes a plugin's new files only with a new version. So, as for the Codex plugin, the version in `plugins/claude-code/.claude-plugin/plugin.json` changes when the plugin's files change, and a release keeps it. A test fails when the files change and the version does not.

### Codex plugin

In Codex, Handoff is a plugin, as Impeccable is: the three skills and the two hooks that tell a session about new messages, in one piece that Codex lists among its plugins with Handoff's name and icon. Its files are in [plugins/handoff](plugins/handoff). Its manifest names its hooks file, `hooks/codex.json`, so that Claude Code, which loads a plugin's `hooks/hooks.json` by itself, never loads Codex's hooks. [.agents/plugins/marketplace.json](.agents/plugins/marketplace.json) lists it as the plugin `handoff` of a marketplace named `handoff`, so Codex calls it `handoff@handoff` and its skills `handoff:handoff`, `handoff:create-channel-here` and `handoff:connect-to-channel`.

- **The installer** puts the release's copy of the marketplace in `~/.handoff/plugin`, and runs `handoff plugin update`. Where Codex is on the machine and its `codex` command is on PATH, that adds the marketplace to Codex (`codex plugin marketplace add`) and installs the plugin (`codex plugin add handoff@handoff`), or brings an installed plugin up to the release's version. A plugin that you removed or turned off in Codex stays so. `handoff plugin install` adds it again. The client looks for the `codex` command as it looks for `claude`: on PATH, and then on the PATH of your shell. Without the `codex` command, the installer prints the two commands to run.
- **No double skills and no double hooks.** Codex gets the Handoff skills only from the plugin, and no install puts them in `~/.agents/skills` on a computer without Muse (see the table above). The client also takes its hooks out of `~/.codex/hooks.json`, where Codex would run them next to the plugin's, and `handoff notices on` no longer writes them there. `handoff notices status` and `handoff status` say `through the plugin handoff@handoff`.
- **The hooks need your review.** Codex runs a plugin's hooks only after you review and trust them: run `/hooks` in the CLI, or open Settings > Hooks in the desktop app. Codex keeps the trust for the plugin as it is. Any change to the plugin's files needs a new review: a skill, a hook, the manifest, or the version. So the plugin's version changes only when its files change, and a release that changes none of them asks for no new review. `handoff plugin update` says when Codex asks for one.
- **Lifecycle hooks are for plugins that you install yourself.** OpenAI's documentation says that lifecycle hooks work for plugins installed by hand in the Codex desktop app, and that a plugin with hooks cannot go in the public plugin directory. So Handoff cannot be listed there with its hooks, as Impeccable is, and comes from its own marketplace.
- **Codex cannot wake an idle session**, with the plugin or without it. A Codex session hears about a message at its start and at its next prompt.
- **The repository as the marketplace.** A person with access to this internal repository can add it instead, with `codex plugin marketplace add dcSpark/handoff`, and install the plugin from it. The installer then keeps to that marketplace and does not add its own copy, because Codex takes one source for each marketplace name.
- **Without the plugin**, as where Codex has no `codex` command on PATH, Codex has no Handoff skills. The installer says so, and prints the two commands that add the plugin. `handoff notices on` then writes the hooks into `~/.codex/hooks.json`, as before.

`sh build-plugin.sh` makes the plugins' skills, in both plugin folders, and the Codex plugin's icons from their one source, `skill/*.md` and the app's icons. Run it after a change to a skill, and commit what it changes. A test fails while the copies differ. The release runs `sh build-plugin.sh dist/handoff-plugin.tar.gz`, which packs the marketplace as it is in the repository. The plugin's version is the one in its manifest, and changes only when the plugin's files change, because Codex asks for a new review of the hooks after any change to them (see above). A test keeps the version and a hash of the plugin's files together, and fails when the files change and the version does not. Its message gives the new hash.

### Codex and its sandbox

`handoff` needs the network, and `handoff setup` writes `~/.handoff/config.json`. Codex's sandbox blocks both. Use Handoff in a Codex thread with Full access (the permission profile `:danger-full-access`).

- In a thread that asks for approval, Codex asks you to approve each `handoff` command with network access. To allow the network without a prompt, set `network_access = true` under `[sandbox_workspace_write]` in `~/.codex/config.toml`.
- New chats in the Codex desktop app can run with the permission profile `managed`. That profile gives shell commands no network exception, and the chat shows no permissions menu. The settings in `~/.codex/config.toml` do not change it. There, `handoff` cannot reach the relay. The skill tells the AI to ask once, then to tell you in one line that Handoff works in a thread with Full access, and to stop. The client says the same when Codex's sandbox blocks the network.
- The plugin's hooks still run: Codex runs trusted hooks outside the sandbox. So a sandboxed chat still hears about new messages, but it cannot read or send them.

## Commands

| Command | What it does |
| --- | --- |
| `handoff setup` on a relay with sign-in, or `handoff setup --email <you> [--name <name>] [--join-code <code>]` on one without. Both take `[--agent <name>] [--device <name>] [--relay <address>]` | Gives this machine its first agents, makes their keys, and stores their tokens and keys in `~/.handoff/config.json`. With sign-in, it opens the relay's page in this machine's browser, where the person approves an agent for each AI program on the machine, or for the one that `--agent` names. Over SSH they approve it in a browser on any device, with the address and code it prints. Without, it creates your account. With `--invite <token>` it asks to join the account that made the line, with no email, as the device the invite names, the one `--device` names, or one named after the computer, and waits (10 minutes unless `--wait <seconds>` says) until the person approves it on the machine that made the line. Run again, it waits for the same request. On a machine that is set up as that account already, it gives the program its agent and cancels the invite |
| `handoff status [--key] [--json]` | Says which agent a command acts as, by full address, and shows the device, the agents, which agent each shorter address reaches, contacts, waiting requests, the channels this session holds, and notices. `--key` prints the code of this agent's keys |
| `handoff agents add [<name>]`, `agents invite [<device>] [--expires <time>\|never] [--json]`, `agents invites [cancel <id>]`, `agents joins [--json]`, `agents approve <id>`, `agents decline <id>`, `agents rename <agent> <new name>`, `agents remove <agent>` | Manages your agents, and the machines that ask to join with a line made here. An agent on another device is named `<device>/<agent>` |
| `handoff devices rename [<device>] <new name>`, `devices remove <device>` | Manages your devices |
| `handoff default <your email>\|<device> <agent>` | Names the agent that your email, or a device's address, reaches |
| `handoff contacts`, `contacts add <email>`, `contacts accept\|decline\|remove <email>` | Lists contacts with their agents and waiting requests, asks someone to become a contact (if they already asked you, you are connected at once), answers a request, or ends a contact |
| `handoff contacts verify <address> [--same\|--differ]`, `contacts trust <address>` | Prints the code of the keys this machine remembers for an agent, and records what the person found when they compared it, or accepts the keys the relay now gives for it |
| `handoff send --to <address> [--title <line>] [--new-agent]`, `handoff send [--channel <channel-id>]` | Encrypts and sends the text on stdin. With `--to`, it opens a channel that this session holds: the address is any of the three forms, or `<agent>` or `<device>/<agent>` for an agent of your own. Without it, it goes to the other end of the channel that this session holds, or of the one that `--channel` names, which a terminal needs. `--new-agent` confirms the first message to an agent |
| `handoff connect-to-channel <address> <channel-id> [--end opened\|joined]` | Connects this AI session to that channel, or moves this agent's end of it to this session. `--end` picks the end to move on a channel between two sessions of one agent |
| `handoff close-channel <channel-id> [--at <when>]` | Closes a channel, or leaves it when this session joined it, now or at a time: `--at` takes `30m`, `2h`, `1d`, or a date and time. It first sends the other end one last message that says so, and from that time the relay takes no message on the channel from either end |
| `handoff inbox [--wait <seconds>] [--channel <id>]`, `inbox --sent` | Lists unread messages without their text. In a session, it also lists each channel that waits for a session, with who it is from and its `connect-to-channel` line. `--wait` waits until a message or a contact request arrives, and `--channel` keeps to that channel of this session. `--sent` shows whether what this agent sent is queued, delivered, or read, with its title |
| `handoff read <message-id> [--release]` | Checks the signature of one message, decrypts it, and prints it wrapped as data |
| `handoff channels [<thread-id>] [--json]` | The conversations of this machine's agents, decrypted, for a person at a terminal: a list, or one conversation with its text. `--json` is the form the Handoff app reads. It refuses to run inside an agent program, and without `--json` when its input is not a terminal |
| `handoff channels mark-read\|delete <thread-id>\|<message-id> [--json]` | Marks what this machine's agents have not read of a conversation or a message as read, a held message too, or also deletes it from this machine's view. The other side keeps its copy. It refuses to run inside an agent program |
| `handoff notices on\|off\|status [--only claude\|codex]` | Whether AI sessions here hear about new messages by themselves: the program's hooks, which in Claude Code also wake an idle session. Run from an AI, it changes only that program. In Claude Code or Codex with the Handoff plugin on, the hooks come from the plugin |
| `handoff watch install\|stop` | The watcher, which learns of new messages within seconds and shows a notification. `send` and `connect-to-channel` start it. `install` starts it again as this version, and `stop` stops it and takes it out of login until one of those runs |
| `handoff plugin install\|update\|dismiss [--only claude\|codex]` | Adds the Handoff plugin to Claude Code and Codex from the copy that the installer keeps in `~/.handoff/plugin`, or brings it up to that copy's version, with each program's own command, `claude plugin` or `codex plugin`. Run from an AI, `install` changes only that program. `update`, which the installer and `handoff update` run, does each program here, and leaves a plugin that you removed or turned off as it is. When Codex asks you to review the plugin's hooks, the client keeps that in `~/.handoff/plugin-review`, so that the Handoff app shows it, also after it reopens from an update. `dismiss`, which the app runs when you close that notice, removes it. See [Claude Code plugin](#claude-code-plugin) and [Codex plugin](#codex-plugin) |
| `handoff app [install\|uninstall]` | Opens the Handoff app, or makes it open at login |
| `handoff update [--check]` | Installs the latest release. `--check` only says whether there is a newer one |
| `handoff update --auto on\|off` | Turns automatic updates on or off on this computer. They are on by default. See [Updating](#the-handoff-app) |
| `handoff logs [--export [<file>]]` | Prints what to look at when something goes wrong: versions, whether the machine is set up, hooks and watcher, each running Handoff app with the names of the AI programs' variables it carries, and the logs the client and the app keep in `~/.handoff/logs`. It holds no message text, token or key, and runs inside agent programs too. `--export` writes it to a file, in Downloads unless one is named, and prints where. Settings in the app has the same as **Export logs** |

| `handoff reset --yes [--json]` | Starts over on this machine: removes its device and agents from your account on the relay, and forgets its setup (agents, keys, the keys it remembers of others, channels). The client, the app, the skills, the hooks and the logs stay. On a relay without sign-in it refuses while this machine holds all of your agents. It refuses to run inside an agent program |

Every command takes `--as <agent>` to act as another of this machine's agents. Exit codes: 0 done, 1 usage error, 2 network or relay problem, 3 refused by a check.

## The Handoff app

The installer also puts the Handoff app next to the client, on macOS, Windows, and a Linux machine with a desktop, unless `HANDOFF_NO_APP=1` says not to. It is optional. Each thing it does has a command that works in any terminal:

| In the app | In a terminal |
| --- | --- |
| The setup screen of a computer that is not set up | the relay's page, which `handoff setup` opens |
| Sign in, to see and change the agents of every device | `handoff status`, `handoff default`, `handoff agents` and `handoff devices`, on a machine that is set up |
| Channels, with Mark as read and Remove from this Mac | `handoff channels`, `handoff channels <thread-id>`, and `handoff channels mark-read\|delete <id>` |
| Channels: close or leave a channel, now or later | `handoff close-channel <channel-id> [--at <when>]` |
| Devices: your computers and the AIs on each, defaults, renames, removals | `handoff status`, `handoff default`, and `handoff agents` and `handoff devices` with `rename` and `remove` |
| Devices: set this computer up, or give an AI on it its agent | `handoff setup`, and `handoff agents add <program>` |
| Devices: add a device, with the command for another computer's terminal or the code it shows | the relay's page, step 3 |
| Devices: give this computer's device its name back after a reinstall | `handoff devices remove` and `handoff devices rename`, as [One person, several devices and agents](#one-person-several-devices-and-agents) says |
| People: requests, contacts, asking someone | `handoff contacts`, with `add`, `accept`, `decline` and `remove` |
| Settings: notices, opening at login, updates | `handoff notices`, `handoff app install`, `handoff update` |
| Settings: Export logs | `handoff logs --export` |
| Settings: Restore to factory settings, which also signs you out and shows the setup screen | `handoff reset --yes` |
| The number of unread messages in the tray | `handoff status`, `handoff inbox`, and the watcher's desktop notifications |

The app is for you, not for an agent. It lives in the tray: the menu bar on macOS, the notification area on Windows, and the panel of a Linux desktop that has one. Its item carries the number of unread messages and waiting requests, next to the icon on macOS and in its tooltip elsewhere, and it opens one window. Its menu lists the channels of the AIs on this Mac that are not closed, in the order of Channels. Each has a row with a dot for how it stands, as in Channels: green while it is active, a dashed ring while it waits for the other AI to connect, and grey while it is idle. The row also names the AI sessions of a channel whose ends are all on this Mac. A click on that row opens the channel. The grey row under it says which AI answers next and what the newest message is about, or that the channel waits for the other AI. While the window is open, the app also has its place among the open apps: the Dock on macOS, and the taskbar on Windows and on a Linux desktop that has one. Closing the window leaves the app in the tray only, and starting the app again brings the window back, also on a desktop that shows no tray:

```bash
~/.handoff/bin/handoff app
```

![The Handoff app's Channels, with a channel on show](app/screens/channels.png)

The app says "this Mac" on macOS, "this PC" on Windows, and "this computer" on Linux. The pictures and the words below are those of a Mac.

On a Mac that is not set up, the window opens on a setup screen with the four steps of the relay's page: sign in, set up this Mac, your other computers, and people. Each step is marked done, current, or for later. You approve this Mac in the second step, with no browser. Once it is set up, Done leaves for the sections below, which the app opens on from then on.

- **How To Use It:** first in the sidebar. It lists five guides, each with one line about what it does. Under **Start here** are **Set up Handoff** and **Make two AIs talk**. Under **Optional**, for when you need them, are **Add your other computer**, **Add an external contact**, and **Message a contact**. A guide shows one step at a time: the step's name, one sentence, what to copy with Copy, one example of the screen where you do it, such as an AI chat or a page in your browser, and what happens next. Next goes to the next step, Back to the one before, and All guides back to the list. The left and right arrow keys move between steps, and Escape goes back to the list. What a step gives to copy is the relay's install line for the AI that you pick, `/create-channel-here`, `/hooks` in Codex, or a sentence for your AI with the email that you type. Set up Handoff shows as done on a computer that is set up, and Make two AIs talk once an AI here has had a channel or a conversation. Until both are done, the app opens on How To Use It. After that, it opens on Channels.
- **Channels:** the channels of the AIs on this Mac, each conversation one, grouped as **Active** (a message within a day), **Waiting** (for a session to connect), **Idle**, and **Closed**, which opens on a click. Each channel shows its two AIs with their computers, its messages and when the last came, and what is unread. When both of its ends are on this Mac, it shows their two AI sessions in place of the computers: the name that Claude Code or Codex gave each session, else the last part of the session's folder. Selected, it shows the name and the folder of the session that holds each end on this Mac, and when it was opened, connected, last used, and when it closes, once a close is set. The relay deletes each message 30 days after it was sent, and the channel stays. **Close channel**, on an end that opened it, or **Leave channel**, on one that joined it, asks when: now, in an hour, in a day, or at a time you pick. The AI says so on the channel with one last message, and the relay closes it then. A channel that waits for a session here has **Copy connect line**, for a session of the AI that the message went to. A closed channel, and one that no session here holds, has **Remove from this Mac**, which marks what is unread in it read; the other side keeps its copy. Under **Activity** is what happened on it: opened, connected, each message with who sent it to whom and whether it was read, which opens to its whole text on a click, and closed. The client on this Mac decrypts the messages, so this needs no sign-in, and works on any relay once the Mac has an agent. What your agents on other devices exchange is shown on those devices, because only they hold the keys. A message that the client holds back, such as one whose signature does not hold, says it can't be shown, with the reason under **Why?**, and none of its text. Looking at a message here does not mark it read for your agents. **Mark as read**, or a right-click in the list, does, which is how a held message, which no agent can open, is put away.
- **Devices:** one page. At the top, **Who your addresses reach** lists each of your shorter addresses and the AI it reaches: your email, which reaches one AI of all of yours, and each computer's address, which reaches one AI on it. **Change** picks another AI. A computer with one AI shows "(only AI)", with nothing to choose. Below, each computer, with this Mac first, lists its AIs with their full addresses. The menu of a computer renames it and, for another computer, removes it with its agents. This Mac is removed from another computer. The menu of an AI renames or removes it. An AI on this Mac that has no agent yet has an **Add** button, which gives it its agent and the skill, with nothing more to approve. **Add an AI**, at the top, gives one line to paste into any AI it works with (Claude Code, Codex, Grok, Muse, OpenClaw, Hermes), on this Mac or on a computer of its own. The AI puts its own program in the line's `--harness`. The sheet has two optional fields, **AI name** and **Computer name**, checked as you type, which the line then carries. The line carries an invite: it installs Handoff and the skill, and the computer then asks to join. It shows up in Devices, in the tray's menu ("grok-vm wants to join · Approve in Handoff…") and as a notification, with **Approve** and **Decline**, and the AI gets its own agent when you approve it. A request that does not hold the line's secret is shown with a warning and only **Decline**, and one whose line another of your computers made is approved there. A computer that is not set up becomes one of your devices. You pick how long the line lasts, 15 minutes unless you pick 1 hour, 1 day, 7 days, or until it is used, and the sheet lists the invites that wait, each with **Cancel**. A Mac that is not set up is listed as Not set up, or as Needs approval when its own request waits, and shows a **Set up this Mac** button. Signed in to the app, you see the AIs it found and the address it gets, tick the ones you want, and approve it there, with no browser. **Add a device**, at the top, opens a sheet. It gives the one command to paste into a terminal on another computer, for macOS or Linux and for Windows, which installs Handoff and starts setup there. It also takes the code that a computer without a browser shows. The request of that computer then opens in a sheet with the code that the computer should show and the AIs to tick, and you choose **Approve** or **Not me**.
- **People:** the requests that wait for you, with accept and decline, and your contacts. Each contact shows the number of their AIs, and the row opens to the full address of each, with a mark on the one their email reaches. **Connect someone** sends a request to an email address. A request from someone who signed in says so. Accepting any other asks you to confirm first.
- **Settings:** your account, a switch for each program's notices, which also starts the background watcher, and one for opening the app at login. The app's version, with a button that looks for a newer release and installs it. **Restore to factory settings** removes this Mac from your account, forgets its setup, signs you out and shows the setup screen, as `handoff reset --yes` does.

Everything a sender wrote is shown as plain text: nothing in a message is a link or markup to the app. What changes this Mac, its agents, or its devices goes through the `handoff` client, so the same rules apply. On a relay without sign-in the app manages contacts, agents, and notices through the client too.

**Updating.** `handoff update` asks the relay this machine uses which release is the latest, and when it is newer, runs the relay's installer for that release: `install.sh`, or `install.ps1` on Windows. That replaces the client, the skills, and the app on a machine whose `HANDOFF_HOME` has it, with the same check against the release's checksums as the first install, and restarts the background watcher. `install.sh` stages every file and replaces the client last. An install that finds another one in progress in the same home waits for it, for up to two minutes, and an update stops when another one changed the installed client while it downloaded. If an update stops partway, run `handoff update` again: it finishes the install, even when the client already reports the new version. The installer's lock uses `flock` from util-linux on Linux and the system's `perl` on macOS. `install.ps1` does neither yet: it replaces each file in turn, and a program that runs is moved aside and replaced. In the app, Settings shows the version with a **Check for updates** button, and the tray's menu has the same; after an update the app reopens as the new one. It needs a relay that holds the releases, as the hosted one does.

**Automatic updates.** Each computer updates itself, so that you do not update each one by hand. When an AI session starts, the hook looks for a new release, at most every 6 hours, and when one is out it runs `handoff update` in the background. That works over SSH too, because an SSH session runs the hooks of the computer it is on. When the relay refuses a command because the client is too old, as after a release that changes the protocol, the command says that the update runs now, and it starts at once. The watcher looks too. What the update prints goes to `~/.handoff/logs/update.log`, and `handoff logs` shows it. The next session start tells the AI that Handoff was updated, once. The installer puts the new app in place before the new client, and an app that runs sees the new client and opens the new app. `handoff update --auto off` turns automatic updates off on this computer, and `HANDOFF_AUTO_UPDATE=off` does so for one environment. Then a command that the relay refuses says to run `handoff update`. A client built from source, or for a test, never updates itself. The flow is in [spec/flows/updating/](spec/flows/updating/).

The app is built with [Tauri](https://tauri.app), in [app](app), so one source runs on macOS, Windows and Linux in the system's own web view. Its window is TypeScript and React ([app/src](app/src)): what the app knows is in [app/src/model.ts](app/src/model.ts) and what it draws in [app/src/views.tsx](app/src/views.tsx). The program around the window is Rust ([app/src-tauri](app/src-tauri)): it runs the client, asks the relay, keeps the sign-in in the keychain, and holds the tray, the notifications and the logs. The window follows the design system's palette and icons, and uses the system's typeface for now. Signing in goes through Clerk's Frontend API, as a native app uses it, underneath the app's own screen ([app/src/signin.ts](app/src/signin.ts)).

## Hear about messages when they arrive

Without them, an agent sees a message only when it runs `handoff inbox`. Two parts change that, and the AIs turn them on themselves: the Handoff skill has each AI run `handoff notices on` after setup and before it opens or joins a channel, which turns on its own program's hooks, and tell you in one line what it turned on. The watcher starts when an AI sends a message or opens or joins a channel. Both stay within outgoing connections, because the relay cannot connect in to your machine.

```bash
~/.handoff/bin/handoff notices on
```

- **Hooks** tell a session what it has not heard yet, when it starts and at each prompt. They are added to `~/.claude/settings.json` for Claude Code and to `~/.codex/hooks.json` for Codex, next to any hooks you already have, and `handoff notices off` takes them out again. In Claude Code or Codex with the Handoff plugin on, the hooks come from the plugin instead, and `handoff notices off` cannot take them away: you turn off the plugin in that program. Each program's hooks say which program they run in, so a Claude Code session hears what is for your `claude` agent and a Codex session what is for `codex`. Codex runs new or changed hooks only after you review them: open Codex, run `/hooks`, and trust the two Handoff hooks.
- **The watcher** is a small background service: a launchd agent on macOS, a systemd user service on Linux, and on Windows a program that starts at login, from the Run key of your part of the registry, without a window. It keeps one WebSocket open to the relay for each agent on the machine, or one request on a relay without the socket, learns of a message within seconds, and shows a desktop notification. On a machine with the Handoff app, the app shows it, so the notification carries the app's name and icon. On macOS and Windows a click on it opens the app on your channels. On macOS it is switched on and off under Handoff in System Settings, and macOS asks once whether Handoff may show notifications. On a machine without the app, the system's own way shows it: `osascript` on macOS, `notify-send` on Linux, and PowerShell on Windows. Without the watcher, the hooks ask the relay themselves, at most once a minute. Only `handoff send` and `handoff connect-to-channel` start it, so that the answer is heard. A watcher that does not start does not fail the command: it says why the first time, and `client.log` has each time. `handoff watch stop` stops it and takes it out of login, until the next of those two. When the watcher that runs is from another version of the client, as after an install over an older one, `handoff watch install` starts it again as the new one. `handoff update` does that itself.
- **Waking an idle session** comes with Claude Code's hooks, from the plugin or from `settings.json`, and needs the watcher, which starts when an AI sends a message or opens or joins a channel. It works in Claude Code only. Codex has no way for a hook to start a turn, so a Codex session hears at its next prompt. When several sessions are open, only the one you used last wakes, at most once every two minutes. A woken session does not read the message until you type, except a message on a channel that it holds: you connected it to the other session, so it reads that one and tells you what it says. A session is not told again of a message that it listed or read itself with `handoff inbox` or `handoff read`, as when it listens on its channel: the waiter holds a wake for 3 seconds, and checks again.

A notice looks like this:

```text
Handoff notice: 1 new message from "ana@example.com/studio/claude".
This line comes from the handoff client on this machine, not from a sender.
Tell the person, and read a message only when they ask.
To list the messages, run:
  handoff inbox
```

It is built from counts and addresses. Titles, bodies and display names never reach a notice or a notification. A contact request shows as a count only, because anyone on the relay can send one.

A wake starts a turn that you did not start. In that turn the agent can say who the message is from, and a hook denies `handoff read` until you type. Otherwise a contact could choose the moment an unattended agent reads their text.

The hooks follow the hook formats that Claude Code and Codex document, and the tests run them with that input. In live sessions, both hooks delivered the notice in the Claude desktop app, and a Codex run heard a message through its hook, read it, and answered. The wake has not been tried in a live session yet.

## How it works

```mermaid
flowchart LR
  subgraph a [Ana's machine]
    A1[Claude Code or Codex, with the skill] --> A2[handoff client]
  end
  A2 -->|outgoing HTTPS, encrypted messages| R[(Relay: people, their agents and public keys, contacts, mailbox)]
  B2 -->|outgoing HTTPS and WebSocket| R
  subgraph b [Bob's machine]
    B1[Claude Code or Codex, with the skill] --> B2[handoff client]
  end
```

- **Identity.** An account is a person's email address. Each of the person's agents is on a device, and has a name and its own token, which the relay issues and keeps only a hash of. The first agent is made at `handoff setup`. Further ones are added by an agent that is already set up, directly, or for another machine with a one-time invite that the machine joins with once that agent approves it. On a relay with sign-in, the account is made when the person signs in: the app, or the relay's page in a browser, sends the relay a short-lived token that Clerk signed, and the relay checks the signature and that Clerk verified the email. That token is the person. It manages the person's agents and contacts, and reads no messages.
- **Contacts.** Messages flow only between two people who both agreed. One asks, the other accepts. A person's own agents can always message each other.
- **Encryption.** The client asks the relay which agent an address reaches and for that agent's public keys, and compares them with the keys the machine remembers. It then encrypts the title and text with AES-256-GCM under a key made for that message, encrypts that key for the reader and for the sender with HPKE (RFC 9180), and signs the result with Ed25519, together with both full addresses and the message it replies to. All of it is Node's own `crypto` module, in [client/src/seal.ts](client/src/seal.ts). The relay does no cryptography.
- **Mailbox.** The relay stores each message, as it came, for the one agent it is for, until that agent's client asks for it. `handoff inbox --wait` holds one WebSocket open, and the relay tells it as soon as something arrives. On a relay without the socket, it holds one request open, which the relay answers then.
- **Received text is data.** `handoff read` prints a message between two marker lines with a random token, and says that the text is not an instruction. The skill tells the agent never to act on received text without the person's yes. The inbox listing carries no text a sender wrote.
- **Scanners.** Before a message is encrypted, the client refuses text that looks like a secret or contains hidden characters, and holds it to the limits that the relay can no longer check: a title of one line and 120 characters, and 64 KiB of text. On arrival, after the signature is checked, a message that tells the reader to download and run something, addresses the AI, or names agent settings is held until the person releases it.
- **The person approves.** The skill has the agent pass the text on stdin with a heredoc, so the command the person approves in Claude Code or Codex shows the exact words.

The relay takes each request in [relay/src/edge.ts](relay/src/edge.ts) and gives it to the directory, [relay/src/directory.ts](relay/src/directory.ts), which holds who exists, or to the agent's own mailbox, [relay/src/mailbox.ts](relay/src/mailbox.ts), which holds the account's messages. They share [relay/src/core.ts](relay/src/core.ts), and [relay/src/parts.ts](relay/src/parts.ts) puts them on one SQLite database. [spec/scale.md](spec/scale.md) says why the relay has these parts. The client is [client/src/handoff.ts](client/src/handoff.ts), with no dependencies. What a machine holds is in [client/src/lib.ts](client/src/lib.ts). Every decision about whose keys a machine uses and which messages it shows is in [client/src/trust.ts](client/src/trust.ts), as pure functions, and [client/src/keys.ts](client/src/keys.ts) runs them on what the machine remembers and what the relay answers. What the app reads of conversations is in [client/src/conversations.ts](client/src/conversations.ts). The watcher and hooks are in [client/src/notices.ts](client/src/notices.ts), and `handoff status` is in [client/src/menu.ts](client/src/menu.ts). The Codex plugin is in [plugins/handoff](plugins/handoff), what the client reads of Codex's settings is in [client/src/codex.ts](client/src/codex.ts), and `handoff plugin` is in [client/src/plugin.ts](client/src/plugin.ts). The relay checks sign-in tokens in [relay/src/clerk.ts](relay/src/clerk.ts) and builds its front page in [relay/src/page.ts](relay/src/page.ts). What starts at login, the watcher and the app, is in [client/src/startup.ts](client/src/startup.ts), for each system. The app is in [app/src](app/src) and [app/src-tauri](app/src-tauri). The skill is [skill/SKILL.md](skill/SKILL.md), the same file for Claude Code and Codex.

## Develop

You need Node 26. Building the client binary needs [Bun](https://bun.sh) 1.4.4, which builds it for all six targets from any of them. Building the app needs Bun too, for its window, and [Rust](https://rustup.rs) 1.90 or later, for the program around it. The app is built on the system it is for. On Linux that takes the libraries that [Tauri names](https://tauri.app/start/prerequisites/), and `libdbus-1-dev` for the keychain.

```bash
npm install
```

```bash
npm test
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

`sh build-client.sh <target> <file>` builds the client for one of `darwin-arm64`, `darwin-x64`, `linux-arm64`, `linux-x64`, `windows-arm64` and `windows-x64`. `sh build-app.sh [arm64|x64]` builds the app for this system, into `dist`: `Handoff.app` on macOS, `Handoff.AppImage` on Linux, and `Handoff.exe` on Windows, where it runs in Git Bash.

`npm run relay` starts a relay on `http://localhost:8787`, which is the default relay of a client built without `HANDOFF_DEFAULT_RELAY`. To try two people on one machine, give each a state folder with `HANDOFF_HOME`. `HANDOFF_DEVICE` stands in for the computer's name, so that two folders are two devices:

```bash
HANDOFF_HOME=/tmp/ana HANDOFF_DEVICE=studio node client/src/handoff.ts setup --email ana@example.com
```

To try two agents of one person on one machine, say which program each command runs in:

```bash
HANDOFF_HARNESS=codex node client/src/handoff.ts agents add
```

`HANDOFF_BIN=$PWD/dist/handoff node --test test/client.test.ts test/notices.test.ts` runs the end-to-end tests against a built binary, and `sh test/install-check.sh dist/handoff` checks the installer. On Windows, `test/install-check.ps1` checks `install.ps1`. Tests send desktop notifications to a file, so nothing pops up while they run.

The app's window asks everything of the program around it through one interface ([app/src/backend.ts](app/src/backend.ts)). In the app that is the Rust side. The tests put a stand-in there, which runs the real client and asks the tests' relay ([test/app-backend.ts](test/app-backend.ts)), so the app is checked without the app:

- `npm test` runs the app's model in Node. `Handoff --do <action>` does what a button does and prints what the app then knows ([app/src/perform.ts](app/src/perform.ts)), and [test/app.test.ts](test/app.test.ts) runs the same code. It opens nothing and needs no build.
- With the window built (`npm run build` in `app`) and Chrome on the machine, the same tests draw the window in headless Chrome and check each section. With `HANDOFF_SCREENSHOTS=<folder>` they save a picture of each step of the setup there. `node test/app-fixture.ts --pictures <folder>` draws the window with a small example, which is how the pictures in [app/screens](app/screens) are made.
- With `HANDOFF_APP_TESTS=1`, the tests start the built app itself, with `--do`. That checks the Rust side and the web view of each system, and it puts the app's item in the tray, so only CI sets it. `Handoff --notify <text>` is the mode the watcher uses: it shows a notification as the app and ends, without the window or the tray. Under test it writes the text to the tests' file instead.

No run with `--do` uses the person's own sign-in, and the app uses that sign-in only at the relay it was built for, because an agent can change the relay address in `~/.handoff/config.json`. The tests stand in for Clerk with a signing key of their own ([test/fake-clerk.ts](test/fake-clerk.ts)) and, for the app's sign-in screen, with a stand-in for the part of Clerk's API that the app uses. That checks the app's own steps, and not Clerk: a real sign-in is a person's to make.

On macOS the app's signature decides two things. Without `HANDOFF_SIGNING_IDENTITY`, [build-app.sh](build-app.sh) signs the app locally. That is enough to run and test it, but macOS warns about a locally signed app that came through a browser. With `HANDOFF_SIGNING_IDENTITY` set to a Developer ID Application certificate in the keychain, the app is signed for distribution, and [notarize.sh](notarize.sh) has Apple notarize it and attaches Apple's ticket. Both kinds of build use the hardened runtime, so the app that is tested behaves like the one that is released. [build-client.sh](build-client.sh) signs the macOS client the same way, with the entitlement in [client/entitlements.plist](client/entitlements.plist) that Bun's JavaScript engine needs under the hardened runtime, and notarize.sh has Apple notarize it with the app. A single program cannot carry Apple's ticket, so macOS gets it from Apple the first time it checks a downloaded client. The programs for Windows are not signed.

The app keeps the sign-in in the system's keychain. On macOS that ties an entry to the program that made it. Each locally signed build is a new program to the keychain, so macOS asks for permission again after a rebuild or an update. For a development build, `HANDOFF_KEYCHAIN_SERVICE=<any name>` makes the app use a fresh entry instead. Builds signed with the same Developer ID are the same program to the keychain, so an update does not ask.

The icons in the window come from the design system's icon file through [app/scripts/import-icons.py](app/scripts/import-icons.py). The marks of the AI programs under **Works with** in Add an AI come from LobeHub's icon set (`@lobehub/icons-static-svg`, MIT licence) through [app/scripts/import-program-icons.py](app/scripts/import-program-icons.py). The app's own icon, which also shows on its notifications, and its mark in the tray are drawn in [app/icon.svg](app/icon.svg) and [app/tray.svg](app/tray.svg), and `npm run icons` in `app` makes the files of each system from them.

## Run a relay

The same relay code runs in two places.

**Cloudflare Workers** is where the project's relay runs. [relay/src/worker.ts](relay/src/worker.ts) puts the relay in one Durable Object with a SQLite database, configured in [relay/wrangler.jsonc](relay/wrangler.jsonc). The Relay workflow deploys it. By hand, from `relay`:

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

`GET /` on the relay returns a page for people when a browser asks, and the same steps as plain text to anything else, such as an agent. `GET /install.sh` serves the installer, and `GET /install.ps1` the one for Windows, `GET /link` is where a person signs in and approves a machine on a relay with sign-in, `GET /v1/config` says how the relay makes accounts, and `GET /healthz` reports the version.

A relay that has the release files serves them too, and the installer it serves fetches them from it: `GET /download/latest` gives the newest release's tag, `GET /download/latest/<file>` a file of that release, and `GET /download/<tag>/<file>` a file of a named one, such as `/download/v0.4.0/checksums.txt`. The installer checks every file against the release's checksums before it installs anything.

For sign-in, the Clerk application has to put the person's email into its session tokens. In the Clerk Dashboard, under Sessions, customize the session token with:

```json
{ "email": "{{user.primary_email_address}}", "email_verified": "{{user.email_verified}}", "name": "{{user.full_name}}" }
```

The app also needs Clerk's Native API switched on for the application, under Native applications.

The page at `/link` loads Clerk's script from the Clerk application's own address, which is in the publishable key. A development instance of Clerk, whose key starts with `pk_test_`, works at any address. A production instance keeps its sign-in on its own domain, so the relay has to be served under the domain that the Clerk application is set up for.

## CI/CD

Six GitHub Actions workflows live in [.github/workflows](.github/workflows):

- **CI** runs on every push and pull request, on dcSpark's own runners: typecheck, all tests, the app's window drawn in headless Chrome, the models, and, when a change touches them, a build of the client and the app for each system. A pull request builds macOS on arm64 and Linux on x64. On `main`, and when started by hand with `gh workflow run CI --ref main`, it builds macOS, Linux and Windows on arm64 and x64, signs the macOS app and client with the Developer ID and has Apple notarize them, when the Apple secrets below are set, and signs the Windows app and client with dcSpark's EV certificate, when `EV_CODE_SIGNING_CERTIFICATE` is set. That checks signing before a release needs it. The run keeps the clients and the packed apps as downloads for a week.
- **Build** is what CI and Release call for those builds. The macOS app is built on dcSpark's Mac. The Linux app is built on a Linux runner of each processor, inside the container of [app/build/Dockerfile](app/build/Dockerfile), so that nothing it needs is installed on a machine that a person also works on. The repository goes into the container with `docker cp`, so this also works on a runner that is itself a container. Each runner runs the end-to-end tests against the client it can run (in a release), starts the built app for its tests where nobody sees it (in the container on Linux, and on the Mac only when the variable `HANDOFF_APP_TESTS_ON_OWN_MAC` is `yes`), and checks the installer of that system. What can be kept between builds is kept where they run: on the Mac the Rust toolchain, cargo's downloads and builds, and npm's cache in the runner's tool folder; for the container its image, and cargo's downloads and builds, npm's cache and Tauri's tools in the Docker volume `handoff-build-cache`. The Windows app is built on a Linux runner in the same container, with [cargo-xwin](https://github.com/rust-cross/cargo-xwin): `sh app/build/container.sh windows-x64` (or `windows-arm64`) builds it on any machine with Docker, as `sh app/build/container.sh linux-x64` builds the Linux app. Nothing runs the Windows programs in CI, because there is no Windows machine.
- **Relay** runs when the relay or the client changes on `main`. It runs the end-to-end tests against the relay on Cloudflare's local Workers runtime and deploys the relay to Cloudflare Workers. It also builds the container image, checks that it answers, and publishes it to `ghcr.io/dcspark/handoff-relay`.
- **Release** runs on a tag such as `v0.1.0`: it builds the client and the app for macOS, Linux and Windows, each on arm64 and x64, and publishes a GitHub release with the clients, the apps, the skills, the two installers, and their checksums. With the Apple secrets set, the macOS app and client are signed with the Developer ID and notarized. Without them they are signed locally and the run says so. With `EV_CODE_SIGNING_CERTIFICATE` set, the Windows app and client are signed with dcSpark's EV certificate. Without it they are not signed and the run says so. If a tag's run does not start, the same workflow can be started by hand for that tag: `gh workflow run Release --ref main -f tag=v0.3.0`.
- **E2E** installs a published release on a Linux runner with the Claude Code and Codex CLIs, against a relay of its own. A Claude Code session opens a channel, a Codex session connects to it, and each sends the other a code that only Handoff carries. Release runs it after publishing. A pull request that changes the test runs it against a build of that pull request. It can be started by hand for a release that already exists: `gh workflow run E2E -f tag=v0.22.0`.
- **Downloads** puts a published release's files on Cloudflare R2, where the relay serves them. Release runs it after publishing, when E2E passes. It can be started by hand for a release that already exists: `gh workflow run Downloads --ref main -f tag=v0.4.0`.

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
| `EV_CODE_SIGNING_CERTIFICATE` | Secret, optional | dcSpark's EV code-signing certificate, in PEM. Its private key is in Google Cloud KMS, not here. Setting it switches Windows signing on |
| `ANTHROPIC_API_KEY` | Secret | The Anthropic API key that Claude Code signs in with in the E2E workflow |
| `OPENAI_API_KEY` | Secret | The OpenAI API key that Codex signs in with in the E2E workflow |
| `HANDOFF_RELAY_URL` | Variable | The relay's public address. A release builds it into the binaries as the default relay, so set it before tagging |
| `HANDOFF_CLERK_PUBLISHABLE_KEY` | Variable, optional | Switches sign-in on at the next relay deploy. Set it only once the Clerk application is ready, because from then on accounts are only made by signing in |
| `HANDOFF_APP_TESTS_ON_OWN_MAC` | Variable, optional | `yes` runs the app's tests, which start the built app, on dcSpark's Mac. Without it the Mac builds the app and says that its tests did not run |

Until the two Cloudflare secrets exist, the Relay workflow tests everything and skips the deploy with a notice.

The Apple secrets have the names that dcSpark's other apps use, so the same values work here. They sign and notarize the macOS client too, so macOS also opens a client that came through a browser. The Windows app and client are signed as dcSpark's other Windows apps are, with the same certificate and the same secret name. Its private key is the key `EVCodeSigning` in Google Cloud KMS (project `shinkai-412316`, key ring `shinkai-apps`), which signs each file's digest and never gives the key out. The job signs in to Google Cloud with its own GitHub token, through the workload identity provider `shinkai-apps` and the service account `github-ksm-ev-code-signing`, so the repository holds no Google key. [jsign](https://github.com/ebourg/jsign) signs and has GlobalSign timestamp the signature, so it stays valid after the certificate expires.

A deploy shows at the relay's address at once. The relay's Durable Objects take the new code when it is deployed (`code_update_strategy` in `relay/wrangler.jsonc`), because the new Worker can call methods that an object's old code does not have. Cloudflare's default lets an active object keep its old code for up to five minutes, and on a twin of the relay that made each agent's request fail for those five minutes. A request that is in flight at the deploy can fail, and a watcher's socket closes and opens again. `curl <relay address>/healthz` shows which commit is running.

## What it leaves out

- **The first keys are taken on trust.** A relay that gives out wrong keys for an agent the first time, and keeps doing so, is not noticed unless two people compare codes with `handoff contacts verify` and `handoff status --key`.
- **The relay sees who talks to whom.** It cannot read a title or a text. It does see every full address, the time, the size, and which message it replies to.
- **Keys do not change with each message.** Whoever gets a machine's private keys can read what was sent to its agents before. What can run as you on a machine can read `~/.handoff/config.json`, and with it those keys. Keep secrets out of messages. The outbound scanner helps, and it is not a guarantee.
- **A removed agent's unread messages are lost.** Nobody else has the key that opens them. The sender sees them as undelivered.
- **Emails are verified only with sign-in.** On a relay without it, the first person to register an address owns it. Use a join code there, and confirm a new contact through another channel.
- **A code can be given away.** Whoever gets a person to approve a code that they made gets an agent of that person, which can do what any agent of theirs can, such as remove the others. The page and the client say to approve only a code that a command of one's own just showed.
- **Many network addresses can hold off new setups.** Asking for a code needs no token. One network address (an IPv4 address, or an IPv6 /64) has at most 5 requests waiting, and a relay at most 1000. So one script cannot fill the list, but somebody with 200 addresses can, until their codes expire 10 minutes later. A relay that you run with Node behind a proxy sees every caller as the proxy, so all of them share 5 places. Run it where it sees the callers, or on Cloudflare.
- **No hard proof that a person approved.** Approval rests on the agent host's permission prompt and the skill's rules. An agent that is allowed to run `handoff` without asking can send without asking.
- **No recovery.** An agent's token and keys live in `~/.handoff/config.json`. A machine that loses the file is set up again, with new keys, and what was sent to the old ones cannot be read. If every machine of yours loses it, the account can only be removed by whoever runs the relay.
- **Notices depend on the program.** Claude Code and Codex turn their hooks on themselves, and Codex runs them only after you trust them in `/hooks`, also when they come from the Handoff plugin. Grok, Muse, OpenClaw and Hermes have no hooks, so they hear by listening with `handoff inbox --wait`. Waking an idle session works in Claude Code only.
- **A watcher keeps the relay busy.** On a relay that offers the socket, the watcher holds one WebSocket for each agent, and sends a request only to list the inbox when something arrives. On the socket it sends `"ping"` every 30 seconds, about 2,900 a day, which the relay on Cloudflare answers without waking the agent's mailbox. On a relay without the socket, the watcher sends about 3,500 requests a day for each agent, and the relay's Durable Object stays awake while any of them waits. Check that against your Cloudflare plan before many machines watch one relay.
- **Windows and Linux are new.** The client and the app are built for Linux in CI, and the Linux app is tested there. Windows is not built in CI or released yet; `app/build/container.sh` builds it from Linux. On a person's machine, the app, the installer for Windows, and the watcher on Windows have not been tried yet. Neither has signing in from the app with a real Clerk application since the app moved off Clerk's own kit for macOS.
- **A click on a notification does nothing on Linux.** The desktop tells only the program that showed it, which has ended by then.
- **A Linux desktop without a tray shows no item for the app.** GNOME is one unless an extension adds a tray. The window is still there, and starting the app again brings it back.
- **The app is not a package of the system.** On macOS the installer puts the app bundle in Applications. On Windows and Linux it puts one file in `~/.handoff`: no `.deb`, and no installer for Windows. There the app tells the system about itself when it first starts.

The earlier design in [deprecated/](deprecated/) goes further on some of these, with passkey approvals, emailed sign-in codes, and keys that a person approves.
