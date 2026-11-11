---- MODULE DeliverFirstDraft ----
\* What happens after you approve a send, as the first draft of mvp.md described it (MVP-MSG-4,
\* MVP-MSG-6, MVP-MSG-8). The CLI makes the message id once, but it builds the envelope
\* again on each attempt, and encryption is randomized, so a rebuilt envelope has new bytes.
\* After the detached process dies, handoff status falls back to "drafted" after 10 minutes.
\* A new handoff send of the same draft gets a new message id.
EXTENDS Naturals

VARIABLES
  relay,     \* the current message id on the relay: "empty" or "stored"
  copies,    \* how many message ids for this handoff the relay stored
  stored,    \* the envelope version the relay stored for the current id, 0 for none
  built,     \* the envelope version the CLI holds now
  status,    \* what handoff status reports: "sending", "sent", "failed", or "not sent"
  proc,      \* the detached process: "alive" or "dead"
  sends      \* how many times you approved this draft

vars == <<relay, copies, stored, built, status, proc, sends>>

Init ==
  /\ relay = "empty" /\ copies = 0 /\ stored = 0 /\ built = 1
  /\ status = "sending" /\ proc = "alive" /\ sends = 1

\* The relay stores the envelope and its answer arrives.
StoredAndAnswered ==
  /\ status = "sending" /\ proc = "alive" /\ relay = "empty"
  /\ relay' = "stored" /\ copies' = copies + 1 /\ stored' = built /\ status' = "sent"
  /\ UNCHANGED <<built, proc, sends>>

\* The relay stores the envelope, but its answer is lost, so the CLI rebuilds and retries.
StoredAnswerLost ==
  /\ status = "sending" /\ proc = "alive" /\ relay = "empty"
  /\ relay' = "stored" /\ copies' = copies + 1 /\ stored' = built /\ built' = built + 1
  /\ UNCHANGED <<status, proc, sends>>

\* The retry reaches the relay with the same id.
RetryArrives ==
  /\ status = "sending" /\ proc = "alive" /\ relay = "stored"
  /\ status' = IF stored = built THEN "sent" ELSE "failed"
  /\ UNCHANGED <<relay, copies, stored, built, proc, sends>>

\* The relay cannot be reached, so the CLI gives up.
RelayUnreachable ==
  /\ status = "sending" /\ proc = "alive" /\ relay = "empty"
  /\ status' = "failed"
  /\ UNCHANGED <<relay, copies, stored, built, proc, sends>>

\* The laptop sleeps or the detached process crashes.
ProcessDies ==
  /\ status = "sending" /\ proc = "alive"
  /\ proc' = "dead"
  /\ UNCHANGED <<relay, copies, stored, built, status, sends>>

\* Ten minutes later, handoff status falls back to the draft.
StatusFallsBack ==
  /\ status = "sending" /\ proc = "dead"
  /\ status' = "not sent"
  /\ UNCHANGED <<relay, copies, stored, built, proc, sends>>

\* You see "failed" or "not sent" and approve the draft again, which makes a new message id.
YouSendAgain ==
  /\ status \in {"failed", "not sent"} /\ sends < 2
  /\ relay' = "empty" /\ stored' = 0 /\ built' = built + 1
  /\ status' = "sending" /\ proc' = "alive" /\ sends' = sends + 1
  /\ UNCHANGED copies

System == StoredAndAnswered \/ StoredAnswerLost \/ RetryArrives \/ RelayUnreachable \/ ProcessDies \/ StatusFallsBack
Next == System \/ YouSendAgain
Spec == Init /\ [][Next]_vars
Settled == ~ENABLED System

\* Your colleague gets each handoff once, however often the CLI retries.
DeliveredOnce == copies <= 1

\* handoff status never says a send failed while the relay holds that message.
StatusTellsTheTruth == status \in {"failed", "not sent"} => relay = "empty"
====
