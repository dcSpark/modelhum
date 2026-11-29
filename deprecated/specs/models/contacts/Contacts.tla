---- MODULE Contacts ----





VARIABLES
  requested,
  contact,
  pinnedBox,
  bobDevice,
  pinnedDev,
  sealedTo,
  fromBob

vars == <<requested, contact, pinnedBox, bobDevice, pinnedDev, sealedTo, fromBob>>

Init ==
  /\ requested = "no" /\ contact = FALSE /\ pinnedBox = "none"
  /\ bobDevice = "first" /\ pinnedDev = "none" /\ sealedTo = "none" /\ fromBob = "none"

YouRequest ==
  /\ requested = "no"
  /\ requested' = "you"
  /\ UNCHANGED <<contact, pinnedBox, bobDevice, pinnedDev, sealedTo, fromBob>>


AgentRequests ==
  /\ requested = "no"
  /\ FALSE
  /\ requested' = "agent"
  /\ UNCHANGED <<contact, pinnedBox, bobDevice, pinnedDev, sealedTo, fromBob>>

BobAccepts ==
  /\ requested # "no" /\ ~contact
  /\ contact' = TRUE /\ pinnedBox' = "real" /\ pinnedDev' = bobDevice
  /\ UNCHANGED <<requested, bobDevice, sealedTo, fromBob>>




BobAcceptsRelayLies ==
  /\ requested = "you" /\ ~contact
  /\ FALSE
  /\ contact' = TRUE /\ pinnedBox' = "relay's" /\ pinnedDev' = bobDevice
  /\ UNCHANGED <<requested, bobDevice, sealedTo, fromBob>>

BobChangesDevice ==
  /\ contact /\ bobDevice = "first" /\ requested = "you" /\ pinnedBox = "real"
  /\ bobDevice' = "second"
  /\ UNCHANGED <<requested, contact, pinnedBox, pinnedDev, sealedTo, fromBob>>



YouSend ==
  /\ contact /\ sealedTo = "none" /\ pinnedDev = bobDevice
  /\ sealedTo' = "pinned"
  /\ UNCHANGED <<requested, contact, pinnedBox, bobDevice, pinnedDev, fromBob>>


BobSends ==
  /\ contact /\ bobDevice = "second" /\ fromBob = "none"
  /\ fromBob' = IF pinnedDev = bobDevice THEN "shown" ELSE "held"
  /\ UNCHANGED <<requested, contact, pinnedBox, bobDevice, pinnedDev, sealedTo>>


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

\* You never seal a modelhum to a device of Bob's that you have not confirmed.
NoUnconfirmedDevice == sealedTo # "unconfirmed"

\* A modelhum from Bob is never dropped because he changed devices. It waits for you.
NothingDropped == fromBob # "rejected"
====
