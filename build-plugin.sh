#!/bin/sh
#   sh build-plugin.sh
#       copies skill/*.md and the app's icon into plugins/handoff (Codex) and plugins/claude-code
#       (Claude Code), and the small icon into plugins/handoff. Commit what it changes.
#   sh build-plugin.sh <archive>
#       packs .agents/plugins/marketplace.json, .claude-plugin/marketplace.json and both plugins
#       into <archive>, a .tar.gz, and does not change the repository. The release does this.
#
# Codex asks the person to trust the plugin's hooks again after any change to the plugin's files,
# a new version too, and takes every file in plugins/handoff into that. So Claude Code's plugin
# has a folder of its own. A release keeps the version that is in each manifest, and a version
# changes only when that plugin's files change: Claude Code also takes a plugin's new files only
# with a new version. test/codex-plugin.test.ts and test/claude-plugin.test.ts fail when the
# files change and the version does not.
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

# Puts the skills into the plugin folder $1.
skills() {
  for name in handoff create-channel-here connect-to-channel; do
    case "$name" in
      handoff) source=skill/SKILL.md ;;
      *) source="skill/$name.SKILL.md" ;;
    esac
    mkdir -p "$1/skills/$name"
    cp "$source" "$1/skills/$name/SKILL.md"
  done
}

# Puts the copies into the plugins folder $1.
copies() {
  skills "$1/handoff"
  skills "$1/claude-code"
  mkdir -p "$1/handoff/assets"
  cp app/src-tauri/icons/128x128@2x.png "$1/handoff/assets/logo.png"
  cp app/src-tauri/icons/64x64.png "$1/handoff/assets/composer-icon.png"
  mkdir -p "$1/claude-code/assets"
  cp app/src-tauri/icons/128x128@2x.png "$1/claude-code/assets/logo.png"
}

if [ -z "$archive" ]; then
  copies plugins
  echo "made the copies in plugins/handoff and plugins/claude-code"
  exit 0
fi

stage=$(mktemp -d)
trap 'rm -rf "$stage"' EXIT
mkdir -p "$stage/.agents/plugins" "$stage/.claude-plugin" "$stage/plugins/handoff" "$stage/plugins/claude-code"
cp .agents/plugins/marketplace.json "$stage/.agents/plugins/marketplace.json"
cp .claude-plugin/marketplace.json "$stage/.claude-plugin/marketplace.json"
cp -R plugins/handoff/.codex-plugin plugins/handoff/hooks "$stage/plugins/handoff/"
cp -R plugins/claude-code/.claude-plugin plugins/claude-code/hooks "$stage/plugins/claude-code/"
copies "$stage/plugins"
version=$(sed -n 's/^  "version": "\([^"]*\)",$/\1/p' plugins/handoff/.codex-plugin/plugin.json)
claude_version=$(sed -n 's/^  "version": "\([^"]*\)",$/\1/p' plugins/claude-code/.claude-plugin/plugin.json)
mkdir -p "$(dirname "$archive")"
# COPYFILE_DISABLE keeps macOS's tar from adding its own ._ files.
COPYFILE_DISABLE=1 tar -czf "$archive" -C "$stage" .agents .claude-plugin plugins
echo "built $archive (Codex plugin $version, Claude Code plugin $claude_version)"
