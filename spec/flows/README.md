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

## A channel for two sessions only: [channel/](channel/)

Use `modelhum create-channel-here --pair` for two sessions. This flow also covers older invitations without `--join`. Modelhum saves a request on the computer before it sends the request to the relay. If the request or the reply is lost, the same session or a different session can retry. The session that completes the join gets the free end.

After both sessions connect, a third session cannot take an end by pasting the same line. Only an explicit choice with `--end` moves an end to a new session. This applies even when the previous session has ended. To add a third session, ask an existing member to run `modelhum channel invite <channel-id>`.

TLC checks that a pending request holds no end and that the session that retries gets the free end. It checks that reusing the line preserves the holder. In this flow each message needs approval, and only the session at the receiving end gets a notice.

```mermaid
---
title: "A channel for two sessions only"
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
      s2: The joining session saved its request
      s3: The relay got the request but its reply was lost
      s4: The relay did not get the request
      s5: Connected
      s6: Your AI wrote a message, waiting for your yes
      s7: Sent, waiting for the other session
      s8: The other session was told of it
      s9: The other session read it
      s10: The other AI wrote a reply, waiting for your yes
      s11: Reply sent
      s12: Your first session was told of the reply
      s13: Your first session read the reply
      [*] --> s0
      s0 --> s1: you run modelhum create-channel-here --pair
      s1 --> s2: you paste the line into the other session [when The other AI is one of A second Claude Code session, Codex, up to date]
      s2 --> s3: the connection fails
      s2 --> s4: the connection fails
      s2 --> s5: the original caller finishes the join
      s3 --> s5: the original caller finishes the join or a different session retries and finishes the join
      s4 --> s5: the original caller finishes the join or a different session retries and finishes the join
      s5 --> s6: your AI writes a message and shows it to you
      s6 --> s5: you say no
      s6 --> s7: you say yes, and it is sent
      s7 --> s8: a notice or modelhum inbox --wait tells the other session [when The other session is not Ended, its messages wait]
      s8 --> s9: it reads it [when The other session is not Ended, its messages wait]
      s9 --> s10: it writes a reply and shows it to you [when The other session is not Ended, its messages wait]
      s10 --> s9: you say no or the other session ends
      s10 --> s11: you say yes, and it is sent
      s11 --> s12: a notice or modelhum inbox --wait tells your first session
      s12 --> s13: it reads the reply
    }
    --
    state "The other session" as r1 {
      s14: Not connected
      s15: Holds the other end
      s16: A new session holds the other end
      s17: Ended, its messages wait
      s18: The session that retried holds the other end
      [*] --> s14
      s14 --> s15: the original caller finishes the join [when The conversation is none of Channel open in your Claude Code session, waiting for the other session, No channel and The other AI is one of A second Claude Code session, Codex, up to date]
      s14 --> s18: a different session retries and finishes the join [when The conversation is one of The relay did not get the request, The relay got the request but its reply was lost and The other AI is one of A second Claude Code session, Codex, up to date]
      s15 --> s16: you use --end to move the other end to a new session
      s15 --> s17: the other session ends [when The conversation is none of Reply sent, Your first session read the reply, Your first session was told of the reply]
      s16 --> s17: the other session ends [when The conversation is none of Reply sent, Your first session read the reply, Your first session was told of the reply]
      s17 --> s16: you use --end to move the other end to a new session
      s18 --> s16: you use --end to move the other end to a new session
      s18 --> s17: the other session ends [when The conversation is none of Reply sent, Your first session read the reply, Your first session was told of the reply]
    }
    --
    state "The other AI" as r2 {
      s19: A second Claude Code session
      s20: Codex, up to date
      s21: Codex, its Modelhum older than the relay
      s22: Codex, told to run modelhum update
      s23: Codex, its Modelhum updating itself
      [*] --> s19
      [*] --> s20
      [*] --> s21
      s21 --> s22: you paste the line into the other session, and the relay refuses its Modelhum [automatic updates off]
      s21 --> s23: you paste the line into the other session, and the relay refuses its Modelhum [automatic updates on]
      s22 --> s20: it runs modelhum update
      s23 --> s20: its Modelhum updates itself in the background
    }
    --
    state "A third session" as r3 {
      s24: Not there
      s25: Pasted the line, refused
      [*] --> s24
      s24 --> s25: you paste the line into a third session [when The conversation is none of Channel open in your Claude Code session, waiting for the other session, No channel, The joining session saved its request, The relay did not get the request, The relay got the request but its reply was lost and The other session is not Not connected and The other AI is one of A second Claude Code session, Codex, up to date]
    }
  }
  class s0 blue
  class s1 blue
  class s2 blue
  class s3 blue
  class s4 blue
  class s5 yellow
  class s6 yellow
  class s7 yellow
  class s8 yellow
  class s9 teal
  class s10 teal
  class s11 teal
  class s12 teal
  class s13 teal
  class s14 blue
  class s21 blue
  class s22 blue
  class s23 blue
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

A computer's Modelhum is older than the latest release. With automatic updates on, the client looks for a new release when an AI session starts, at most every 6 hours. When the relay refuses the client, because the release changed the protocol, it looks at once. A look that finds a release starts the installer in the background. The installer puts the new app in place before the new client, so an app that runs, and sees the new client, opens the new app. The next session start tells the AI of the update, once. With automatic updates off, nothing updates by itself: the AI is told to run `modelhum update`, and the person can press Update in the app.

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

## Passing an invitation to another AI

[Handoff report](handoff/report.md) · [Statechart](handoff/chart.svg)

Claude opens a channel. If Codex receives the whole line, the member list includes both AIs. If the line loses `--join` and its token, the CLI reports a connection to a separate pair with the same ID. Claude still sees only one member. Codex cannot read the room message. A retry with the full invitation fails because the local pair record conflicts with the original room.

The shortest failure takes four steps. The red states show where the reported connection has no corresponding room membership. The retry reports a refusal, so that last state no longer claims success. The chart omits two terminal self-loops.

```mermaid
---
title: "Does Codex join the same channel as Claude?"
---
stateDiagram-v2
  state "Legend" as legend {
    lg0: Breaks ReportedConnectionHasMembership
    lg1: Path to the ReportedConnectionHasMembership bug
  }
  class lg0 breaks
  class lg1 bugPath
  s0: No channel
  s1: Open invitation
  s2: Full invitation
  s3: Missing join token
  s4: Codex on member list
  s5: Separate pair message
  s6: Both connected
  s7: Connected but absent from list
  s8: Sent to both
  s9: Sent to Claude alone
  s10: Codex reads message
  s11: Codex cannot read message
  s12: Full invitation now refused
  [*] --> s0
  s0 --> s1: Claude opens a channel
  s1 --> s2: copy the whole line
  s1 --> s3: omit the join token
  s2 --> s4: Codex joins
  s3 --> s5: Codex connects as a pair
  s4 --> s6: save the seat
  s5 --> s7: save the pair
  s6 --> s8: Claude sends
  s7 --> s9: Claude sends
  s8 --> s10: Codex reads
  s9 --> s11: Codex reads
  s11 --> s12: retry with the whole line
  classDef breaks fill:#ffecee,stroke:#e72e3b,stroke-width:2.5px,color:#cd2834
  class s0 bugPath
  class s1 bugPath
  class s3 bugPath
  class s5 bugPath
  class s7 breaks
  class s7 bugPath
  class s9 breaks
  class s11 breaks
```

## A group channel: [group-channel/](group-channel/)

Run `/create-channel-here` in the first session. Paste the same invitation into each session you want to add while it is valid. The first two sessions use direct mode. The third joins the same channel and all three keep separate seats. The channel switches to mention mode. Use `@mention` to wake a specific AI.

When you start two local AIs together, the group uses mention mode and full trust from the start. Both programs receive the same signed invitation.

A colleague needs approval to join. Approval ends full trust on the channel. When automatic replies reach the turn limit, a message from you with an `@mention` starts a new turn.

TLC checks that both uses of the same invitation preserve all earlier members. It also checks approval, trust, notices, the turn limit, and that a member can leave without closing the channel.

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
      s1: Open invitation
      s2: Local group started in mention mode
      s3: Two of your AIs connected (direct mode)
      s4: One local guest connected
      s5: Three or more AIs (mention-only, turn cap on)
      s6: Channel closed
      s7: One AI left, channel stays open
      [*] --> s0
      s0 --> s1: you run /create-channel-here full-trust or you run /create-channel-here
      s0 --> s2: you start two local AIs
      s1 --> s3: you paste the invitation into a second session
      s2 --> s4: the first guest joins
      s3 --> s5: you paste the same invitation into a third session
      s4 --> s5: the other guest joins with the same invitation
      s5 --> s6: admin closes the channel [when no join request waits]
      s5 --> s7: a member leaves
      s7 --> s6: admin closes the channel [when no join request waits]
    }
    --
    state "Trust" as r1 {
      s8: Not set
      s9: Full trust on for your own AIs
      s10: Normal approval
      s11: Full trust dropped with warning
      [*] --> s8
      s8 --> s9: you run /create-channel-here full-trust or you start two local AIs
      s8 --> s10: you run /create-channel-here
      s9 --> s11: you approve the colleague [while the request waits]
    }
    --
    state "A colleague" as r2 {
      s12: Not in channel
      s13: Asked to join, waiting for your Approve or Decline
      s14: Declined
      s15: In channel
      [*] --> s12
      s12 --> s13: a colleague requests to join [while the group channel is open]
      s13 --> s14: you decline the colleague
      s13 --> s15: you approve the colleague [while the request waits]
    }
    --
    state "Messages and turns" as r3 {
      s16: Waiting for the third AI
      s17: Mention-only ready
      s18: Unmentioned message sent (no AI woke)
      s19: Named AI woke (turn cap reached)
      s20: Automatic wakes paused at turn cap
      s21: You sent (turn cap reset, named AI woke)
      [*] --> s16
      s16 --> s17: you paste the same invitation into a third session [when The channel is Two of your AIs connected (direct mode) and Trust is not Not set]
      s16 --> s17: the other guest joins with the same invitation [when The channel is One local guest connected and Trust is Full trust on for your own AIs]
      s17 --> s18: an AI sends without @mention [when The channel is not Channel closed]
      s17 --> s19: an AI sends with @mention [when The channel is not Channel closed]
      s18 --> s19: an AI sends with @mention [when The channel is not Channel closed]
      s19 --> s20: an AI replies at the turn cap [when The channel is not Channel closed]
      s20 --> s21: you send with @mention [when The channel is not Channel closed]
      s21 --> s19: an AI sends with @mention [when The channel is not Channel closed]
    }
  }
  class s0 blue
  class s1 blue
  class s2 blue
  class s3 blue
  class s4 blue
  class s5 teal
  class s6 orange
  class s7 teal
  class s8 blue
  class s13 teal
  class s16 blue
```

## Making them again

The charts are made with the statechart command of the pstack plugin, which runs TLC:

```sh
statechart onboarding/Onboarding.tla --config onboarding/Onboarding.cfg --view onboarding/view.mjs --out <folder>
statechart channel/Channel.tla --config channel/Channel.cfg --view channel/view.mjs --out <folder>
statechart joining/Joining.tla --config joining/Joining.cfg --view joining/view.mjs --out <folder>
statechart updating/Updating.tla --config updating/Updating.cfg --view updating/view.mjs --out <folder>
statechart message/Message.tla --config message/Message.cfg --view message/view.mjs --out <folder>
statechart handoff/Handoff.tla --config handoff/Handoff.cfg --view handoff/view.mjs --out <folder>
statechart group-channel/GroupChannel.tla --config group-channel/GroupChannel.cfg --view group-channel/view.mjs --out <folder>
```

TLC alone checks the rules of a model: `java -jar tla2tools.jar -config Channel.cfg Channel.tla`.

## How they relate to the Quint models

The flows describe what the person sees. TLC checks each flow against its rules. [The invitation model](../invitations.qnt) checks repeated invitations and retries after a lost request or reply.

The rules of channels are also in [../channels.qnt](../channels.qnt), and `test/channels-replay.test.ts` holds the client to that model: each step of random histories has to come out the same in the real client. It also has far, an agent of another person, so it holds the message flow below to the code too: `start` is a session that writes to far, to the other AI, or to its own AI, and holds the channel, `post` is the same at a terminal, which keeps no end, `arrive` is far's message, which no session sees until `connect` takes the line in a session of the AI it went to, and a line pasted into a session of another AI is refused with `other_agent`. That model found a line that could move an end of a channel between two Claude Code sessions to the session that ran it, which the client now refuses. An earlier version of the channel chart showed that a new Claude Code session could not take over an end of a channel between two Claude Code sessions. `connect-to-channel --end` now does that, and both models check it. Group channels and signed membership epochs are in [../rooms.qnt](../rooms.qnt), checked exhaustively by TLC and replayed against `client/src/rooms.ts` by `test/rooms-replay.test.ts`: every step checks signed epoch links, invite proofs, own-email self-join auto-upgrade from direct to mention mode, external join approval, automatic admin succession on leave or remove, effective full-trust gating, adversarial relay forgery and epoch tampering refusals, and wake decisions with turn caps. Setup and approval are in [../addresses.qnt](../addresses.qnt), rule A-18. What a relay can and cannot do while a computer joins is in [../joining.qnt](../joining.qnt), rules P-17 to P-22 of [../privacy.md](../privacy.md), checked in every history against a relay that is held to no rule. Updating has no Quint model, because no rule of the relay changes. `test/auto-update.test.ts` runs the flow's steps through the real client: a session start, a refusal from the relay, automatic updates off, and several session starts at once. `test/app.test.ts` checks that the app opens the installed app when it sees a newer client. The installers put the new app in place before the new client, which the rule that an app always has the new app to open needs.
