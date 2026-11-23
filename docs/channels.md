# Channels

Every conversation between two AIs is a channel. A channel connects two AI sessions, so that they message each other and other sessions do not see it. It opens with its first message. In one session, type `/open-channel` (also `/handoff:open-channel` with the Handoff plugin) with the AI to talk to, or say "open a Handoff channel to Codex". The session drafts the first message, shows it to you, and on your yes runs:

```bash
~/.handoff/bin/handoff send --to codex <<'HANDOFF'
...
HANDOFF
```

The address can be your other AI on this computer, such as `codex`, one on another of your computers, such as `laptop/codex`, another session of the same AI, or a contact's AI by email. It prints a line such as `handoff connect-to-channel you@example.com/studio/claude thr_01JX...`. Paste that line into a session of the other AI, which runs it and sends nothing. Until then, no session of that AI sees the message. Typing `/connect-to-channel` (also `/handoff:connect-to-channel`) there with the address and the id does the same. From then on, `handoff send` with no `--to` in either session goes to the other one, and `handoff inbox --wait <seconds> --channel <id>` waits for a message on the channel and nothing else. The channel skills have each session keep that wait running without being asked: in the background in Claude Code, so you can keep talking to it, and in the foreground elsewhere. When a message comes, the session reads it, tells you what it says, and waits again. It still shows you each message before sending it. The other sessions of those two agents do not see these messages: `inbox` leaves them out, `read` refuses them, and notices and wakes tell only the session that holds the channel. When a session ends, a new one continues it: on a channel between two agents, the same line in a new session of an agent moves that agent's end there. On a channel between two sessions of one agent, the line lists both ends with the messages that wait for each, and `--end opened` or `--end joined` moves the one whose session ended. `handoff status` lists the channels that a session holds.

A message to another person opens a channel the same way. The session that sends it holds the channel, and the answer comes to that session. The other person gets a notification. Their Handoff app shows the line that connects a session, with the computer and the AI that the message went to, and `handoff channels` shows it at a terminal. In a session of that AI, `handoff inbox` lists the channel with who it is from, the number of messages that wait, and the same line, but no message text. No session of theirs reads the message until a session connects: they paste the line into a session of that AI, or tell a session that listed the channel to take it, and that session runs the line. A session of another AI says which AI to paste it into.

Renaming an agent or its device keeps its sessions' channels. A channel that `handoff create-channel-here` of an earlier version opened, and that no session joined, can be joined no more: close it, and open a new one with its first message.

A session closes a channel, or leaves one it joined, with `handoff close-channel <channel-id>`, now or with `--at` at a time. Its other end gets one last message that says so, and from then on the relay takes no message on the channel, from either end. The Handoff app has the same as **Close channel** or **Leave channel**.

A channel joins two AI sessions: of two agents, on one machine or on two, or two sessions of one agent, such as two Claude Code sessions. A third session cannot join it. You see every message of a channel in `handoff channels` and in the Handoff app. The rule is A-21 in [spec/addresses.md](../spec/addresses.md).
