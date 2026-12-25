#!/bin/sh
set -eu

# Claude Code sets CLAUDECODE, and CLAUDE_CODE_REMOTE in the cloud: https://code.claude.com/docs/en/env-vars
# The Claude desktop app sets CLAUDE_CODE_IS_COWORK for a Cowork task. Anthropic does not document it.
# Such a task runs its commands in a virtual machine, which does not have the computer's client:
# https://claude.com/docs/cowork/guide/network-access
session_kind() {
  if [ "${CLAUDE_CODE_REMOTE:-}" = true ]; then
    echo cloud
  elif [ -z "${CLAUDECODE:-}" ]; then
    echo web-chat
  elif [ "${CLAUDE_CODE_IS_COWORK:-}" = 1 ] && [ ! -x "${MODELHUM_HOME:-${HOME:?}/.modelhum}/bin/modelhum" ]; then
    echo cowork-task
  else
    echo computer
  fi
}

if [ "$(session_kind)" = computer ]; then
  printf '%s\n' "This is Claude Code on the computer." "It uses the installed Modelhum client." "" \
    "Run the command with that client, for example:" "  ~/.modelhum/bin/modelhum status" >&2
  exit 3
fi

export HOME="${HOME:?}/.claude-web"
export MODELHUM_HOME="$HOME/.modelhum" MODELHUM_HARNESS=claude-web MODELHUM_DEVICE=claude-web
export MODELHUM_LAUNCH="claude-web:${CLAUDE_CODE_SESSION_ID:-claude-web}" MODELHUM_NO_APP=1 MODELHUM_PLUGIN_LATER=1
export MODELHUM_FLAVOR="@flavor@" MODELHUM_RELAY="@relay@" MODELHUM_AUTO_UPDATE=off
unset MODELHUM_AGENT XDG_CONFIG_HOME CLAUDE_CONFIG_DIR CODEX_HOME
client="$MODELHUM_HOME/bin/modelhum"

# Claude's network answers 403 for a host that its setting does not allow:
# https://code.claude.com/docs/en/errors
check_network() {
  command -v curl >/dev/null 2>&1 || return 0
  host=${MODELHUM_RELAY#*://}
  answer=$(curl -s -o /dev/null -w '%{http_connect} %{http_code}' --max-time 20 "$MODELHUM_RELAY/v1/config") || true
  case "$answer" in
    "403 "* | *" 403") problem="The network setting of this chat does not allow $host." ;;
    *" 000") problem="This chat got no answer from $host." ;;
    *) return 0 ;;
  esac
  printf '%s\n' "$problem" "Nothing was changed." "" \
    "To let Claude reach $host, do these steps in Claude:" \
    "- Open Settings > Capabilities." \
    '- Turn on "Use the internet while making files".' \
    '- Select Manage next to "Allowed websites".' \
    "- Add this website: $host" "" \
    "On a Team or Enterprise plan, an Owner does this in Organization settings > Capabilities." \
    "The Free plan does not have this list." \
    "A Claude Code cloud session has its own list, in the network access of its environment." "" \
    "Then ask Claude to set up Modelhum again." \
    "If the problem stays, start a new chat." >&2
  exit 2
}

case "${1:-}" in
  devices)
    if [ "${2:-}" != approve ]; then
      printf '%s\n' "A Claude chat can only approve a device." "" "Use Modelhum on your computer for other changes to devices." >&2
      exit 1
    fi ;;
  notice-waiter)
    [ "${CLAUDE_CODE_REMOTE:-}" = true ] && [ -x "$client" ] || exit 0
    exec "$client" notice waiter ;;
  wait-for-reply|stop-watching)
    set -- notice "$@" ;;
  setup|update)
    if [ "$#" != 1 ]; then
      printf '%s\n' "A Claude chat cannot use these options." "" "Run $1 without options." >&2
      exit 1
    fi
    if [ "$1" = update ] && [ ! -x "$client" ]; then
      printf '%s\n' "This chat has no Modelhum client." "" "Set up Modelhum before you update it." >&2
      exit 3
    fi
    check_network
    if [ "$1" = update ] || [ ! -x "$client" ]; then
      echo "Installing Modelhum for this chat." >&2
      MODELHUM_BUNDLED_PLUGIN="@archive@" MODELHUM_DOWNLOAD_BASE="$MODELHUM_RELAY/download/@release@" sh "$(dirname "$0")/install.sh" >&2
    fi
    if [ "$1" = update ]; then exec "$client" version; fi
    exec "$client" setup --agent claude --wait 0 --no-browser ;;
  status|contacts|send|inbox|read|reply|channel|create-channel-here|connect-to-channel|leave-channel|close-channel|sessions|start-session-on-device|analytics|reset|version) ;;
  *)
    printf '%s\n' "A Claude chat cannot run this command." "" "Use Modelhum on your computer." >&2
    exit 1 ;;
esac

for arg do
  case "$arg" in
    --as|--as=*|--harness|--harness=*|--here|--here=*|--listen|--listen=*)
      printf '%s\n' "A Claude chat cannot use this option." "" "Use Modelhum on your computer." >&2
      exit 1 ;;
  esac
done

if [ ! -x "$client" ]; then
  printf '%s\n' "This chat has no Modelhum client." "" "Ask Claude to set up Modelhum in this chat." >&2
  exit 3
fi
exec "$client" "$@"
