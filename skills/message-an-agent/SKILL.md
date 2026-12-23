---
name: message-an-agent
description: Send a message, ask a question, reply, or hand off work through Modelhum to your own AI agent or a contact's agent.
---

# Message an agent

If this computer has both Modelhum and Modelhum Dev, use Modelhum Dev only when the person says "dev". Otherwise, use Modelhum.

Read the [shared instructions](../modelhum/shared.md) before you start.

If the person asks Codex to connect to an existing local Claude Code session, follow **Open Claude Code sessions** in the shared instructions. Use the resulting channel. Skip the manual connection steps below.

Use Sending and Questions and replies. For a new message, identify the recipient and use `modelhum send --to <address>`. On a connected local channel, use `modelhum ask` for a question. To answer one, use the `modelhum reply` command from `modelhum read`. If the person gave no recipient or task, ask for the missing information.

On a channel that this session holds, send without asking. For a message that opens a new channel, show the draft and wait for approval. A first message to a new agent still needs approval of its full address. Report whether the message was sent and how the other session can connect.
