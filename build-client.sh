#!/bin/sh
# Builds the handoff client into one self-contained binary with Bun.
#
#   sh build-client.sh [target] [outfile]
#
# target is one of darwin-arm64, darwin-x64, linux-x64, linux-arm64, windows-x64, windows-arm64,
# or empty for this machine. A program for Windows is named with .exe at its end.
# HANDOFF_VERSION and HANDOFF_DEFAULT_RELAY are built into the binary when set.
set -eu
cd "$(dirname "$0")"

target="${1:-}"
case "${target:-$(uname -s)}" in
  windows-* | MINGW* | MSYS* | CYGWIN*) exe=.exe ;;
  *) exe="" ;;
esac
out="${2:-dist/handoff$exe}"
version="${HANDOFF_VERSION:-dev}"
relay="${HANDOFF_DEFAULT_RELAY:-}"

set -- build --compile --minify client/src/handoff.ts --outfile "$out" --define "HANDOFF_VERSION=\"$version\""
if [ -n "$relay" ]; then set -- "$@" --define "HANDOFF_DEFAULT_RELAY=\"$relay\""; fi
if [ -n "$target" ]; then set -- "$@" --target "bun-$target"; fi

bun "$@"

# Bun appends the program to its own signed binary, which leaves a signature that no longer
# verifies. Apple silicon refuses to run such a binary on some machines, so sign it again.
case "${target:-$(uname -s)}" in
  darwin-* | Darwin)
    if command -v codesign >/dev/null 2>&1; then
      codesign --force --sign - "$out" 2>/dev/null
      codesign --verify "$out"
    else
      echo "warning: codesign is not available here, so $out is not signed. Build macOS binaries on macOS." >&2
    fi
    ;;
esac

echo "built $out (version $version, default relay ${relay:-http://localhost:8787})"
