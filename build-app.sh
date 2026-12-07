#!/bin/sh
#   sh build-app.sh [target] [outdir]
#
# target is arm64 or x64, or empty for this machine's processor, for this machine's system. It
# is windows-arm64 or windows-x64 for Windows, which a machine of another system builds with
# cargo-xwin (https://github.com/rust-cross/cargo-xwin), as app/build/container.sh does.
#
# MODELHUM_FLAVOR is the flavor of flavors.json that it builds: production (the default) or
# experimental. The app lands in outdir (default dist) under the flavor's names, as the installer
# for each system takes it. Production's are:
#
#   macOS    Modelhum.app
#   Linux    Modelhum.AppImage, and next to it Modelhum, the program itself, which the tests run
#   Windows  Modelhum.exe
#
# and experimental's are Modelhum Experimental.app, Modelhum-Experimental.AppImage and
# Modelhum-Experimental, and Modelhum-Experimental.exe.
#
# For Sentry, and not in the app: outdir/symbols holds the program's debug information, and
# outdir/sourcemaps the window's scripts with their source maps.
#
# MODELHUM_VERSION and MODELHUM_DEFAULT_RELAY are built into the app when set. CARGO_TARGET_DIR,
# when set, is where Rust builds, as an absolute path.
#
# It needs Node, Bun, which bundles the window (app/src), and Rust, which builds the program
# around it (app/src-tauri). On Linux it also needs the libraries that Tauri names for a build:
# https://tauri.app/start/prerequisites/, and libdbus-1-dev for the keychain.
#
# On macOS, MODELHUM_SIGNING_IDENTITY names a Developer ID Application certificate in the keychain,
# such as "Developer ID Application: Example Inc (ABCDE12345)". With it the app is signed for
# distribution, and notarize.sh can then have Apple notarize it. Without it the app gets a
# local signature, which is enough to run and test it on the machine that built it.
#
# Building opens nothing. Starting what it built does, so an agent never starts it on a
# person's machine. See AGENTS.md.
set -eu
cd "$(dirname "$0")"

target="${1:-}"
out="${2:-dist}"
version="${MODELHUM_VERSION:-dev}"
relay="${MODELHUM_DEFAULT_RELAY:-}"
flavor="${MODELHUM_FLAVOR:-production}"
names=$(node client/names.ts "$flavor")
eval "$names"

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

# What each system's installer takes: an app bundle, an AppImage, or the program as it is. The
# AppImage is made below, after the program's debug information is copied out of it.
case "$os" in
  darwin) set -- --bundles app ;;
  linux | windows) set -- --no-bundle ;;
esac
# Windows without Windows: cargo-xwin brings Microsoft's libraries, and LLVM links with them.
if [ "$os" = windows ] && [ "$host" != windows ]; then set -- "$@" --runner cargo-xwin; fi
# Production's names are in tauri.conf.json, and another flavor's in a config that goes over it.
flavor_config=""
if [ "$flavor" != production ]; then flavor_config="--config=src-tauri/tauri.$flavor.conf.json"; fi
# On Linux, "packed" in Cargo.toml keeps the line tables in the program, and strip removes them.
# So there the program keeps all its debug information, and objcopy copies it into a file of its
# own below, as Sentry says: https://docs.sentry.io/platforms/native/data-management/debug-files/file-formats/
if [ "$os" = linux ]; then export CARGO_PROFILE_RELEASE_SPLIT_DEBUGINFO=off CARGO_PROFILE_RELEASE_STRIP=none; fi

(
  cd app
  if [ ! -d node_modules ]; then npm ci; fi
  # The window: app/src, bundled into app/dist.
  npm run build -- --sourcemap=linked --define "MODELHUM_FLAVOR=\"$flavor\""
)
# Tauri puts every file of app/dist into the program, so the source maps leave it first.
rm -rf "$out/sourcemaps" "$out/symbols"
mkdir -p "$out/sourcemaps" "$out/symbols"
mv app/dist/*.map "$out/sourcemaps/"
cp app/dist/*.js "$out/sourcemaps/"
(
  cd app
  # The program around it. MODELHUM_FLAVOR, MODELHUM_VERSION and MODELHUM_DEFAULT_RELAY reach it through the environment.
  MODELHUM_FLAVOR="$flavor" MODELHUM_VERSION="$version" MODELHUM_DEFAULT_RELAY="$relay" npx tauri build --target "$triple" --config "{\"version\":\"$short\"}" ${flavor_config:+"$flavor_config"} "$@"
)
built="${CARGO_TARGET_DIR:-app/src-tauri/target}/$triple/release"

case "$os" in
  darwin) cp -RL "$built/modelhum-app.dSYM" "$out/symbols/" ;;
  linux)
    objcopy --only-keep-debug --compress-debug-sections=zlib "$built/$FLAVOR_APP_FILE" "$out/symbols/$FLAVOR_APP_FILE.debug"
    objcopy --strip-all "$built/$FLAVOR_APP_FILE"
    (cd app && npx tauri bundle --target "$triple" --config "{\"version\":\"$short\"}" ${flavor_config:+"$flavor_config"} --bundles appimage)
    ;;
  windows) cp "$built"/*.pdb "$out/symbols/" ;;
esac

case "$os" in
  darwin)
    app="$out/$FLAVOR_APP.app"
    rm -rf "$app"
    cp -R "$built/bundle/macos/$FLAVOR_APP.app" "$app"
    # The whole version, such as 0.13.1-rc.1 or dev, for modelhum logs. The bundle's own has only numbers.
    plutil -replace ModelhumVersion -string "$version" "$app/Contents/Info.plist"
    # Addresses that start with the flavor's identifier open the app. Info.plist names production's.
    # The whole array is replaced, because plutil -replace at an index of an array inserts.
    plutil -replace CFBundleURLTypes -json "[{\"CFBundleURLName\":\"$FLAVOR_IDENTIFIER.callback\",\"CFBundleURLSchemes\":[\"$FLAVOR_IDENTIFIER\"]}]" "$app/Contents/Info.plist"
    # The signature. Without one the app does not run on Apple silicon. Both kinds use the hardened
    # runtime, so that the app that is tested behaves like the one that is released. The app's only
    # code is its one program, and the rest of the bundle is sealed as its resources.
    identity="${MODELHUM_SIGNING_IDENTITY:-}"
    if [ -n "$identity" ]; then
      # Apple notarizes only a signature that carries a secure timestamp.
      codesign --force --options runtime --timestamp --sign "$identity" "$app"
      signed="signed with the Developer ID"
    else
      codesign --force --options runtime --sign - "$app" 2>/dev/null
      signed="signed locally"
    fi
    codesign --verify --deep --strict "$app"
    echo "built $app ($flavor, version $version, default relay ${relay:-$FLAVOR_RELAY}, $signed)"
    ;;
  linux)
    # Tauri names the AppImage after the app, and the folder can hold another flavor's.
    image=""
    for made in "$built"/bundle/appimage/*.AppImage; do
      case "$(basename "$made" | tr ' ' -)" in "${FLAVOR_APP_FILE}_"*) image="$made" ;; esac
    done
    if [ -z "$image" ]; then
      echo "Tauri made no AppImage of $FLAVOR_APP in $built/bundle/appimage" >&2
      exit 1
    fi
    cp "$image" "$out/$FLAVOR_APP_FILE.AppImage"
    chmod 755 "$out/$FLAVOR_APP_FILE.AppImage"
    cp "$built/$FLAVOR_APP_FILE" "$out/$FLAVOR_APP_FILE"
    echo "built $out/$FLAVOR_APP_FILE.AppImage ($flavor, version $version, default relay ${relay:-$FLAVOR_RELAY})"
    ;;
  windows)
    cp "$built/$FLAVOR_APP_FILE.exe" "$out/$FLAVOR_APP_FILE.exe"
    echo "built $out/$FLAVOR_APP_FILE.exe ($flavor, version $version, default relay ${relay:-$FLAVOR_RELAY})"
    ;;
esac
