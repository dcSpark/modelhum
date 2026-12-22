#!/bin/sh
# MODELHUM_FLAVOR=dev sh client/build-web-plugin.sh --release <folder> <version>
# MODELHUM_FLAVOR=production sh client/build-web-plugin.sh --submission <folder> <version>
# sh client/build-web-plugin.sh [--grok-bot | --claude] <archive.zip>
# sh client/build-web-plugin.sh [--grok-bot | --claude] --release <folder> <version>
set -eu
exec node "$(dirname "$0")/../plugins/package.ts" "$@"
