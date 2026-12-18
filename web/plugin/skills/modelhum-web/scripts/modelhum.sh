#!/bin/sh
# Runs the Modelhum client: on the person's computer the installed one, and in ChatGPT Work one of its own.
# ChatGPT Work keeps /workspace between chats, so the client and its keys stay there.
set -eu

installed="${HOME:-}/.modelhum/bin/modelhum"
if [ -x "$installed" ] && [ ! "$installed" -ef "/workspace/.modelhum/bin/modelhum" ]; then
  exec "$installed" "$@"
fi

desktop=""
case "${CODEX_INTERNAL_ORIGINATOR_OVERRIDE:-}" in
  "Codex Desktop" | "ChatGPT Desktop") desktop=yes ;;
esac
if [ -n "${CODEX_APP_RUNTIME_CLI_PATH:-}" ]; then desktop=yes; fi
if [ ! -d /workspace ] || [ -n "$desktop" ]; then
  printf '%s\n' "modelhum: Modelhum is not installed on this computer." "Nothing changed." "" "The person installs it from https://modelhum.com." >&2
  exit 3
fi

work="$(dirname "$0")/work.sh"
if [ ! -f "$work" ]; then
  printf '%s\n' "This ZIP cannot install Modelhum in ChatGPT on the web." "Nothing was installed." "" \
    "Open the ChatGPT plugin store at https://chatgpt.com/plugins" \
    "Install the published plugin by Shinkai Foundation." >&2
  exit 3
fi
exec sh "$work" "$@"
