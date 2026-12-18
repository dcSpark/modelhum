#!/bin/sh
# Runs the Modelhum client: on the person's computer the installed one, and in ChatGPT Work one of its own.
# ChatGPT Work keeps /workspace between chats, so the client and its keys stay there.
set -eu

installed="${HOME:-}/.modelhum/bin/modelhum"
if [ -x "$installed" ] && [ ! "$0" -ef "/workspace/.modelhum/chatgpt-work/scripts/modelhum.sh" ] &&
   [ ! "$installed" -ef "/workspace/.modelhum/bin/modelhum" ]; then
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

# Without MODELHUM_HARNESS, the client takes the AI that runs it for the person.
export MODELHUM_HOME=/workspace/.modelhum MODELHUM_HARNESS=chatgpt-work MODELHUM_DEVICE=chatgpt-work
export MODELHUM_NO_APP=1 MODELHUM_PLUGIN_LATER=1
unset MODELHUM_AGENT
client="$MODELHUM_HOME/bin/modelhum"

if [ ! -x "$client" ]; then
  echo "Installing Modelhum. This can take two minutes. Do not stop this command." >&2
  tmp=$(mktemp -d)
  trap 'rm -rf "$tmp"' EXIT
  if ! curl -fsSL https://modelhum.com/install.sh -o "$tmp/install.sh" 2>"$tmp/log"; then
    cat "$tmp/log" >&2
    printf '%s\n' "modelhum: could not download Modelhum." "Nothing was installed." "" \
      "Commands in ChatGPT Work need internet access." \
      "The person turns it on in Settings > Data controls > Work network access, with Allow public internet access." >&2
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
