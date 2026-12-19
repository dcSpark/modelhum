#!/bin/sh
set -eu

desktop=""
case "${CODEX_INTERNAL_ORIGINATOR_OVERRIDE:-}" in
  "Codex Desktop" | "ChatGPT Desktop") desktop=yes ;;
esac
if [ -n "${CODEX_APP_RUNTIME_CLI_PATH:-}" ]; then desktop=yes; fi
installed="${HOME:-}/.modelhum/bin/modelhum"
if [ -z "$desktop" ] && [ ! -d /workspace/scratch ] && [ ! -x /workspace/.modelhum/bin/modelhum ] && [ -x "$installed" ]; then
  desktop=yes
fi
if [ ! -d /workspace ] || [ -n "$desktop" ]; then
  if [ "${1:-}" = "--for-agent" ]; then
    echo "Run this room task in ChatGPT Work." >&2
    exit 3
  fi
  if [ -x "$installed" ]; then exec "$installed" "$@"; fi
  printf '%s\n' "Modelhum is not installed on this computer." "" "Install it from https://modelhum.com." >&2
  exit 3
fi

work="$(dirname "$0")/work.sh"
if [ ! -f "$work" ]; then
  printf '%s\n' "ChatGPT Work requires the store plugin." "" \
    "Open https://chatgpt.com/plugins" \
    "Install the production plugin by Shinkai Foundation." >&2
  exit 3
fi
exec sh "$work" "$@"
