#!/bin/sh
#   sh build-plugin.sh
#       copies skill/*.md and the app's icon into plugins/modelhum (Codex) and plugins/claude-code
#       (Claude Code), and the small icon into plugins/modelhum. Commit what it changes. These
#       copies are production's.
#   sh build-plugin.sh <archive>
#       packs .agents/plugins/marketplace.json, .claude-plugin/marketplace.json and both plugins
#       into <archive>, a .tar.gz, and does not change the repository.
#   sh build-plugin.sh --release <folder>
#       puts the release's files of the plugin into <folder>: the archive, <command>-plugin.tar.gz,
#       and the skills under their release names. The release does this.
#
# MODELHUM_FLAVOR names the flavor of flavors.json that it builds: production (the default) or
# dev. client/plugin-names.ts gives the archive and the skills the flavor's names.
#
# Codex asks the person to trust the plugin's hooks again after any change to the plugin's files,
# a new version too, and takes every file in plugins/modelhum into that. So Claude Code's plugin
# has a folder of its own. A release keeps the version that is in each manifest, and a version
# changes only when that plugin's files change: Claude Code also takes a plugin's new files only
# with a new version. test/codex-plugin.test.ts and test/claude-plugin.test.ts fail when the
# files change and the version does not.
set -eu

usage() {
  echo "usage: sh build-plugin.sh [<archive>]" >&2
  exit 1
}
absolute() {
  case "$1" in
    /*) echo "$1" ;;
    *) echo "$PWD/$1" ;;
  esac
}
archive=""
release=""
case "$#:${1:-}" in
  0:) ;;
  1:-*) usage ;;
  1:*) archive=$(absolute "$1") ;;
  2:--release) release=$(absolute "$2") ;;
  *) usage ;;
esac
cd "$(dirname "$0")"
names=$(node client/names.ts "${MODELHUM_FLAVOR:-production}")
eval "$names"

skills() {
  for name in modelhum create-channel-here create-full-trust-channel-here connect-to-channel disconnect-from-channel-here start-session-on-device; do
    case "$name" in
      modelhum) source=skill/SKILL.md ;;
      *) source="skill/$name.SKILL.md" ;;
    esac
    mkdir -p "$1/skills/$name"
    cp "$source" "$1/skills/$name/SKILL.md"
  done
}

copies() {
  skills "$1/modelhum"
  skills "$1/claude-code"
  mkdir -p "$1/modelhum/assets"
  cp "app/src-tauri/$FLAVOR_ICONS/128x128@2x.png" "$1/modelhum/assets/logo.png"
  cp "app/src-tauri/$FLAVOR_ICONS/64x64.png" "$1/modelhum/assets/composer-icon.png"
  mkdir -p "$1/claude-code/assets"
  cp "app/src-tauri/$FLAVOR_ICONS/128x128@2x.png" "$1/claude-code/assets/logo.png"
}

if [ -z "$archive$release" ]; then
  if [ "$FLAVOR_NAME" != production ]; then
    printf '%s\n' "build-plugin.sh: plugins/ keeps the plugin of production, and MODELHUM_FLAVOR is $FLAVOR_NAME." "Nothing changed." "" "To build the plugin of $FLAVOR_NAME, run:" "  MODELHUM_FLAVOR=$FLAVOR_NAME sh build-plugin.sh --release <folder>" >&2
    exit 1
  fi
  copies plugins
  echo "made the copies in plugins/modelhum and plugins/claude-code"
  exit 0
fi

if [ -n "$release" ]; then
  mkdir -p "$release"
  archive="$release/$FLAVOR_COMMAND-plugin.tar.gz"
fi
stage=$(mktemp -d)
trap 'rm -rf "$stage"' EXIT
mkdir -p "$stage/.agents/plugins" "$stage/.claude-plugin" "$stage/plugins/modelhum" "$stage/plugins/claude-code"
cp .agents/plugins/marketplace.json "$stage/.agents/plugins/marketplace.json"
cp .claude-plugin/marketplace.json "$stage/.claude-plugin/marketplace.json"
cp -R plugins/modelhum/.codex-plugin plugins/modelhum/.mcp.json plugins/modelhum/hooks "$stage/plugins/modelhum/"
cp -R plugins/claude-code/.claude-plugin plugins/claude-code/hooks "$stage/plugins/claude-code/"
copies "$stage/plugins"
node client/plugin-names.ts "$stage"
version=$(sed -n 's/^  "version": "\([^"]*\)",$/\1/p' plugins/modelhum/.codex-plugin/plugin.json)
claude_version=$(sed -n 's/^  "version": "\([^"]*\)",$/\1/p' plugins/claude-code/.claude-plugin/plugin.json)
mkdir -p "$(dirname "$archive")"
# COPYFILE_DISABLE keeps macOS's tar from adding its own ._ files.
COPYFILE_DISABLE=1 tar -czf "$archive" -C "$stage" .agents .claude-plugin plugins
echo "built $archive (Codex plugin $version, Claude Code plugin $claude_version)"
if [ -n "$release" ]; then
  node client/plugin-names.ts --skills "$release"
  echo "put the skills of $FLAVOR_NAME in $release"
fi
