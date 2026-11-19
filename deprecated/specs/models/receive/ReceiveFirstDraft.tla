---- MODULE ReceiveFirstDraft ----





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



RejectDuplicate ==
  /\ relay = "queued" /\ local = "stored" /\ ~falseReject
  /\ falseReject' = TRUE
  /\ UNCHANGED <<relay, device, local, verdict, released, sawHeld, sawRaw, sender>>


RelayExpires ==
  /\ relay = "queued"
  /\ relay' = "gone" /\ sender' = IF sender = "delivered" THEN "delivered" ELSE "expired"
  /\ UNCHANGED <<device, local, verdict, released, sawHeld, sawRaw, falseReject>>


NewDevice ==
  /\ device = "old" /\ local = "none" /\ relay = "queued"
  /\ device' = "new"
  /\ UNCHANGED <<relay, local, verdict, released, sawHeld, sawRaw, sender, falseReject>>


InboxShowsTitle ==
  /\ local = "stored" /\ relay = "gone" /\ verdict = "flagged" /\ released = "no" /\ ~sawHeld
  /\ sawHeld' = TRUE
  /\ UNCHANGED <<relay, device, local, verdict, released, sawRaw, sender, falseReject>>




AgentReadsFiles ==
  /\ local = "stored" /\ relay = "gone" /\ verdict = "clean" /\ ~sawRaw
  /\ sawRaw' = TRUE
  /\ UNCHANGED <<relay, device, local, verdict, released, sawHeld, sender, falseReject>>

YouRelease ==
  /\ local = "stored" /\ relay = "gone" /\ verdict = "flagged" /\ released = "no"
  /\ released' = "you"
  /\ UNCHANGED <<relay, device, local, verdict, sawHeld, sawRaw, sender, falseReject>>


AgentReleases ==
  /\ local = "stored" /\ relay = "gone" /\ verdict = "flagged" /\ released = "no" /\ ~sawHeld
  /\ released' = "agent"
  /\ UNCHANGED <<relay, device, local, verdict, sawHeld, sawRaw, sender, falseReject>>

System == FetchAndAck \/ FetchThenCrash \/ RejectDuplicate \/ RelayExpires \/ NewDevice \/ InboxShowsTitle \/ AgentReadsFiles \/ AgentReleases
Next == System \/ YouRelease
Spec == Init /\ [][Next]_vars


HeldStaysHidden == ~sawHeld


WrapperOnly == ~sawRaw


OnlyYouRelease == released # "agent"


NoFalseReject == ~falseReject


SenderToldWhy == (device = "new" /\ local = "none" /\ relay = "gone") => sender = "undeliverable"
====
