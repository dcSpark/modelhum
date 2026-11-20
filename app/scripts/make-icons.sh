#!/bin/sh
# Makes the app's icons from their drawings, icon.svg and tray.svg, with Tauri's icon tool:
#
#   sh app/scripts/make-icons.sh
#
# It writes app/src-tauri/icons: the icon in the sizes and formats that each system wants, and
# tray.png, the mark that macOS shows in the menu bar. Run it again only when a drawing changes.
set -eu
cd "$(dirname "$0")/.."

icons=src-tauri/icons
rm -rf "$icons"
npx tauri icon icon.svg -o "$icons" > /dev/null 2>&1
# The app is for desktops, so the sets for phones and for the Windows store are left out.
rm -rf "$icons/android" "$icons/ios" "$icons"/Square*Logo.png "$icons/StoreLogo.png"

set=$(mktemp -d)
trap 'rm -rf "$set"' EXIT
npx tauri icon tray.svg -o "$set" > /dev/null 2>&1
cp "$set/64x64.png" "$icons/tray.png"
ls "$icons"
