#!/bin/sh
set -eu

if [ ! -d "/workspace" ]; then
  printf '%s\n' "The Grok Bot workspace is missing." "" "Run this command on the Grok Bot cloud computer." >&2
  exit 3
fi

# Grok Bot shares /workspace between Bots. https://docs.grok.com/grok-bot/computer-and-apps
export HOME="/workspace/grok-bot" MODELHUM_HOME="/workspace/grok-bot/.modelhum"
export MODELHUM_HARNESS=grok-bot MODELHUM_DEVICE=grok-bot MODELHUM_LAUNCH=grok-bot:grok-bot
export MODELHUM_NO_APP=1 MODELHUM_PLUGIN_LATER=1
unset MODELHUM_AGENT XDG_CONFIG_HOME
client="$MODELHUM_HOME/bin/modelhum"

if [ "${1:-} ${2:-} ${3:-}" != "wake grok register" ]; then
  unset MODELHUM_GROK_WEBHOOK MODELHUM_GROK_WEBHOOK_URL MODELHUM_GROK_WEBHOOK_KEY
fi

case "${1:-}" in
  wake)
    if [ "${2:-}" != grok ]; then exit 1; fi ;;
  app|notices|watch)
    printf '%s\n' "Grok Bot uses a personal routine for notices." "" "Follow the skill to set up a personal webhook for idle notices." >&2
    exit 1 ;;
esac

for arg do
  case "$arg" in
    --harness|--harness=*|--as|--as=*)
      printf '%s\n' "This plugin can use only the Grok Bot agent." >&2
      exit 1 ;;
  esac
done

if [ ! -x "$client" ]; then
  if [ "${1:-}" != status ]; then
    printf '%s\n' "Modelhum is not installed in Grok Bot." "" "Ask the person to set up Modelhum." >&2
    exit 3
  fi
  tmp=$(mktemp -d)
  trap 'rm -rf "$tmp"' EXIT
  echo "Installing Modelhum in Grok Bot." >&2
  if ! curl -fsSL https://modelhum.com/install.sh -o "$tmp/install.sh" || ! sh "$tmp/install.sh" >"$tmp/log" 2>&1; then
    if [ -f "$tmp/log" ]; then cat "$tmp/log" >&2; fi
    printf '%s\n' "Could not install Modelhum." "" "Check internet access on the Grok Bot cloud computer." >&2
    exit 2
  fi
  rm -rf "$tmp"
  trap - EXIT
fi

# Grok Bot supplies a private skill file to a chat command. A routine can lack that file.
routine="$MODELHUM_HOME/bin/grok-bot.sh"
if [ "${1:-}" = status ] && ! cmp -s "$0" "$routine"; then
  copy=$(mktemp "$routine.XXXXXX")
  trap 'rm -f "$copy"' EXIT
  cp "$0" "$copy"
  mv -f "$copy" "$routine"
  trap - EXIT
fi

exec "$client" "$@"
