#!/bin/sh
#   sh build-plugin.sh
#       copies skill/*.md and the app's icons into plugins/handoff. Commit what it changes.
#   sh build-plugin.sh <archive>
#       packs .agents/plugins/marketplace.json and plugins/handoff into <archive>, a .tar.gz,
#       and does not change the repository. The release does this.
#
# Codex asks the person to trust the plugin's hooks again after any change to the plugin's files,
# a new version too. So a release keeps the version that is in the manifest, and the version
# changes only when the files change. test/codex-plugin.test.ts fails when the files change and
# the version does not.
set -eu

archive=""
if [ $# -eq 1 ]; then
  case "$1" in
    /*) archive="$1" ;;
    *) archive="$PWD/$1" ;;
  esac
elif [ $# -ne 0 ]; then
  echo "usage: sh build-plugin.sh [<archive>]" >&2
  exit 1
fi
cd "$(dirname "$0")"

# Puts the copies into the plugin folder $1.
copies() {
  for name in handoff create-channel-here connect-to-channel; do
    case "$name" in
      handoff) source=skill/SKILL.md ;;
      *) source="skill/$name.SKILL.md" ;;
    esac
    mkdir -p "$1/skills/$name"
    cp "$source" "$1/skills/$name/SKILL.md"
  done
  mkdir -p "$1/assets"
  cp app/src-tauri/icons/128x128@2x.png "$1/assets/logo.png"
  cp app/src-tauri/icons/64x64.png "$1/assets/composer-icon.png"
}

if [ -z "$archive" ]; then
  copies plugins/handoff
  echo "made the copies in plugins/handoff"
  exit 0
fi

stage=$(mktemp -d)
trap 'rm -rf "$stage"' EXIT
mkdir -p "$stage/.agents/plugins" "$stage/plugins/handoff"
cp .agents/plugins/marketplace.json "$stage/.agents/plugins/marketplace.json"
cp -R plugins/handoff/.codex-plugin plugins/handoff/hooks "$stage/plugins/handoff/"
copies "$stage/plugins/handoff"
version=$(sed -n 's/^  "version": "\([^"]*\)",$/\1/p' plugins/handoff/.codex-plugin/plugin.json)
mkdir -p "$(dirname "$archive")"
# COPYFILE_DISABLE keeps macOS's tar from adding its own ._ files.
COPYFILE_DISABLE=1 tar -czf "$archive" -C "$stage" .agents plugins
echo "built $archive (version $version)"
