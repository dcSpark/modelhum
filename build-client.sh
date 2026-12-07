#!/bin/sh
#   sh build-client.sh [target] [outfile]
#
# target is one of darwin-arm64, darwin-x64, linux-x64, linux-arm64, windows-x64, windows-arm64,
# or empty for this machine. A program for Windows is named with .exe at its end.
# MODELHUM_VERSION, MODELHUM_DEFAULT_RELAY and MODELHUM_CLIENT_SENTRY_DSN are built into the binary when set.
# MODELHUM_FLAVOR is the flavor of flavors.json that it is built as: production (the default) or
# experimental. It names the program, its folder and everything else it puts on a computer.
set -eu
cd "$(dirname "$0")"
if [ ! -d node_modules/@sentry/core ]; then npm ci --ignore-scripts --no-audit --no-fund; fi
flavor="${MODELHUM_FLAVOR:-production}"
names=$(node client/names.ts "$flavor")
eval "$names"

target="${1:-}"
case "${target:-$(uname -s)}" in
  windows-* | MINGW* | MSYS* | CYGWIN*) exe=.exe ;;
  *) exe="" ;;
esac
out="${2:-dist/$FLAVOR_COMMAND$exe}"
version="${MODELHUM_VERSION:-dev}"
relay="${MODELHUM_DEFAULT_RELAY:-}"
dsn="${MODELHUM_CLIENT_SENTRY_DSN:-}"

# Without --minify-identifiers, and with the source map that --compile embeds, an error's stack
# names the functions and the files under client/src.
set -- build --compile --minify-syntax --minify-whitespace --sourcemap=linked client/src/modelhum.ts --outfile "$out" --define "MODELHUM_VERSION=\"$version\"" --define "MODELHUM_FLAVOR=\"$flavor\""
if [ -n "$relay" ]; then set -- "$@" --define "MODELHUM_DEFAULT_RELAY=\"$relay\""; fi
sentry="no Sentry address"
if [ -n "$dsn" ]; then
  set -- "$@" --define "MODELHUM_CLIENT_SENTRY_DSN=\"$dsn\""
  sentry="with a Sentry address"
fi
if [ -n "$target" ]; then set -- "$@" --target "bun-$target"; fi

bun "$@"

# Bun appends the program to its own signed binary, which leaves a signature that no longer
# verifies. Apple silicon refuses to run such a binary on some machines, so sign it again.
# MODELHUM_SIGNING_IDENTITY signs it for distribution, as build-app.sh does the app, and
# notarize.sh can then have Apple notarize it. Both kinds use the hardened runtime, so the client
# that is tested behaves like the one that is released. Under it, Bun's JavaScript engine stops at
# start with "Ran out of executable memory" unless the signature has the allow-jit entitlement.
signed="not signed"
case "${target:-$(uname -s)}" in
  darwin-* | Darwin)
    if command -v codesign >/dev/null 2>&1; then
      set -- --force --options runtime --entitlements client/entitlements.plist --identifier "$FLAVOR_IDENTIFIER.client"
      identity="${MODELHUM_SIGNING_IDENTITY:-}"
      if [ -n "$identity" ]; then
        # Apple notarizes only a signature that carries a secure timestamp.
        codesign "$@" --timestamp --sign "$identity" "$out"
        signed="signed with the Developer ID"
      else
        codesign "$@" --sign - "$out" 2>/dev/null
        signed="signed locally"
      fi
      codesign --verify --strict "$out"
    else
      echo "warning: codesign is not available here, so $out is not signed. Build macOS binaries on macOS." >&2
    fi
    ;;
esac

echo "built $out ($flavor, version $version, default relay ${relay:-http://localhost:8787}, $sentry, $signed)"
