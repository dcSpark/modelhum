---- MODULE SendFirstDraft ----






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
  /\ page' = "open" /\ shown' = draft
  /\ UNCHANGED <<draft, scanned, approval, approved, sent, told>>

PersonClicksSend ==
  /\ page = "open" /\ approval = "none"
  /\ approval' = "person" /\ approved' = shown
  /\ UNCHANGED <<draft, scanned, page, shown, sent, told>>



AgentPostsSend ==
  /\ page = "open" /\ approval = "none"
  /\ approval' = "agent" /\ approved' = shown
  /\ UNCHANGED <<draft, scanned, page, shown, sent, told>>


ProcessSends ==
  /\ page = "open" /\ approval # "none" /\ sent = "none"
  /\ sent' = draft /\ page' = "gone"
  /\ UNCHANGED <<draft, scanned, shown, approval, approved, told>>


ProcessDies ==
  /\ page = "open" /\ sent = "none"
  /\ page' = "gone"
  /\ UNCHANGED <<draft, scanned, shown, approval, approved, sent, told>>




System == WriteDraft \/ RewriteDraft \/ OpenPage \/ AgentPostsSend \/ ProcessSends \/ ProcessDies
Next == System \/ PersonClicksSend
Spec == Init /\ [][Next]_vars
Settled == ~ENABLED System


OnlyYouApprove == sent # "none" => approval = "person"



SentWhatYouSaw == (sent # "none" /\ approval = "person") => (sent = approved /\ sent \in scanned)


ToldWhenSendFails == (Settled /\ approval = "person" /\ sent = "none") => told
====
