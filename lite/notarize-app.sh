#!/bin/sh
# Has Apple notarize a built Handoff.app and attaches Apple's ticket to it, so that macOS opens
# the app without a warning, also when it was downloaded with a browser.
#
#   sh lite/notarize-app.sh <path to Handoff.app>
#
# The app has to be signed with a Developer ID: build it with HANDOFF_SIGNING_IDENTITY set (see
# lite/build-app.sh). Apple is reached with an Apple ID, as in dcSpark's other apps:
#
#   APPLE_ID        the Apple ID of a member of the developer team
#   APPLE_PASSWORD  an app-specific password of that Apple ID
#   APPLE_TEAM_ID   the team's ID
set -eu
app="${1:?usage: sh lite/notarize-app.sh <path to Handoff.app>}"
: "${APPLE_ID:?set APPLE_ID}" "${APPLE_PASSWORD:?set APPLE_PASSWORD}" "${APPLE_TEAM_ID:?set APPLE_TEAM_ID}"

if ! codesign --display --verbose=2 "$app" 2>&1 | grep -q "^Authority=Developer ID Application"; then
  echo "notarize-app: $app is not signed with a Developer ID, so Apple would refuse it." >&2
  exit 1
fi

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
ditto -c -k --keepParent "$app" "$work/Handoff.zip"

# A refusal is in notarytool's answer, not in its exit code, so the answer is what is checked.
xcrun notarytool submit "$work/Handoff.zip" --apple-id "$APPLE_ID" --password "$APPLE_PASSWORD" --team-id "$APPLE_TEAM_ID" \
  --wait --timeout 30m --output-format json > "$work/answer.json" || true
cat "$work/answer.json"
echo
status=$(plutil -extract status raw -o - "$work/answer.json" 2>/dev/null || true)
id=$(plutil -extract id raw -o - "$work/answer.json" 2>/dev/null || true)
if [ "$status" != Accepted ]; then
  # Apple's log says which file it objected to, and why.
  if [ -n "$id" ]; then
    xcrun notarytool log "$id" --apple-id "$APPLE_ID" --password "$APPLE_PASSWORD" --team-id "$APPLE_TEAM_ID" || true
  fi
  echo "notarize-app: Apple did not accept the app (status: ${status:-no answer})." >&2
  exit 1
fi

xcrun stapler staple "$app"
xcrun stapler validate "$app"
echo "notarized $app"
