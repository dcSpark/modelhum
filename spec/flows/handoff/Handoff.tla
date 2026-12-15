---- MODULE Handoff ----
EXTENDS Naturals

VARIABLES phase, copied, members, localEnd, result, recipients
vars == <<phase, copied, members, localEnd, result, recipients>>

Init ==
  /\ phase = "start" /\ copied = "none"
  /\ members = {} /\ localEnd = "none" /\ result = "none" /\ recipients = {}

Open ==
  /\ phase = "start" /\ phase' = "open" /\ members' = {"Claude"}
  /\ UNCHANGED <<copied, localEnd, result, recipients>>

Copy ==
  /\ phase = "open" /\ phase' = "paste"
  /\ copied' \in {"complete", "truncated"}
  /\ UNCHANGED <<members, localEnd, result, recipients>>

JoinRoom ==
  /\ phase = "paste" /\ copied = "complete"
  /\ phase' = "accepted" /\ members' = members \union {"Codex"}
  /\ UNCHANGED <<copied, localEnd, result, recipients>>

SaveRoomEnd ==
  /\ phase = "accepted" /\ phase' = "ready"
  /\ localEnd' = "room" /\ result' = "connected"
  /\ UNCHANGED <<copied, members, recipients>>

\* A new room has no promoted pair route. The bare command can send a separate
\* pair join on the same thread (mailbox.ts), then finishJoin saves a pair end.
JoinPair ==
  /\ phase = "paste" /\ copied = "truncated" /\ phase' = "pairSent"
  /\ UNCHANGED <<copied, members, localEnd, result, recipients>>

SavePairEnd ==
  /\ phase = "pairSent" /\ phase' = "ready"
  /\ localEnd' = "pair" /\ result' = "connected"
  /\ UNCHANGED <<copied, members, recipients>>

Send ==
  /\ phase = "ready" /\ phase' = "sent" /\ recipients' = members
  /\ UNCHANGED <<copied, members, localEnd, result>>

Read ==
  /\ phase = "sent"
  /\ phase' = IF "Codex" \in recipients THEN "read" ELSE "missing"
  /\ UNCHANGED <<copied, members, localEnd, result, recipients>>

Retry ==
  /\ phase = "missing" /\ localEnd = "pair"
  /\ phase' = "retry" /\ copied' = "complete" /\ result' = "refused"
  /\ UNCHANGED <<members, localEnd, recipients>>

Done == /\ phase \in {"read", "retry"} /\ UNCHANGED vars

Next == Open \/ Copy \/ JoinRoom \/ SaveRoomEnd \/ JoinPair \/ SavePairEnd \/ Send \/ Read \/ Retry \/ Done
Spec == Init /\ [][Next]_vars

ReportedConnectionHasMembership == result = "connected" => "Codex" \in members
OnlyMembersReceive == recipients \subseteq members
IntactHandoffWorks == (phase = "ready" /\ copied = "complete") => (members = {"Claude", "Codex"} /\ localEnd = "room")
ReadAfterIntactJoin == (localEnd = "room" /\ phase \in {"read", "missing"}) => phase = "read"
====
