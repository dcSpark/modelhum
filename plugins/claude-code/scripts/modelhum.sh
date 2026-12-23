#!/bin/sh
set -eu

if [ -n "${CLAUDECODE:-}" ] && [ "${CLAUDE_CODE_REMOTE:-}" != true ]; then
  printf '%s\n' "This script is for Claude web." "" "Use the local Modelhum client in Claude Code." >&2
  exit 3
fi

export HOME="${HOME:?}/.claude-web"
export MODELHUM_HOME="$HOME/.modelhum" MODELHUM_HARNESS=claude-web MODELHUM_DEVICE=claude-web
export MODELHUM_LAUNCH="claude-web:${CLAUDE_CODE_SESSION_ID:-claude-web}" MODELHUM_NO_APP=1 MODELHUM_PLUGIN_LATER=1
export MODELHUM_FLAVOR="@flavor@" MODELHUM_RELAY="@relay@" MODELHUM_AUTO_UPDATE=off
unset MODELHUM_AGENT XDG_CONFIG_HOME CLAUDE_CONFIG_DIR CODEX_HOME
client="$MODELHUM_HOME/bin/modelhum"

case "${1:-}" in
  devices)
    if [ "${2:-}" != approve ]; then
      printf '%s\n' "Claude web can only approve a device." "" "Use Claude Code on your computer for other changes to devices." >&2
      exit 1
    fi ;;
  notice-waiter)
    [ "${CLAUDE_CODE_REMOTE:-}" = true ] && [ -x "$client" ] || exit 0
    exec "$client" notice waiter ;;
  wait-for-reply|stop-watching)
    set -- notice "$@" ;;
  setup|update)
    if [ "$#" != 1 ]; then
      printf '%s\n' "Claude web cannot use these options." "" "Run $1 without options." >&2
      exit 1
    fi
    if [ "$1" = update ] && [ ! -x "$client" ]; then
      printf '%s\n' "This chat has no Modelhum client." "" "Set up Modelhum before you update it." >&2
      exit 3
    fi
    if [ "$1" = update ] || [ ! -x "$client" ]; then
      echo "Installing Modelhum in Claude web." >&2
      MODELHUM_BUNDLED_PLUGIN="@archive@" MODELHUM_DOWNLOAD_BASE="$MODELHUM_RELAY/download/@release@" sh "$(dirname "$0")/install.sh" >&2
    fi
    if [ "$1" = update ]; then exec "$client" version; fi
    exec "$client" setup --agent claude --wait 0 --no-browser ;;
  status|contacts|send|inbox|read|channel|create-channel-here|connect-to-channel|leave-channel|close-channel|start-session-on-device|reset|version) ;;
  *)
    printf '%s\n' "Claude web cannot run this command." "" "Use Claude Code on your computer." >&2
    exit 1 ;;
esac

for arg do
  case "$arg" in
    --as|--as=*|--harness|--harness=*|--here|--here=*|--listen|--listen=*)
      printf '%s\n' "Claude web cannot use this option." "" "Use Claude Code on your computer." >&2
      exit 1 ;;
  esac
done

if [ ! -x "$client" ]; then
  printf '%s\n' "This chat has no Modelhum client." "" "Ask to set up Modelhum in Claude web." >&2
  exit 3
fi
exec "$client" "$@"
