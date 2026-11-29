---- MODULE Onboarding ----

VARIABLES
  mac,
  relayOld,
  blocked,
  skills,
  agents,
  ticked,
  approved,
  later

vars == <<mac, relayOld, blocked, skills, agents, ticked, approved, later>>

Init ==
  /\ mac = "none"
  /\ relayOld \in BOOLEAN
  /\ blocked = FALSE
  /\ skills = {}
  /\ agents = {}
  /\ ticked = {}
  /\ approved = {}
  /\ later = "none"

YouPasteTheInstallLine ==
  /\ mac = "none"
  /\ mac' = "asked"
  /\ UNCHANGED <<relayOld, blocked, skills, agents, ticked, approved, later>>

YouSayNoToTheCommand ==
  /\ mac = "asked"
  /\ mac' = "none"
  /\ UNCHANGED <<relayOld, blocked, skills, agents, ticked, approved, later>>

YouSayYes ==
  /\ mac = "asked"
  /\ mac' = "checking"
  /\ UNCHANGED <<relayOld, blocked, skills, agents, ticked, approved, later>>

AFileFailsItsCheck ==
  /\ mac = "checking"
  /\ mac' = "refused"
  /\ UNCHANGED <<relayOld, blocked, skills, agents, ticked, approved, later>>

YouInstallAgain ==
  /\ mac = "refused"
  /\ mac' = "checking"
  /\ UNCHANGED <<relayOld, blocked, skills, agents, ticked, approved, later>>

EveryFilePasses ==
  /\ mac = "checking"
  /\ mac' = "installed"
  /\ skills' = {"claude", "codex"}
  /\ UNCHANGED <<relayOld, blocked, agents, ticked, approved, later>>

TheAIRunsSetup ==
  /\ mac = "installed"
  /\ ~blocked
  /\ IF relayOld
       THEN /\ blocked' = TRUE /\ UNCHANGED <<mac, ticked>>
       ELSE /\ mac' = "waiting" /\ ticked' = {"claude", "codex"} /\ UNCHANGED blocked
  /\ UNCHANGED <<relayOld, skills, agents, approved, later>>

TheRelayIsUpdated ==
  /\ relayOld
  /\ relayOld' = FALSE
  /\ blocked' = FALSE
  /\ UNCHANGED <<mac, skills, agents, ticked, approved, later>>

YouUntickCodex ==
  /\ mac = "waiting" /\ "codex" \in ticked
  /\ ticked' = ticked \ {"codex"}
  /\ UNCHANGED <<mac, relayOld, blocked, skills, agents, approved, later>>

YouTickCodex ==
  /\ mac = "waiting" /\ "codex" \notin ticked
  /\ ticked' = ticked \union {"codex"}
  /\ UNCHANGED <<mac, relayOld, blocked, skills, agents, approved, later>>

YouApprove ==
  /\ mac = "waiting"
  /\ mac' = "ready"
  /\ approved' = approved \union ticked
  /\ agents' = agents \union ticked
  /\ UNCHANGED <<relayOld, blocked, skills, ticked, later>>

YouDecline ==
  /\ mac = "waiting"
  /\ mac' = "declined"
  /\ UNCHANGED <<relayOld, blocked, skills, agents, ticked, approved, later>>

TenMinutesPass ==
  /\ mac = "waiting"
  /\ mac' = "expired"
  /\ UNCHANGED <<relayOld, blocked, skills, agents, ticked, approved, later>>

SetupRunsAgain ==
  /\ mac \in {"declined", "expired"}
  /\ mac' = "waiting"
  /\ ticked' = {"claude", "codex"}
  /\ UNCHANGED <<relayOld, blocked, skills, agents, approved, later>>

YouAddCodex ==
  /\ mac = "ready" /\ "codex" \notin agents
  /\ approved' = approved \union {"codex"}
  /\ agents' = agents \union {"codex"}
  /\ UNCHANGED <<mac, relayOld, blocked, skills, ticked, later>>

YouInstallAnotherAI ==
  /\ mac = "ready" /\ later = "none"
  /\ later' = "here"
  /\ UNCHANGED <<mac, relayOld, blocked, skills, agents, ticked, approved>>

YouAddIt ==
  /\ mac = "ready" /\ later = "here" /\ "other" \notin agents
  /\ approved' = approved \union {"other"}
  /\ agents' = agents \union {"other"}
  /\ skills' = skills \union {"other"}
  /\ UNCHANGED <<mac, relayOld, blocked, ticked, later>>

Done ==
  /\ mac = "ready" /\ agents = {"claude", "codex", "other"}
  /\ UNCHANGED vars

Next ==
  \/ YouPasteTheInstallLine \/ YouSayNoToTheCommand \/ YouSayYes
  \/ AFileFailsItsCheck \/ YouInstallAgain \/ EveryFilePasses
  \/ TheAIRunsSetup \/ TheRelayIsUpdated
  \/ YouUntickCodex \/ YouTickCodex \/ YouApprove \/ YouDecline \/ TenMinutesPass \/ SetupRunsAgain
  \/ YouAddCodex \/ YouInstallAnotherAI \/ YouAddIt \/ Done

Spec == Init /\ [][Next]_vars

NothingFromAFailedCheck == mac \in {"none", "asked", "checking", "refused"} => skills = {}

AgentOnlyWithYourYes == agents \subseteq approved

EveryAgentKnowsModelhum == agents \subseteq skills

NothingOnAnOlderRelay == relayOld => agents = {}
====
