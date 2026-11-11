---- MODULE Contacts ----
\* Draft 2 of the specs. Sending a request needs the same passkey check as accepting one. Each
\* device signs its encryption key with its signing key, and the CLI refuses an encryption key
\* without a valid signature. A changed device puts the contact in a "key changed" state: sends
\* wait, Bob's handoffs are held, and handoff contacts trust confirms the new key with a passkey.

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
  /\ FALSE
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
  /\ FALSE
  /\ contact' = TRUE /\ pinnedBox' = "relay's" /\ pinnedDev' = bobDevice
  /\ UNCHANGED <<requested, bobDevice, sealedTo, fromBob>>

BobChangesDevice ==
  /\ contact /\ bobDevice = "first" /\ requested = "you" /\ pinnedBox = "real"
  /\ bobDevice' = "second"
  /\ UNCHANGED <<requested, contact, pinnedBox, pinnedDev, sealedTo, fromBob>>

\* You approve a handoff to Bob. After a 409 devices_changed, the CLI seals to the new key.
\* A send to a contact in the "key changed" state waits until you confirm the new key.
YouSend ==
  /\ contact /\ sealedTo = "none" /\ pinnedDev = bobDevice
  /\ sealedTo' = "pinned"
  /\ UNCHANGED <<requested, contact, pinnedBox, bobDevice, pinnedDev, fromBob>>

\* Bob sends you a handoff from his second device.
BobSends ==
  /\ contact /\ bobDevice = "second" /\ fromBob = "none"
  /\ fromBob' = IF pinnedDev = bobDevice THEN "shown" ELSE "held"
  /\ UNCHANGED <<requested, contact, pinnedBox, bobDevice, pinnedDev, sealedTo>>

\* handoff contacts trust: you confirm Bob's new device with a passkey check.
YouTrustNewKey ==
  /\ contact /\ pinnedDev # bobDevice
  /\ pinnedDev' = bobDevice
  /\ fromBob' = IF fromBob = "held" THEN "shown" ELSE fromBob
  /\ UNCHANGED <<requested, contact, pinnedBox, bobDevice, sealedTo>>

System == AgentRequests \/ BobAccepts \/ BobAcceptsRelayLies \/ BobChangesDevice \/ BobSends
Next == System \/ YouRequest \/ YouSend \/ YouTrustNewKey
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
