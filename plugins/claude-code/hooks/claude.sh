#!/bin/sh
# Claude Code runs this from the Modelhum plugin with one word that says what to do:
#   hook    when a session starts and at each prompt: tell the session about new messages
#   waiter  in the background: end with code 2 when a message arrives, which wakes an idle session
#   gate    before each Bash command: after a wake, hold modelhum read until the person types
#   mcp     as the plugin's MCP server: the modelhum client's tools, as Claude Code
# A hook gives the event's JSON on stdin and its word to the modelhum client. Where the client is
# not installed, a hook ends at once with code 0 and says nothing, and the session continues as
# before. On Windows, Claude Code runs it with Git Bash, where the client is modelhum.exe.
case "${1:-}" in
  hook | waiter | gate | mcp) ;;
  *) exit 0 ;;
esac
client="${MODELHUM_HOME:-$HOME/.modelhum}/bin/modelhum"
[ -f "$client" ] || client="$client.exe"
if [ "$1" = mcp ]; then
  if [ ! -x "$client" ]; then
    printf '%s\n' "modelhum: the Modelhum MCP server did not start, because the modelhum client is not installed." "" "To install it, run:" "  curl -fsSL https://modelhum.com/install.sh | sh" >&2
    exit 1
  fi
  exec "$client" mcp --harness claude
fi
[ -x "$client" ] || exit 0
# Code 2 from the waiter is the wake. Any other problem stays quiet, as the client's own do.
"$client" notice "$1" --harness claude
code=$?
if [ "$1" = waiter ] && [ "$code" = 2 ]; then exit 2; fi
exit 0
