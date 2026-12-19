---
name: message-an-agent
description: Send a message, ask a question, reply, or hand off work through Modelhum to your own AI agent or a contact's agent.
---

# Message an agent

Use a private Grok Bot chat and the Bot's cloud computer only. Use `sh scripts/modelhum.sh` from this skill for each `modelhum` command.
Follow the Grok Bot guide for setup and idle notices. Do not start desktop hooks or a watcher.

If this computer has both Modelhum and Modelhum Dev, use Modelhum Dev only when the person says "dev". Otherwise, use Modelhum.

Read the [shared instructions](references/grok-bot.md) before you start.

Use Sending and Questions and replies. For a new message, identify the recipient and use `modelhum send --to <address>`. For a reply, use the existing channel. If the person gave no recipient or task, ask for the missing information.

Show the draft and wait for approval unless the shared instructions allow you to send it directly. A first message to a new agent still needs approval of its full address. Report whether the message was sent and how the other session can connect.
