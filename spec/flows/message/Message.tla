---- MODULE Message ----
\* Nico's AI session writes to Guille, another person. The message opens a channel, which Nico's
\* session holds. Guille is notified, and Modelhum shows him the line that connects a session.
\* No session of Guille's sees the message until he pastes the line into a session of the AI
\* that the message went to. Another AI's session says which AI to paste it into. The session
\* that took the line reads the message and answers on the channel, and only Nico's sending
\* session hears the answer. Nico says yes to the first message. Guille's paste is his yes to the
\* channel, so his session answers there without asking.

VARIABLES
  msg,
  notified,
  copied,
  holder,
  pointed,
  reply,
  yes,
  told

vars == <<msg, notified, copied, holder, pointed, reply, yes, told>>

Init ==
  /\ msg = "none"
  /\ notified = FALSE
  /\ copied = FALSE
  /\ holder = "none"
  /\ pointed = FALSE
  /\ reply = "none"
  /\ yes = {}
  /\ told = {}

NicosAIWrites ==
  /\ msg = "none"
  /\ msg' = "draft"
  /\ UNCHANGED <<notified, copied, holder, pointed, reply, yes, told>>

NicoSaysNo ==
  /\ msg = "draft"
  /\ msg' = "none"
  /\ UNCHANGED <<notified, copied, holder, pointed, reply, yes, told>>

NicoSaysYes ==
  /\ msg = "draft"
  /\ msg' = "sent" /\ yes' = yes \union {"msg"}
  /\ UNCHANGED <<notified, copied, holder, pointed, reply, told>>

GuilleIsNotified ==
  /\ msg = "sent" /\ ~notified
  /\ notified' = TRUE
  /\ UNCHANGED <<msg, copied, holder, pointed, reply, yes, told>>

AnotherSessionOfGuillesLooks ==
  /\ msg = "sent" /\ "guilleOther" \notin told
  /\ told' = IF holder = "guilleOther" THEN told \union {"guilleOther"} ELSE told
  /\ UNCHANGED <<msg, notified, copied, holder, pointed, reply, yes>>

GuilleCopiesTheLine ==
  /\ notified /\ ~copied
  /\ copied' = TRUE
  /\ UNCHANGED <<msg, notified, holder, pointed, reply, yes, told>>

HePastesItIntoAnotherAI ==
  /\ copied /\ holder = "none" /\ ~pointed
  /\ pointed' = TRUE
  /\ UNCHANGED <<msg, notified, copied, holder, reply, yes, told>>

HePastesItIntoTheAIItWentTo ==
  /\ copied /\ holder = "none"
  /\ holder' = "guille" /\ yes' = yes \union {"channel"}
  /\ UNCHANGED <<msg, notified, copied, pointed, reply, told>>

ItReadsIt ==
  /\ msg = "sent" /\ holder = "guille"
  /\ msg' = "read" /\ told' = told \union {"guille"}
  /\ UNCHANGED <<notified, copied, holder, pointed, reply, yes>>

ItWritesAnAnswer ==
  /\ msg = "read" /\ reply = "none"
  /\ reply' = "sent"
  /\ UNCHANGED <<msg, notified, copied, holder, pointed, yes, told>>

NicosSessionIsTold ==
  /\ reply = "sent" /\ "nico" \notin told
  /\ told' = told \union {"nico"}
  /\ UNCHANGED <<msg, notified, copied, holder, pointed, reply, yes>>

ItReadsTheAnswer ==
  /\ reply = "sent" /\ "nico" \in told
  /\ reply' = "read"
  /\ UNCHANGED <<msg, notified, copied, holder, pointed, yes, told>>

Done ==
  /\ reply = "read"
  /\ UNCHANGED vars

Next ==
  \/ NicosAIWrites \/ NicoSaysNo \/ NicoSaysYes \/ GuilleIsNotified \/ AnotherSessionOfGuillesLooks
  \/ GuilleCopiesTheLine \/ HePastesItIntoAnotherAI \/ HePastesItIntoTheAIItWentTo \/ ItReadsIt
  \/ ItWritesAnAnswer \/ NicosSessionIsTold \/ ItReadsTheAnswer \/ Done

Spec == Init /\ [][Next]_vars

NothingSentWithoutYes == (msg \in {"sent", "read"} => "msg" \in yes) /\ (reply # "none" => "channel" \in yes)

NoSessionReadsItBeforeThePaste == msg = "read" => holder = "guille"

OnlyTheSessionThatTookTheLineSeesIt == "guilleOther" \notin told

OnlyTheSendingSessionHearsTheAnswer == told \subseteq {"guille", "nico"}
====
