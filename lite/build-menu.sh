#!/bin/sh
# Builds the Handoff menu bar item for macOS with the Swift compiler.
#
#   sh lite/build-menu.sh [arch] [outfile]
#
# arch is arm64 or x64, or empty for this machine.
set -eu
cd "$(dirname "$0")/.."

arch="${1:-}"
out="${2:-dist/handoff-menu}"
if [ "$(uname -s)" != Darwin ]; then
  echo "the menu bar item is for macOS and is built on macOS" >&2
  exit 1
fi

mkdir -p "$(dirname "$out")"
set -- -O lite/menubar/main.swift -o "$out"
case "$arch" in
  "") ;;
  arm64) set -- "$@" -target arm64-apple-macos12.0 ;;
  x64) set -- "$@" -target x86_64-apple-macos12.0 ;;
  *) echo "usage: sh lite/build-menu.sh [arm64|x64] [outfile]" >&2; exit 1 ;;
esac
swiftc "$@"

# An unsigned program does not run on Apple silicon, so it gets a local signature.
codesign --force --sign - "$out" 2>/dev/null
codesign --verify "$out"
echo "built $out"
