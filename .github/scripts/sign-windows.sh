#!/bin/sh
#   sh .github/scripts/sign-windows.sh <file>...
#
#   GOOGLE_ACCESS_TOKEN          an access token of the Google service account that may sign
#                                with the key, as google-github-actions/auth gives it
#   EV_CODE_SIGNING_CERTIFICATE  the key's certificate, in PEM
#
# Signs Windows programs with dcSpark's EV code-signing certificate, as dcSpark's other Windows
# apps are signed. Its private key is in Google Cloud KMS, which signs each file's digest and
# never gives the key out. It needs Java, for jsign, which it fetches and checks.
set -eu
: "${GOOGLE_ACCESS_TOKEN:?set GOOGLE_ACCESS_TOKEN}" "${EV_CODE_SIGNING_CERTIFICATE:?set EV_CODE_SIGNING_CERTIFICATE}"
[ $# -gt 0 ] || { echo "usage: sh .github/scripts/sign-windows.sh <file>..." >&2; exit 1; }

JSIGN_VERSION=7.6
JSIGN_SHA256=6cf58aa080e7ff82656f320cff8d4a3bff30408df8766806dcba3740dd839fa5

work=$(mktemp -d "${RUNNER_TEMP:-${TMPDIR:-/tmp}}/sign-windows.XXXXXX")
trap 'rm -rf "$work"' EXIT

curl --fail --silent --show-error --location --output "$work/jsign.jar" "https://github.com/ebourg/jsign/releases/download/$JSIGN_VERSION/jsign-$JSIGN_VERSION.jar"
sum=$(if command -v sha256sum > /dev/null; then sha256sum; else shasum -a 256; fi < "$work/jsign.jar" | cut -d' ' -f1)
if [ "$sum" != "$JSIGN_SHA256" ]; then
  printf 'sign-windows: the downloaded jsign %s is not the expected file.\n\nIts SHA-256 is %s.\nThe expected SHA-256 is %s.\n' "$JSIGN_VERSION" "$sum" "$JSIGN_SHA256" >&2
  exit 1
fi
printf '%s\n' "$EV_CODE_SIGNING_CERTIFICATE" > "$work/certificate.pem"

# The token is read from the environment, so that it is not in the command line, which other
# accounts on a shared runner can see.
java -jar "$work/jsign.jar" \
  --storetype GOOGLECLOUD \
  --keystore projects/shinkai-412316/locations/us/keyRings/shinkai-apps \
  --alias EVCodeSigning/cryptoKeyVersions/1 \
  --storepass env:GOOGLE_ACCESS_TOKEN \
  --certfile "$work/certificate.pem" \
  --tsmode RFC3161 \
  --tsaurl http://timestamp.globalsign.com/tsa/r6advanced1 \
  --name Modelhum \
  "$@"
