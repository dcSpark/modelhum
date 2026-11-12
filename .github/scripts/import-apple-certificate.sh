#!/bin/sh
# Puts the Apple Developer ID certificate into a keychain of its own on a GitHub runner, so that
# codesign can use it, and names the identity to sign with in HANDOFF_SIGNING_IDENTITY for the
# steps that follow. These are the steps that shinkai-apps and mcp-dockmaster use.
#
#   APPLE_CERTIFICATE           the certificate and its private key, a .p12 file, in base64
#   APPLE_CERTIFICATE_PASSWORD  the password of that file
#   APPLE_SIGNING_IDENTITY      optional. The identity to sign with. Default: the Developer ID
#                               Application identity that the certificate holds
set -eu
: "${APPLE_CERTIFICATE:?set APPLE_CERTIFICATE}" "${APPLE_CERTIFICATE_PASSWORD:?set APPLE_CERTIFICATE_PASSWORD}"
: "${RUNNER_TEMP:?this runs on a GitHub runner}" "${GITHUB_ENV:?this runs on a GitHub runner}"

certificate="$RUNNER_TEMP/certificate.p12"
keychain="$RUNNER_TEMP/signing.keychain-db"
# The keychain lives only as long as this job, so its password does too.
password=$(openssl rand -hex 24)

printf '%s' "$APPLE_CERTIFICATE" | base64 --decode > "$certificate"
security create-keychain -p "$password" "$keychain"
security set-keychain-settings -lut 21600 "$keychain"
security unlock-keychain -p "$password" "$keychain"
security import "$certificate" -P "$APPLE_CERTIFICATE_PASSWORD" -A -t cert -f pkcs12 -k "$keychain"
# Lets codesign use the key without a prompt that nobody is there to answer.
security set-key-partition-list -S apple-tool:,apple: -k "$password" "$keychain" > /dev/null
security list-keychain -d user -s "$keychain"
rm -f "$certificate"

identity="${APPLE_SIGNING_IDENTITY:-}"
if [ -z "$identity" ]; then
  identity=$(security find-identity -v -p codesigning "$keychain" | awk -F'"' '/Developer ID Application/ { print $2; exit }')
fi
if [ -z "$identity" ]; then
  echo "::error::The certificate holds no Developer ID Application identity."
  exit 1
fi
echo "HANDOFF_SIGNING_IDENTITY=$identity" >> "$GITHUB_ENV"
echo "The certificate is in place."
