#!/bin/sh
# sh build-plugin.sh                     Refresh the marketplace copies for production.
# sh build-plugin.sh <archive>           Pack both desktop plugins.
# sh build-plugin.sh --release <folder>  Pack both plugins and write the standalone skills.
set -eu
plugins="$(dirname "$0")/plugins"
node "$plugins/desktop.ts" "$@"
if [ "$#" -eq 0 ]; then
  node "$plugins/package.ts" --grok-bot --sync
  echo "Updated the ChatGPT desktop, Claude Code and Grok Bot plugins."
fi
