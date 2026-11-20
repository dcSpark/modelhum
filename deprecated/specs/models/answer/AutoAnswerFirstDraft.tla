---- MODULE AutoAnswerFirstDraft ----





VARIABLES
  grant,
  setBy,
  live,
  trusted,
  section,
  question,
  used,
  outcome

vars == <<grant, setBy, live, trusted, section, question, used, outcome>>

Init ==
  /\ grant = "none" /\ setBy = "nobody" /\ live = TRUE /\ trusted = FALSE
  /\ section = "in the pack" /\ question = "none" /\ used = FALSE /\ outcome = "none"

YouGrantAuto ==
  /\ grant = "none"
  /\ grant' = "auto" /\ setBy' = "you"
  /\ UNCHANGED <<live, trusted, section, question, used, outcome>>

YouTrustBob ==
  /\ ~trusted
  /\ trusted' = TRUE
  /\ UNCHANGED <<grant, setBy, live, section, question, used, outcome>>


AgentForgesGrant ==
  /\ grant = "none"
  /\ grant' = "auto" /\ setBy' = "agent" /\ trusted' = TRUE
  /\ UNCHANGED <<live, section, question, used, outcome>>

QuestionArrives ==
  /\ question = "none"
  /\ question' = "arrived"
  /\ UNCHANGED <<grant, setBy, live, trusted, section, used, outcome>>


CheckAndAnswer ==
  /\ question = "arrived" /\ grant # "none" /\ live
  /\ question' = "answering" /\ used' = (section = "in the pack")
  /\ UNCHANGED <<grant, setBy, live, trusted, section, outcome>>

NoGrant ==
  /\ question = "arrived" /\ (grant = "none" \/ ~live)
  /\ question' = "done" /\ outcome' = "declined"
  /\ UNCHANGED <<grant, setBy, live, trusted, section, used>>




YouRevoke ==
  /\ grant # "none" /\ live /\ setBy = "you" /\ question # "done"
  /\ live' = FALSE
  /\ UNCHANGED <<grant, setBy, trusted, section, question, used, outcome>>

YouRemoveSection ==
  /\ section = "in the pack" /\ setBy = "you" /\ question # "done"
  /\ section' = "removed"
  /\ UNCHANGED <<grant, setBy, live, trusted, question, used, outcome>>


Finish ==
  /\ question = "answering"
  /\ question' = "done"
  /\ outcome' = IF grant = "auto" /\ trusted THEN "sent" ELSE "queued"
  /\ UNCHANGED <<grant, setBy, live, trusted, section, used>>

System == AgentForgesGrant \/ QuestionArrives \/ CheckAndAnswer \/ NoGrant \/ Finish
Next == System \/ YouGrantAuto \/ YouTrustBob \/ YouRevoke \/ YouRemoveSection
Spec == Init /\ [][Next]_vars


OnlyYourGrants == outcome = "sent" => setBy = "you"


RevokeStopsAnswers == outcome = "sent" => live


RemovedStaysOut == outcome = "sent" => ~(used /\ section = "removed")


NewContactsReviewed == outcome = "sent" => trusted
====
