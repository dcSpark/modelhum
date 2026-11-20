#!/bin/sh
# Builds the Handoff app in the build container (app/build/Dockerfile), on a machine that has
# Docker and none of what the build needs. CI builds the Linux and Windows apps this way, on
# dcSpark's own Linux runners.
#
#   sh app/build/container.sh <target> [outdir]
#   sh app/build/container.sh --run <command> [<argument>...]
#
# target is linux-x64 or linux-arm64, which is this machine's processor, or windows-x64 or
# windows-arm64, which Linux builds with cargo-xwin. The app lands in outdir (default dist) as
# build-app.sh puts it there. HANDOFF_VERSION and HANDOFF_DEFAULT_RELAY are passed on.
#
# --run runs a command in the same container instead, in the repository's folder, such as the
# app's tests against what was built. HANDOFF_APP_TESTS, HANDOFF_APP and HANDOFF_SCREENSHOTS are
# passed on.
#
# HANDOFF_BUILD_CACHE names a folder that keeps cargo's downloads, what was built, and the files
# of Microsoft's that a Windows build needs, from one build to the next. Without it they go in a
# temporary folder that is removed afterwards.
#
# The image is named for the Dockerfile's contents, so a changed Dockerfile makes a new one, and
# the Docker of the machine keeps it for the next build.
set -eu
root=$(cd "$(dirname "$0")/../.." && pwd)
target="${1:?usage: sh app/build/container.sh <target> [outdir], or --run <command>}"
shift
if [ "$target" = --run ]; then
  [ $# -gt 0 ] || { echo "usage: sh app/build/container.sh --run <command> [<argument>...]" >&2; exit 1; }
  case "$(uname -m)" in x86_64) target=linux-x64 ;; *) target=linux-arm64 ;; esac
else
  out="${1:-dist}"
  set -- sh build-app.sh "$target" "$out"
fi

case "$target" in
  linux-x64 | linux-arm64)
    case "$(uname -m)-$target" in
      x86_64-linux-x64 | aarch64-linux-arm64 | arm64-linux-arm64) ;;
      *) echo "$target is built on a machine of its processor, and this one is $(uname -m)" >&2; exit 1 ;;
    esac ;;
  windows-x64 | windows-arm64) ;;
  *) echo "usage: sh app/build/container.sh linux-x64|linux-arm64|windows-x64|windows-arm64 [outdir]" >&2; exit 1 ;;
esac
if ! command -v docker > /dev/null; then
  echo "app/build/container.sh needs Docker, and this machine has none" >&2
  exit 1
fi

sum=$(if command -v sha256sum > /dev/null; then sha256sum; else shasum -a 256; fi < "$root/app/build/Dockerfile" | cut -c1-12)
image="handoff-app-build:$sum"
if ! docker image inspect "$image" > /dev/null 2>&1; then
  docker build --tag "$image" "$root/app/build"
fi

cache="${HANDOFF_BUILD_CACHE:-}"
made=""
if [ -z "$cache" ]; then
  cache=$(mktemp -d "${TMPDIR:-/tmp}/handoff-build.XXXXXX")
  made="$cache"
fi
trap 'if [ -n "$made" ]; then rm -rf "$made"; fi' EXIT
mkdir -p "$cache/home" "$cache/cargo" "$cache/target/$target" "$cache/xwin"

docker run --rm \
  --user "$(id -u):$(id -g)" \
  --volume "$root:/work" \
  --volume "$cache:/cache" \
  --env HOME=/cache/home \
  --env CARGO_HOME=/cache/cargo \
  --env CARGO_TARGET_DIR="/cache/target/$target" \
  --env XWIN_CACHE_DIR=/cache/xwin \
  --env npm_config_cache=/cache/home/.npm \
  --env HANDOFF_VERSION \
  --env HANDOFF_DEFAULT_RELAY \
  --env HANDOFF_APP_TESTS \
  --env HANDOFF_APP \
  --env HANDOFF_SCREENSHOTS \
  "$image" "$@"
