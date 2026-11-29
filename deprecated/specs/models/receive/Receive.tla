---- MODULE Receive ----




VARIABLES
  relay,
  device,
  local,
  verdict,
  released,
  sawHeld,
  sawRaw,
  sender,
  falseReject

vars == <<relay, device, local, verdict, released, sawHeld, sawRaw, sender, falseReject>>

Init ==
  /\ relay = "queued" /\ device = "old" /\ local = "none" /\ verdict = "none"
  /\ released = "no" /\ sawHeld = FALSE /\ sawRaw = FALSE /\ sender = "queued" /\ falseReject = FALSE


FetchAndAck ==
  /\ relay = "queued" /\ device = "old" /\ local = "none"
  /\ \E v \in {"clean", "flagged"} : verdict' = v
  /\ local' = "stored" /\ relay' = "gone" /\ sender' = "delivered"
  /\ UNCHANGED <<device, released, sawHeld, sawRaw, falseReject>>




FetchThenCrash ==
  /\ relay = "queued" /\ device = "old" /\ local = "none"
  /\ verdict' = "clean" /\ local' = "stored" /\ sender' = "delivered"
  /\ UNCHANGED <<relay, device, released, sawHeld, sawRaw, falseReject>>


AckDuplicate ==
  /\ relay = "queued" /\ local = "stored"
  /\ relay' = "gone"
  /\ UNCHANGED <<device, local, verdict, released, sawHeld, sawRaw, sender, falseReject>>


RelayExpires ==
  /\ relay = "queued" /\ device = "old"
  /\ relay' = "gone" /\ sender' = IF sender = "delivered" THEN "delivered" ELSE "expired"
  /\ UNCHANGED <<device, local, verdict, released, sawHeld, sawRaw, falseReject>>


NewDevice ==
  /\ device = "old" /\ local = "none" /\ relay = "queued"
  /\ device' = "new" /\ relay' = "gone" /\ sender' = "undeliverable"
  /\ UNCHANGED <<local, verdict, released, sawHeld, sawRaw, falseReject>>


InboxShowsTitle ==
  /\ local = "stored" /\ relay = "gone" /\ verdict = "flagged" /\ released = "no" /\ ~sawHeld
  /\ FALSE
  /\ sawHeld' = TRUE
  /\ UNCHANGED <<relay, device, local, verdict, released, sawRaw, sender, falseReject>>




AgentReadsFiles ==
  /\ local = "stored" /\ relay = "gone" /\ verdict = "clean" /\ ~sawRaw
  /\ FALSE
  /\ sawRaw' = TRUE
  /\ UNCHANGED <<relay, device, local, verdict, released, sawHeld, sender, falseReject>>

YouRelease ==
  /\ local = "stored" /\ relay = "gone" /\ verdict = "flagged" /\ released = "no"
  /\ released' = "you"
  /\ UNCHANGED <<relay, device, local, verdict, sawHeld, sawRaw, sender, falseReject>>


AgentReleases ==
  /\ local = "stored" /\ relay = "gone" /\ verdict = "flagged" /\ released = "no" /\ ~sawHeld
  /\ FALSE
  /\ released' = "agent"
  /\ UNCHANGED <<relay, device, local, verdict, sawHeld, sawRaw, sender, falseReject>>

System == FetchAndAck \/ FetchThenCrash \/ AckDuplicate \/ RelayExpires \/ NewDevice \/ InboxShowsTitle \/ AgentReadsFiles \/ AgentReleases
Next == System \/ YouRelease
Spec == Init /\ [][Next]_vars

\* Your agent sees nothing that a held message says until you release it.
HeldStaysHidden == ~sawHeld

\* Your agent sees message text only inside the modelhum wrapper.
WrapperOnly == ~sawRaw

\* Only you can release a held message.
OnlyYouRelease == released # "agent"

\* A modelhum you already have is never logged as rejected.
NoFalseReject == ~falseReject

\* If you change devices before a message reaches you, its sender is told it could not be delivered.
SenderToldWhy == (device = "new" /\ local = "none" /\ relay = "gone") => sender = "undeliverable"
====
