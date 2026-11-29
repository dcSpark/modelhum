---- MODULE Joining ----
\* How a person joins a new computer to their account, as the code does it (rule A-13), and what
\* the relay's tampering looks like to them. spec/joining.qnt checks the same rules against a
\* relay that is held to no rule, in every history. This is the flow as the person lives it.
\*
\* In the Modelhum app, the person opens Add an AI, may give the AI and the computer names, and
\* copies the line. It carries a secret and the fingerprint of the keys of the agent that made it.
\* They paste it into the AI on the new computer, which shows the install command and runs it on
\* their yes. The installer asks to join, with the new keys and a proof made with the secret. The
\* app shows the request, and the person approves or declines it, or lets the line run out. On
\* Approve the app signs the new keys, and the new computer joins when that approval reaches it.
\*
\* The relay carries everything, so it can tamper. A request it makes, or the AI's with other keys
\* in it, does not match the line: the app shows it with a warning and offers only Decline. An
\* approval that the line's computer did not sign for this request is refused by the new
\* computer, which saves nothing.

VARIABLES
  app,         \* "none", "naming", "line", "asked", "approved", "declined", "ran out"
  newc,        \* "none", "has line", "waiting", "joined", "refused", "told declined", "told ran out"
  forged,      \* a request that does not match the line: "none", "shown", "declined"
  approved,    \* whose requests the person approved: "ai" for the AI's, "relay" for the relay's
  approvalBy   \* who signed the approval the new computer accepted: "none", "line", "relay"

vars == <<app, newc, forged, approved, approvalBy>>

Init ==
  /\ app = "none"
  /\ newc = "none"
  /\ forged = "none"
  /\ approved = {}
  /\ approvalBy = "none"

\* ---- the line ----

YouOpenAddAnAI ==
  /\ app = "none"
  /\ app' = "naming"
  /\ UNCHANGED <<newc, forged, approved, approvalBy>>

YouCopyTheLine ==
  /\ app = "naming"
  /\ app' = "line"
  /\ UNCHANGED <<newc, forged, approved, approvalBy>>

YouPasteTheLine ==
  /\ newc = "none" /\ app \notin {"none", "naming"}
  /\ newc' = "has line"
  /\ UNCHANGED <<app, forged, approved, approvalBy>>

\* The installer asks to join. Once the line ran out, the relay refuses the request.
YouSayYes ==
  /\ newc = "has line"
  /\ IF app = "ran out"
       THEN /\ newc' = "told ran out" /\ UNCHANGED app
       ELSE /\ newc' = "waiting" /\ app' = "asked"
  /\ UNCHANGED <<forged, approved, approvalBy>>

\* ---- the person's answer ----

YouApprove ==
  /\ app = "asked"
  /\ app' = "approved" /\ approved' = approved \union {"ai"}
  /\ UNCHANGED <<newc, forged, approvalBy>>

YouDecline ==
  /\ app = "asked"
  /\ app' = "declined"
  /\ UNCHANGED <<newc, forged, approved, approvalBy>>

TheLineRunsOut ==
  /\ app \in {"line", "asked"}
  /\ app' = "ran out"
  /\ UNCHANGED <<newc, forged, approved, approvalBy>>

\* ---- the new computer hears back ----

TheApprovalArrives ==
  /\ newc = "waiting" /\ app = "approved"
  /\ newc' = "joined" /\ approvalBy' = "line"
  /\ UNCHANGED <<app, forged, approved>>

ItIsToldYouDeclined ==
  /\ newc = "waiting" /\ app = "declined"
  /\ newc' = "told declined"
  /\ UNCHANGED <<app, forged, approved, approvalBy>>

ItIsToldTheLineRanOut ==
  /\ newc = "waiting" /\ app = "ran out"
  /\ newc' = "told ran out"
  /\ UNCHANGED <<app, forged, approved, approvalBy>>

\* ---- the relay tampers ----

\* A request of the relay's own, or the AI's with other keys in it: its proof does not check
\* with the line's secret.
TheRelayShowsARequestOfItsOwn ==
  /\ forged = "none" /\ app \in {"line", "asked"}
  /\ forged' = "shown"
  /\ UNCHANGED <<app, newc, approved, approvalBy>>

YouDeclineIt ==
  /\ forged = "shown"
  /\ forged' = "declined"
  /\ UNCHANGED <<app, newc, approved, approvalBy>>

\* An approval signed by keys that are not the line's, or the line's for another request. The
\* new computer checks it against the line and its own keys, and refuses it.
TheRelayHandsAnApprovalOfItsOwn ==
  /\ newc = "waiting"
  /\ newc' = "refused"
  /\ UNCHANGED <<app, forged, approved, approvalBy>>

Done ==
  /\ newc \in {"joined", "refused", "told declined", "told ran out"}
  /\ forged # "shown"
  /\ UNCHANGED vars

Next ==
  \/ YouOpenAddAnAI \/ YouCopyTheLine \/ YouPasteTheLine \/ YouSayYes
  \/ YouApprove \/ YouDecline \/ TheLineRunsOut
  \/ TheApprovalArrives \/ ItIsToldYouDeclined \/ ItIsToldTheLineRanOut
  \/ TheRelayShowsARequestOfItsOwn \/ YouDeclineIt \/ TheRelayHandsAnApprovalOfItsOwn
  \/ Done

Spec == Init /\ [][Next]_vars

\* ---- the rules ----

\* A computer is joined only after the person's Approve.
JoinedOnlyAfterYourApprove == newc = "joined" => app = "approved"

\* A request that does not match the line can never be approved.
AMismatchIsNeverApproved == "relay" \notin approved

\* A computer is joined only by an approval that the computer that made the line signed.
JoinedOnlyByTheLinesComputer == newc = "joined" => approvalBy = "line"

\* A request that the person declined, or whose line ran out, never leads to a joined computer.
NoOrRunOutNeverJoins == app \in {"declined", "ran out"} => newc # "joined"
====
