---- MODULE Notice ----
\* Draft 2 of the specs, after the review of the notice design (MVP-NET-2, MVP-NET-3,
\* MVP-NOTICE-1 to MVP-NOTICE-3, MVP-SKILL-6). Every path that stores a handoff marks it
\* announced in the same write, under the store lock. SessionStart, UserPromptSubmit, Stop,
\* and StopFailure all start the session's single waiter, and SessionStart records what the
\* session heard. A notice is about unread handoffs the session has not heard of yet.
EXTENDS Naturals

VARIABLES arrived, onRelay, stored, announced, pending, watcher, crashes, seq, open, busy, waiter, heard, told, stale, read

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

\* Storing and announcing are one write, so a crash leaves either both or neither.
WatcherStores ==
  /\ watcher = "running" /\ onRelay
  /\ onRelay' = FALSE /\ stored' = TRUE /\ announced' = TRUE /\ seq' = seq + 1
  /\ UNCHANGED <<pending, arrived, watcher, crashes, open, busy, waiter, heard, told, stale, read>>

\* Kept so the two models share steps. Nothing is ever stored without being announced.
WatcherAnnounces ==
  /\ watcher = "running" /\ pending
  /\ announced' = TRUE /\ seq' = seq + 1 /\ pending' = FALSE
  /\ UNCHANGED <<arrived, onRelay, stored, watcher, crashes, open, busy, waiter, heard, told, stale, read>>

\* handoff inbox stores and announces exactly as the watcher does.
AgentFetches ==
  /\ open /\ busy /\ onRelay
  /\ onRelay' = FALSE /\ stored' = TRUE /\ announced' = TRUE /\ seq' = seq + 1
  /\ UNCHANGED <<pending, arrived, watcher, crashes, open, busy, waiter, heard, told, stale, read>>

WatcherCrashes ==
  /\ watcher = "running" /\ crashes = 0
  /\ watcher' = "crashed" /\ crashes' = 1 /\ pending' = FALSE
  /\ UNCHANGED <<arrived, onRelay, stored, announced, seq, open, busy, waiter, heard, told, stale, read>>

WatcherRestarts ==
  /\ watcher = "crashed"
  /\ watcher' = "running"
  /\ UNCHANGED <<pending, arrived, onRelay, stored, announced, crashes, seq, open, busy, waiter, heard, told, stale, read>>

\* SessionStart tells the session about unread handoffs, records the sequence, and starts a waiter.
YouOpenSession ==
  /\ ~open
  /\ open' = TRUE /\ waiter' = TRUE /\ heard' = seq
  /\ IF stored /\ ~read THEN Tell ELSE UNCHANGED <<told, stale>>
  /\ UNCHANGED <<pending, arrived, onRelay, stored, announced, watcher, crashes, seq, busy, read>>

\* UserPromptSubmit tells the session about unread news and replaces the waiter.
YouPrompt ==
  /\ open /\ ~busy
  /\ busy' = TRUE /\ waiter' = TRUE /\ heard' = seq
  /\ IF heard < seq /\ ~read THEN Tell ELSE UNCHANGED <<told, stale>>
  /\ UNCHANGED <<pending, arrived, onRelay, stored, announced, watcher, crashes, seq, open, read>>

TurnEnds ==
  /\ busy
  /\ busy' = FALSE /\ waiter' = TRUE
  /\ UNCHANGED <<pending, arrived, onRelay, stored, announced, watcher, crashes, seq, open, heard, told, stale, read>>

\* After Esc, the waiter that the prompt started is still armed.
YouInterrupt ==
  /\ busy
  /\ busy' = FALSE
  /\ UNCHANGED <<pending, arrived, onRelay, stored, announced, watcher, crashes, seq, open, waiter, heard, told, stale, read>>

\* The waiter checks, under the session lock, that there is unread news, then exits 2.
WaiterWakes ==
  /\ open /\ ~busy /\ waiter /\ heard < seq /\ ~read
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
