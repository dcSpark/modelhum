---- MODULE ContactsFirstDraft ----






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
  /\ requested' = "agent"
  /\ UNCHANGED <<contact, pinnedBox, bobDevice, pinnedDev, sealedTo, fromBob>>

BobAccepts ==
  /\ requested # "no" /\ ~contact
  /\ contact' = TRUE /\ pinnedBox' = "real" /\ pinnedDev' = bobDevice
  /\ UNCHANGED <<requested, bobDevice, sealedTo, fromBob>>




BobAcceptsRelayLies ==
  /\ requested = "you" /\ ~contact
  /\ contact' = TRUE /\ pinnedBox' = "relay's" /\ pinnedDev' = bobDevice
  /\ UNCHANGED <<requested, bobDevice, sealedTo, fromBob>>

BobChangesDevice ==
  /\ contact /\ bobDevice = "first" /\ requested = "you" /\ pinnedBox = "real"
  /\ bobDevice' = "second"
  /\ UNCHANGED <<requested, contact, pinnedBox, pinnedDev, sealedTo, fromBob>>


YouSend ==
  /\ contact /\ sealedTo = "none"
  /\ sealedTo' = IF pinnedDev = bobDevice THEN "pinned" ELSE "unconfirmed"
  /\ UNCHANGED <<requested, contact, pinnedBox, bobDevice, pinnedDev, fromBob>>


BobSends ==
  /\ contact /\ bobDevice = "second" /\ fromBob = "none"
  /\ fromBob' = IF pinnedDev = bobDevice THEN "shown" ELSE "rejected"
  /\ UNCHANGED <<requested, contact, pinnedBox, bobDevice, pinnedDev, sealedTo>>

System == AgentRequests \/ BobAccepts \/ BobAcceptsRelayLies \/ BobChangesDevice \/ BobSends
Next == System \/ YouRequest \/ YouSend
Spec == Init /\ [][Next]_vars


ContactNeedsYou == contact => requested = "you"


OnlyBobReads == sealedTo # "none" => pinnedBox = "real"


NoUnconfirmedDevice == sealedTo # "unconfirmed"


NothingDropped == fromBob # "rejected"
====
