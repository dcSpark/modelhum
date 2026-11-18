---- MODULE NoticeFirstDraft_rules ----
EXTENDS NoticeFirstDraft
StatechartTLC == INSTANCE TLC
StatechartBroken == (IF YouHearAboutIt THEN {} ELSE {"YouHearAboutIt"}) \cup (IF IdleSessionCanWake THEN {} ELSE {"IdleSessionCanWake"}) \cup (IF ToldOnlyOnce THEN {} ELSE {"ToldOnlyOnce"}) \cup (IF NoStaleNotice THEN {} ELSE {"NoStaleNotice"})
StatechartRules == StatechartBroken = {} \/ StatechartTLC!PrintT(<<"statechart broken", [arrived |-> arrived, onRelay |-> onRelay, stored |-> stored, announced |-> announced, pending |-> pending, watcher |-> watcher, crashes |-> crashes, seq |-> seq, open |-> open, busy |-> busy, waiter |-> waiter, heard |-> heard, told |-> told, stale |-> stale, read |-> read], StatechartBroken>>)
====
