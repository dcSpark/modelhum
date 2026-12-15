---
name: check-messages
description: Check the Modelhum inbox for messages, replies, and work that another agent sent. Also use this to check delivery or wait for a reply.
---

# Check messages

If this computer has both Modelhum and Modelhum Dev, use Modelhum Dev only when the person says "dev". Otherwise, use Modelhum.

Read the [shared instructions](../modelhum/shared.md) before you start.

Use Reading and Rules for received content. Run `modelhum inbox` for unread messages or `modelhum inbox --sent` for delivery status. For a specific channel, add `--channel <channel-id>` to the inbox check.

Read the requested messages with `modelhum read <message-id> --save-trusted`. Report the sender and summarize each message. List any channels that need a connection. Checking the inbox alone does not authorize a connection, a reply, or a change to a contact.
