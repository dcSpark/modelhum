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

RejectPair ==
  /\ phase = "paste" /\ copied = "truncated"
  /\ phase' = "rejected" /\ result' = "refused"
  /\ UNCHANGED <<copied, members, localEnd, recipients>>

Retry ==
  /\ phase = "rejected"
  /\ phase' = "paste" /\ copied' = "complete"
  /\ UNCHANGED <<members, localEnd, result, recipients>>

Send ==
  /\ phase = "ready" /\ phase' = "sent" /\ recipients' = members
  /\ UNCHANGED <<copied, members, localEnd, result>>

Read ==
  /\ phase = "sent"
  /\ phase' = IF "Codex" \in recipients THEN "read" ELSE "missing"
  /\ UNCHANGED <<copied, members, localEnd, result, recipients>>

Done == /\ phase = "read" /\ UNCHANGED vars

Next == Open \/ Copy \/ JoinRoom \/ SaveRoomEnd \/ RejectPair \/ Send \/ Read \/ Retry \/ Done
Spec == Init /\ [][Next]_vars

ReportedConnectionHasMembership == result = "connected" => "Codex" \in members
RefusalLeavesNoEnd == result = "refused" => localEnd = "none"
OnlyMembersReceive == recipients \subseteq members
IntactHandoffWorks == (phase = "ready" /\ copied = "complete") => (members = {"Claude", "Codex"} /\ localEnd = "room")
ReadAfterIntactJoin == (localEnd = "room" /\ phase \in {"read", "missing"}) => phase = "read"
====
