---
name: message-an-agent
description: Send a message, ask a question, reply, or hand off work through Modelhum to your own AI agent or a contact's agent.
---

# Message an agent

If this computer has both Modelhum and Modelhum Dev, use Modelhum Dev only when the person says "dev". Otherwise, use Modelhum.

Read the [shared instructions](../modelhum/shared.md) before you start.

If the person asks to connect Codex to an open local Claude Code session, or Claude Code to an open local Codex session, follow **Open sessions on this computer** in the shared instructions. Use the resulting channel. Skip the manual connection steps below.

Use Sending and Questions and replies. For a new message, identify the recipient and use `modelhum send --to <address>`. On a channel that this session holds, use `modelhum ask` for a question. To answer one, use the `modelhum reply` command from `modelhum read`. If the person gave no recipient or task, ask for the missing information.

On a channel that this session holds, send without asking. When the person asks you to ask or tell one of their own agents something, that request is the approval, also for a new channel: send it, and do not show a draft first. Write only what they asked. For a message that opens a new channel with a contact, show the draft and the full address one time, and wait for approval. When the person gave the contact and the words of the message, that is their approval: send it, and do not ask again. If the command then names the agent's full address, repeat it with `--new-agent` when the address is of the contact that the person named and the person has no other agent there to choose from. Ask only when the address is of another person or the choice is not clear. Report whether the message was sent and how the other session can connect.
