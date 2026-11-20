#!/bin/sh
# Makes the Handoff plugins from the files that they share with the rest of the repository, so
# that each of them has one source. The plugin for Codex is in plugins/handoff, and the plugin for
# Claude Code in plugins/claude-code. Each program has a folder of its own, because Codex takes
# every file in its plugin's folder into the trust of the plugin's hooks: a file that only Claude
# Code reads would make Codex ask for a new review of the hooks when it changes.
#
#   skill/SKILL.md                      -> plugins/<plugin>/skills/handoff/SKILL.md
#   skill/create-channel-here.SKILL.md  -> plugins/<plugin>/skills/create-channel-here/SKILL.md
#   skill/connect-to-channel.SKILL.md   -> plugins/<plugin>/skills/connect-to-channel/SKILL.md
#   app/src-tauri/icons/128x128@2x.png  -> plugins/handoff/assets/logo.png
#   app/src-tauri/icons/64x64.png       -> plugins/handoff/assets/composer-icon.png
#
# Usage:
#   sh build-plugin.sh
#       writes those copies into plugins/handoff and plugins/claude-code. Run it after a change to
#       a skill or to the icon, and commit what it changes. A test fails while the copies differ
#       from their sources.
#   sh build-plugin.sh <version> <archive>
#       packs the marketplace (.agents/plugins/marketplace.json for Codex,
#       .claude-plugin/marketplace.json for Claude Code, and both plugins), with the copies made
#       from their sources and <version> in both manifests, into <archive>, a .tar.gz. It does not
#       change the repository. The release does this, and the installers unpack the archive into
#       ~/.handoff/plugin.
set -eu

archive=""
version=""
if [ $# -eq 2 ]; then
  version="${1#v}"
  case "$version" in
    "" | *[!0-9A-Za-z.-]*) echo "build-plugin.sh: $1 is not a version, such as v0.12.0." >&2; exit 1 ;;
  esac
  case "$2" in
    /*) archive="$2" ;;
    *) archive="$PWD/$2" ;;
  esac
elif [ $# -ne 0 ]; then
  echo "usage: sh build-plugin.sh [<version> <archive>]" >&2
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

# Puts the copies into the plugins folder $1: the skills into both plugins, and the icons, which
# only Codex shows, into Codex's.
copies() {
  skills "$1/handoff"
  skills "$1/claude-code"
  mkdir -p "$1/handoff/assets"
  cp app/src-tauri/icons/128x128@2x.png "$1/handoff/assets/logo.png"
  cp app/src-tauri/icons/64x64.png "$1/handoff/assets/composer-icon.png"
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
for manifest in handoff/.codex-plugin claude-code/.claude-plugin; do
  source="plugins/$manifest/plugin.json"
  manifest="$stage/plugins/$manifest/plugin.json"
  sed "s/^  \"version\": \"[^\"]*\",\$/  \"version\": \"$version\",/" "$source" > "$manifest"
  if ! grep -q "^  \"version\": \"$version\",\$" "$manifest"; then
    echo "build-plugin.sh: could not put the version in $manifest" >&2
    exit 1
  fi
done
mkdir -p "$(dirname "$archive")"
# COPYFILE_DISABLE keeps macOS's tar from adding its own ._ files.
COPYFILE_DISABLE=1 tar -czf "$archive" -C "$stage" .agents .claude-plugin plugins
echo "built $archive (version $version)"
