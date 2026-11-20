#!/bin/sh
# Codex runs this when a session starts and at each prompt, with the event's JSON on stdin. It
# gives both to the handoff client, which tells the session about new messages. Where the client
# is not installed, it ends at once and says nothing, and the session continues as before.
client="${HANDOFF_HOME:-$HOME/.handoff}/bin/handoff"
[ -x "$client" ] || exit 0
"$client" notice hook --harness codex || :
exit 0
