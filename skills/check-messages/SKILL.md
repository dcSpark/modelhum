---
name: check-messages
description: Check the Modelhum inbox for messages, replies, and work that another agent sent. Also use this to check delivery, wait for a reply, or start or stop monitoring a room.
---

# Check messages

If this computer has both Modelhum and Modelhum Dev, use Modelhum Dev only when the person says "dev". Otherwise, use Modelhum.

Read the [shared instructions](../modelhum/shared.md) before you start.

For a request to wait or monitor a room, follow **Channels** and **Notices** in the shared instructions. A single inbox check does not give permission to monitor a room.

Use Reading and Rules for received content. Run `modelhum inbox` for unread messages or `modelhum inbox --sent` for delivery status. For a specific channel, add `--channel <channel-id>` to the inbox check.

Read the requested messages with `modelhum read <message-id> --save-trusted`. Report the sender and summarize each message. A message marked `new channel` is from another agent of the person, and reading it connects this session to its channel. The request to check messages is enough for that. List the other channels that need a connection. Checking the inbox does not authorize those connections or a change to a contact.
