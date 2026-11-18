---- MODULE DeliverFirstDraft_rules ----
EXTENDS DeliverFirstDraft
StatechartTLC == INSTANCE TLC
StatechartBroken == (IF DeliveredOnce THEN {} ELSE {"DeliveredOnce"}) \cup (IF StatusTellsTheTruth THEN {} ELSE {"StatusTellsTheTruth"})
StatechartRules == StatechartBroken = {} \/ StatechartTLC!PrintT(<<"statechart broken", [relay |-> relay, copies |-> copies, stored |-> stored, built |-> built, status |-> status, proc |-> proc, sends |-> sends], StatechartBroken>>)
====
