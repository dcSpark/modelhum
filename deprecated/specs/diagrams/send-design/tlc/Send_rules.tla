---- MODULE Send_rules ----
EXTENDS Send
StatechartTLC == INSTANCE TLC
StatechartBroken == (IF OnlyYouApprove THEN {} ELSE {"OnlyYouApprove"}) \cup (IF SentWhatYouSaw THEN {} ELSE {"SentWhatYouSaw"}) \cup (IF ToldWhenSendFails THEN {} ELSE {"ToldWhenSendFails"})
StatechartRules == StatechartBroken = {} \/ StatechartTLC!PrintT(<<"statechart broken", [draft |-> draft, scanned |-> scanned, page |-> page, shown |-> shown, approval |-> approval, approved |-> approved, sent |-> sent, told |-> told], StatechartBroken>>)
====
