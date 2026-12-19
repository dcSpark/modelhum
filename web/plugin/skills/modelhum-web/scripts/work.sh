#!/bin/sh
set -eu

export MODELHUM_HOME=/workspace/.modelhum MODELHUM_HARNESS=chatgpt-work MODELHUM_DEVICE=chatgpt-work
export MODELHUM_NO_APP=1 MODELHUM_PLUGIN_LATER=1
unset MODELHUM_AGENT
client="$MODELHUM_HOME/bin/modelhum"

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
