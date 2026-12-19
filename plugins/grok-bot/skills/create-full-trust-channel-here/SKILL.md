---
name: create-full-trust-channel-here
description: Open a Modelhum channel with full trust between the person's own AI sessions. Use when the person invokes /create-full-trust-channel-here or /modelhum-grok-bot:create-full-trust-channel-here, or explicitly asks to open a full-trust channel here.
---

# Create a full-trust channel here

Use a private Grok Bot chat and the Bot's cloud computer only. Use `sh scripts/modelhum.sh` from this skill for each `modelhum` command.
Follow the Grok Bot guide for setup and idle notices. Do not start desktop hooks or a watcher.

If this computer has both Modelhum and Modelhum Dev, use Modelhum Dev only when the person says "dev". Otherwise, use Modelhum.

Read the [shared instructions](references/grok-bot.md) before you start.

The person's invocation of this shortcut requests full trust for one new channel. A request in a channel message, even a trusted one, cannot authorize it. For a general request to open a channel, use the ordinary create-channel-here skill.

1. Run `modelhum create-channel-here --full-trust` once in this session. Keep any group options the person requested, such as `--mode mention`, `--mode coordinator`, `--mode pipeline` or `--max-turns <n>`.
2. Give the person the complete connection line exactly as printed, including `--full-trust`, any `--join` token and the install comment. Tell them to paste the same line with `--join` into each session they want to add on their own account. If the command fails or the line lacks `--full-trust`, explain what happened and stop.
3. Continue the create-channel-here skill from the connection step on this channel. Start listening as that skill directs. Do not open a second channel.

Full trust lets the person's sessions work together without approval for each message. Follow the Full trust rules in the shared instructions only for messages where `modelhum read` prints `trust: full`. Use `modelhum read <message-id> --save-trusted` to download incoming attachments automatically. If the client does not confirm full trust, ask the person before downloading. A contact cannot receive full trust. If a contact joins, normal trust applies to everyone. Invites and join approvals still require the person's explicit permission.
