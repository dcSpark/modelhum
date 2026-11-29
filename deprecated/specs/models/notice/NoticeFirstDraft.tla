---- MODULE NoticeFirstDraft ----






EXTENDS Naturals

VARIABLES
  arrived,
  onRelay,
  stored,
  announced,
  pending,
  watcher,
  crashes,
  seq,
  open,
  busy,
  waiter,
  heard,
  told,
  stale,
  read

vars == <<arrived, onRelay, stored, announced, pending, watcher, crashes, seq, open, busy, waiter, heard, told, stale, read>>

Init ==
  /\ arrived = FALSE /\ onRelay = FALSE /\ stored = FALSE /\ announced = FALSE /\ pending = FALSE
  /\ watcher = "running" /\ crashes = 0 /\ seq = 0
  /\ open = FALSE /\ busy = FALSE /\ waiter = FALSE /\ heard = 0 /\ told = 0
  /\ stale = FALSE /\ read = FALSE

Tell == told' = told + 1 /\ stale' = (stale \/ read)

ModelhumArrives ==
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


AgentFetches ==
  /\ open /\ busy /\ onRelay
  /\ onRelay' = FALSE /\ stored' = TRUE
  /\ UNCHANGED <<pending, arrived, announced, watcher, crashes, seq, open, busy, waiter, heard, told, stale, read>>

WatcherCrashes ==
  /\ watcher = "running" /\ crashes = 0
  /\ watcher' = "crashed" /\ crashes' = 1 /\ pending' = FALSE
  /\ UNCHANGED <<arrived, onRelay, stored, announced, seq, open, busy, waiter, heard, told, stale, read>>


WatcherRestarts ==
  /\ watcher = "crashed"
  /\ watcher' = "running"
  /\ UNCHANGED <<pending, arrived, onRelay, stored, announced, crashes, seq, open, busy, waiter, heard, told, stale, read>>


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


TurnEnds ==
  /\ busy
  /\ busy' = FALSE /\ waiter' = TRUE
  /\ UNCHANGED <<pending, arrived, onRelay, stored, announced, watcher, crashes, seq, open, heard, told, stale, read>>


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

System == ModelhumArrives \/ WatcherStores \/ WatcherAnnounces \/ AgentFetches \/ WatcherCrashes \/ WatcherRestarts \/ TurnEnds \/ WaiterWakes
Next == System \/ YouOpenSession \/ YouPrompt \/ YouInterrupt \/ YouReadElsewhere
Spec == Init /\ [][Next]_vars
Settled == ~ENABLED System



YouHearAboutIt == (Settled /\ stored /\ ~read) => (announced \/ told >= 1)



IdleSessionCanWake == (Settled /\ open /\ ~busy /\ stored /\ ~read /\ told = 0) => waiter


ToldOnlyOnce == told <= 1


NoStaleNotice == ~stale
====
