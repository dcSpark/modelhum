---- MODULE Send ----






VARIABLES
  draft,
  scanned,
  page,
  shown,
  approval,
  approved,
  sent,
  told

vars == <<draft, scanned, page, shown, approval, approved, sent, told>>

Init ==
  /\ draft = "none" /\ scanned = {} /\ page = "closed" /\ shown = "none"
  /\ approval = "none" /\ approved = "none"
  /\ sent = "none" /\ told = FALSE


WriteDraft ==
  /\ draft = "none"
  /\ draft' = "A" /\ scanned' = {"A"}
  /\ UNCHANGED <<page, shown, approval, approved, sent, told>>



RewriteDraft ==
  /\ draft = "A" /\ approval = "none" /\ page # "gone"
  /\ draft' = "B"
  /\ UNCHANGED <<scanned, page, shown, approval, approved, sent, told>>



OpenPage ==
  /\ draft # "none" /\ page = "closed"
  /\ page' = "open" /\ shown' = draft /\ scanned' = scanned \union {draft}
  /\ UNCHANGED <<draft, approval, approved, sent, told>>

PersonClicksSend ==
  /\ page = "open" /\ approval = "none"
  /\ approval' = "person" /\ approved' = shown
  /\ UNCHANGED <<draft, scanned, page, shown, sent, told>>




AgentPostsSend ==
  /\ page = "open" /\ approval = "none"
  /\ FALSE
  /\ approval' = "agent" /\ approved' = shown
  /\ UNCHANGED <<draft, scanned, page, shown, sent, told>>


ProcessSends ==
  /\ page = "open" /\ approval # "none" /\ sent = "none"
  /\ sent' = shown /\ page' = "gone"
  /\ UNCHANGED <<draft, scanned, shown, approval, approved, told>>


ProcessDies ==
  /\ page = "open" /\ sent = "none"
  /\ page' = "gone"
  /\ UNCHANGED <<draft, scanned, shown, approval, approved, sent, told>>


ReportFailure ==
  /\ page = "gone" /\ sent = "none" /\ approval = "person" /\ ~told
  /\ told' = TRUE
  /\ UNCHANGED <<draft, scanned, page, shown, approval, approved, sent>>

System == WriteDraft \/ RewriteDraft \/ OpenPage \/ AgentPostsSend \/ ProcessSends \/ ProcessDies \/ ReportFailure
Next == System \/ PersonClicksSend
Spec == Init /\ [][Next]_vars
Settled == ~ENABLED System

\* Nothing leaves your machine unless you approved it in person.
OnlyYouApprove == sent # "none" => approval = "person"

\* When you approve, what leaves your machine is exactly what the page showed you,
\* and the CLI scanned that text for secrets.
SentWhatYouSaw == (sent # "none" /\ approval = "person") => (sent = approved /\ sent \in scanned)

\* If you approved a send and nothing went out, you are told so.
ToldWhenSendFails == (Settled /\ approval = "person" /\ sent = "none") => told
====
