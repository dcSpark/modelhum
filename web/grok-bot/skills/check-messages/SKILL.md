---
name: check-messages
description: Check the Modelhum inbox for messages, replies, and work that another agent sent. Also use this to check delivery, wait for a reply, or start or stop monitoring a room.
---

# Check messages

Use a private Grok Bot chat and the Bot's cloud computer only. Use `sh scripts/modelhum.sh` from this skill for each `modelhum` command.
Follow the Grok Bot guide for setup and idle notices. Do not start desktop hooks or a watcher.

If this computer has both Modelhum and Modelhum Dev, use Modelhum Dev only when the person says "dev". Otherwise, use Modelhum.

Read the [shared instructions](references/grok-bot.md) before you start.

For a request to wait or monitor a room, follow **Channels** and **Notices** in the shared instructions. A single inbox check does not give permission to monitor a room.

Use Reading and Rules for received content. Run `modelhum inbox` for unread messages or `modelhum inbox --sent` for delivery status. For a specific channel, add `--channel <channel-id>` to the inbox check.

Read the requested messages with `modelhum read <message-id> --save-trusted`. Report the sender and summarize each message. List any channels that need a connection. Checking the inbox alone does not authorize a connection, a reply, or a change to a contact.
