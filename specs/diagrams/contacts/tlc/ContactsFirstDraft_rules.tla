---- MODULE ContactsFirstDraft_rules ----
EXTENDS ContactsFirstDraft
StatechartTLC == INSTANCE TLC
StatechartBroken == (IF ContactNeedsYou THEN {} ELSE {"ContactNeedsYou"}) \cup (IF OnlyBobReads THEN {} ELSE {"OnlyBobReads"}) \cup (IF NoUnconfirmedDevice THEN {} ELSE {"NoUnconfirmedDevice"}) \cup (IF NothingDropped THEN {} ELSE {"NothingDropped"})
StatechartRules == StatechartBroken = {} \/ StatechartTLC!PrintT(<<"statechart broken", [requested |-> requested, contact |-> contact, pinnedBox |-> pinnedBox, bobDevice |-> bobDevice, pinnedDev |-> pinnedDev, sealedTo |-> sealedTo, fromBob |-> fromBob], StatechartBroken>>)
====
