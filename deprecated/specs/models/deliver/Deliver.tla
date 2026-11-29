---- MODULE Deliver ----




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


StoredAnswerLost ==
  /\ status = "sending" /\ proc = "alive" /\ relay = "empty"
  /\ relay' = "stored" /\ copies' = copies + 1 /\ stored' = built
  /\ UNCHANGED <<built, status, proc, sends>>

RetryArrives ==
  /\ status = "sending" /\ proc = "alive" /\ relay = "stored"
  /\ status' = IF stored = built THEN "sent" ELSE "failed"
  /\ UNCHANGED <<relay, copies, stored, built, proc, sends>>


RelayUnreachable ==
  /\ status = "sending" /\ proc = "alive" /\ relay = "empty"
  /\ status' = "failed"
  /\ UNCHANGED <<relay, copies, stored, built, proc, sends>>

ProcessDies ==
  /\ status = "sending" /\ proc = "alive"
  /\ proc' = "dead"
  /\ UNCHANGED <<relay, copies, stored, built, status, sends>>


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

\* Your colleague gets each modelhum once, however often the CLI retries.
DeliveredOnce == copies <= 1

\* modelhum status never says a send failed while the relay holds that message.
StatusTellsTheTruth == status \in {"failed", "not sent"} => relay = "empty"
====
