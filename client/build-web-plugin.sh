#!/bin/sh
# MODELHUM_FLAVOR=dev sh client/build-web-plugin.sh --release <folder> <version>
# sh client/build-web-plugin.sh <archive.zip>
set -eu
exec node "$(dirname "$0")/../web/package.ts" "$@"
