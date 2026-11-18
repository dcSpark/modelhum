# Flows

These are the flows of Handoff as a person lives them, each as a TLA+ model and the statechart drawn from it. They sit beside the Quint models in `spec/`, which check the rules against the code. Each folder holds:

- the model (`*.tla`) and the rules that TLC checks (`*.cfg`),
- `view.mjs`, which names each state and step in the person's words,
- `chart.mmd`, the chart as Mermaid text, which GitHub draws and an AI reads,
- `chart.svg`, the same chart drawn,
- `report.md`, what TLC found: how many states, the rules that hold, and the path to each rule that breaks.

## Installing and setting up: [onboarding/](onboarding/)

The person pastes the install line into Claude Code or Codex and says yes. The installer checks every file of the release, and one that fails stops it with nothing installed. Otherwise Claude Code and Codex get the skills `handoff`, `create-channel-here` and `connect-to-channel`. Setup opens the sign-in page, where the person approves an agent for each ticked AI, or declines, or lets the code run out. A relay older than this Handoff says so, and nothing changes until it is updated. An AI installed later gets its skills and agent from the app's Add, or from the line in Add an AI.

Rules, all of which hold: no AI gets skills from a release with a file that failed its check; an AI gets an agent only on the person's yes; every AI with an agent has the skills; nothing is set up on a relay older than this Handoff.

```mermaid
---
title: "Installing Handoff and setting it up"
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
      s0: No Handoff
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
      s3 --> s6: the AI runs setup [when The relay is Older than this Handoff]
      s5 --> s7: you approve
      s5 --> s8: you decline
      s5 --> s9: 10 minutes pass
      s6 --> s3: whoever runs the relay updates it
      s8 --> s5: setup runs again
      s9 --> s5: setup runs again
    }
    --
    state "Claude Code" as r1 {
      s10: No Handoff
      s11: Has the skills
      s12: Has the skills and its agent
      [*] --> s10
      s10 --> s11: every file passes [when This Mac is Checking every file of the release]
      s11 --> s12: you approve [when This Mac is Waiting for you on the sign-in page and Codex is not Has the skills and The relay is Up to date]
    }
    --
    state "Codex" as r2 {
      s13: No Handoff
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
      s19: Installed, no Handoff
      s20: Has the skills and its agent
      [*] --> s18
      s18 --> s19: you install another AI [when This Mac is Set up and Claude Code is Has the skills and its agent and Codex is one of Has the skills, Has the skills and its agent and The relay is Up to date]
      s19 --> s20: you press Add for it, or paste the Add an AI line into it
    }
    --
    state "The relay" as r4 {
      s21: Up to date
      s22: Older than this Handoff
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

The person types `/create-channel-here` in a Claude Code session and pastes the line into the other session: Codex, or a second Claude Code session. A Codex whose Handoff is older than the relay is told to update first. Each message is shown to the person and sent only on their yes. The other session is told of it, reads it, and replies the same way, and the first session is told of the reply. A third Claude Code session that pastes the line is refused.

Rules that hold: nothing is sent without the person's yes; a session is never told of its own message; no session but the two ends hears of a message.

The rule that breaks, on purpose, is the one limit that is left: when the other session ends and it was a second Claude Code session, a new Claude Code session cannot take its end over, and the person opens a new channel. With Codex, the new session takes the end over. The path is in [channel/report.md](channel/report.md), and the real client does the same at each step.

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
    lg3: Breaks ANewSessionCanTakeOver
    lg4: Path to the ANewSessionCanTakeOver bug
  }
  class lg0 blue
  class lg1 yellow
  class lg2 teal
  class lg3 breaks
  class lg4 bugPath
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
      s0 --> s1: you type /create-channel-here
      s1 --> s2: you paste the line into the other session [when The other AI is one of A second Claude Code session, Codex, up to date]
      s2 --> s3: your AI writes a message and shows it to you
      s3 --> s2: you say no
      s3 --> s4: you say yes, and it is sent
      s4 --> s5: a notice or handoff wait tells the other session [when The other session is one of A new session holds the other end, Holds the other end]
      s2 --> s1: you open a new channel [when The other session is Ended. A new session was refused and The other AI is A second Claude Code session]
      s5 --> s6: it reads it [when The other session is one of A new session holds the other end, Holds the other end]
      s3 --> s1: you open a new channel [when The other session is Ended. A new session was refused and The other AI is A second Claude Code session]
      s6 --> s7: it writes a reply and shows it to you [when The other session is one of A new session holds the other end, Holds the other end]
      s4 --> s1: you open a new channel [when The other session is Ended. A new session was refused and The other AI is A second Claude Code session]
      s7 --> s6: you say no or the other session ends
      s7 --> s8: you say yes, and it is sent
      s5 --> s1: you open a new channel [when The other session is Ended. A new session was refused and The other AI is A second Claude Code session]
      s8 --> s9: a notice or handoff wait tells your first session
      s6 --> s1: you open a new channel [when The other session is Ended. A new session was refused and The other AI is A second Claude Code session]
      s9 --> s10: it reads the reply
    }
    --
    state "The other session" as r1 {
      s11: Not connected
      s12: Holds the other end
      s13: Ended, its messages wait
      s14: Ended. A new session was refused
      s15: A new session holds the other end
      [*] --> s11
      s11 --> s12: you paste the line into the other session [when The conversation is Channel open in your Claude Code session, waiting for the other session and The other AI is one of A second Claude Code session, Codex, up to date]
      s12 --> s13: the other session ends [when The conversation is none of Reply sent, Your first session read the reply, Your first session was told of the reply]
      s13 --> s14: you paste the line into a new session of that AI [when The other AI is A second Claude Code session]
      s13 --> s15: you paste the line into a new session of that AI [when The other AI is Codex, up to date]
      s14 --> s11: you open a new channel
      s15 --> s13: the other session ends [when The conversation is none of Reply sent, Your first session read the reply, Your first session was told of the reply]
    }
    --
    state "The other AI" as r2 {
      s16: A second Claude Code session
      s17: Codex, up to date
      s18: Codex, its Handoff older than the relay
      s19: Codex, told to run handoff update
      [*] --> s16
      [*] --> s17
      [*] --> s18
      s18 --> s19: you paste the line into the other session [when The conversation is Channel open in your Claude Code session, waiting for the other session]
      s19 --> s17: it runs handoff update
    }
    --
    state "A third Claude Code session" as r3 {
      s20: Not there
      s21: Pasted the line, refused
      [*] --> s20
      s20 --> s21: you paste the line into a third Claude Code session [when The conversation is none of Channel open in your Claude Code session, waiting for the other session, No channel and The other session is not Not connected and The other AI is one of A second Claude Code session, Codex, up to date]
      s21 --> s20: you open a new channel [when The conversation is none of Reply sent, The other AI wrote a reply, waiting for your yes, Your first session read the reply, Your first session was told of the reply and The other session is Ended. A new session was refused and The other AI is A second Claude Code session]
    }
  }
  classDef breaks fill:#ffecee,stroke:#e72e3b,stroke-width:2.5px,color:#cd2834
  class s0 blue
  class s0 bugPath
  class s1 blue
  class s1 bugPath
  class s2 yellow
  class s2 bugPath
  class s3 yellow
  class s4 yellow
  class s5 yellow
  class s6 teal
  class s7 teal
  class s8 teal
  class s9 teal
  class s10 teal
  class s11 blue
  class s11 bugPath
  class s12 bugPath
  class s13 bugPath
  class s14 breaks
  class s14 bugPath
  class s16 bugPath
  class s18 blue
  class s19 blue
  class s20 bugPath
```

## Making them again

The charts are made with the statechart command of the pstack plugin, which runs TLC:

```sh
statechart onboarding/Onboarding.tla --config onboarding/Onboarding.cfg --view onboarding/view.mjs --out <folder>
statechart channel/Channel.tla --config channel/Channel.cfg --view channel/view.mjs --out <folder>
```

TLC alone checks the rules of a model: `java -jar tla2tools.jar -config Channel.cfg Channel.tla`.

## How they relate to the Quint models

The flows describe what the person sees, and are checked against themselves. The rules of channels are also in [../channels.qnt](../channels.qnt), and `test/channels-replay.test.ts` holds the client to that model: each step of random histories has to come out the same in the real client. That model found a line that could move an end of a channel between two Claude Code sessions to the session that ran it, which the client now refuses. Setup and approval are in [../addresses.qnt](../addresses.qnt), rule A-18.
