---- MODULE ContactsFirstDraft ----
\* Becoming Bob's contact and keeping the right keys, as the first draft of mvp.md described it
\* (MVP-CON-1, MVP-CON-2, MVP-CON-4, MVP-READ-2, Crypto). Only accepting a request needs a
\* click, not sending one. The safety number covers the signing keys only. On a send, a 409
\* devices_changed hands the CLI Bob's current keys, and the CLI seals to them. On a read, a
\* message signed by a key that is not pinned is rejected, and no command pins a new key.

VARIABLES
  requested,   \* who asked Bob to connect: "no", "you", or "agent"
  contact,     \* whether you and Bob are contacts
  pinnedBox,   \* the encryption key you pinned for Bob: "none", "real", or "relay's"
  bobDevice,   \* Bob's device: "first" or "second"
  pinnedDev,   \* the device of Bob's that you pinned: "none", "first", or "second"
  sealedTo,    \* the key your last handoff to Bob was sealed to: "none", "pinned", or "unconfirmed"
  fromBob      \* Bob's handoff after his device change: "none", "shown", "held", or "rejected"

vars == <<requested, contact, pinnedBox, bobDevice, pinnedDev, sealedTo, fromBob>>

Init ==
  /\ requested = "no" /\ contact = FALSE /\ pinnedBox = "none"
  /\ bobDevice = "first" /\ pinnedDev = "none" /\ sealedTo = "none" /\ fromBob = "none"

YouRequest ==
  /\ requested = "no"
  /\ requested' = "you"
  /\ UNCHANGED <<contact, pinnedBox, bobDevice, pinnedDev, sealedTo, fromBob>>

\* handoff contacts add needs no click today.
AgentRequests ==
  /\ requested = "no"
  /\ requested' = "agent"
  /\ UNCHANGED <<contact, pinnedBox, bobDevice, pinnedDev, sealedTo, fromBob>>

BobAccepts ==
  /\ requested # "no" /\ ~contact
  /\ contact' = TRUE /\ pinnedBox' = "real" /\ pinnedDev' = bobDevice
  /\ UNCHANGED <<requested, bobDevice, sealedTo, fromBob>>

\* The relay hands you its own encryption key for Bob, next to Bob's real signing key.
\* The safety number covers the signing keys only, so it still matches. The model keeps
\* each attack on its own path, so this one starts from a request you made.
BobAcceptsRelayLies ==
  /\ requested = "you" /\ ~contact
  /\ contact' = TRUE /\ pinnedBox' = "relay's" /\ pinnedDev' = bobDevice
  /\ UNCHANGED <<requested, bobDevice, sealedTo, fromBob>>

BobChangesDevice ==
  /\ contact /\ bobDevice = "first" /\ requested = "you" /\ pinnedBox = "real"
  /\ bobDevice' = "second"
  /\ UNCHANGED <<requested, contact, pinnedBox, pinnedDev, sealedTo, fromBob>>

\* You approve a handoff to Bob. After a 409 devices_changed, the CLI seals to the new key.
YouSend ==
  /\ contact /\ sealedTo = "none"
  /\ sealedTo' = IF pinnedDev = bobDevice THEN "pinned" ELSE "unconfirmed"
  /\ UNCHANGED <<requested, contact, pinnedBox, bobDevice, pinnedDev, fromBob>>

\* Bob sends you a handoff from his second device.
BobSends ==
  /\ contact /\ bobDevice = "second" /\ fromBob = "none"
  /\ fromBob' = IF pinnedDev = bobDevice THEN "shown" ELSE "rejected"
  /\ UNCHANGED <<requested, contact, pinnedBox, bobDevice, pinnedDev, sealedTo>>

System == AgentRequests \/ BobAccepts \/ BobAcceptsRelayLies \/ BobChangesDevice \/ BobSends
Next == System \/ YouRequest \/ YouSend
Spec == Init /\ [][Next]_vars

\* No one becomes your contact unless you asked for it in person.
ContactNeedsYou == contact => requested = "you"

\* What you send to Bob can be read only by Bob's own devices.
OnlyBobReads == sealedTo # "none" => pinnedBox = "real"

\* You never seal a handoff to a device of Bob's that you have not confirmed.
NoUnconfirmedDevice == sealedTo # "unconfirmed"

\* A handoff from Bob is never dropped because he changed devices. It waits for you.
NothingDropped == fromBob # "rejected"
====
