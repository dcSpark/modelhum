---- MODULE GroupChannel ----
EXTENDS Naturals, FiniteSets

\* How a person opens and runs a unified multi-AI channel, from two own AIs up to three or more AIs
\* and an optional colleague. spec/rooms.qnt checks the underlying signed membership chain, invite
\* proofs, and wake rules against client/src/rooms.ts in every history.

VARIABLES
  chan,
  mode,        \* "direct", "mention"
  trust,       \* "unset", "normal", "full", "dropped"
  col,         \* "none", "asked", "in", "declined"
  approved,    \* TRUE only after you approve the colleague
  members,
  turns,       \* 0..1 automatic wakes left before the turn cap pauses
  turnsBefore, \* automatic wakes left just before the last message
  lastByHuman, \* TRUE when you sent the last message
  msg,         \* "off", "ready", "unmentioned", "woke", "paused", "resumed"
  lastSend,    \* "none", "unmentioned", "mentioned", "auto_at_cap", "human"
  woken,       \* "none", "named"
  lastAction,  \* "none", "leave", "other"
  closedBy     \* "none", "admin"

vars == <<chan, mode, trust, col, approved, members, turns, turnsBefore, lastByHuman, msg, lastSend, woken, lastAction, closedBy>>

ActiveGroup == chan \in {"three", "left"}

Init ==
  /\ chan = "none"
  /\ mode = "direct"
  /\ trust = "unset"
  /\ col = "none"
  /\ approved = FALSE
  /\ members = {}
  /\ turns = 1
  /\ turnsBefore = 1
  /\ lastByHuman = FALSE
  /\ msg = "off"
  /\ lastSend = "none"
  /\ woken = "none"
  /\ lastAction = "none"
  /\ closedBy = "none"

YouOpenWithNormalTrust ==
  /\ chan = "none"
  /\ chan' = "open"
  /\ trust' = "normal"
  /\ members' = {"opener"}
  /\ lastAction' = "other"
  /\ UNCHANGED <<mode, col, approved, turns, turnsBefore, lastByHuman, msg, lastSend, woken, closedBy>>

YouOpenWithFullTrust ==
  /\ chan = "none"
  /\ chan' = "open"
  /\ trust' = "full"
  /\ members' = {"opener"}
  /\ lastAction' = "other"
  /\ UNCHANGED <<mode, col, approved, turns, turnsBefore, lastByHuman, msg, lastSend, woken, closedBy>>

StartLocalGroup ==
  /\ chan = "none"
  /\ chan' = "launched"
  /\ mode' = "mention"
  /\ trust' = "full"
  /\ members' = {"opener"}
  /\ lastAction' = "other"
  /\ UNCHANGED <<col, approved, turns, turnsBefore, lastByHuman, msg, lastSend, woken, closedBy>>

UseOriginalInvite ==
  /\ chan \in {"open", "two", "launched", "oneGuest"}
  /\ \E session \in {"second", "third"} \ members :
       members' = members \union {session}
  /\ IF chan \in {"open", "launched"}
       THEN /\ chan' = (IF chan = "open" THEN "two" ELSE "oneGuest")
            /\ UNCHANGED <<mode, turns, msg>>
       ELSE /\ chan' = "three"
            /\ mode' = "mention"
            /\ turns' = 1
            /\ msg' = "ready"
  /\ lastAction' = "other"
  /\ UNCHANGED <<trust, col, approved, turnsBefore, lastByHuman, lastSend, woken, closedBy>>

ColleagueRequestsJoin ==
  /\ ActiveGroup
  /\ col = "none"
  /\ col' = "asked"
  /\ lastAction' = "other"
  /\ UNCHANGED <<chan, mode, trust, approved, members, turns, turnsBefore, lastByHuman, msg, lastSend, woken, closedBy>>

YouApproveColleague ==
  /\ ActiveGroup
  /\ col = "asked"
  /\ col' = "in"
  /\ approved' = TRUE
  /\ members' = members \union {"colleague"}
  /\ trust' = IF trust = "full" THEN "dropped" ELSE trust
  /\ lastAction' = "other"
  /\ UNCHANGED <<chan, mode, turns, turnsBefore, lastByHuman, msg, lastSend, woken, closedBy>>

YouDeclineColleague ==
  /\ ActiveGroup
  /\ col = "asked"
  /\ col' = "declined"
  /\ lastAction' = "other"
  /\ UNCHANGED <<chan, mode, trust, approved, members, turns, turnsBefore, lastByHuman, msg, lastSend, woken, closedBy>>

AnAISendsWithoutMention ==
  /\ ActiveGroup
  /\ msg = "ready"
  /\ msg' = "unmentioned"
  /\ lastSend' = "unmentioned"
  /\ woken' = "none"
  /\ turnsBefore' = turns
  /\ lastByHuman' = FALSE
  /\ lastAction' = "other"
  /\ UNCHANGED <<chan, mode, trust, col, approved, members, turns, closedBy>>

AnAIMentionsAnother ==
  /\ ActiveGroup
  /\ msg \in {"ready", "unmentioned", "resumed"}
  /\ turns > 0
  /\ turnsBefore' = turns
  /\ turns' = turns - 1
  /\ lastByHuman' = FALSE
  /\ msg' = "woke"
  /\ lastSend' = "mentioned"
  /\ woken' = "named"
  /\ lastAction' = "other"
  /\ UNCHANGED <<chan, mode, trust, col, approved, members, closedBy>>

AnAIMentionsAtTurnCap ==
  /\ ActiveGroup
  /\ msg = "woke"
  /\ turns = 0
  /\ turnsBefore' = turns
  /\ lastByHuman' = FALSE
  /\ msg' = "paused"
  /\ lastSend' = "auto_at_cap"
  /\ woken' = "none"
  /\ lastAction' = "other"
  /\ UNCHANGED <<chan, mode, trust, col, approved, members, turns, closedBy>>

YouSendAMessage ==
  /\ ActiveGroup
  /\ msg = "paused"
  /\ turnsBefore' = turns
  /\ turns' = 1
  /\ lastByHuman' = TRUE
  /\ msg' = "resumed"
  /\ lastSend' = "human"
  /\ woken' = "named"
  /\ lastAction' = "other"
  /\ UNCHANGED <<chan, mode, trust, col, approved, members, closedBy>>

AMemberLeaves ==
  /\ chan = "three"
  /\ chan' = "left"
  /\ members' = members \ {"second"}
  /\ lastAction' = "leave"
  /\ UNCHANGED <<mode, trust, col, approved, turns, turnsBefore, lastByHuman, msg, lastSend, woken, closedBy>>

AdminClosesChannel ==
  /\ ActiveGroup
  /\ col # "asked"
  /\ chan' = "closed"
  /\ closedBy' = "admin"
  /\ lastAction' = "other"
  /\ UNCHANGED <<mode, trust, col, approved, members, turns, turnsBefore, lastByHuman, msg, lastSend, woken>>

Done ==
  /\ chan = "closed"
  /\ UNCHANGED vars

Next ==
  \/ YouOpenWithNormalTrust
  \/ YouOpenWithFullTrust
  \/ StartLocalGroup
  \/ UseOriginalInvite
  \/ ColleagueRequestsJoin
  \/ YouApproveColleague
  \/ YouDeclineColleague
  \/ AnAISendsWithoutMention
  \/ AnAIMentionsAnother
  \/ AnAIMentionsAtTurnCap
  \/ YouSendAMessage
  \/ AMemberLeaves
  \/ AdminClosesChannel
  \/ Done

Spec == Init /\ [][Next]_vars

LocalGroupStartsInMentionMode ==
  /\ chan \in {"launched", "oneGuest"} => (mode = "mention" /\ trust = "full")
  /\ chan = "launched" => members = {"opener"}
  /\ chan = "oneGuest" => ("opener" \in members /\ Cardinality(members) = 2)

ReusingInviteAddsSession ==
  /\ chan = "two" => ("opener" \in members /\ Cardinality(members) = 2 /\ mode = "direct")
  /\ chan = "three" => {"opener", "second", "third"} \subseteq members

\* No colleague enters without your Approve.
NoColleagueWithoutApprove == col = "in" => approved

\* Full trust never holds while a colleague is in the channel.
FullTrustNeverWithColleague == col = "in" => trust # "full"

\* With 3 or more AIs, an unmentioned AI never wakes.
UnmentionedNeverWakesAtThree ==
  /\ Cardinality(members) >= 3 => mode = "mention"
  /\ (Cardinality(members) >= 3 /\ lastSend = "unmentioned") => woken = "none"

\* Automatic replies never wake past the turn cap until you send.
TurnCapPausesAutoWakes ==
  (lastSend # "none" /\ ~lastByHuman /\ turnsBefore = 0) => woken = "none"

\* A member leaving never closes the channel for remaining members.
LeaveNeverClosesChannel ==
  /\ chan = "closed" => closedBy = "admin"
  /\ lastAction = "leave" => chan # "closed"
====
