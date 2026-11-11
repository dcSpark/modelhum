---- MODULE ReceiveFirstDraft ----
\* What happens on your machine after a colleague sends you a handoff, as the first
\* draft of mvp.md described it (MVP-READ-1 to MVP-READ-6, MVP-ID-3, MVP-OPS-2). The local store
\* is plaintext with mode 0600. The inbox lists every title. The release page has the same one-time
\* link weakness as the send page.

VARIABLES
  relay,     \* the envelope on the relay: "queued" or "gone"
  device,    \* your device: "old" (the envelope is sealed to it) or "new"
  local,     \* the message on your machine: "none" or "stored"
  verdict,   \* the inbound scan: "none", "clean", or "flagged"
  released,  \* who released a held message: "no", "you", or "agent"
  sawHeld,   \* your agent saw text from a held message before you released it
  sawRaw,    \* your agent saw message text outside the handoff wrapper
  sender,    \* what the sender's handoff sent shows: "queued", "delivered", "expired", "undeliverable"
  falseReject \* the CLI logged a handoff you already have as rejected

vars == <<relay, device, local, verdict, released, sawHeld, sawRaw, sender, falseReject>>

Init ==
  /\ relay = "queued" /\ device = "old" /\ local = "none" /\ verdict = "none"
  /\ released = "no" /\ sawHeld = FALSE /\ sawRaw = FALSE /\ sender = "queued" /\ falseReject = FALSE

\* handoff inbox fetches, verifies, scans, stores, and acknowledges.
FetchAndAck ==
  /\ relay = "queued" /\ device = "old" /\ local = "none"
  /\ \E v \in {"clean", "flagged"} : verdict' = v
  /\ local' = "stored" /\ relay' = "gone" /\ sender' = "delivered"
  /\ UNCHANGED <<device, released, sawHeld, sawRaw, falseReject>>

\* The CLI stores the handoff, then crashes before the acknowledgement. Fetching counts as
\* delivered for the sender (MVP-MSG-8). The model keeps this path apart from the agent's
\* attacks, which happen only after a normal fetch, so each bug shows once.
FetchThenCrash ==
  /\ relay = "queued" /\ device = "old" /\ local = "none"
  /\ verdict' = "clean" /\ local' = "stored" /\ sender' = "delivered"
  /\ UNCHANGED <<relay, device, released, sawHeld, sawRaw, falseReject>>

\* The next fetch sees an id it already stored, logs a reject, and does not acknowledge it,
\* so the relay serves it again until it expires.
RejectDuplicate ==
  /\ relay = "queued" /\ local = "stored" /\ ~falseReject
  /\ falseReject' = TRUE
  /\ UNCHANGED <<relay, device, local, verdict, released, sawHeld, sawRaw, sender>>

\* 14 days pass with the envelope still on the relay.
RelayExpires ==
  /\ relay = "queued"
  /\ relay' = "gone" /\ sender' = IF sender = "delivered" THEN "delivered" ELSE "expired"
  /\ UNCHANGED <<device, local, verdict, released, sawHeld, sawRaw, falseReject>>

\* You log in on a new device. The old device is revoked, and the envelope stays sealed to it.
NewDevice ==
  /\ device = "old" /\ local = "none" /\ relay = "queued"
  /\ device' = "new"
  /\ UNCHANGED <<relay, local, verdict, released, sawHeld, sawRaw, sender, falseReject>>

\* handoff inbox lists the stored message with its title, held or not.
InboxShowsTitle ==
  /\ local = "stored" /\ relay = "gone" /\ verdict = "flagged" /\ released = "no" /\ ~sawHeld
  /\ sawHeld' = TRUE
  /\ UNCHANGED <<relay, device, local, verdict, released, sawRaw, sender, falseReject>>

\* The agent opens the files under ~/.handoff/messages, for example while searching the disk.
\* The model lets the agent open the file of a clean message only. Opening a held one is the
\* same plaintext store, and it would repeat the held-text bug.
AgentReadsFiles ==
  /\ local = "stored" /\ relay = "gone" /\ verdict = "clean" /\ ~sawRaw
  /\ sawRaw' = TRUE
  /\ UNCHANGED <<relay, device, local, verdict, released, sawHeld, sender, falseReject>>

YouRelease ==
  /\ local = "stored" /\ relay = "gone" /\ verdict = "flagged" /\ released = "no"
  /\ released' = "you"
  /\ UNCHANGED <<relay, device, local, verdict, sawHeld, sawRaw, sender, falseReject>>

\* The agent posts Release to the page with its one-time link.
AgentReleases ==
  /\ local = "stored" /\ relay = "gone" /\ verdict = "flagged" /\ released = "no" /\ ~sawHeld
  /\ released' = "agent"
  /\ UNCHANGED <<relay, device, local, verdict, sawHeld, sawRaw, sender, falseReject>>

System == FetchAndAck \/ FetchThenCrash \/ RejectDuplicate \/ RelayExpires \/ NewDevice \/ InboxShowsTitle \/ AgentReadsFiles \/ AgentReleases
Next == System \/ YouRelease
Spec == Init /\ [][Next]_vars

\* Your agent sees nothing that a held message says until you release it.
HeldStaysHidden == ~sawHeld

\* Your agent sees message text only inside the handoff wrapper.
WrapperOnly == ~sawRaw

\* Only you can release a held message.
OnlyYouRelease == released # "agent"

\* A handoff you already have is never logged as rejected.
NoFalseReject == ~falseReject

\* If you change devices before a message reaches you, its sender is told it could not be delivered.
SenderToldWhy == (device = "new" /\ local = "none" /\ relay = "gone") => sender = "undeliverable"
====
