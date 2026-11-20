#!/bin/sh
#   sh build-app.sh [target] [outdir]
#
# target is arm64 or x64, or empty for this machine's processor, for this machine's system. It
# is windows-arm64 or windows-x64 for Windows, which a machine of another system builds with
# cargo-xwin (https://github.com/rust-cross/cargo-xwin), as app/build/container.sh does. The app
# lands in outdir (default dist), as the installer for each system takes it:
#
#   macOS    Handoff.app
#   Linux    Handoff.AppImage, and next to it Handoff, the program itself, which the tests run
#   Windows  Handoff.exe
# HANDOFF_VERSION and HANDOFF_DEFAULT_RELAY are built into the app when set. CARGO_TARGET_DIR,
# when set, is where Rust builds, as an absolute path.
#
# It needs Node, Bun, which bundles the window (app/src), and Rust, which builds the program
# around it (app/src-tauri). On Linux it also needs the libraries that Tauri names for a build:
# https://tauri.app/start/prerequisites/, and libdbus-1-dev for the keychain.
#
# On macOS, HANDOFF_SIGNING_IDENTITY names a Developer ID Application certificate in the keychain,
# such as "Developer ID Application: Example Inc (ABCDE12345)". With it the app is signed for
# distribution, and notarize-app.sh can then have Apple notarize it. Without it the app gets a
# local signature, which is enough to run and test it on the machine that built it.
#
# Building opens nothing. Starting what it built does, so an agent never starts it on a
# person's machine. See AGENTS.md.
set -eu
cd "$(dirname "$0")"

target="${1:-}"
out="${2:-dist}"
version="${HANDOFF_VERSION:-dev}"
relay="${HANDOFF_DEFAULT_RELAY:-}"

case "$(uname -s)" in
  Darwin) host=darwin ;;
  Linux) host=linux ;;
  MINGW* | MSYS* | CYGWIN*) host=windows ;;
  *) echo "the app is built on macOS, Linux, or Windows" >&2; exit 1 ;;
esac
case "$target" in
  *-*) os="${target%%-*}" arch="${target#*-}" ;;
  *) os="$host" arch="$target" ;;
esac
if [ "$os" != "$host" ] && [ "$os" != windows ]; then
  echo "the app for $os is built on $os. Only the one for Windows is built elsewhere." >&2
  exit 1
fi
case "${arch:-$(uname -m)}" in
  arm64 | aarch64) cpu=aarch64 ;;
  x64 | x86_64 | amd64) cpu=x86_64 ;;
  *) echo "usage: sh build-app.sh [arm64|x64|windows-arm64|windows-x64] [outdir]" >&2; exit 1 ;;
esac
case "$os" in
  darwin) triple="$cpu-apple-darwin" ;;
  linux) triple="$cpu-unknown-linux-gnu" ;;
  windows) triple="$cpu-pc-windows-msvc" ;;
esac

# The version that the system shows for the app is numbers and dots, so a development build is 0.0.0.
case "$version" in
  [0-9]*.[0-9]*) short=$(printf '%s' "$version" | sed 's/[^0-9.].*$//') ;;
  *) short=0.0.0 ;;
esac

# What each system's installer takes: an app bundle, an AppImage, or the program as it is.
case "$os" in
  darwin) set -- --bundles app ;;
  linux) set -- --bundles appimage ;;
  windows) set -- --no-bundle ;;
esac
# Windows without Windows: cargo-xwin brings Microsoft's libraries, and LLVM links with them.
if [ "$os" = windows ] && [ "$host" != windows ]; then set -- "$@" --runner cargo-xwin; fi

(
  cd app
  if [ ! -d node_modules ]; then npm ci; fi
  # The window: app/src, bundled into app/dist.
  npm run build
  # The program around it. HANDOFF_VERSION and HANDOFF_DEFAULT_RELAY reach it through the environment.
  HANDOFF_VERSION="$version" HANDOFF_DEFAULT_RELAY="$relay" npx tauri build --target "$triple" --config "{\"version\":\"$short\"}" "$@"
)
built="${CARGO_TARGET_DIR:-app/src-tauri/target}/$triple/release"
mkdir -p "$out"

case "$os" in
  darwin)
    app="$out/Handoff.app"
    rm -rf "$app"
    cp -R "$built/bundle/macos/Handoff.app" "$app"
    # The whole version, such as 0.13.1-rc.1 or dev, for handoff logs. The bundle's own has only numbers.
    plutil -replace HandoffVersion -string "$version" "$app/Contents/Info.plist"
    # The signature. Without one the app does not run on Apple silicon. Both kinds use the hardened
    # runtime, so that the app that is tested behaves like the one that is released. The app's only
    # code is its one program, and the rest of the bundle is sealed as its resources.
    identity="${HANDOFF_SIGNING_IDENTITY:-}"
    if [ -n "$identity" ]; then
      # Apple notarizes only a signature that carries a secure timestamp.
      codesign --force --options runtime --timestamp --sign "$identity" "$app"
      signed="signed with the Developer ID"
    else
      codesign --force --options runtime --sign - "$app" 2>/dev/null
      signed="signed locally"
    fi
    codesign --verify --deep --strict "$app"
    echo "built $app (version $version, default relay ${relay:-the one built into the source}, $signed)"
    ;;
  linux)
    image=$(ls "$built"/bundle/appimage/*.AppImage | head -1)
    cp "$image" "$out/Handoff.AppImage"
    chmod 755 "$out/Handoff.AppImage"
    cp "$built/Handoff" "$out/Handoff"
    echo "built $out/Handoff.AppImage (version $version, default relay ${relay:-the one built into the source})"
    ;;
  windows)
    cp "$built/Handoff.exe" "$out/Handoff.exe"
    echo "built $out/Handoff.exe (version $version, default relay ${relay:-the one built into the source})"
    ;;
esac
