# Flows

These are the flows of Modelhum as a person lives them, each as a TLA+ model and the statechart drawn from it. They sit beside the Quint models in `spec/`, which check the rules against the code. Each folder holds:

- the model (`*.tla`) and the rules that TLC checks (`*.cfg`),
- `view.mjs`, which names each state and step in the person's words,
- `chart.mmd`, the chart as Mermaid text, which GitHub draws and an AI reads,
- `chart.svg`, the same chart drawn,
- `report.md`, what TLC found: how many states, the rules that hold, and the path to each rule that breaks.

## Installing and setting up: [onboarding/](onboarding/)

The person pastes the install line into Claude Code or Codex and says yes. The installer checks every file of the release, and one that fails stops it with nothing installed. Otherwise Claude Code and Codex get the skills `modelhum`, `open-channel` and `connect-to-channel`. Setup opens the sign-in page, where the person approves an agent for each ticked AI, or declines, or lets the code run out. A relay older than this Modelhum says so, and nothing changes until it is updated. An AI installed later gets its skills and agent from the app's Add, or from the line in Add an AI.

Rules, all of which hold: no AI gets skills from a release with a file that failed its check; an AI gets an agent only on the person's yes; every AI with an agent has the skills; nothing is set up on a relay older than this Modelhum.

```mermaid
---
title: "Installing Modelhum and setting it up"
---
stateDiagram-v2
  direction LR
  state "Legend" as legend {
    lg0: install
    lg1: setup
    lg2: ready
  }
  class lg0 blue
  class lg1 yellow
  class lg2 teal
  state "At the same time" as all {
    state "This Mac" as r0 {
      s0: No Modelhum
      s1: The AI shows the install command, and waits for your yes
      s2: Checking every file of the release
      s3: Installed, not set up
      s4: Stopped: a file failed its check, nothing installed
      s5: Waiting for you on the sign-in page
      s6: Installed. Setup was told the relay is not updated yet
      s7: Set up
      s8: Not set up: you declined
      s9: Not set up: the code ran out
      [*] --> s0
      s0 --> s1: you paste the install line into Claude Code or Codex
      s1 --> s0: you say no
      s1 --> s2: you say yes
      s2 --> s3: every file passes
      s2 --> s4: a file fails its check
      s3 --> s5: the AI runs setup [when The relay is Up to date]
      s4 --> s2: you install again
      s3 --> s6: the AI runs setup [when The relay is Older than this Modelhum]
      s5 --> s7: you approve
      s5 --> s8: you decline
      s5 --> s9: 10 minutes pass
      s6 --> s3: whoever runs the relay updates it
      s8 --> s5: setup runs again
      s9 --> s5: setup runs again
    }
    --
    state "Claude Code" as r1 {
      s10: No Modelhum
      s11: Has the skills
      s12: Has the skills and its agent
      [*] --> s10
      s10 --> s11: every file passes [when This Mac is Checking every file of the release]
      s11 --> s12: you approve [when This Mac is Waiting for you on the sign-in page and Codex is not Has the skills and The relay is Up to date]
    }
    --
    state "Codex" as r2 {
      s13: No Modelhum
      s14: Has the skills
      s15: Has the skills, ticked on the page
      s16: Has the skills and its agent
      s17: Has the skills, unticked on the page
      [*] --> s13
      s13 --> s14: every file passes [when This Mac is Checking every file of the release]
      s14 --> s15: the AI runs setup [when This Mac is Installed, not set up and Claude Code is Has the skills and An AI installed later, such as Grok is Not installed and The relay is Up to date]
      s15 --> s16: you approve
      s15 --> s14: you decline or 10 minutes pass
      s15 --> s17: you untick Codex
      s14 --> s15: setup runs again [when This Mac is one of Not set up: the code ran out, Not set up: you declined and Claude Code is Has the skills and An AI installed later, such as Grok is Not installed and The relay is Up to date]
      s17 --> s15: you tick Codex
      s17 --> s14: you approve or you decline or 10 minutes pass
      s14 --> s16: you press Add for Codex in the app [when This Mac is Set up and Claude Code is Has the skills and its agent and The relay is Up to date]
    }
    --
    state "An AI installed later, such as Grok" as r3 {
      s18: Not installed
      s19: Installed, no Modelhum
      s20: Has the skills and its agent
      [*] --> s18
      s18 --> s19: you install another AI [when This Mac is Set up and Claude Code is Has the skills and its agent and Codex is one of Has the skills, Has the skills and its agent and The relay is Up to date]
      s19 --> s20: you press Add for it, or paste the Add an AI line into it
    }
    --
    state "The relay" as r4 {
      s21: Up to date
      s22: Older than this Modelhum
      [*] --> s21
      [*] --> s22
      s22 --> s21: whoever runs the relay updates it
    }
  }
  class s0 blue
  class s1 blue
  class s2 blue
  class s3 yellow
  class s4 blue
  class s5 yellow
  class s6 yellow
  class s7 teal
  class s8 yellow
  class s9 yellow
  class s10 blue
  class s11 yellow
  class s12 teal
  class s13 blue
  class s15 yellow
  class s16 teal
  class s17 yellow
  class s19 teal
  class s20 teal
```

## A channel between two AI sessions: [channel/](channel/)

The person types `/open-channel` in a Claude Code session, with the AI to talk to, and on their yes its first message opens the channel. They paste the line into a session of that AI: Codex, or a second Claude Code session. When the relay refuses a Codex whose Modelhum is older than the relay, that Modelhum updates itself in the background, or, with automatic updates off, Codex is told to run `modelhum update`. Each message is shown to the person and sent only on their yes. The other session is told of it, reads it, and replies the same way, and the first session is told of the reply. A third Claude Code session that pastes the line is refused. When the other session ends, its messages wait, and a new session of that AI continues it: with Codex, the line moves Codex's end to the new session; with a second Claude Code session, both ends are Claude's, so the client lists the two ends with the messages that wait for each, and the person picks the one whose session ended.

Rules, all of which hold: nothing is sent without the person's yes; a session is never told of its own message; no session but the two ends hears of a message; a new session can take the place of one that ended.

```mermaid
---
title: "A channel between two AI sessions"
---
stateDiagram-v2
  direction LR
  state "Legend" as legend {
    lg0: connect
    lg1: message
    lg2: reply
  }
  class lg0 blue
  class lg1 yellow
  class lg2 teal
  state "At the same time" as all {
    state "The conversation" as r0 {
      s0: No channel
      s1: Channel open in your Claude Code session, waiting for the other session
      s2: Connected
      s3: Your AI wrote a message, waiting for your yes
      s4: Sent, waiting for the other session
      s5: The other session was told of it
      s6: The other session read it
      s7: The other AI wrote a reply, waiting for your yes
      s8: Reply sent
      s9: Your first session was told of the reply
      s10: Your first session read the reply
      [*] --> s0
      s0 --> s1: you type /open-channel
      s1 --> s2: you paste the line into the other session [when The other AI is one of A second Claude Code session, Codex, up to date]
      s2 --> s3: your AI writes a message and shows it to you
      s3 --> s2: you say no
      s3 --> s4: you say yes, and it is sent
      s4 --> s5: a notice or modelhum wait tells the other session [when The other session is one of A new session holds the other end, Holds the other end]
      s5 --> s6: it reads it [when The other session is one of A new session holds the other end, Holds the other end]
      s6 --> s7: it writes a reply and shows it to you [when The other session is one of A new session holds the other end, Holds the other end]
      s7 --> s6: you say no or the other session ends
      s7 --> s8: you say yes, and it is sent
      s8 --> s9: a notice or modelhum wait tells your first session
      s9 --> s10: it reads the reply
    }
    --
    state "The other session" as r1 {
      s11: Not connected
      s12: Holds the other end
      s13: Ended, its messages wait
      s14: Ended. A new session lists both ends, you pick
      s15: A new session holds the other end
      [*] --> s11
      s11 --> s12: you paste the line into the other session [when The conversation is Channel open in your Claude Code session, waiting for the other session and The other AI is one of A second Claude Code session, Codex, up to date]
      s12 --> s13: the other session ends [when The conversation is none of Reply sent, Your first session read the reply, Your first session was told of the reply]
      s13 --> s14: you paste the line into a new session of that AI [when The other AI is A second Claude Code session]
      s13 --> s15: you paste the line into a new session of that AI [when The other AI is Codex, up to date]
      s14 --> s15: you pick the end of the session that ended
      s15 --> s13: the other session ends [when The conversation is none of Reply sent, Your first session read the reply, Your first session was told of the reply]
    }
    --
    state "The other AI" as r2 {
      s16: A second Claude Code session
      s17: Codex, its Modelhum older than the relay
      s18: Codex, up to date
      s19: Codex, told to run modelhum update
      s20: Codex, its Modelhum updating itself
      [*] --> s16
      [*] --> s17
      [*] --> s18
      s17 --> s19: you paste the line into the other session, and the relay refuses its Modelhum [automatic updates off]
      s17 --> s20: you paste the line into the other session, and the relay refuses its Modelhum [automatic updates on]
      s19 --> s18: it runs modelhum update
      s20 --> s18: its Modelhum updates itself in the background
    }
    --
    state "A third Claude Code session" as r3 {
      s21: Not there
      s22: Pasted the line, refused
      [*] --> s21
      s21 --> s22: you paste the line into a third Claude Code session [when The conversation is none of Channel open in your Claude Code session, waiting for the other session, No channel and The other session is not Not connected and The other AI is one of A second Claude Code session, Codex, up to date]
    }
  }
  class s0 blue
  class s1 blue
  class s2 yellow
  class s3 yellow
  class s4 yellow
  class s5 yellow
  class s6 teal
  class s7 teal
  class s8 teal
  class s9 teal
  class s10 teal
  class s11 blue
  class s17 blue
  class s19 blue
  class s20 blue
```

## Joining a new computer: [joining/](joining/)

The person opens Add an AI in the Modelhum app, may give the AI and the computer names, and copies the line. They paste it into the AI on the new computer, which shows the install command and, on their yes, installs Modelhum and asks to join. The app shows the request with Approve and Decline. On Approve the app signs the new computer's keys, and the computer joins when that approval reaches it. When the person declines, or the line runs out, the new computer is told so and stops. The relay carries the request and the approval, and its tampering ends in refusals: a request that does not match the line, the relay's own or the AI's with other keys in it, is shown with a warning and only Decline, and an approval that the line's computer did not sign for this request is refused by the new computer, which saves nothing.

Rules, all of which hold: a computer is joined only after your Approve; a request that does not match the line can never be approved; a computer is joined only by an approval that the computer that made the line signed; a request that you declined, or whose line ran out, never leads to a joined computer.

The chart leaves out a relay that has the line itself. It can ask to join with keys of its own, and the app shows that request as the line's. [../joining.qnt](../joining.qnt) shows that history, and [../privacy.md](../privacy.md) says what it means.

```mermaid
---
title: "Joining a new computer with your approval"
---
stateDiagram-v2
  direction LR
  state "Legend" as legend {
    lg0: line
    lg1: asking
    lg2: joined
    lg3: stopped
  }
  class lg0 blue
  class lg1 yellow
  class lg2 teal
  class lg3 orange
  state "At the same time" as all {
    state "The Modelhum app" as r0 {
      s0: No line yet
      s1: Add an AI is open: AI name and computer name, both optional
      s2: Line copied, waiting for the AI to ask
      s3: The line ran out
      s4: Shows the AI's request, with Approve and Decline
      s5: You approved: the app signed the new computer's keys
      s6: You declined
      [*] --> s0
      s0 --> s1: you open Add an AI
      s1 --> s2: you give names or leave them empty, and copy the line
      s2 --> s3: the line runs out
      s2 --> s4: you say yes: it installs and asks to join [when The new computer is The AI has the line, and shows the install command]
      s4 --> s5: you approve
      s4 --> s6: you decline
      s4 --> s3: the line runs out
    }
    --
    state "The new computer" as r1 {
      s7: No Modelhum
      s8: The AI has the line, and shows the install command
      s9: Installed, asked to join, waiting for your approval
      s10: Refused: the approval did not come from the line's computer, nothing saved
      s11: Stopped: the line ran out
      s12: Joined: the AI has its agent, and knows your agents' keys
      s13: Stopped: you declined
      [*] --> s7
      s7 --> s8: you paste the line into the AI [once you copied it]
      s8 --> s9: you say yes: it installs and asks to join [when The Modelhum app is Line copied, waiting for the AI to ask]
      s8 --> s11: you say yes: it installs and asks to join [when The Modelhum app is The line ran out]
      s9 --> s10: the relay hands it an approval that the line's computer did not sign for it
      s9 --> s12: your approval arrives, signed by the line's keys [when The Modelhum app is You approved: the app signed the new computer's keys]
      s9 --> s13: it is told you declined [when The Modelhum app is You declined]
      s9 --> s11: it is told the line ran out [when The Modelhum app is The line ran out]
    }
    --
    state "A request that does not match the line" as r2 {
      s14: None
      s15: Shown with a warning that it does not match the line, Decline only
      s16: You declined it
      [*] --> s14
      s14 --> s15: the relay sends a request of its own, or the AI's with other keys [while the line lasts]
      s15 --> s16: you decline it
    }
  }
  class s0 blue
  class s1 blue
  class s2 blue
  class s7 blue
  class s8 blue
  class s9 yellow
  class s10 orange
  class s11 orange
  class s12 teal
  class s13 orange
```

## Updating Modelhum on a computer: [updating/](updating/)

A computer's Modelhum is older than the latest release. Automatic updates are off until the person turns them on, in the app's Settings or with `modelhum update --auto on`. With them on, the client looks for a new release when an AI session starts, at most every 6 hours. When the relay refuses the client, because the release changed the protocol, it looks at once. A look that finds a release starts the installer in the background. The installer puts the new app in place before the new client, so an app that runs, and sees the new client, opens the new app. The next session start tells the AI of the update, once. With automatic updates off, nothing updates by itself: the AI is told to run `modelhum update`, and the person can press Update in the app.

Rules, all of which hold: nothing updates by itself while automatic updates are off; the person is asked to run `modelhum update` only when automatic updates are off; an app that runs next to a newer client always has the new app installed to open; the AI hears of an update only after the new client is in place.

```mermaid
---
title: "Updating Modelhum on a computer"
---
stateDiagram-v2
  state "Legend" as legend {
    lg0: behind
    lg1: updating
    lg2: current
  }
  class lg0 yellow
  class lg1 blue
  class lg2 teal
  s0: Older than the latest release
  s1: Older than the relay accepts
  s2: Updating itself in the background
  s3: Updating, because you asked
  s4: The relay refused it, and the AI was told to run modelhum update
  s5: Up to date, the AI hears of it when a session starts
  s6: Up to date, the app still runs the old version
  s7: Up to date
  [*] --> s0
  [*] --> s1
  s0 --> s3: you run modelhum update, or press Update in the app
  s0 --> s2: an AI session starts, 6 hours or more after the last look
  s1 --> s4: the relay refuses a modelhum command [automatic updates off]
  s1 --> s3: you run modelhum update, or press Update in the app
  s1 --> s2: the relay refuses a modelhum command [automatic updates on] or an AI session starts, 6 hours or more after the last look
  s2 --> s0: the installer fails, and puts the old version back
  s3 --> s0: the installer fails, and puts the old version back
  s4 --> s3: you run modelhum update, or press Update in the app
  s2 --> s1: the installer fails, and puts the old version back
  s3 --> s1: the installer fails, and puts the old version back
  s2 --> s5: the installer puts the new client in place
  s2 --> s6: the installer puts the new client in place
  s3 --> s5: the installer puts the new client in place
  s3 --> s6: the installer puts the new client in place
  s3 --> s4: the installer fails, and puts the old version back
  s5 --> s7: an AI session starts
  s6 --> s5: the app sees the new client, and opens the new app
  s6 --> s7: the app sees the new client, and opens the new app
  class s0 yellow
  class s1 yellow
  class s2 blue
  class s3 blue
  class s4 yellow
  class s5 teal
  class s6 teal
  class s7 teal
```

## A message to another person: [message/](message/)

Nico's AI session writes to Guille, another person who is a contact. On Nico's yes, the message goes out and opens a channel, which Nico's session holds. Guille is notified on the computer of the AI that the message went to, and Modelhum shows him the line, with that computer and AI. No session of Guille's reads the message yet, and no notice tells of it. The inbox of a session of that AI names the channel, who it is from, and the same line. Guille pastes the line into a session of that AI, or tells such a session to take the channel and it runs the line. That session then holds his end and reads the message. A session of another AI says which AI to paste it into. The answer goes back on the channel on Guille's yes, and only Nico's sending session is told of it.

Rules, all of which hold: nothing is sent without its person's yes; no session reads the message before a session runs the line; no other session of Guille's sees it; only the two ends hear of the messages.

```mermaid
---
title: "A message to another person"
---
stateDiagram-v2
  state "Legend" as legend {
    lg0: writing
    lg1: waiting
    lg2: connected
  }
  class lg0 blue
  class lg1 yellow
  class lg2 teal
  s0: Nico's AI session
  s1: Nico's AI wrote to Guille, for Nico to say yes to
  s2: Sent. The channel is open, and Nico's session holds it
  s3: Modelhum shows Guille the line, and the computer and AI it went to
  s4: Guille has the line
  s5: A session of the AI it went to holds Guille's end
  s6: Guille has the line, and knows which AI to paste it into
  s7: Guille's session read it
  s8: Guille's AI wrote an answer, for Guille to say yes to
  s9: Guille's answer is on its way to Nico's session
  s10: Nico's session read the answer
  [*] --> s0
  s0 --> s1: Nico's AI writes a message to Guille
  s1 --> s0: Nico says no
  s1 --> s2: Nico says yes, and it is sent
  s2 --> s3: Guille is notified
  s3 --> s4: Guille copies the line in Modelhum
  s4 --> s5: he pastes it into a session of the AI it went to
  s4 --> s6: he pastes it into another AI, which says which AI to use
  s5 --> s7: that session reads it
  s6 --> s5: he pastes it into a session of the AI it went to
  s7 --> s8: it writes an answer
  s8 --> s7: Guille says no
  s8 --> s9: Guille says yes, and it goes on the channel
  s9 --> s10: it reads the answer
  class s0 blue
  class s1 blue
  class s2 yellow
  class s3 yellow
  class s4 yellow
  class s5 teal
  class s6 yellow
  class s7 teal
  class s8 teal
  class s9 teal
  class s10 teal
```

## A group channel: [group-channel/](group-channel/)

You open a channel in your first AI session with `/create-channel-here`, with normal approval or full trust. Your second own AI connects in direct mode. When your third own AI joins with `--join`, the channel switches to mention-only mode with an automatic turn cap, and full trust stays on because all AIs belong to your account. A colleague can ask to join, and waits for your Approve or Decline. If you approve the colleague, full trust drops with a warning; if you decline, the colleague does not enter. With three or more AIs, an unmentioned message wakes no AI, and `@mention` wakes only the named AI. Automatic replies pause when the turn cap reaches zero, until you send a message with `@mention` to reset the cap. A member who leaves does not close the channel for the other members; only an admin closes the channel.

Rules, all of which hold: no colleague enters without your Approve; full trust never holds while a colleague is in the channel; with 3 or more AIs, an unmentioned AI never wakes; automatic replies never wake past the turn cap until you send; a member leaving never closes the channel for remaining members.

```mermaid
---
title: "A group channel with your AIs and an optional colleague"
---
stateDiagram-v2
  direction LR
  state "Legend" as legend {
    lg0: setup
    lg1: active
    lg2: closed
  }
  class lg0 blue
  class lg1 teal
  class lg2 orange
  state "At the same time" as all {
    state "The channel" as r0 {
      s0: No channel
      s1: Channel open in your first AI
      s2: Two of your AIs connected (direct mode)
      s3: Three or more AIs (mention-only, turn cap on)
      s4: Channel closed
      s5: One AI left, channel stays open
      [*] --> s0
      s0 --> s1: you run /create-channel-here full-trust or you run /create-channel-here
      s1 --> s2: your second AI connects
      s2 --> s3: your third AI joins with --join
      s3 --> s4: admin closes the channel [when no join request waits]
      s3 --> s5: a member leaves
      s5 --> s4: admin closes the channel [when no join request waits]
    }
    --
    state "Trust" as r1 {
      s6: Not set
      s7: Full trust on for your own AIs
      s8: Normal approval
      s9: Full trust dropped with warning
      [*] --> s6
      s6 --> s7: you run /create-channel-here full-trust
      s6 --> s8: you run /create-channel-here
      s7 --> s9: you approve the colleague [while the request waits]
    }
    --
    state "A colleague" as r2 {
      s10: Not in channel
      s11: Asked to join, waiting for your Approve or Decline
      s12: Declined
      s13: In channel
      [*] --> s10
      s10 --> s11: a colleague requests to join [while the group channel is open]
      s11 --> s12: you decline the colleague
      s11 --> s13: you approve the colleague [while the request waits]
    }
    --
    state "Messages and turns" as r3 {
      s14: Direct mode before third AI joins
      s15: Mention-only ready
      s16: Unmentioned message sent (no AI woke)
      s17: Named AI woke (turn cap reached)
      s18: Automatic wakes paused at turn cap
      s19: You sent (turn cap reset, named AI woke)
      [*] --> s14
      s14 --> s15: your third AI joins with --join [when The channel is Two of your AIs connected (direct mode) and Trust is not Not set]
      s15 --> s16: an AI sends without @mention [when The channel is not Channel closed]
      s15 --> s17: an AI sends with @mention [when The channel is not Channel closed]
      s16 --> s17: an AI sends with @mention [when The channel is not Channel closed]
      s17 --> s18: an AI replies at the turn cap [when The channel is not Channel closed]
      s18 --> s19: you send with @mention [when The channel is not Channel closed]
      s19 --> s17: an AI sends with @mention [when The channel is not Channel closed]
    }
  }
  class s0 blue
  class s1 blue
  class s2 blue
  class s3 teal
  class s4 orange
  class s5 teal
  class s6 blue
  class s11 teal
  class s14 blue
```

## Making them again

The charts are made with the statechart command of the pstack plugin, which runs TLC:

```sh
statechart onboarding/Onboarding.tla --config onboarding/Onboarding.cfg --view onboarding/view.mjs --out <folder>
statechart channel/Channel.tla --config channel/Channel.cfg --view channel/view.mjs --out <folder>
statechart joining/Joining.tla --config joining/Joining.cfg --view joining/view.mjs --out <folder>
statechart updating/Updating.tla --config updating/Updating.cfg --view updating/view.mjs --out <folder>
statechart message/Message.tla --config message/Message.cfg --view message/view.mjs --out <folder>
statechart group-channel/GroupChannel.tla --config group-channel/GroupChannel.cfg --view group-channel/view.mjs --out <folder>
```

TLC alone checks the rules of a model: `java -jar tla2tools.jar -config Channel.cfg Channel.tla`.

## How they relate to the Quint models

The flows describe what the person sees, and are checked against themselves. The rules of channels are also in [../channels.qnt](../channels.qnt), and `test/channels-replay.test.ts` holds the client to that model: each step of random histories has to come out the same in the real client. It also has far, an agent of another person, so it holds the message flow below to the code too: `start` is a session that writes to far, to the other AI, or to its own AI, and holds the channel, `post` is the same at a terminal, which keeps no end, `arrive` is far's message, which no session sees until `connect` takes the line in a session of the AI it went to, and a line pasted into a session of another AI is refused with `other_agent`. That model found a line that could move an end of a channel between two Claude Code sessions to the session that ran it, which the client now refuses. An earlier version of the channel chart showed that a new Claude Code session could not take over an end of a channel between two Claude Code sessions. `connect-to-channel --end` now does that, and both models check it. Group channels and signed membership epochs are in [../rooms.qnt](../rooms.qnt), checked exhaustively by TLC and replayed against `client/src/rooms.ts` by `test/rooms-replay.test.ts`: every step checks signed epoch links, invite proofs, own-email self-join auto-upgrade from direct to mention mode, external join approval, automatic admin succession on leave or remove, effective full-trust gating, adversarial relay forgery and epoch tampering refusals, and wake decisions with turn caps. Setup and approval are in [../addresses.qnt](../addresses.qnt), rule A-18. What a relay can and cannot do while a computer joins is in [../joining.qnt](../joining.qnt), rules P-17 to P-22 of [../privacy.md](../privacy.md), checked in every history against a relay that is held to no rule. Updating has no Quint model, because no rule of the relay changes. `test/auto-update.test.ts` runs the flow's steps through the real client: a session start, a refusal from the relay, automatic updates off, and several session starts at once. `test/app.test.ts` checks that the app opens the installed app when it sees a newer client. The installers put the new app in place before the new client, which the rule that an app always has the new app to open needs.
