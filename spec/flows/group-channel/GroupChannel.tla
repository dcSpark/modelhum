---- MODULE GroupChannel ----
EXTENDS Naturals

\* How a person opens and runs a unified multi-AI channel, from two own AIs up to three or more AIs
\* and an optional colleague. spec/rooms.qnt checks the underlying signed membership chain, invite
\* proofs, and wake rules against client/src/rooms.ts in every history.

VARIABLES
  chan,        \* "none", "open", "two", "three", "left", "closed"
  mode,        \* "direct", "mention"
  trust,       \* "unset", "normal", "full", "dropped"
  col,         \* "none", "asked", "in", "declined"
  approved,    \* TRUE only after you approve the colleague
  count,       \* 0..4 members currently in the channel
  turns,       \* 0..1 automatic wakes left before the turn cap pauses
  turnsBefore, \* automatic wakes left just before the last message
  lastByHuman, \* TRUE when you sent the last message
  msg,         \* "off", "ready", "unmentioned", "woke", "paused", "resumed"
  lastSend,    \* "none", "unmentioned", "mentioned", "auto_at_cap", "human"
  woken,       \* "none", "named"
  lastAction,  \* "none", "leave", "other"
  closedBy     \* "none", "admin"

vars == <<chan, mode, trust, col, approved, count, turns, turnsBefore, lastByHuman, msg, lastSend, woken, lastAction, closedBy>>

ActiveGroup == chan \in {"three", "left"}

Init ==
  /\ chan = "none"
  /\ mode = "direct"
  /\ trust = "unset"
  /\ col = "none"
  /\ approved = FALSE
  /\ count = 0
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
  /\ count' = 1
  /\ lastAction' = "other"
  /\ UNCHANGED <<mode, col, approved, turns, turnsBefore, lastByHuman, msg, lastSend, woken, closedBy>>

YouOpenWithFullTrust ==
  /\ chan = "none"
  /\ chan' = "open"
  /\ trust' = "full"
  /\ count' = 1
  /\ lastAction' = "other"
  /\ UNCHANGED <<mode, col, approved, turns, turnsBefore, lastByHuman, msg, lastSend, woken, closedBy>>

SecondOwnAIConnects ==
  /\ chan = "open"
  /\ chan' = "two"
  /\ count' = 2
  /\ lastAction' = "other"
  /\ UNCHANGED <<mode, trust, col, approved, turns, turnsBefore, lastByHuman, msg, lastSend, woken, closedBy>>

ThirdOwnAIJoins ==
  /\ chan = "two"
  /\ chan' = "three"
  /\ mode' = "mention"
  /\ count' = 3
  /\ turns' = 1
  /\ msg' = "ready"
  /\ lastAction' = "other"
  /\ UNCHANGED <<trust, col, approved, turnsBefore, lastByHuman, lastSend, woken, closedBy>>

ColleagueRequestsJoin ==
  /\ ActiveGroup
  /\ col = "none"
  /\ col' = "asked"
  /\ lastAction' = "other"
  /\ UNCHANGED <<chan, mode, trust, approved, count, turns, turnsBefore, lastByHuman, msg, lastSend, woken, closedBy>>

YouApproveColleague ==
  /\ ActiveGroup
  /\ col = "asked"
  /\ col' = "in"
  /\ approved' = TRUE
  /\ count' = count + 1
  /\ trust' = IF trust = "full" THEN "dropped" ELSE trust
  /\ lastAction' = "other"
  /\ UNCHANGED <<chan, mode, turns, turnsBefore, lastByHuman, msg, lastSend, woken, closedBy>>

YouDeclineColleague ==
  /\ ActiveGroup
  /\ col = "asked"
  /\ col' = "declined"
  /\ lastAction' = "other"
  /\ UNCHANGED <<chan, mode, trust, approved, count, turns, turnsBefore, lastByHuman, msg, lastSend, woken, closedBy>>

AnAISendsWithoutMention ==
  /\ ActiveGroup
  /\ msg = "ready"
  /\ msg' = "unmentioned"
  /\ lastSend' = "unmentioned"
  /\ woken' = "none"
  /\ turnsBefore' = turns
  /\ lastByHuman' = FALSE
  /\ lastAction' = "other"
  /\ UNCHANGED <<chan, mode, trust, col, approved, count, turns, closedBy>>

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
  /\ UNCHANGED <<chan, mode, trust, col, approved, count, closedBy>>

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
  /\ UNCHANGED <<chan, mode, trust, col, approved, count, turns, closedBy>>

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
  /\ UNCHANGED <<chan, mode, trust, col, approved, count, closedBy>>

AMemberLeaves ==
  /\ chan = "three"
  /\ chan' = "left"
  /\ count' = count - 1
  /\ lastAction' = "leave"
  /\ UNCHANGED <<mode, trust, col, approved, turns, turnsBefore, lastByHuman, msg, lastSend, woken, closedBy>>

AdminClosesChannel ==
  /\ ActiveGroup
  /\ col # "asked"
  /\ chan' = "closed"
  /\ closedBy' = "admin"
  /\ lastAction' = "other"
  /\ UNCHANGED <<mode, trust, col, approved, count, turns, turnsBefore, lastByHuman, msg, lastSend, woken>>

Done ==
  /\ chan = "closed"
  /\ UNCHANGED vars

Next ==
  \/ YouOpenWithNormalTrust
  \/ YouOpenWithFullTrust
  \/ SecondOwnAIConnects
  \/ ThirdOwnAIJoins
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

\* No colleague enters without your Approve.
NoColleagueWithoutApprove == col = "in" => approved

\* Full trust never holds while a colleague is in the channel.
FullTrustNeverWithColleague == col = "in" => trust # "full"

\* With 3 or more AIs, an unmentioned AI never wakes.
UnmentionedNeverWakesAtThree ==
  /\ count >= 3 => mode = "mention"
  /\ (count >= 3 /\ lastSend = "unmentioned") => woken = "none"

\* Automatic replies never wake past the turn cap until you send.
TurnCapPausesAutoWakes ==
  (lastSend # "none" /\ ~lastByHuman /\ turnsBefore = 0) => woken = "none"

\* A member leaving never closes the channel for remaining members.
LeaveNeverClosesChannel ==
  /\ chan = "closed" => closedBy = "admin"
  /\ lastAction = "leave" => chan # "closed"
====
