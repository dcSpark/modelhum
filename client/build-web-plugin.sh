#!/bin/sh
# MODELHUM_FLAVOR=dev sh client/build-web-plugin.sh --release <folder> <version>
# MODELHUM_FLAVOR=production sh client/build-web-plugin.sh --submission <folder> <version>
# sh client/build-web-plugin.sh <archive.zip>
set -eu
exec node "$(dirname "$0")/../web/package.ts" "$@"
