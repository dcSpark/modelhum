---- MODULE AutoAnswerFirstDraft_rules ----
EXTENDS AutoAnswerFirstDraft
StatechartTLC == INSTANCE TLC
StatechartBroken == (IF OnlyYourGrants THEN {} ELSE {"OnlyYourGrants"}) \cup (IF RevokeStopsAnswers THEN {} ELSE {"RevokeStopsAnswers"}) \cup (IF RemovedStaysOut THEN {} ELSE {"RemovedStaysOut"}) \cup (IF NewContactsReviewed THEN {} ELSE {"NewContactsReviewed"})
StatechartRules == StatechartBroken = {} \/ StatechartTLC!PrintT(<<"statechart broken", [grant |-> grant, setBy |-> setBy, live |-> live, trusted |-> trusted, section |-> section, question |-> question, used |-> used, outcome |-> outcome], StatechartBroken>>)
====
