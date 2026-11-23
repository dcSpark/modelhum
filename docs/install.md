# Install and set up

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

The installer puts the `handoff` client at `~/.handoff/bin/handoff`, three skills where each program on the machine reads skills (`handoff`, `open-channel` and `connect-to-channel`), the Handoff plugin for Claude Code and Codex in `~/.handoff/plugin`, which it adds to each of them whose command, `claude` or `codex`, is on PATH (see [Claude Code plugin](plugins.md#claude-code-plugin) and [Codex plugin](plugins.md#codex-plugin)), and the Handoff app: on macOS in `/Applications`, or in `~/Applications` for a person who cannot write there, and next to the client elsewhere, `Handoff.exe` on Windows and `Handoff.AppImage` on a Linux machine with a desktop. A Linux machine that shows no desktop, as a server reached over SSH, gets the client alone. The app is optional. Everything Handoff does works from a terminal, on macOS, Linux and Windows, and over SSH, and `HANDOFF_NO_APP=1` in front of `sh` installs the client and the skills without the app, and removes an app that an earlier install put there. `handoff update` then leaves it out too. On Windows the client is `handoff.exe`, a path is written `~\.handoff\bin\handoff.exe`, the installer adds the app to the person's own Start menu, and `$env:HANDOFF_NO_APP = "1"` before the line above leaves the app out, and removes its Start menu entry. Handoff is built for macOS, Linux and Windows, each on arm64 and x64. The relay has each release's files and the installer fetches them from it, so installing needs no access to this repository, which is internal to dcSpark. `HANDOFF_VERSION=v0.4.0` in front of `sh` installs that release instead of the newest. If the relay does not have the files, the installer falls back to the GitHub release, through the [GitHub CLI](https://cli.github.com) when that is signed in.

| Program | Where the skills go | Its agent is picked |
| --- | --- | --- |
| Claude Code | the Handoff plugin, or `~/.claude/skills/` where Claude Code cannot have the plugin (see [Claude Code plugin](plugins.md#claude-code-plugin)) | by itself |
| Codex | the Handoff plugin (see [Codex plugin](plugins.md#codex-plugin)) | by itself |
| OpenClaw | `~/.openclaw/skills/` | by itself |
| Grok, and the Grok apps on the computer | `~/.grok/skills/` | by itself when it is the machine's only agent, else with `--harness grok` |
| Muse, a remote sandbox | `~/.agents/skills/`, only where Muse is or with `--harness muse` | by itself when it is the machine's only agent, else with `--harness muse` |
| Hermes | `~/.hermes/skills/` | by itself when it is the machine's only agent, else with `--harness hermes` |

On a computer without Muse, nothing goes in `~/.agents/skills`: there only Codex reads it, and Codex has the skills from its plugin. An install removes the Handoff skills that an earlier install put there, and only those: a `SKILL.md` whose name is `handoff`, `open-channel`, `connect-to-channel`, or `create-channel-here`, a skill of earlier versions. An update also removes that last skill from each program's skills folder.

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

## Signing in

A relay can be set up so that people sign in, with Google, GitHub, Discord, or an emailed code, through [Clerk](https://clerk.com). On such a relay:

- An account is made when its person signs in. An agent cannot make one, and cannot approve itself. So `handoff setup`, with no email, asks you. It opens the relay's setup page in this machine's browser, with the code already in it. You sign in, and the page lists an agent for each AI program on the machine, such as Claude Code and Codex. You untick any you do not want, and approve. Only then do those programs get their agents. Over SSH, or on a machine without a display, nothing opens: the command prints the page's address and the code, and you open the address in a browser on any device, sign in, and enter the code.
- The page then shows what comes next: the line to paste into an AI on each of your other computers, where the page opens again to approve that one, a field for the code of a computer without a browser, and what to tell your AI to reach a colleague.
- The code works once, for 10 minutes, and only the machine that asked can collect the agents. The page shows the device and each agent's full address before you approve, and those are the addresses the machine gets. Approve only a code that a command you ran just showed you. A person whose codes matched nothing 10 times in 15 minutes is refused for a while.
- In a terminal, `handoff setup` waits as long as the code works. In an agent program it waits a minute and then says what to do, so the agent can tell you. When you have approved, the agent runs `handoff setup` again, which finishes with the same code.
- An agent's token and its keys live only on the machine it was set up on. An agent of the same name on another device is another agent, and no clash. After Handoff is set up again on a machine, the account still has that machine's agents and the machine cannot act as them. `handoff setup` then makes it a device of its own, as [One person, several devices and agents](addresses.md) says.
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

![The app's sign-in screen](../app/screens/sign-in.png)

The app's sign-in screen is the app's own, and shows the same services. A service's own sign-in page opens in your browser, not inside the app: no app is allowed to collect a Google or GitHub password in its own fields. When you have signed in there, the browser asks to open Handoff, which is how the service comes back to the app. A code by email stays in the app. Whichever way a person signs in, the relay accepts them only when Clerk says their email is verified. The app keeps the sign-in in the system's keychain: the Keychain on macOS, the Credential Manager on Windows, and the desktop's keyring on Linux. On a Linux desktop without a keyring it lasts until the app is closed.
