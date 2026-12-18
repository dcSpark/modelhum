#!/bin/sh
set -eu

export MODELHUM_HOME=/workspace/.modelhum MODELHUM_HARNESS=chatgpt-work MODELHUM_DEVICE=chatgpt-work
export MODELHUM_NO_APP=1 MODELHUM_PLUGIN_LATER=1
unset MODELHUM_AGENT
client="$MODELHUM_HOME/bin/modelhum"

if [ "${1:-}" = wake ]; then
  printf '%s\n' "Modelhum Private has no automatic notices." "" "Ask ChatGPT to check your inbox or wait in this chat." >&2
  exit 3
fi
if [ ! -x "$client" ]; then
  printf '%s\n' "Modelhum Private needs the cloud client in ChatGPT Work." "" \
    "In ChatGPT Work, use the install command from https://modelhum.com." >&2
  exit 3
fi
exec "$client" "$@"
