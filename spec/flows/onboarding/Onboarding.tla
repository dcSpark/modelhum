---- MODULE Onboarding ----
\* How a person installs Handoff on a Mac and sets it up, as the code does it, on a relay
\* where people sign in. Claude Code and Codex are on the Mac when it installs. Another AI, such
\* as Grok or Hermes, can come later.
\*
\* The person pastes the install line into an AI, which shows the command and runs it once the
\* person agrees (install.sh). The installer checks every file of the release against its
\* checksums before it puts any in place: the client, the app, and the skills handoff,
\* create-channel-here and connect-to-channel. One that fails stops the install, and nothing is
\* installed. Otherwise each AI on the Mac gets the skills.
\*
\* Setup opens the relay's page, where the person signs in and approves an agent for each ticked
\* AI, or declines. The request lasts ten minutes. A relay older than this Handoff answers that it
\* has not been updated yet, and nothing changes until it is. An AI that gets an agent later, from
\* the app's Add or from the line in Add an AI, gets the skills with it (rule A-20).

VARIABLES
  mac,        \* "none", "asked", "checking", "refused", "installed", "waiting", "declined", "expired", "ready"
  relayOld,   \* the relay is older than this Handoff
  blocked,    \* setup ran on the older relay, and was told that it has not been updated yet
  skills,     \* the AIs with the Handoff skills
  agents,     \* the AIs with an agent of their own
  ticked,     \* the AIs ticked on the sign-in page
  approved,   \* the AIs that the person approved an agent for, on the page or with Add
  later       \* an AI installed after Handoff: "none", "here"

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

\* ---- install ----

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

\* ---- setup ----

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

\* ---- later ----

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

\* ---- the rules ----

\* No AI gets the skills from a release that has a file that failed its check.
NothingFromAFailedCheck == mac \in {"none", "asked", "checking", "refused"} => skills = {}

\* An AI gets an agent only when the person approved it: on the sign-in page, or with Add.
AgentOnlyWithYourYes == agents \subseteq approved

\* Every AI with an agent has the skills, so it knows how to use Handoff.
EveryAgentKnowsHandoff == agents \subseteq skills

\* Nothing is set up on a relay that is older than this Handoff.
NothingOnAnOlderRelay == relayOld => agents = {}
====
