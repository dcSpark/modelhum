#!/bin/sh
# Builds the handoff client into one self-contained binary with Bun.
#
#   sh lite/build-client.sh [target] [outfile]
#
# target is one of darwin-arm64, darwin-x64, linux-x64, linux-arm64, or empty for this machine.
# HANDOFF_VERSION, HANDOFF_DEFAULT_RELAY, and HANDOFF_RELEASE_PUBLIC_KEY are built into the binary
# when set. The last is the key that signs releases (see sign-release.ts): a client that has it
# updates only to a release that the key signed.
set -eu
cd "$(dirname "$0")/.."

target="${1:-}"
out="${2:-dist/handoff}"
version="${HANDOFF_VERSION:-dev}"
relay="${HANDOFF_DEFAULT_RELAY:-}"
release_key="${HANDOFF_RELEASE_PUBLIC_KEY:-}"

set -- build --compile --minify lite/client/src/handoff.ts --outfile "$out" --define "HANDOFF_VERSION=\"$version\""
if [ -n "$relay" ]; then set -- "$@" --define "HANDOFF_DEFAULT_RELAY=\"$relay\""; fi
if [ -n "$release_key" ]; then set -- "$@" --define "HANDOFF_RELEASE_PUBLIC_KEY=\"$release_key\""; fi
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

echo "built $out (version $version, default relay ${relay:-http://localhost:8787}, release key ${release_key:-none})"
