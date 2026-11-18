---- MODULE AutoAnswer ----
\* Draft 2 of the specs. Grants and trust levels are records signed with your passkey, and
\* the watcher ignores a record without a valid signature. Right before an answer leaves,
\* code checks the grant again and checks that every section the answer used is still in
\* the pack. An answer that fails goes to your review queue.

VARIABLES
  grant,     \* Bob's grant: "none", "review", or "auto"
  setBy,     \* who set the grant: "nobody", "you", or "agent"
  live,      \* the grant is not revoked
  trusted,   \* Bob's trust level is "trusted"
  section,   \* the sensitive section: "in the pack" or "removed"
  question,  \* Bob's question: "none", "arrived", "answering", or "done"
  used,      \* the answer draws on the sensitive section
  outcome    \* "none", "sent", "queued", or "declined"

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

\* A manipulated agent writes an auto grant and a trusted level into the local records.
AgentForgesGrant ==
  /\ grant = "none"
  /\ FALSE
  /\ grant' = "auto" /\ setBy' = "agent" /\ trusted' = TRUE
  /\ UNCHANGED <<live, section, question, used, outcome>>

QuestionArrives ==
  /\ question = "none"
  /\ question' = "arrived"
  /\ UNCHANGED <<grant, setBy, live, trusted, section, used, outcome>>

\* Code checks the grant, then the answerer reads the pack as it is now.
CheckAndAnswer ==
  /\ question = "arrived" /\ grant # "none" /\ live
  /\ question' = "answering" /\ used' = (section = "in the pack")
  /\ UNCHANGED <<grant, setBy, live, trusted, section, outcome>>

NoGrant ==
  /\ question = "arrived" /\ (grant = "none" \/ ~live)
  /\ question' = "done" /\ outcome' = "declined"
  /\ UNCHANGED <<grant, setBy, live, trusted, section, used>>

\* Revoking or removing after the answer left changes nothing the rules check, so the model
\* allows both only while the question is open. You do not know about a grant the agent
\* wrote, so you revoke only grants you made.
YouRevoke ==
  /\ grant # "none" /\ live /\ setBy = "you" /\ question # "done"
  /\ live' = FALSE
  /\ UNCHANGED <<grant, setBy, trusted, section, question, used, outcome>>

YouRemoveSection ==
  /\ section = "in the pack" /\ setBy = "you" /\ question # "done"
  /\ section' = "removed"
  /\ UNCHANGED <<grant, setBy, live, trusted, question, used, outcome>>

\* The checks before sending: auto grant and trusted contact send, anything else queues.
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
