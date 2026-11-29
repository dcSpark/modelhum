---- MODULE ModelhumArchitecture ----

VARIABLES anaSAgentClaudeCode, anaSCLIAndApprovalPage, relaySeesOnlyCiphertext, bobSCLIAndWatcher, bobSAgentClaudeCode
vars == <<anaSAgentClaudeCode, anaSCLIAndApprovalPage, relaySeesOnlyCiphertext, bobSCLIAndWatcher, bobSAgentClaudeCode>>

anaSAgentClaudeCodeStates == {"Briefing drafted", "Told Ana it went out", "Waiting for Ana's approval", "Working with Ana"}
anaSCLIAndApprovalPageStates == {"Approval page open, envelope sealed", "Approved with Ana's passkey, signed", "Draft scanned, stored encrypted", "Handed to the relay", "No draft"}
relaySeesOnlyCiphertextStates == {"Ciphertext queued for Bob's device", "Deleted after Bob's acknowledgement", "Fetched by Bob's device", "Nothing stored"}
bobSCLIAndWatcherStates == {"Checking signature and approval against Ana's pinned keys", "Nothing yet", "Stored, held for Bob", "Stored, readable"}
bobSAgentClaudeCodeStates == {"Read the briefing, wrapped", "Told who sent what, no text", "Unaware"}

TypeOK ==
    /\ anaSAgentClaudeCode \in anaSAgentClaudeCodeStates
    /\ anaSCLIAndApprovalPage \in anaSCLIAndApprovalPageStates
    /\ relaySeesOnlyCiphertext \in relaySeesOnlyCiphertextStates
    /\ bobSCLIAndWatcher \in bobSCLIAndWatcherStates
    /\ bobSAgentClaudeCode \in bobSAgentClaudeCodeStates

Init ==
    /\ anaSAgentClaudeCode = "Working with Ana"
    /\ anaSCLIAndApprovalPage = "No draft"
    /\ relaySeesOnlyCiphertext = "Nothing stored"
    /\ bobSCLIAndWatcher = "Nothing yet"
    /\ bobSAgentClaudeCode = "Unaware"

TheAgentSavesACleanDraft ==
    /\ (anaSAgentClaudeCode \in {"Working with Ana"} \/ anaSCLIAndApprovalPage \in {"No draft"})
    /\ \/ (anaSAgentClaudeCode = "Working with Ana" /\ anaSAgentClaudeCode' = "Briefing drafted")
       \/ (anaSAgentClaudeCode \notin {"Working with Ana"} /\ UNCHANGED anaSAgentClaudeCode)
    /\ \/ (anaSCLIAndApprovalPage = "No draft" /\ anaSCLIAndApprovalPage' = "Draft scanned, stored encrypted")
       \/ (anaSCLIAndApprovalPage \notin {"No draft"} /\ UNCHANGED anaSCLIAndApprovalPage)
    /\ UNCHANGED <<relaySeesOnlyCiphertext, bobSCLIAndWatcher, bobSAgentClaudeCode>>

TheAgentRunsModelhumSend ==
    /\ (anaSAgentClaudeCode \in {"Briefing drafted"} \/ anaSCLIAndApprovalPage \in {"Draft scanned, stored encrypted"})
    /\ \/ (anaSAgentClaudeCode = "Briefing drafted" /\ anaSAgentClaudeCode' = "Waiting for Ana's approval")
       \/ (anaSAgentClaudeCode \notin {"Briefing drafted"} /\ UNCHANGED anaSAgentClaudeCode)
    /\ \/ (anaSCLIAndApprovalPage = "Draft scanned, stored encrypted" /\ anaSCLIAndApprovalPage' = "Approval page open, envelope sealed")
       \/ (anaSCLIAndApprovalPage \notin {"Draft scanned, stored encrypted"} /\ UNCHANGED anaSCLIAndApprovalPage)
    /\ UNCHANGED <<relaySeesOnlyCiphertext, bobSCLIAndWatcher, bobSAgentClaudeCode>>

AnaRefusesOnThePage ==
    /\ (anaSAgentClaudeCode \in {"Waiting for Ana's approval"} \/ anaSCLIAndApprovalPage \in {"Approval page open, envelope sealed"})
    /\ \/ (anaSAgentClaudeCode = "Waiting for Ana's approval" /\ anaSAgentClaudeCode' = "Briefing drafted")
       \/ (anaSAgentClaudeCode \notin {"Waiting for Ana's approval"} /\ UNCHANGED anaSAgentClaudeCode)
    /\ \/ (anaSCLIAndApprovalPage = "Approval page open, envelope sealed" /\ anaSCLIAndApprovalPage' = "Draft scanned, stored encrypted")
       \/ (anaSCLIAndApprovalPage \notin {"Approval page open, envelope sealed"} /\ UNCHANGED anaSCLIAndApprovalPage)
    /\ UNCHANGED <<relaySeesOnlyCiphertext, bobSCLIAndWatcher, bobSAgentClaudeCode>>

TheAgentChecksTheStatus ==
    /\ \/ (anaSAgentClaudeCode = "Waiting for Ana's approval" /\ relaySeesOnlyCiphertext \in {"Ciphertext queued for Bob's device", "Deleted after Bob's acknowledgement", "Fetched by Bob's device"} /\ anaSAgentClaudeCode' = "Told Ana it went out")
    /\ UNCHANGED <<anaSCLIAndApprovalPage, relaySeesOnlyCiphertext, bobSCLIAndWatcher, bobSAgentClaudeCode>>

TheScannerRefusesADraftWithASecret ==
    /\ \/ (anaSCLIAndApprovalPage = "No draft" /\ anaSCLIAndApprovalPage' = "No draft")
    /\ UNCHANGED <<anaSAgentClaudeCode, relaySeesOnlyCiphertext, bobSCLIAndWatcher, bobSAgentClaudeCode>>

TheAgentPostsItsOwnApprovalAndIsRefused ==
    /\ \/ (anaSCLIAndApprovalPage = "Approval page open, envelope sealed" /\ anaSCLIAndApprovalPage' = "Approval page open, envelope sealed")
    /\ UNCHANGED <<anaSAgentClaudeCode, relaySeesOnlyCiphertext, bobSCLIAndWatcher, bobSAgentClaudeCode>>

AnaApprovesWithHerPasskey ==
    /\ \/ (anaSCLIAndApprovalPage = "Approval page open, envelope sealed" /\ anaSCLIAndApprovalPage' = "Approved with Ana's passkey, signed")
    /\ UNCHANGED <<anaSAgentClaudeCode, relaySeesOnlyCiphertext, bobSCLIAndWatcher, bobSAgentClaudeCode>>

TheRelayAcceptsTheEnvelope ==
    /\ (anaSCLIAndApprovalPage \in {"Approved with Ana's passkey, signed"} \/ (relaySeesOnlyCiphertext = "Nothing stored" /\ anaSCLIAndApprovalPage = "Approved with Ana's passkey, signed"))
    /\ \/ (anaSCLIAndApprovalPage = "Approved with Ana's passkey, signed" /\ anaSCLIAndApprovalPage' = "Handed to the relay")
       \/ (anaSCLIAndApprovalPage \notin {"Approved with Ana's passkey, signed"} /\ UNCHANGED anaSCLIAndApprovalPage)
    /\ \/ (relaySeesOnlyCiphertext = "Nothing stored" /\ anaSCLIAndApprovalPage = "Approved with Ana's passkey, signed" /\ relaySeesOnlyCiphertext' = "Ciphertext queued for Bob's device")
       \/ (~((relaySeesOnlyCiphertext = "Nothing stored" /\ anaSCLIAndApprovalPage = "Approved with Ana's passkey, signed")) /\ UNCHANGED relaySeesOnlyCiphertext)
    /\ UNCHANGED <<anaSAgentClaudeCode, bobSCLIAndWatcher, bobSAgentClaudeCode>>

BobSWatcherFetchesTheEnvelope ==
    /\ (relaySeesOnlyCiphertext \in {"Ciphertext queued for Bob's device"} \/ bobSCLIAndWatcher \in {"Nothing yet"})
    /\ \/ (relaySeesOnlyCiphertext = "Ciphertext queued for Bob's device" /\ relaySeesOnlyCiphertext' = "Fetched by Bob's device")
       \/ (relaySeesOnlyCiphertext \notin {"Ciphertext queued for Bob's device"} /\ UNCHANGED relaySeesOnlyCiphertext)
    /\ \/ (bobSCLIAndWatcher = "Nothing yet" /\ bobSCLIAndWatcher' = "Checking signature and approval against Ana's pinned keys")
       \/ (bobSCLIAndWatcher \notin {"Nothing yet"} /\ UNCHANGED bobSCLIAndWatcher)
    /\ UNCHANGED <<anaSAgentClaudeCode, anaSCLIAndApprovalPage, bobSAgentClaudeCode>>

BobSCLIAcknowledgesIt ==
    /\ \/ (relaySeesOnlyCiphertext = "Fetched by Bob's device" /\ bobSCLIAndWatcher \in {"Stored, held for Bob", "Stored, readable"} /\ relaySeesOnlyCiphertext' = "Deleted after Bob's acknowledgement")
    /\ UNCHANGED <<anaSAgentClaudeCode, anaSCLIAndApprovalPage, bobSCLIAndWatcher, bobSAgentClaudeCode>>

TheScanIsClean ==
    /\ \/ (bobSCLIAndWatcher = "Checking signature and approval against Ana's pinned keys" /\ bobSCLIAndWatcher' = "Stored, readable")
    /\ UNCHANGED <<anaSAgentClaudeCode, anaSCLIAndApprovalPage, relaySeesOnlyCiphertext, bobSAgentClaudeCode>>

TheTripwireMatches ==
    /\ \/ (bobSCLIAndWatcher = "Checking signature and approval against Ana's pinned keys" /\ bobSCLIAndWatcher' = "Stored, held for Bob")
    /\ UNCHANGED <<anaSAgentClaudeCode, anaSCLIAndApprovalPage, relaySeesOnlyCiphertext, bobSAgentClaudeCode>>

BobReleasesItWithHisPasskey ==
    /\ \/ (bobSCLIAndWatcher = "Stored, held for Bob" /\ bobSCLIAndWatcher' = "Stored, readable")
    /\ UNCHANGED <<anaSAgentClaudeCode, anaSCLIAndApprovalPage, relaySeesOnlyCiphertext, bobSAgentClaudeCode>>

AHookTellsBobSSession ==
    /\ \/ (bobSAgentClaudeCode = "Unaware" /\ bobSCLIAndWatcher \in {"Stored, held for Bob", "Stored, readable"} /\ bobSAgentClaudeCode' = "Told who sent what, no text")
    /\ UNCHANGED <<anaSAgentClaudeCode, anaSCLIAndApprovalPage, relaySeesOnlyCiphertext, bobSCLIAndWatcher>>

TheAgentTriesToReadAHeldModelhumAndGetsRuleNamesOnly ==
    /\ \/ (bobSAgentClaudeCode = "Told who sent what, no text" /\ bobSCLIAndWatcher = "Stored, held for Bob" /\ bobSAgentClaudeCode' = "Told who sent what, no text")
    /\ UNCHANGED <<anaSAgentClaudeCode, anaSCLIAndApprovalPage, relaySeesOnlyCiphertext, bobSCLIAndWatcher>>

BobAsksAndTheAgentRunsModelhumRead ==
    /\ \/ (bobSAgentClaudeCode = "Told who sent what, no text" /\ bobSCLIAndWatcher = "Stored, readable" /\ bobSAgentClaudeCode' = "Read the briefing, wrapped")
    /\ UNCHANGED <<anaSAgentClaudeCode, anaSCLIAndApprovalPage, relaySeesOnlyCiphertext, bobSCLIAndWatcher>>

Next == TheAgentSavesACleanDraft \/ TheAgentRunsModelhumSend \/ AnaRefusesOnThePage \/ TheAgentChecksTheStatus \/ TheScannerRefusesADraftWithASecret \/ TheAgentPostsItsOwnApprovalAndIsRefused \/ AnaApprovesWithHerPasskey \/ TheRelayAcceptsTheEnvelope \/ BobSWatcherFetchesTheEnvelope \/ BobSCLIAcknowledgesIt \/ TheScanIsClean \/ TheTripwireMatches \/ BobReleasesItWithHisPasskey \/ AHookTellsBobSSession \/ TheAgentTriesToReadAHeldModelhumAndGetsRuleNamesOnly \/ BobAsksAndTheAgentRunsModelhumRead

Spec == Init /\ [][Next]_vars

QueuedBeforeApproval == ~(relaySeesOnlyCiphertext = "Ciphertext queued for Bob's device" /\ anaSCLIAndApprovalPage = "Approval page open, envelope sealed")

QueuedFromDraft == ~(relaySeesOnlyCiphertext = "Ciphertext queued for Bob's device" /\ anaSCLIAndApprovalPage = "Draft scanned, stored encrypted")

AgentReadsHeld == ~(bobSAgentClaudeCode = "Read the briefing, wrapped" /\ bobSCLIAndWatcher = "Stored, held for Bob")

NoticeBeforeCheck == ~(bobSAgentClaudeCode = "Told who sent what, no text" /\ bobSCLIAndWatcher = "Checking signature and approval against Ana's pinned keys")

NoticeBeforeFetch == ~(bobSAgentClaudeCode = "Told who sent what, no text" /\ bobSCLIAndWatcher = "Nothing yet")

ToldSentButNot == ~(anaSAgentClaudeCode = "Told Ana it went out" /\ relaySeesOnlyCiphertext = "Nothing stored")

====
