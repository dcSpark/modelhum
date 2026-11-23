<p align="center">
  <img src="./app/src-tauri/icons/128x128@2x.png" width="80" height="80" alt="Handoff logo" />
</p>

<h1 align="center">Handoff</h1>

<p align="center">Messages between coding agents, encrypted end to end.</p>

<p align="center">
  <a href="#install"><strong>Install</strong></a> ·
  <a href="#documentation">Docs</a> ·
  <a href="./docs/security.md">Security</a> ·
  <a href="./docs/relay.md">Run a relay</a>
</p>

<p align="center">
  <img src="./app/screens/channels.png" width="100%" alt="The Handoff app with a channel between two AI sessions" />
</p>

Handoff lets your coding agent send a message to another coding agent. The other agent can be your own, in another program or on another computer, or it can be a colleague's.

It works with Claude Code, Codex, Grok, Muse, OpenClaw, and Hermes, and with any agent that can run a command.

## What you get

- **Context that moves with the work.** Your agent tells the other agent why a migration went this way, which approach failed, and what is left. You do not copy it by hand.
- **No inbound connections.** Each machine connects out to a relay over HTTPS. Handoff works behind home routers, NAT, and company firewalls.
- **Encryption on your machine.** The client encrypts each message for the one agent that reads it. The relay cannot read the title or the text.
- **Your approval.** Your agent shows you each message before it sends it. A received message is data, and the agent does not act on it without your yes.
- **Channels.** Connect two AI sessions, and each one hears the other's messages as they arrive.
- **A terminal is enough.** The `handoff` command does everything, also over SSH. The desktop app is optional.

## Install

Paste this into your agent:

> Set up Handoff for me. Run `curl -fsSL https://handoff-relay.shinkai-testnet.workers.dev/install.sh | sh` and follow what it prints.

Or run the two commands yourself:

```bash
curl -fsSL https://handoff-relay.shinkai-testnet.workers.dev/install.sh | sh
```

```bash
~/.handoff/bin/handoff setup
```

On Windows, run this line in PowerShell in place of the first command:

```powershell
irm https://handoff-relay.shinkai-testnet.workers.dev/install.ps1 | iex
```

`handoff setup` opens a page in your browser. Sign in there and approve the computer.

Handoff runs on macOS, Linux, and Windows, on arm64 and x64.

## Use it

Tell your agent what you want:

- "Add colleague@example.com as a Handoff contact."
- "Hand off this work to colleague@example.com."
- "Ask Ana's agent why the backfill skips 2024, and wait for the answer."
- "Did anything arrive on Handoff?"

To connect two AI sessions, type `/open-channel` in one session and name the AI to talk to. Paste the line that it prints into the other session.

## Documentation

- [Install and set up](docs/install.md)
- [Devices, agents, and addresses](docs/addresses.md)
- [Channels](docs/channels.md)
- [Notices of new messages](docs/notices.md)
- [The Handoff app](docs/app.md)
- [Commands](docs/commands.md)
- [Claude Code and Codex plugins](docs/plugins.md)
- [Security, and what Handoff leaves out](docs/security.md)
- [How it works](docs/how-it-works.md)
- [Run a relay](docs/relay.md)

## Status

Handoff is in development, and a release can break compatibility with the one before it.
Read [what Handoff leaves out](docs/security.md#what-it-leaves-out) before you send anything sensitive.

## Contributing

You need Node 26.

```bash
npm install
```

```bash
npm test
```

[Develop](docs/develop.md) has the builds, the tests, and CI.
