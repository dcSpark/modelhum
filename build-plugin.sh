#!/bin/sh
# Makes the Handoff plugin for Claude Code and Codex in plugins/handoff from the files that it
# shares with the rest of the repository, so that each of them has one source:
#
#   skill/SKILL.md                      -> plugins/handoff/skills/handoff/SKILL.md
#   skill/create-channel-here.SKILL.md  -> plugins/handoff/skills/create-channel-here/SKILL.md
#   skill/connect-to-channel.SKILL.md   -> plugins/handoff/skills/connect-to-channel/SKILL.md
#   app/src-tauri/icons/128x128@2x.png  -> plugins/handoff/assets/logo.png
#   app/src-tauri/icons/64x64.png       -> plugins/handoff/assets/composer-icon.png
#
# Usage:
#   sh build-plugin.sh
#       writes those copies into plugins/handoff. Run it after a change to a skill or to the icon,
#       and commit what it changes. A test fails while the copies differ from their sources.
#   sh build-plugin.sh <version> <archive>
#       packs the marketplace (.agents/plugins/marketplace.json for Codex,
#       .claude-plugin/marketplace.json for Claude Code, and plugins/handoff), with the copies made
#       from their sources and <version> in both of the plugin's manifests, into <archive>, a
#       .tar.gz. It does not change the repository. The release does this, and the installers
#       unpack the archive into ~/.handoff/plugin.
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
mkdir -p "$stage/.agents/plugins" "$stage/.claude-plugin" "$stage/plugins/handoff"
cp .agents/plugins/marketplace.json "$stage/.agents/plugins/marketplace.json"
cp .claude-plugin/marketplace.json "$stage/.claude-plugin/marketplace.json"
cp -R plugins/handoff/.codex-plugin plugins/handoff/.claude-plugin plugins/handoff/hooks "$stage/plugins/handoff/"
copies "$stage/plugins/handoff"
for program in .codex-plugin .claude-plugin; do
  manifest="$stage/plugins/handoff/$program/plugin.json"
  sed "s/^  \"version\": \"[^\"]*\",\$/  \"version\": \"$version\",/" "plugins/handoff/$program/plugin.json" > "$manifest"
  if ! grep -q "^  \"version\": \"$version\",\$" "$manifest"; then
    echo "build-plugin.sh: could not put the version in $manifest" >&2
    exit 1
  fi
done
mkdir -p "$(dirname "$archive")"
# COPYFILE_DISABLE keeps macOS's tar from adding its own ._ files.
COPYFILE_DISABLE=1 tar -czf "$archive" -C "$stage" .agents .claude-plugin plugins
echo "built $archive (version $version)"
