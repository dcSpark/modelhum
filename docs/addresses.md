# One person, several devices and agents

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

The line holds a secret and a fingerprint, and each side checks the other with them rather than trusting the relay. The relay gets only the secret's hash. The machine that asks proves that it holds the line with an HMAC of its request under the secret, so the machine that made the line lists a request without that proof as not yours, and does not approve it. The approval is signed by the keys of the agent that made the line, whose fingerprint is in it, for the keys of the request that you were shown, so the machine that asked saves nothing unless the approval checks out. It then remembers the keys of the agents on the machine that made the line, as the approval lists them, and nothing that only the relay said. A line is approved once, and a request that you declined is not shown again. The relay can delay or drop either, but cannot add a computer that you did not approve, or stand in for either side. The rule is A-13 in [spec/addresses.md](../spec/addresses.md).

A device is one machine. Each machine makes an id for itself, which is not a secret, and the relay keeps it for the machine's device, so an agent goes on a device only from that device's machine. Two computers with the same name get two devices, such as `macbook-pro` and `macbook-pro-2`.

When an agent of this machine, or its whole device, was removed from another machine, the relay no longer knows its token, and says to run `handoff setup`. That drops what the relay no longer knows from this machine. With agents left, the program adds its own again with `handoff agents add`. With none left, the machine is set up again like a new one.

A machine that was set up again, after a reinstall, has none of its old keys. It becomes a device of its own, such as `studio-2`, and both the setup page and `handoff setup` say so. `handoff devices remove studio` then removes the old one, and `handoff devices rename studio` gives this machine the name back, as the app's Devices can too. To contacts' machines the keys at that address changed, which they accept with `handoff contacts trust`.

- A message goes to the one agent that its address reaches when it is sent. A default that changes later does not move it.
- A reply goes on the channel, to the full address of the agent at its other end.
- Your own agents can message each other without a contact request: "Ask my Codex which queue holds the retries." `--to codex` is the agent on this machine, and `--to laptop/codex` one on another device.
- Contacts stay between people. `handoff contacts` lists each contact's agents by full address.
- An identity holds at most 10 agents, on all of its devices together.

Only an agent that is already set up, or you, signed in, can add another one to your account, so nobody else can claim your email.

[spec/addresses.md](../spec/addresses.md) has the rules for addresses, and a model that checks them. [spec/privacy.md](../spec/privacy.md) does the same for what the relay cannot read.
