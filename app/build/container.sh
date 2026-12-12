#!/bin/sh
# Builds the Modelhum app in the build container (app/build/Dockerfile), on a machine that has
# Docker and none of what the build needs. CI builds the Linux and Windows apps this way, on
# GitHub's hosted Linux runners.
#
#   sh app/build/container.sh <target> [outdir]
#   sh app/build/container.sh --run <command> [<argument>...]
#
# target is linux-x64 or linux-arm64, which is this machine's processor, or windows-x64 or
# windows-arm64, which Linux builds with cargo-xwin. The app lands in outdir (default dist) as
# build-app.sh puts it there. MODELHUM_FLAVOR, MODELHUM_VERSION, MODELHUM_DEFAULT_RELAY and
# MODELHUM_APP_SENTRY_DSN are passed on.
#
# --run runs a command in the same container instead, in a copy of the repository, such as the
# app's tests against what was built. MODELHUM_APP_TESTS, MODELHUM_APP, MODELHUM_SCREENSHOTS and
# MODELHUM_SENTRY_DSN are passed on, and the copy's dist folder comes back into this one's
# afterwards.
#
# The repository goes into the container with docker cp, and dist comes back the same way, not
# through a shared folder: Docker can run on another machine than this script, as it does for a
# CI runner that is itself a container, and then a folder of this machine is not there.
#
# MODELHUM_BUILD_CACHE names a Docker volume that keeps cargo's downloads and what it built, npm's
# cache, Tauri's tools, and the files of Microsoft's that a Windows build needs, from one build to
# the next. Each target of each flavor has its own build folder in it, so that two flavors do not
# share a bundle folder. Without it they go in a volume that is removed afterwards.
#
# The image is named for the Dockerfile's contents, so a changed Dockerfile makes a new one, and
# Docker keeps it for the next build.
set -eu
root=$(cd "$(dirname "$0")/../.." && pwd)
target="${1:?usage: sh app/build/container.sh <target> [outdir], or --run <command>}"
shift
if [ "$target" = --run ]; then
  [ $# -gt 0 ] || { echo "usage: sh app/build/container.sh --run <command> [<argument>...]" >&2; exit 1; }
  case "$(uname -m)" in x86_64) target=linux-x64 ;; *) target=linux-arm64 ;; esac
  out=dist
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
case "$out" in
  /* | *..*) echo "the outdir is a folder in the repository, not $out" >&2; exit 1 ;;
esac
if ! command -v docker > /dev/null; then
  echo "app/build/container.sh needs Docker, and this machine has none" >&2
  exit 1
fi

sum=$(if command -v sha256sum > /dev/null; then sha256sum; else shasum -a 256; fi < "$root/app/build/Dockerfile" | cut -c1-12)
image="modelhum-app-build:$sum"
if ! docker image inspect "$image" > /dev/null 2>&1; then
  docker build --tag "$image" "$root/app/build"
fi

# Production keeps the build folder that it had before there were flavors.
flavor="${MODELHUM_FLAVOR:-production}"
case "$flavor" in
  production) cargo_target="/cache/target/$target" ;;
  *) cargo_target="/cache/target/$flavor/$target" ;;
esac

run="modelhum-build-$$-$(date +%s)"
cache="${MODELHUM_BUILD_CACHE:-}"
made=""
if [ -z "$cache" ]; then
  cache="$run"
  made=yes
fi
cleanup() {
  docker rm --force "$run" > /dev/null 2>&1 || true
  if [ -n "$made" ]; then docker volume rm --force "$cache" > /dev/null 2>&1 || true; fi
}
trap cleanup EXIT

# The container runs as root, because docker cp gives root what it copies in. What comes back
# out belongs to whoever runs this script. --init puts Docker's small init first, so that no
# command here is the container's first process, whose signals work otherwise: xvfb-run waits
# for one from Xvfb, and would wait forever. It also ends the helpers that a program leaves.
docker create --init --name "$run" --workdir /work \
  --volume "$cache:/cache" \
  --env HOME="/cache/home/$target" \
  --env CARGO_HOME=/cache/cargo \
  --env CARGO_TARGET_DIR="$cargo_target" \
  --env XWIN_CACHE_DIR="/cache/xwin/$target" \
  --env npm_config_cache=/cache/npm \
  --env MODELHUM_FLAVOR \
  --env MODELHUM_VERSION \
  --env MODELHUM_DEFAULT_RELAY \
  --env MODELHUM_APP_SENTRY_DSN \
  --env MODELHUM_APP_TESTS \
  --env MODELHUM_APP \
  --env MODELHUM_SCREENSHOTS \
  --env MODELHUM_SENTRY_DSN \
  --entrypoint sh \
  "$image" -c 'mkdir -p "$HOME" && exec "$@"' sh "$@" > /dev/null
# The repository, without git's folder and what is installed or built in it, which the container
# makes for itself. dist goes along, for tests of what was built there.
# macOS's tar would also pack each file's extended attributes, which Docker cannot set there.
plain=""
if tar --version 2> /dev/null | grep -q bsdtar; then plain="--no-xattrs --no-mac-metadata"; fi
# shellcheck disable=SC2086
COPYFILE_DISABLE=1 tar $plain -C "$root" --exclude ./.git --exclude ./node_modules --exclude ./app/node_modules --exclude ./app/src-tauri/target --exclude ./app/src-tauri/gen -cf - . | docker cp - "$run:/work"

status=0
docker start --attach "$run" || status=$?
# What the build or the command left in the copy's outdir, also when it failed partway.
mkdir -p "$root/$out"
docker cp "$run:/work/$out/." "$root/$out" > /dev/null 2>&1 || true
exit "$status"
