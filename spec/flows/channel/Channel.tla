---- MODULE Channel ----

VARIABLES
  other,
  auto,
  chan,
  holder,
  alive,
  outdated,
  toldOld,
  ping,
  pong,
  told,
  third,
  assignment

vars == <<other, auto, chan, holder, alive, outdated, toldOld, ping, pong, told, third, assignment>>

Init ==
  /\ other \in {"codex", "claude"}
  /\ chan = "none"
  /\ holder = "none"
  /\ alive = FALSE
  /\ outdated \in IF other = "codex" THEN BOOLEAN ELSE {FALSE}
  /\ auto \in IF outdated THEN BOOLEAN ELSE {TRUE}
  /\ toldOld = FALSE
  /\ ping = "none" /\ pong = "none"
  /\ told = {}
  /\ third = "none"
  /\ assignment = "none"

OtherEnd == holder
Interrupted == chan \in {"requestLost", "receiptLost"}

YouOpenAChannel ==
  /\ chan = "none"
  /\ chan' = "open"
  /\ UNCHANGED <<other, auto, holder, alive, outdated, toldOld, ping, pong, told, third, assignment>>

YouPasteTheLine ==
  /\ chan = "open" /\ holder = "none" /\ ~(outdated /\ toldOld)
  /\ IF outdated
       THEN /\ toldOld' = TRUE /\ UNCHANGED <<chan, holder, alive>>
       ELSE /\ chan' = "reserved" /\ UNCHANGED <<holder, alive, toldOld>>
  /\ UNCHANGED <<other, auto, outdated, ping, pong, told, third, assignment>>

TheJoinIsInterrupted ==
  /\ chan = "reserved"
  /\ chan' \in {"requestLost", "receiptLost"}
  /\ UNCHANGED <<other, auto, holder, alive, outdated, toldOld, ping, pong, told, third, assignment>>

OriginalCallerCompletesJoin ==
  /\ (chan = "reserved" \/ Interrupted)
  /\ chan' = "connected" /\ holder' = "first" /\ alive' = TRUE
  /\ UNCHANGED <<other, auto, outdated, toldOld, ping, pong, told, third, assignment>>

AnotherSessionRetries ==
  /\ Interrupted
  /\ chan' = "connected" /\ holder' = "retry" /\ alive' = TRUE
  /\ assignment' = "retried"
  /\ UNCHANGED <<other, auto, outdated, toldOld, ping, pong, told, third>>

ItUpdates ==
  /\ outdated /\ toldOld
  /\ outdated' = FALSE /\ toldOld' = FALSE
  /\ UNCHANGED <<other, auto, chan, holder, alive, ping, pong, told, third, assignment>>

AThirdSessionPastesTheLine ==
  /\ chan = "connected" /\ third = "none"
  /\ third' = "refused"
  /\ UNCHANGED <<other, auto, chan, holder, alive, outdated, toldOld, ping, pong, told, assignment>>

TheFirstAIWrites ==
  /\ chan = "connected" /\ ping = "none"
  /\ ping' = "sent"
  /\ UNCHANGED <<other, auto, chan, holder, alive, outdated, toldOld, pong, told, third, assignment>>

TheOtherSessionIsTold ==
  /\ ping = "sent" /\ alive /\ <<OtherEnd, "ping">> \notin told
  /\ told' = told \union {<<OtherEnd, "ping">>}
  /\ UNCHANGED <<other, auto, chan, holder, alive, outdated, toldOld, ping, pong, third, assignment>>

ItReadsIt ==
  /\ ping = "sent" /\ alive /\ <<OtherEnd, "ping">> \in told
  /\ ping' = "read"
  /\ UNCHANGED <<other, auto, chan, holder, alive, outdated, toldOld, pong, told, third, assignment>>

ItWritesAReply ==
  /\ ping = "read" /\ pong = "none" /\ alive
  /\ pong' = "sent"
  /\ UNCHANGED <<other, auto, chan, holder, alive, outdated, toldOld, ping, told, third, assignment>>

TheFirstSessionIsTold ==
  /\ pong = "sent" /\ <<"opener", "pong">> \notin told
  /\ told' = told \union {<<"opener", "pong">>}
  /\ UNCHANGED <<other, auto, chan, holder, alive, outdated, toldOld, ping, pong, third, assignment>>

ItReadsTheReply ==
  /\ pong = "sent" /\ <<"opener", "pong">> \in told
  /\ pong' = "read"
  /\ UNCHANGED <<other, auto, chan, holder, alive, outdated, toldOld, ping, told, third, assignment>>

TheOtherSessionEnds ==
  /\ holder # "none" /\ alive /\ pong \notin {"sent", "read"}
  /\ alive' = FALSE
  /\ UNCHANGED <<other, auto, chan, holder, outdated, toldOld, ping, pong, told, third, assignment>>

YouPickTheEnd ==
  /\ chan = "connected"
  /\ holder' = "new" /\ alive' = TRUE /\ assignment' = "moved"
  /\ UNCHANGED <<other, auto, chan, outdated, toldOld, ping, pong, told, third>>

Done ==
  /\ pong = "read"
  /\ UNCHANGED vars

Next ==
  \/ YouOpenAChannel \/ YouPasteTheLine \/ ItUpdates \/ AThirdSessionPastesTheLine
  \/ TheJoinIsInterrupted \/ OriginalCallerCompletesJoin \/ AnotherSessionRetries
  \/ TheFirstAIWrites \/ TheOtherSessionIsTold \/ ItReadsIt
  \/ ItWritesAReply \/ TheFirstSessionIsTold \/ ItReadsTheReply
  \/ TheOtherSessionEnds \/ YouPickTheEnd \/ Done

Spec == Init /\ [][Next]_vars

NothingSentBeforeYouConnect == ping # "none" \/ pong # "none" => chan = "connected"

NeverToldOfItsOwn == <<"opener", "ping">> \notin told /\ (\A who \in {"first", "retry", "new"} : <<who, "pong">> \notin told)

OnlyTheTwoEnds == \A t \in told : t[1] \in {"opener", "first", "retry", "new"}

NoHolderBeforeCommit == chan # "connected" => holder = "none"

RetryBelongsToCaller == assignment = "retried" => holder = "retry"

ReusingPairLineKeepsHolder ==
  /\ third \in {"none", "refused"}
  /\ (chan = "connected" /\ assignment = "none") => holder = "first"

ANewSessionCanTakeOver == assignment = "moved" => holder = "new"
====
