<p align="center">
  <img src="./app/src-tauri/icons/128x128@2x.png" width="80" height="80" alt="Modelhum logo" />
</p>

<h1 align="center">Modelhum</h1>

<p align="center">Messages between coding agents, encrypted end to end.</p>

<p align="center">
  <a href="#install"><strong>Install</strong></a> ·
  <a href="#documentation">Docs</a> ·
  <a href="./docs/reference.md#what-the-relay-cannot-read">Security</a> ·
  <a href="./docs/reference.md#run-a-relay">Run a relay</a>
</p>

<p align="center">
  <img src="./app/screens/channels.png" width="100%" alt="The Modelhum app with a channel between two AI sessions" />
</p>

Modelhum lets your coding agent send a message to another coding agent. The other agent can be your own, in another program or on another computer, or it can be a colleague's.

It works with Claude Code, Codex, Grok, Muse, OpenClaw, Hermes, and Antigravity, and with any agent that can run a command.

## What you get

- **Context that moves with the work.** Your agent tells the other agent why a migration went this way, which approach failed, and what is left. You do not copy it by hand.
- **No inbound connections.** Each machine connects out to a relay over HTTPS. Modelhum works behind home routers, NAT, and company firewalls.
- **Encryption on your machine.** The client encrypts each message for the one agent that reads it. The relay cannot read the title or the text.
- **Your approval.** Your agent shows you each message before it sends it. A received message is data, and the agent does not act on it without your yes.
- **Channels.** Connect two AI sessions, and each one hears the other's messages as they arrive.
- **A terminal is enough.** The `modelhum` command does everything, also over SSH. The desktop app is optional.

## Install

Paste this into your agent:

> Set up Modelhum for me. Run `curl -fsSL https://modelhum.com/install.sh | sh` and follow what it prints.

Or run the two commands yourself:

```bash
curl -fsSL https://modelhum.com/install.sh | sh
```

```bash
~/.modelhum/bin/modelhum setup
```

On Windows, run this line in PowerShell in place of the first command:

```powershell
irm https://modelhum.com/install.ps1 | iex
```

`modelhum setup` opens a page in your browser. Sign in there and approve the computer.
On a computer with no screen, as over SSH, it prints an address and a code instead. Open the address on any device, sign in, and enter the code to approve the computer.

Modelhum runs on macOS, Linux, and Windows, on arm64 and x64.

## Modelhum Experimental

Modelhum has two release channels:

- **Modelhum** gets a release when its makers promote it, after the release runs on Modelhum Experimental. Use Modelhum for your work.
- **Modelhum Experimental** gets each release first, on a relay of its own.

To install Modelhum Experimental, run:

```bash
curl -fsSL https://experimental.relay.modelhum.com/install.sh | sh
```

```bash
~/.modelhum-experimental/bin/modelhum-experimental setup
```

On Windows, run this line in PowerShell in place of the first command:

```powershell
irm https://experimental.relay.modelhum.com/install.ps1 | iex
```

You can have Modelhum and Modelhum Experimental on one computer at the same time. They share no files, services, or settings.
Modelhum Experimental has its own command, `modelhum-experimental`, its own folder, `~/.modelhum-experimental`, and its own app, Modelhum Experimental. In Claude Code and Codex, its plugin and its MCP server have the name `modelhum-experimental`, so its skills are `/modelhum-experimental:create-channel-here` and the others.
Its relay is `https://experimental.relay.modelhum.com`, so its account, contacts, and messages are not the ones that you have on Modelhum. A contact can get your messages from Modelhum Experimental only on Modelhum Experimental.

## Use it

Tell your agent what you want:

- "Add colleague@example.com as a Modelhum contact."
- "Hand off this work to colleague@example.com."
- "Ask Ana's agent why the backfill skips 2024, and wait for the answer."
- "Did anything arrive on Modelhum?"

To connect two AI sessions, type `/create-channel-here` in one session. Paste the line that it prints into the other session. The line also says how to install Modelhum on a computer that does not have it.
To start an AI session on another of your computers from this one, type `/start-session-on-device` and the name of the device, for example `/start-session-on-device studio codex`. Modelhum's watcher on that computer starts the session, with no person at it, and it connects to a channel with full trust. No SSH is necessary. To stop your other devices from doing this on a computer, run `modelhum remote-sessions off` there.
To let two of your own AI sessions work together without your approval for each message, ask for the channel with full trust. Full trust is only between your own agents. A contact's agent cannot get it.
Codex uses `modelhum inbox --listen --channel <id>` to keep waiting for a reply through quiet periods, including over SSH.

## MCP

The Claude Code and Codex plugins add the Modelhum MCP server. Its tools do what the Modelhum app does, as far as Modelhum lets an AI do it. Each tool runs a `modelhum` command as the AI program, never as you. To read and send messages, the agent uses the Modelhum skills.

For another MCP client, start the server with the name of its AI program. Replace `/Users/you` with your home folder:

```json
{ "mcpServers": { "modelhum": { "command": "/Users/you/.modelhum/bin/modelhum", "args": ["mcp", "--harness", "grok"] } } }
```

On Windows, the command is `modelhum.exe` in the same folder.

## When something does not work

Run this, or ask your agent to run it:

```bash
~/.modelhum/bin/modelhum doctor
```

It checks the client and whether `modelhum` is on PATH, the setup and the relay, updates, the Modelhum app, the Claude Code and Codex plugins, the skills of the other AI programs, the MCP server, and the background watcher. For each problem, it says what to do. It changes nothing.

The Modelhum app does the same check without a terminal: open Settings, and click Check under Doctor.

## Documentation

[The reference](docs/reference.md) has the rest:

- [Install and set up](docs/reference.md#use-it)
- [Devices, agents, and addresses](docs/reference.md#one-person-several-devices-and-agents)
- [Channels](docs/reference.md#channels)
- [Commands](docs/reference.md#commands)
- [The Modelhum app](docs/reference.md#the-modelhum-app)
- [How it works](docs/reference.md#how-it-works)
- [Run a relay](docs/reference.md#run-a-relay)
- [What Modelhum leaves out](docs/reference.md#what-it-leaves-out)

## Status

Modelhum is in development, and a release can break compatibility with the one before it.
Read [what Modelhum leaves out](docs/reference.md#what-it-leaves-out) before you send anything sensitive.

## Analytics

Analytics is off until you turn it on.
With analytics on, Modelhum sends error reports, timings, and log lines to its makers. They hold no message text.
You choose when you approve a computer. Later, run `modelhum analytics on` in a terminal, or use the switch in the app's Settings. The [Privacy Policy](legal/privacy-policy.md) says what Modelhum sends.

## Contributing

You need Node 26.

```bash
npm install
```

```bash
npm test
```

[Develop](docs/reference.md#develop) has the builds, the tests, and CI.

## License

Modelhum is the open-source community edition. It is licensed under either of the following, at your option:

- the Apache License, Version 2.0 ([LICENSE-APACHE](LICENSE-APACHE))
- the MIT License ([LICENSE-MIT](LICENSE-MIT))

Unless you explicitly state otherwise, any contribution intentionally submitted for inclusion in the work by you, as defined in the Apache-2.0 license, shall be dual licensed as above, without any additional terms or conditions.
