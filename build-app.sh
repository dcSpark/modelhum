#!/bin/sh
# Builds the Handoff app for macOS and puts it together as Handoff.app.
#
#   sh build-app.sh [arch] [outdir]
#
# arch is arm64 or x64, or empty for this machine. The app lands in outdir (default dist).
# HANDOFF_VERSION and HANDOFF_DEFAULT_RELAY are built into the app when set.
#
# HANDOFF_SIGNING_IDENTITY names a Developer ID Application certificate in the keychain, such as
# "Developer ID Application: Example Inc (ABCDE12345)". With it the app is signed for
# distribution, and notarize-app.sh can then have Apple notarize it. Without it the app
# gets a local signature, which is enough to run and test it on the machine that built it.
#
# It uses Xcode's build system rather than `swift build`, because only that compiles the colours,
# images and translations that Clerk's kit ships as resources.
set -eu
cd "$(dirname "$0")"

arch="${1:-}"
out="${2:-dist}"
version="${HANDOFF_VERSION:-dev}"
relay="${HANDOFF_DEFAULT_RELAY:-}"
if [ "$(uname -s)" != Darwin ]; then
  echo "the app is for macOS and is built on macOS" >&2
  exit 1
fi
case "$arch" in
  "") machine=$(uname -m) ;;
  arm64) machine=arm64 ;;
  x64) machine=x86_64 ;;
  *) echo "usage: sh build-app.sh [arm64|x64] [outdir]" >&2; exit 1 ;;
esac

# Resources from an earlier build of a package the app no longer uses would be copied below.
rm -rf app/.xcbuild/Build/Products/Release/*.bundle
(cd app && xcodebuild -scheme Handoff -destination "platform=macOS,arch=$machine" -configuration Release -derivedDataPath .xcbuild build -quiet)
products="app/.xcbuild/Build/Products/Release"

app="$out/Handoff.app"
rm -rf "$app"
mkdir -p "$app/Contents/MacOS" "$app/Contents/Resources"
cp "$products/Handoff" "$app/Contents/MacOS/Handoff"
# The resources of the packages the app uses, where a bundled app looks for them.
cp -R "$products"/*.bundle "$app/Contents/Resources/"
# The app's icon, which also shows on its notifications. app/scripts/make-icon.swift draws it.
cp app/Handoff.icns "$app/Contents/Resources/Handoff.icns"

# A bundle version is numbers and dots, so a development build is 0.0.0.
case "$version" in
  [0-9]*.[0-9]*) short=$(printf '%s' "$version" | sed 's/[^0-9.].*$//') ;;
  *) short=0.0.0 ;;
esac
cat > "$app/Contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleIdentifier</key><string>io.dcspark.handoff</string>
  <key>CFBundleName</key><string>Handoff</string>
  <key>CFBundleDisplayName</key><string>Handoff</string>
  <key>CFBundleExecutable</key><string>Handoff</string>
  <key>CFBundleIconFile</key><string>Handoff</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>$short</string>
  <key>CFBundleVersion</key><string>$short</string>
  <key>HandoffVersion</key><string>$version</string>
  <key>HandoffRelay</key><string>$relay</string>
  <key>LSMinimumSystemVersion</key><string>14.0</string>
  <key>LSUIElement</key><true/>
  <key>NSHighResolutionCapable</key><true/>
  <key>NSPrincipalClass</key><string>NSApplication</string>
  <key>CFBundleURLTypes</key>
  <array>
    <dict>
      <key>CFBundleURLName</key><string>io.dcspark.handoff.callback</string>
      <key>CFBundleURLSchemes</key><array><string>io.dcspark.handoff</string></array>
    </dict>
  </array>
  <key>NSAppTransportSecurity</key>
  <dict>
    <key>NSAllowsLocalNetworking</key><true/>
  </dict>
</dict>
</plist>
PLIST

# The signature. Without one the app does not run on Apple silicon. Both kinds use the hardened
# runtime, so that the app that is tested behaves like the one that is released. The app's only
# code is its one program, and the rest of the bundle is sealed as its resources.
identity="${HANDOFF_SIGNING_IDENTITY:-}"
if [ -n "$identity" ]; then
  # Apple notarizes only a signature that carries a secure timestamp. HANDOFF_SIGNING_KEYCHAIN,
  # when set, is the one keychain to take the identity from: a Mac can hold the same certificate
  # in another one, with a key that it may not use without asking.
  if [ -n "${HANDOFF_SIGNING_KEYCHAIN:-}" ]; then
    codesign --force --options runtime --timestamp --keychain "$HANDOFF_SIGNING_KEYCHAIN" --sign "$identity" "$app"
  else
    codesign --force --options runtime --timestamp --sign "$identity" "$app"
  fi
  signed="signed with the Developer ID"
else
  codesign --force --options runtime --sign - "$app" 2>/dev/null
  signed="signed locally"
fi
codesign --verify --deep --strict "$app"
echo "built $app (version $version, default relay ${relay:-the one built into the source}, $signed)"
