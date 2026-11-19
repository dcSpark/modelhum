#!/bin/sh
# Builds the handoff client into one self-contained binary with Bun.
#
#   sh build-client.sh [target] [outfile]
#
# target is one of darwin-arm64, darwin-x64, linux-x64, linux-arm64, or empty for this machine.
# The version, default relay, and release publisher's public key are fixed at build time.
set -eu
cd "$(dirname "$0")"

target="${1:-}"
out="${2:-dist/handoff}"
version="${HANDOFF_VERSION:-dev}"
relay="${HANDOFF_DEFAULT_RELAY:-}"
publisher="${HANDOFF_RELEASE_PUBLIC_KEY:-}"

set -- build --compile --minify client/src/handoff.ts --outfile "$out" --define "HANDOFF_VERSION=\"$version\""
if [ -n "$relay" ]; then set -- "$@" --define "HANDOFF_DEFAULT_RELAY=\"$relay\""; fi
if [ -n "$publisher" ]; then
  node --input-type=module -e '
    import { createPublicKey } from "node:crypto";
    const der = Buffer.from(process.env.HANDOFF_RELEASE_PUBLIC_KEY, "base64");
    if (der.toString("base64") !== process.env.HANDOFF_RELEASE_PUBLIC_KEY ||
        createPublicKey({key: der, type: "spki", format: "der"}).asymmetricKeyType !== "ed25519") {
      throw Error("HANDOFF_RELEASE_PUBLIC_KEY must be a base64 Ed25519 public key in DER SPKI format");
    }'
fi
set -- "$@" --define "HANDOFF_RELEASE_PUBLIC_KEY=\"$publisher\""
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
