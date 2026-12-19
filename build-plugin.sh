#!/bin/sh
# sh build-plugin.sh <archive>           Pack both desktop plugins.
# sh build-plugin.sh --release <folder>  Pack both plugins and write the standalone skills.
set -eu
exec node "$(dirname "$0")/plugins/desktop.ts" "$@"
