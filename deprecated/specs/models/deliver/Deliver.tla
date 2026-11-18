---- MODULE Deliver ----
\* Draft 2 of the specs. Before the first attempt, the CLI writes an outbound record with the
\* message id and the exact envelope bytes. Every retry sends those bytes again. A dead
\* process is resumed from the record by the next handoff status. The CLI refuses to send a
\* draft again while its outbound record says the relay may have it.
EXTENDS Naturals

VARIABLES relay, copies, stored, built, status, proc, sends

vars == <<relay, copies, stored, built, status, proc, sends>>

Init ==
  /\ relay = "empty" /\ copies = 0 /\ stored = 0 /\ built = 1
  /\ status = "sending" /\ proc = "alive" /\ sends = 1

StoredAndAnswered ==
  /\ status = "sending" /\ proc = "alive" /\ relay = "empty"
  /\ relay' = "stored" /\ copies' = copies + 1 /\ stored' = built /\ status' = "sent"
  /\ UNCHANGED <<built, proc, sends>>

\* The answer is lost. The CLI keeps the same bytes from the outbound record.
StoredAnswerLost ==
  /\ status = "sending" /\ proc = "alive" /\ relay = "empty"
  /\ relay' = "stored" /\ copies' = copies + 1 /\ stored' = built
  /\ UNCHANGED <<built, status, proc, sends>>

RetryArrives ==
  /\ status = "sending" /\ proc = "alive" /\ relay = "stored"
  /\ status' = IF stored = built THEN "sent" ELSE "failed"
  /\ UNCHANGED <<relay, copies, stored, built, proc, sends>>

\* The CLI reports a failure only when the relay never answered any attempt.
RelayUnreachable ==
  /\ status = "sending" /\ proc = "alive" /\ relay = "empty"
  /\ status' = "failed"
  /\ UNCHANGED <<relay, copies, stored, built, proc, sends>>

ProcessDies ==
  /\ status = "sending" /\ proc = "alive"
  /\ proc' = "dead"
  /\ UNCHANGED <<relay, copies, stored, built, status, sends>>

\* The next handoff status finds the outbound record and resumes sending the same bytes.
ResumeFromRecord ==
  /\ status = "sending" /\ proc = "dead"
  /\ proc' = "alive"
  /\ UNCHANGED <<relay, copies, stored, built, status, sends>>

YouSendAgain ==
  /\ status \in {"failed", "not sent"} /\ sends < 2 /\ relay = "empty"
  /\ relay' = "empty" /\ stored' = 0 /\ built' = built + 1
  /\ status' = "sending" /\ proc' = "alive" /\ sends' = sends + 1
  /\ UNCHANGED copies

System == StoredAndAnswered \/ StoredAnswerLost \/ RetryArrives \/ RelayUnreachable \/ ProcessDies \/ ResumeFromRecord
Next == System \/ YouSendAgain
Spec == Init /\ [][Next]_vars
Settled == ~ENABLED System

\* Your colleague gets each handoff once, however often the CLI retries.
DeliveredOnce == copies <= 1

\* handoff status never says a send failed while the relay holds that message.
StatusTellsTheTruth == status \in {"failed", "not sent"} => relay = "empty"
====
