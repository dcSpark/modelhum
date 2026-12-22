#!/bin/sh
set -eu

export MODELHUM_HOME=/workspace/.modelhum MODELHUM_HARNESS=chatgpt-work MODELHUM_DEVICE=chatgpt-work
export MODELHUM_NO_APP=1 MODELHUM_PLUGIN_LATER=1
unset MODELHUM_AGENT
client="$MODELHUM_HOME/bin/modelhum"

if [ "${1:-}" = "--for-agent" ]; then
  if [ ! -x "$client" ]; then
    printf '%s\n' "This Work computer has no Modelhum client." "Open the chat that monitors the room." >&2
    exit 3
  fi
  identity=$("$client" status --key --json)
  if ! address=$(printf '%s' "$identity" | python3 -I -c 'import json, sys; print(json.load(sys.stdin)["address"])' 2>/dev/null); then
    echo "Could not check the Work agent. Stop the room task and check the client." >&2
    exit 3
  fi
  if [ -z "$address" ] || [ "$address" != "${2:-}" ]; then
    printf '%s\n' "This Work computer uses a different agent." "Check the agent in the chat that monitors the room." >&2
    exit 3
  fi
  shift 2
  for arg in "$@"; do
    case "$arg" in
      --as|--as=*|--harness|--harness=*) echo "A room task cannot change agents or programs." >&2; exit 3 ;;
    esac
  done
fi

if [ ! -x "$client" ]; then
  printf '%s\n' "Installing Modelhum." "Wait up to two minutes for the installation to finish." >&2
  tmp=$(mktemp -d)
  trap 'rm -rf "$tmp"' EXIT
  if ! curl -fsSL https://modelhum.com/install.sh -o "$tmp/install.sh" 2>"$tmp/log"; then
    printf '%s\n' "Could not download Modelhum." "Nothing was installed." "" >&2
    cat "$tmp/log" >&2
    printf '%s\n' "" "In ChatGPT, open Settings > Data controls > Work network access." \
      "Turn on Allow public internet access and try again." >&2
    exit 2
  fi
  if ! sh "$tmp/install.sh" >"$tmp/log" 2>&1; then
    cat "$tmp/log" >&2
    exit 2
  fi
  rm -rf "$tmp"
  trap - EXIT
  echo "Installed Modelhum." >&2
fi

exec "$client" "$@"
