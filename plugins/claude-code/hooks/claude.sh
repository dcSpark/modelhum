#!/bin/sh
# Claude Code runs this from the Modelhum plugin's hooks (claude.json), with the event's JSON on
# stdin and one word that says what to do:
#   hook    when a session starts and at each prompt: tell the session about new messages
#   waiter  in the background: end with code 2 when a message arrives, which wakes an idle session
#   gate    before each Bash command: after a wake, hold modelhum read until the person types
# It gives both to the modelhum client. Where the client is not installed, it ends at once with
# code 0 and says nothing, and the session continues as before. On Windows, Claude Code runs it
# with Git Bash, where the client is modelhum.exe.
case "${1:-}" in
  hook | waiter | gate) ;;
  *) exit 0 ;;
esac
client="${MODELHUM_HOME:-$HOME/.modelhum}/bin/modelhum"
[ -f "$client" ] || client="$client.exe"
[ -x "$client" ] || exit 0
# Code 2 from the waiter is the wake. Any other problem stays quiet, as the client's own do.
"$client" notice "$1" --harness claude
code=$?
if [ "$1" = waiter ] && [ "$code" = 2 ]; then exit 2; fi
exit 0
