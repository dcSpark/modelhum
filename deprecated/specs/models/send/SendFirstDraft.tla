---- MODULE SendFirstDraft ----
\* How a handoff leaves the sender's machine, as the first draft of mvp.md described it
\* (MVP-MSG-2, MVP-MSG-3, MVP-MSG-4). The draft record lives under ~/.handoff,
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
OpenPage ==
  /\ draft # "none" /\ page = "closed"
  /\ page' = "open" /\ shown' = draft
  /\ UNCHANGED <<draft, scanned, approval, approved, sent, told>>

PersonClicksSend ==
  /\ page = "open" /\ approval = "none"
  /\ approval' = "person" /\ approved' = shown
  /\ UNCHANGED <<draft, scanned, page, shown, sent, told>>

\* The agent reads the page link from the process list or browser history and POSTs Send
\* with forged Host and Origin headers, or answers the TTY prompt through a pseudo-terminal.
AgentPostsSend ==
  /\ page = "open" /\ approval = "none"
  /\ approval' = "agent" /\ approved' = shown
  /\ UNCHANGED <<draft, scanned, page, shown, sent, told>>

\* After the approval, the detached process reads the stored draft and sends it.
ProcessSends ==
  /\ page = "open" /\ approval # "none" /\ sent = "none"
  /\ sent' = draft /\ page' = "gone"
  /\ UNCHANGED <<draft, scanned, shown, approval, approved, told>>

\* The laptop sleeps or the detached process crashes before it sends.
ProcessDies ==
  /\ page = "open" /\ sent = "none"
  /\ page' = "gone"
  /\ UNCHANGED <<draft, scanned, shown, approval, approved, sent, told>>

\* mvp.md has handoff status fall back to "drafted" after 10 minutes, which says
\* nothing about a click that was lost. No step tells the person.

System == WriteDraft \/ RewriteDraft \/ OpenPage \/ AgentPostsSend \/ ProcessSends \/ ProcessDies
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
