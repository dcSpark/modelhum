---- MODULE AutoAnswer ----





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
  /\ FALSE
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
  /\ outcome' = IF grant = "auto" /\ trusted /\ live /\ ~(used /\ section = "removed") THEN "sent" ELSE "queued"
  /\ UNCHANGED <<grant, setBy, live, trusted, section, used>>

System == AgentForgesGrant \/ QuestionArrives \/ CheckAndAnswer \/ NoGrant \/ Finish
Next == System \/ YouGrantAuto \/ YouTrustBob \/ YouRevoke \/ YouRemoveSection
Spec == Init /\ [][Next]_vars

\* An answer goes out without your review only under a grant you set in person.
OnlyYourGrants == outcome = "sent" => setBy = "you"

\* No answer goes out under a grant you revoked.
RevokeStopsAnswers == outcome = "sent" => live

\* Once you remove a section from a pack, no answer carries it out without your review.
RemovedStaysOut == outcome = "sent" => ~(used /\ section = "removed")

\* A contact you have not marked trusted never gets an answer you did not review.
NewContactsReviewed == outcome = "sent" => trusted
====
