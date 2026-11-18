---- MODULE ReceiveFirstDraft_rules ----
EXTENDS ReceiveFirstDraft
StatechartTLC == INSTANCE TLC
StatechartBroken == (IF HeldStaysHidden THEN {} ELSE {"HeldStaysHidden"}) \cup (IF WrapperOnly THEN {} ELSE {"WrapperOnly"}) \cup (IF OnlyYouRelease THEN {} ELSE {"OnlyYouRelease"}) \cup (IF SenderToldWhy THEN {} ELSE {"SenderToldWhy"}) \cup (IF NoFalseReject THEN {} ELSE {"NoFalseReject"})
StatechartRules == StatechartBroken = {} \/ StatechartTLC!PrintT(<<"statechart broken", [relay |-> relay, device |-> device, local |-> local, verdict |-> verdict, released |-> released, sawHeld |-> sawHeld, sawRaw |-> sawRaw, sender |-> sender, falseReject |-> falseReject], StatechartBroken>>)
====
