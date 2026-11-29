#!/bin/sh
#   sh notarize.sh <path> [<path> ...]
#
# Has Apple notarize the Modelhum app and the client in one submission, and attaches Apple's ticket
# to each app. Each has to be signed with a Developer ID: build it with MODELHUM_SIGNING_IDENTITY
# set (see build-app.sh and build-client.sh). A single program cannot carry a ticket, so macOS
# gets the client's from Apple when it first checks a downloaded copy. Apple is reached with an
# Apple ID, as in dcSpark's other apps:
#
#   APPLE_ID        the Apple ID of a member of the developer team
#   APPLE_PASSWORD  an app-specific password of that Apple ID
#   APPLE_TEAM_ID   the team's ID
set -eu
: "${1:?usage: sh notarize.sh <path> [<path> ...]}"
: "${APPLE_ID:?set APPLE_ID}" "${APPLE_PASSWORD:?set APPLE_PASSWORD}" "${APPLE_TEAM_ID:?set APPLE_TEAM_ID}"

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
mkdir "$work/submit"
for item in "$@"; do
  if ! codesign --display --verbose=2 "$item" 2>&1 | grep -q "^Authority=Developer ID Application"; then
    echo "notarize: $item is not signed with a Developer ID, so Apple would refuse it." >&2
    exit 1
  fi
  ditto "$item" "$work/submit/$(basename "$item")"
done
ditto -c -k "$work/submit" "$work/submit.zip"

# A refusal is in notarytool's answer, not in its exit code, so the answer is what is checked.
xcrun notarytool submit "$work/submit.zip" --apple-id "$APPLE_ID" --password "$APPLE_PASSWORD" --team-id "$APPLE_TEAM_ID" \
  --wait --timeout 30m --output-format json > "$work/answer.json" || true
cat "$work/answer.json"
echo
status=$(plutil -extract status raw -o - "$work/answer.json" 2>/dev/null || true)
id=$(plutil -extract id raw -o - "$work/answer.json" 2>/dev/null || true)
if [ "$status" != Accepted ]; then
  if [ -n "$id" ]; then
    xcrun notarytool log "$id" --apple-id "$APPLE_ID" --password "$APPLE_PASSWORD" --team-id "$APPLE_TEAM_ID" || true
  fi
  echo "notarize: Apple did not accept $* (status: ${status:-no answer})." >&2
  exit 1
fi

for item in "$@"; do
  case "$item" in
    *.app)
      xcrun stapler staple "$item"
      xcrun stapler validate "$item"
      ;;
  esac
done
echo "notarized $*"
