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
  yes,
  told,
  third,
  takeover

vars == <<other, auto, chan, holder, alive, outdated, toldOld, ping, pong, yes, told, third, takeover>>

Init ==
  /\ other \in {"codex", "claude"}
  /\ chan = "none"
  /\ holder = "none"
  /\ alive = FALSE
  /\ outdated \in IF other = "codex" THEN BOOLEAN ELSE {FALSE}
  /\ auto \in IF outdated THEN BOOLEAN ELSE {TRUE}
  /\ toldOld = FALSE
  /\ ping = "none" /\ pong = "none"
  /\ yes = {}
  /\ told = {}
  /\ third = "none"
  /\ takeover = "none"

OtherEnd == holder

YouOpenAChannel ==
  /\ chan = "none"
  /\ chan' = "open"
  /\ UNCHANGED <<other, auto, holder, alive, outdated, toldOld, ping, pong, yes, told, third, takeover>>

YouPasteTheLine ==
  /\ chan = "open" /\ holder = "none" /\ ~(outdated /\ toldOld)
  /\ IF outdated
       THEN /\ toldOld' = TRUE /\ UNCHANGED <<chan, holder, alive>>
       ELSE /\ chan' = "connected" /\ holder' = "first" /\ alive' = TRUE /\ UNCHANGED toldOld
  /\ UNCHANGED <<other, auto, outdated, ping, pong, yes, told, third, takeover>>

ItUpdates ==
  /\ outdated /\ toldOld
  /\ outdated' = FALSE /\ toldOld' = FALSE
  /\ UNCHANGED <<other, auto, chan, holder, alive, ping, pong, yes, told, third, takeover>>

AThirdSessionPastesTheLine ==
  /\ chan = "connected" /\ third = "none"
  /\ third' = "refused"
  /\ UNCHANGED <<other, auto, chan, holder, alive, outdated, toldOld, ping, pong, yes, told, takeover>>

TheFirstAIWrites ==
  /\ chan = "connected" /\ ping = "none"
  /\ ping' = "draft"
  /\ UNCHANGED <<other, auto, chan, holder, alive, outdated, toldOld, pong, yes, told, third, takeover>>

YouSayNoToIt ==
  /\ ping = "draft"
  /\ ping' = "none"
  /\ UNCHANGED <<other, auto, chan, holder, alive, outdated, toldOld, pong, yes, told, third, takeover>>

YouSayYesToIt ==
  /\ ping = "draft"
  /\ ping' = "sent" /\ yes' = yes \union {"ping"}
  /\ UNCHANGED <<other, auto, chan, holder, alive, outdated, toldOld, pong, told, third, takeover>>

TheOtherSessionIsTold ==
  /\ ping = "sent" /\ alive /\ <<OtherEnd, "ping">> \notin told
  /\ told' = told \union {<<OtherEnd, "ping">>}
  /\ UNCHANGED <<other, auto, chan, holder, alive, outdated, toldOld, ping, pong, yes, third, takeover>>

ItReadsIt ==
  /\ ping = "sent" /\ alive /\ <<OtherEnd, "ping">> \in told
  /\ ping' = "read"
  /\ UNCHANGED <<other, auto, chan, holder, alive, outdated, toldOld, pong, yes, told, third, takeover>>

ItWritesAReply ==
  /\ ping = "read" /\ pong = "none" /\ alive
  /\ pong' = "draft"
  /\ UNCHANGED <<other, auto, chan, holder, alive, outdated, toldOld, ping, yes, told, third, takeover>>

YouSayNoToTheReply ==
  /\ pong = "draft"
  /\ pong' = "none"
  /\ UNCHANGED <<other, auto, chan, holder, alive, outdated, toldOld, ping, yes, told, third, takeover>>

YouSayYesToTheReply ==
  /\ pong = "draft" /\ alive
  /\ pong' = "sent" /\ yes' = yes \union {"pong"}
  /\ UNCHANGED <<other, auto, chan, holder, alive, outdated, toldOld, ping, told, third, takeover>>

TheFirstSessionIsTold ==
  /\ pong = "sent" /\ <<"opener", "pong">> \notin told
  /\ told' = told \union {<<"opener", "pong">>}
  /\ UNCHANGED <<other, auto, chan, holder, alive, outdated, toldOld, ping, pong, yes, third, takeover>>

ItReadsTheReply ==
  /\ pong = "sent" /\ <<"opener", "pong">> \in told
  /\ pong' = "read"
  /\ UNCHANGED <<other, auto, chan, holder, alive, outdated, toldOld, ping, yes, told, third, takeover>>

TheOtherSessionEnds ==
  /\ holder # "none" /\ alive /\ pong \notin {"sent", "read"}
  /\ alive' = FALSE
  /\ pong' = IF pong = "draft" THEN "none" ELSE pong
  /\ UNCHANGED <<other, auto, chan, holder, outdated, toldOld, ping, yes, told, third, takeover>>

ANewSessionPastesTheLine ==
  /\ holder # "none" /\ ~alive /\ takeover # "choosing"
  /\ IF other = "codex"
       THEN /\ holder' = "new" /\ alive' = TRUE /\ takeover' = "worked"
       ELSE /\ takeover' = "choosing" /\ UNCHANGED <<holder, alive>>
  /\ UNCHANGED <<other, auto, chan, outdated, toldOld, ping, pong, yes, told, third>>

YouPickTheEnd ==
  /\ takeover = "choosing"
  /\ holder' = "new" /\ alive' = TRUE /\ takeover' = "worked"
  /\ UNCHANGED <<other, auto, chan, outdated, toldOld, ping, pong, yes, told, third>>

Done ==
  /\ pong = "read"
  /\ UNCHANGED vars

Next ==
  \/ YouOpenAChannel \/ YouPasteTheLine \/ ItUpdates \/ AThirdSessionPastesTheLine
  \/ TheFirstAIWrites \/ YouSayNoToIt \/ YouSayYesToIt \/ TheOtherSessionIsTold \/ ItReadsIt
  \/ ItWritesAReply \/ YouSayNoToTheReply \/ YouSayYesToTheReply \/ TheFirstSessionIsTold \/ ItReadsTheReply
  \/ TheOtherSessionEnds \/ ANewSessionPastesTheLine \/ YouPickTheEnd \/ Done

Spec == Init /\ [][Next]_vars

NothingSentWithoutYes == (ping \in {"sent", "read"} => "ping" \in yes) /\ (pong \in {"sent", "read"} => "pong" \in yes)

NeverToldOfItsOwn == <<"opener", "ping">> \notin told /\ <<"first", "pong">> \notin told /\ <<"new", "pong">> \notin told

OnlyTheTwoEnds == \A t \in told : t[1] \in {"opener", "first", "new"}

ANewSessionCanTakeOver == (holder # "none" /\ ~alive /\ takeover = "worked") => holder = "new"
====
