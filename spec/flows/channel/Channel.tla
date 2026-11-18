---- MODULE Channel ----
\* A conversation on a channel between two AI sessions, as the code does it (rule A-21).
\* The first session is a Claude Code session. The other is a Codex session, or a second Claude
\* Code session, which is the same agent as the first.
\*
\* The person types /create-channel-here in the first session and pastes the line it prints into
\* the other. A Handoff older than the relay is told to update and does nothing until it does.
\* Each message is shown to the person, and sent only on their yes. The other session is told of
\* it by a notice or by handoff wait, reads it, and replies the same way. A session never hears
\* of its own message, and no third session hears of either.
\*
\* A third session that pastes the line: one of the first session's agent is refused, because
\* the relay keeps the thread to the two agents of its first message. One of Codex's agent takes
\* Codex's end over, which is how a new session continues after the one before ended. When both
\* ends are sessions of one agent, a new session cannot take an end over yet.

VARIABLES
  other,     \* "codex" or "claude": the agent of the other session
  chan,      \* "none", "open", "connected"
  holder,    \* who holds the other end: "none", "first", "new" (a new session that took it over)
  alive,     \* the session that holds the other end is running
  outdated,  \* the other session's Handoff is older than the relay
  toldOld,   \* it was told to update
  ping,      \* the first message: "none", "draft", "sent", "read"
  pong,      \* the reply: "none", "draft", "sent", "read"
  yes,       \* the messages that the person said yes to
  told,      \* who was told of which message, as <<session, message>>
  third,     \* a third session of the first session's agent: "none", "refused"
  takeover   \* a new session of the other agent pasted the line: "none", "worked", "refused"

vars == <<other, chan, holder, alive, outdated, toldOld, ping, pong, yes, told, third, takeover>>

Init ==
  /\ other \in {"codex", "claude"}
  /\ chan = "none"
  /\ holder = "none"
  /\ alive = FALSE
  /\ outdated \in IF other = "codex" THEN BOOLEAN ELSE {FALSE}
  /\ toldOld = FALSE
  /\ ping = "none" /\ pong = "none"
  /\ yes = {}
  /\ told = {}
  /\ third = "none"
  /\ takeover = "none"

\* The session that a message is for: the end that did not send it.
OtherEnd == holder

YouOpenAChannel ==
  /\ chan = "none"
  /\ chan' = "open"
  /\ UNCHANGED <<other, holder, alive, outdated, toldOld, ping, pong, yes, told, third, takeover>>

YouPasteTheLine ==
  /\ chan = "open" /\ holder = "none" /\ ~(outdated /\ toldOld)
  /\ IF outdated
       THEN /\ toldOld' = TRUE /\ UNCHANGED <<chan, holder, alive>>
       ELSE /\ chan' = "connected" /\ holder' = "first" /\ alive' = TRUE /\ UNCHANGED toldOld
  /\ UNCHANGED <<other, outdated, ping, pong, yes, told, third, takeover>>

ItUpdates ==
  /\ outdated /\ toldOld
  /\ outdated' = FALSE /\ toldOld' = FALSE
  /\ UNCHANGED <<other, chan, holder, alive, ping, pong, yes, told, third, takeover>>

AThirdSessionPastesTheLine ==
  /\ chan = "connected" /\ third = "none"
  /\ third' = "refused"
  /\ UNCHANGED <<other, chan, holder, alive, outdated, toldOld, ping, pong, yes, told, takeover>>

\* ---- the first message ----

TheFirstAIWrites ==
  /\ chan = "connected" /\ ping = "none"
  /\ ping' = "draft"
  /\ UNCHANGED <<other, chan, holder, alive, outdated, toldOld, pong, yes, told, third, takeover>>

YouSayNoToIt ==
  /\ ping = "draft"
  /\ ping' = "none"
  /\ UNCHANGED <<other, chan, holder, alive, outdated, toldOld, pong, yes, told, third, takeover>>

YouSayYesToIt ==
  /\ ping = "draft"
  /\ ping' = "sent" /\ yes' = yes \union {"ping"}
  /\ UNCHANGED <<other, chan, holder, alive, outdated, toldOld, pong, told, third, takeover>>

TheOtherSessionIsTold ==
  /\ ping = "sent" /\ alive /\ <<OtherEnd, "ping">> \notin told
  /\ told' = told \union {<<OtherEnd, "ping">>}
  /\ UNCHANGED <<other, chan, holder, alive, outdated, toldOld, ping, pong, yes, third, takeover>>

ItReadsIt ==
  /\ ping = "sent" /\ alive /\ <<OtherEnd, "ping">> \in told
  /\ ping' = "read"
  /\ UNCHANGED <<other, chan, holder, alive, outdated, toldOld, pong, yes, told, third, takeover>>

\* ---- the reply ----

ItWritesAReply ==
  /\ ping = "read" /\ pong = "none" /\ alive
  /\ pong' = "draft"
  /\ UNCHANGED <<other, chan, holder, alive, outdated, toldOld, ping, yes, told, third, takeover>>

YouSayNoToTheReply ==
  /\ pong = "draft"
  /\ pong' = "none"
  /\ UNCHANGED <<other, chan, holder, alive, outdated, toldOld, ping, yes, told, third, takeover>>

YouSayYesToTheReply ==
  /\ pong = "draft" /\ alive
  /\ pong' = "sent" /\ yes' = yes \union {"pong"}
  /\ UNCHANGED <<other, chan, holder, alive, outdated, toldOld, ping, told, third, takeover>>

TheFirstSessionIsTold ==
  /\ pong = "sent" /\ <<"opener", "pong">> \notin told
  /\ told' = told \union {<<"opener", "pong">>}
  /\ UNCHANGED <<other, chan, holder, alive, outdated, toldOld, ping, pong, yes, third, takeover>>

ItReadsTheReply ==
  /\ pong = "sent" /\ <<"opener", "pong">> \in told
  /\ pong' = "read"
  /\ UNCHANGED <<other, chan, holder, alive, outdated, toldOld, ping, yes, told, third, takeover>>

\* ---- a session ends ----

TheOtherSessionEnds ==
  /\ holder # "none" /\ alive /\ pong \notin {"sent", "read"}
  /\ alive' = FALSE
  /\ pong' = IF pong = "draft" THEN "none" ELSE pong
  /\ UNCHANGED <<other, chan, holder, outdated, toldOld, ping, yes, told, third, takeover>>

ANewSessionPastesTheLine ==
  /\ holder # "none" /\ ~alive /\ takeover # "refused"
  /\ IF other = "codex"
       THEN /\ holder' = "new" /\ alive' = TRUE /\ takeover' = "worked"
       ELSE /\ takeover' = "refused" /\ UNCHANGED <<holder, alive>>
  /\ UNCHANGED <<other, chan, outdated, toldOld, ping, pong, yes, told, third>>

\* The person starts over with a new channel, after a new session could not take the end over.
YouOpenANewChannel ==
  /\ takeover = "refused"
  /\ chan' = "open" /\ holder' = "none" /\ alive' = FALSE
  /\ ping' = "none" /\ pong' = "none" /\ yes' = {} /\ told' = {} /\ third' = "none" /\ takeover' = "none"
  /\ UNCHANGED <<other, outdated, toldOld>>

Done ==
  /\ pong = "read"
  /\ UNCHANGED vars

Next ==
  \/ YouOpenAChannel \/ YouPasteTheLine \/ ItUpdates \/ AThirdSessionPastesTheLine
  \/ TheFirstAIWrites \/ YouSayNoToIt \/ YouSayYesToIt \/ TheOtherSessionIsTold \/ ItReadsIt
  \/ ItWritesAReply \/ YouSayNoToTheReply \/ YouSayYesToTheReply \/ TheFirstSessionIsTold \/ ItReadsTheReply
  \/ TheOtherSessionEnds \/ ANewSessionPastesTheLine \/ YouOpenANewChannel \/ Done

Spec == Init /\ [][Next]_vars

\* ---- the rules ----

\* Nothing is sent without the person's yes.
NothingSentWithoutYes == (ping \in {"sent", "read"} => "ping" \in yes) /\ (pong \in {"sent", "read"} => "pong" \in yes)

\* A session is never told of its own message.
NeverToldOfItsOwn == <<"opener", "ping">> \notin told /\ <<"first", "pong">> \notin told /\ <<"new", "pong">> \notin told

\* No session but the two ends hears of a message on the channel.
OnlyTheTwoEnds == \A t \in told : t[1] \in {"opener", "first", "new"}

\* When the other session ends, a new session of its AI can take its place on the channel.
ANewSessionCanTakeOver == takeover # "refused"
====
