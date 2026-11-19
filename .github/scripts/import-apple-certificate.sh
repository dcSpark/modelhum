#!/bin/sh
# Puts the Apple Developer ID certificate into a keychain of its own on a GitHub runner, so that
# codesign can use it, and names the identity to sign with in HANDOFF_SIGNING_IDENTITY for the
# steps that follow. These are the steps that shinkai-apps and mcp-dockmaster use.
#
# The runner can be a Mac that a person uses too. The keychains that its account searches stay
# in the list, after this one. The job removes this one, and its folder, when it ends.
#
#   APPLE_CERTIFICATE           the certificate and its private key, a .p12 file, in base64
#   APPLE_CERTIFICATE_PASSWORD  the password of that file
#   APPLE_SIGNING_IDENTITY      optional. The identity to sign with. Default: the Developer ID
#                               Application identity that the certificate holds
set -eu
: "${APPLE_CERTIFICATE:?set APPLE_CERTIFICATE}" "${APPLE_CERTIFICATE_PASSWORD:?set APPLE_CERTIFICATE_PASSWORD}"
: "${RUNNER_TEMP:?this runs on a GitHub runner}" "${GITHUB_ENV:?this runs on a GitHub runner}"

# In the system's temporary folder, on the system's disk. The runner's own folder can be on an
# external disk. HANDOFF_SIGNING_KEYCHAIN names the keychain for the steps that follow.
folder=$(mktemp -d "${TMPDIR:-/tmp}/handoff-signing.XXXXXX")
certificate="$folder/certificate.p12"
keychain="$folder/signing.keychain-db"
# Named before anything can fail, so that the job's last step finds the keychain whatever happens.
echo "HANDOFF_SIGNING_KEYCHAIN=$keychain" >> "$GITHUB_ENV"
# The certificate file holds the private key, and never outlasts this script. When the script
# fails, neither does the keychain: the runner does not empty this folder as it does its own.
finish() {
  status=$?
  rm -f "$certificate"
  if [ "$status" -ne 0 ]; then
    security delete-keychain "$keychain" > /dev/null 2>&1 || true
    rm -rf "$folder"
  fi
}
trap finish EXIT
# The keychain lives only as long as this job, so its password does too.
password=$(openssl rand -hex 24)

printf '%s' "$APPLE_CERTIFICATE" | base64 --decode > "$certificate"
security create-keychain -p "$password" "$keychain"
security set-keychain-settings -lut 21600 "$keychain"
security unlock-keychain -p "$password" "$keychain"
security import "$certificate" -P "$APPLE_CERTIFICATE_PASSWORD" -A -t cert -f pkcs12 -k "$keychain"
# The certificates that Apple signs a Developer ID with. Without them the identity does not count
# as valid, and codesign does not use it. GitHub's image has them, and another Mac need not. They
# are public, and they go into this job's keychain only. One that the file above brought with it
# is already there.
while read -r sum name; do
  curl --fail --silent --show-error --location --output "$folder/$name" "https://www.apple.com/certificateauthority/$name"
  echo "$sum  $folder/$name" | shasum -a 256 --check --quiet
  security import "$folder/$name" -k "$keychain" > /dev/null 2>&1 || true
  rm -f "$folder/$name"
done <<APPLE
7afc9d01a62f03a2de9637936d4afe68090d2de18d03f29c88cfb0b1ba63587f DeveloperIDCA.cer
f16cd3c54c7f83cea4bf1a3e6a0819c8aaa8e4a1528fd144715f350643d2df3a DeveloperIDG2CA.cer
APPLE
# Lets codesign use the key without a prompt that nobody is there to answer.
security set-key-partition-list -S apple-tool:,apple: -k "$password" "$keychain" > /dev/null
# The account's list of keychains to search, with this one first. Replacing the list with this
# one alone would leave the account without its login keychain when the job is over. A keychain
# of an earlier job that is gone is left out.
set -- "$keychain"
while IFS= read -r listed; do
  listed=$(printf '%s' "$listed" | sed -e 's/^[[:space:]]*"//' -e 's/"[[:space:]]*$//')
  if [ -n "$listed" ] && [ "$listed" != "$keychain" ] && [ -e "$listed" ]; then set -- "$@" "$listed"; fi
done <<LISTED
$(security list-keychains -d user)
LISTED
security list-keychains -d user -s "$@"
rm -f "$certificate"

identity="${APPLE_SIGNING_IDENTITY:-}"
if [ -z "$identity" ]; then
  identity=$(security find-identity -v -p codesigning "$keychain" | awk -F'"' '/Developer ID Application/ { print $2; exit }')
fi
if [ -z "$identity" ]; then
  # What the keychain holds, valid or not, and why not. These are names of certificates.
  security find-identity -p codesigning "$keychain" || true
  echo "::error::The keychain holds no valid Developer ID Application identity. The list above says what it holds."
  exit 1
fi
echo "HANDOFF_SIGNING_IDENTITY=$identity" >> "$GITHUB_ENV"
echo "The certificate is in place."
