---- MODULE Send ----
\* Draft 2 of the specs, for how a handoff leaves the sender's machine
\* (MVP-ID-5, MVP-MSG-2, MVP-MSG-3, MVP-MSG-4). The draft record lives under ~/.handoff,
\* and the agent runs as the same OS user, so it can rewrite the draft and its
\* stored hash together. The page's one-time link travels in the URL that the
\* CLI hands to the browser.

VARIABLES
  draft,     \* the stored draft: "none", "A" (as written and scanned), or "B" (rewritten later)
  scanned,   \* the draft versions that the CLI really scanned
  page,      \* the confirmation page: "closed", "open", or "gone"
  shown,     \* the draft version that the page shows
  approval,  \* who approved the send: "none", "person", or "agent"
  approved,  \* the draft version on the page when someone approved
  sent,      \* the draft version that the relay received, or "none"
  told       \* the person was told that the send failed

vars == <<draft, scanned, page, shown, approval, approved, sent, told>>

Init ==
  /\ draft = "none" /\ scanned = {} /\ page = "closed" /\ shown = "none"
  /\ approval = "none" /\ approved = "none"
  /\ sent = "none" /\ told = FALSE

\* handoff draft validates, scans, and stores the draft with its hash.
WriteDraft ==
  /\ draft = "none"
  /\ draft' = "A" /\ scanned' = {"A"}
  /\ UNCHANGED <<page, shown, approval, approved, sent, told>>

\* The agent, or any process of the same user, rewrites the stored draft and its hash.
\* Only a rewrite before anyone approves matters: after that, the page has done its job or is gone.
RewriteDraft ==
  /\ draft = "A" /\ approval = "none" /\ page # "gone"
  /\ draft' = "B"
  /\ UNCHANGED <<scanned, page, shown, approval, approved, sent, told>>

\* handoff send: the stored hash matches the stored draft, so a detached process opens the page.
\* The detached process reads the draft once into memory, scans those bytes, and shows them.
OpenPage ==
  /\ draft # "none" /\ page = "closed"
  /\ page' = "open" /\ shown' = draft /\ scanned' = scanned \union {draft}
  /\ UNCHANGED <<draft, approval, approved, sent, told>>

PersonClicksSend ==
  /\ page = "open" /\ approval = "none"
  /\ approval' = "person" /\ approved' = shown
  /\ UNCHANGED <<draft, scanned, page, shown, sent, told>>

\* curl -X POST with the token, and with forged Host and Origin headers.
\* The page now asks for a passkey check (Touch ID, Windows Hello, or a security key) over
\* the hash of the shown bytes. The agent can post to the page, but it cannot pass the check.
AgentPostsSend ==
  /\ page = "open" /\ approval = "none"
  /\ FALSE
  /\ approval' = "agent" /\ approved' = shown
  /\ UNCHANGED <<draft, scanned, page, shown, sent, told>>

\* After the approval, the detached process reads the stored draft and sends it.
ProcessSends ==
  /\ page = "open" /\ approval # "none" /\ sent = "none"
  /\ sent' = shown /\ page' = "gone"
  /\ UNCHANGED <<draft, scanned, shown, approval, approved, told>>

\* The laptop sleeps or the detached process crashes before it sends.
ProcessDies ==
  /\ page = "open" /\ sent = "none"
  /\ page' = "gone"
  /\ UNCHANGED <<draft, scanned, shown, approval, approved, sent, told>>

\* handoff status sees that the process is gone after a click and reports a failed send.
ReportFailure ==
  /\ page = "gone" /\ sent = "none" /\ approval = "person" /\ ~told
  /\ told' = TRUE
  /\ UNCHANGED <<draft, scanned, page, shown, approval, approved, sent>>

System == WriteDraft \/ RewriteDraft \/ OpenPage \/ AgentPostsSend \/ ProcessSends \/ ProcessDies \/ ReportFailure
Next == System \/ PersonClicksSend
Spec == Init /\ [][Next]_vars
Settled == ~ENABLED System

\* Nothing leaves your machine unless you approved it in person.
OnlyYouApprove == sent # "none" => approval = "person"

\* When you approve, what leaves your machine is exactly what the page showed you,
\* and the CLI scanned that text for secrets.
SentWhatYouSaw == (sent # "none" /\ approval = "person") => (sent = approved /\ sent \in scanned)

\* If you approved a send and nothing went out, you are told so.
ToldWhenSendFails == (Settled /\ approval = "person" /\ sent = "none") => told
====
