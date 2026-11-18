---- MODULE NoticeFirstDraft ----
\* How your session hears about a new handoff, as the notice design was first proposed,
\* before its review. The watcher stores a handoff and then, as a separate step, announces
\* it. `handoff inbox` stores without announcing. The SessionStart hook prints a count but
\* does not record what the session heard. Only the Stop hook starts a waiter. Notices
\* compare sequence numbers and do not check whether you already read the handoff.
\* (The original first draft of the specs had only the SessionStart count.)
EXTENDS Naturals

VARIABLES
  arrived,    \* a colleague sent the handoff
  onRelay,    \* the handoff waits on the relay
  stored,     \* the handoff is stored on this machine
  announced,  \* the handoff was put in the notice file, with a desktop notification
  pending,    \* the watcher holds, in memory only, a handoff it stored and has not announced
  watcher,    \* the watcher: "running" or "crashed"
  crashes,    \* how many times the watcher crashed, at most once
  seq,        \* the notice sequence number
  open,       \* your session is open
  busy,       \* your session is in the middle of a turn
  waiter,     \* a waiter is armed for your session
  heard,      \* the last notice sequence your session heard
  told,       \* how many times your session was told about this handoff
  stale,      \* your session was told about it after you had read it
  read        \* you read it, in this session or another

vars == <<arrived, onRelay, stored, announced, pending, watcher, crashes, seq, open, busy, waiter, heard, told, stale, read>>

Init ==
  /\ arrived = FALSE /\ onRelay = FALSE /\ stored = FALSE /\ announced = FALSE /\ pending = FALSE
  /\ watcher = "running" /\ crashes = 0 /\ seq = 0
  /\ open = FALSE /\ busy = FALSE /\ waiter = FALSE /\ heard = 0 /\ told = 0
  /\ stale = FALSE /\ read = FALSE

Tell == told' = told + 1 /\ stale' = (stale \/ read)

HandoffArrives ==
  /\ ~arrived
  /\ arrived' = TRUE /\ onRelay' = TRUE
  /\ UNCHANGED <<pending, stored, announced, watcher, crashes, seq, open, busy, waiter, heard, told, stale, read>>

WatcherStores ==
  /\ watcher = "running" /\ onRelay
  /\ onRelay' = FALSE /\ stored' = TRUE /\ pending' = TRUE
  /\ UNCHANGED <<arrived, announced, watcher, crashes, seq, open, busy, waiter, heard, told, stale, read>>

WatcherAnnounces ==
  /\ watcher = "running" /\ pending
  /\ announced' = TRUE /\ seq' = seq + 1 /\ pending' = FALSE
  /\ UNCHANGED <<arrived, onRelay, stored, watcher, crashes, open, busy, waiter, heard, told, stale, read>>

\* The agent runs handoff inbox while working, and it fetches first.
AgentFetches ==
  /\ open /\ busy /\ onRelay
  /\ onRelay' = FALSE /\ stored' = TRUE
  /\ UNCHANGED <<pending, arrived, announced, watcher, crashes, seq, open, busy, waiter, heard, told, stale, read>>

WatcherCrashes ==
  /\ watcher = "running" /\ crashes = 0
  /\ watcher' = "crashed" /\ crashes' = 1 /\ pending' = FALSE
  /\ UNCHANGED <<arrived, onRelay, stored, announced, seq, open, busy, waiter, heard, told, stale, read>>

\* On restart the watcher asks the relay, which has nothing left to list.
WatcherRestarts ==
  /\ watcher = "crashed"
  /\ watcher' = "running"
  /\ UNCHANGED <<pending, arrived, onRelay, stored, announced, crashes, seq, open, busy, waiter, heard, told, stale, read>>

\* SessionStart prints the count of stored handoffs and records nothing.
YouOpenSession ==
  /\ ~open
  /\ open' = TRUE
  /\ IF stored /\ ~read THEN Tell ELSE UNCHANGED <<told, stale>>
  /\ UNCHANGED <<pending, arrived, onRelay, stored, announced, watcher, crashes, seq, busy, waiter, heard, read>>

YouPrompt ==
  /\ open /\ ~busy
  /\ busy' = TRUE
  /\ IF heard < seq THEN Tell /\ heard' = seq ELSE UNCHANGED <<told, stale, heard>>
  /\ UNCHANGED <<pending, arrived, onRelay, stored, announced, watcher, crashes, seq, open, waiter, read>>

\* Stop fires when the agent finishes its turn, and starts a waiter.
TurnEnds ==
  /\ busy
  /\ busy' = FALSE /\ waiter' = TRUE
  /\ UNCHANGED <<pending, arrived, onRelay, stored, announced, watcher, crashes, seq, open, heard, told, stale, read>>

\* You press Esc. Stop does not fire, so no waiter starts.
YouInterrupt ==
  /\ busy
  /\ busy' = FALSE
  /\ UNCHANGED <<pending, arrived, onRelay, stored, announced, watcher, crashes, seq, open, waiter, heard, told, stale, read>>

WaiterWakes ==
  /\ open /\ ~busy /\ waiter /\ heard < seq
  /\ Tell /\ heard' = seq /\ busy' = TRUE /\ waiter' = FALSE
  /\ UNCHANGED <<pending, arrived, onRelay, stored, announced, watcher, crashes, seq, open, read>>

YouReadElsewhere ==
  /\ stored /\ ~read
  /\ read' = TRUE
  /\ UNCHANGED <<pending, arrived, onRelay, stored, announced, watcher, crashes, seq, open, busy, waiter, heard, told, stale>>

System == HandoffArrives \/ WatcherStores \/ WatcherAnnounces \/ AgentFetches \/ WatcherCrashes \/ WatcherRestarts \/ TurnEnds \/ WaiterWakes
Next == System \/ YouOpenSession \/ YouPrompt \/ YouInterrupt \/ YouReadElsewhere
Spec == Init /\ [][Next]_vars
Settled == ~ENABLED System

\* Once things settle, you have heard about every handoff that reached your machine: a
\* desktop notification or your session told you, unless you already read it.
YouHearAboutIt == (Settled /\ stored /\ ~read) => (announced \/ told >= 1)

\* Once things settle, an idle open session that has not heard about an unread handoff has
\* a waiter ready to wake it.
IdleSessionCanWake == (Settled /\ open /\ ~busy /\ stored /\ ~read /\ told = 0) => waiter

\* Your session hears about each handoff only once.
ToldOnlyOnce == told <= 1

\* Your session is never told about a handoff you already read.
NoStaleNotice == ~stale
====
