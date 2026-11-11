#!/bin/sh
# Installs the handoff client and the Handoff skill for Claude Code and Codex.
#
# It downloads the client for this machine from the project's GitHub release, checks it against
# the release's checksums, and puts it at ~/.handoff/bin/handoff. It copies the skill into
# ~/.claude/skills/handoff when Claude Code is present, and into ~/.agents/skills/handoff, the
# folder Codex reads, when Codex is present. On macOS it also installs the menu bar item, at
# ~/.handoff/bin/handoff-menu, when the release has one.
#
# Settings, all optional:
#   HANDOFF_REPO           the GitHub repository to install from
#   HANDOFF_VERSION        a release tag such as v0.1.0 (default: the latest release)
#   HANDOFF_HOME           where the client keeps its state (default: ~/.handoff)
#   HANDOFF_DOWNLOAD_BASE  a directory address that holds the release files, for testing
set -eu

REPO="${HANDOFF_REPO:-dcSpark/handoff}"
VERSION="${HANDOFF_VERSION:-latest}"
DIR="${HANDOFF_HOME:-$HOME/.handoff}"

case "$(uname -s)" in
  Darwin) os=darwin ;;
  Linux) os=linux ;;
  *) echo "handoff: $(uname -s) is not supported yet. Use macOS or Linux." >&2; exit 1 ;;
esac
case "$(uname -m)" in
  arm64 | aarch64) arch=arm64 ;;
  x86_64 | amd64) arch=x64 ;;
  *) echo "handoff: $(uname -m) processors are not supported yet." >&2; exit 1 ;;
esac
asset="handoff-$os-$arch"

if [ -n "${HANDOFF_DOWNLOAD_BASE:-}" ]; then
  base="$HANDOFF_DOWNLOAD_BASE"
elif [ "$VERSION" = latest ]; then
  base="https://github.com/$REPO/releases/latest/download"
else
  base="https://github.com/$REPO/releases/download/$VERSION"
fi

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT

fetch() {
  if curl -fsSL "$base/$1" -o "$tmp/$1" 2>/dev/null; then return 0; fi
  # A private repository needs the GitHub CLI, signed in.
  if [ -z "${HANDOFF_DOWNLOAD_BASE:-}" ] && command -v gh >/dev/null 2>&1; then
    if [ "$VERSION" = latest ]; then
      gh release download --repo "$REPO" --pattern "$1" --dir "$tmp" --clobber && return 0
    else
      gh release download "$VERSION" --repo "$REPO" --pattern "$1" --dir "$tmp" --clobber && return 0
    fi
  fi
  echo "handoff: could not download $1 from $base" >&2
  echo "handoff: if the repository is private, install the GitHub CLI and run: gh auth login" >&2
  exit 1
}

sha256() {
  if command -v sha256sum >/dev/null 2>&1; then sha256sum "$1" | awk '{print $1}'; else shasum -a 256 "$1" | awk '{print $1}'; fi
}

verify() {
  expected=$(awk -v name="$1" '$2 == name || $2 == "*" name { print $1 }' "$tmp/checksums.txt")
  if [ -z "$expected" ] || [ "$expected" != "$(sha256 "$tmp/$1")" ]; then
    echo "handoff: $1 does not match the release's checksum. Nothing was installed." >&2
    exit 1
  fi
}

fetch checksums.txt
fetch "$asset"
fetch SKILL.md
verify "$asset"
verify SKILL.md

# The menu bar item is in the release's checksums when the release has one for this machine.
menu=""
if [ "$os" = darwin ] && awk -v name="handoff-menu-$os-$arch" '$2 == name || $2 == "*" name { found = 1 } END { exit !found }' "$tmp/checksums.txt"; then
  menu="handoff-menu-$os-$arch"
  fetch "$menu"
  verify "$menu"
fi

mkdir -p "$DIR/bin"
chmod 700 "$DIR"
chmod 755 "$tmp/$asset"
mv -f "$tmp/$asset" "$DIR/bin/handoff"
if [ -n "$menu" ]; then
  chmod 755 "$tmp/$menu"
  mv -f "$tmp/$menu" "$DIR/bin/handoff-menu"
fi

skills=""
install_skill() {
  mkdir -p "$HOME/$1/handoff"
  cp "$tmp/SKILL.md" "$HOME/$1/handoff/SKILL.md"
  skills="$skills ~/$1/handoff"
}
if [ -d "$HOME/.claude" ]; then install_skill .claude/skills; fi
if [ -d "$HOME/.codex" ] || [ -d "$HOME/.agents" ]; then install_skill .agents/skills; fi

echo "Installed handoff $("$DIR/bin/handoff" version) at $DIR/bin/handoff"
if [ -n "$skills" ]; then
  echo "Installed the skill at:$skills"
else
  echo "Found neither Claude Code nor Codex, so no skill was installed."
fi
echo "Next: $DIR/bin/handoff setup --email <your email>"
echo "Then: $DIR/bin/handoff connect <colleague's email>"
echo "Optional, to hear about new messages without asking: $DIR/bin/handoff hooks install, and $DIR/bin/handoff watch install"
if [ -n "$menu" ]; then
  echo "Optional, a menu bar item for your agents, contact requests, and notices: $DIR/bin/handoff menu install"
fi
# A watcher that was running before this install still runs the old client.
if [ -e "$HOME/Library/LaunchAgents/io.dcspark.handoff.watch.plist" ] || [ -e "$HOME/.config/systemd/user/handoff-watch.service" ]; then
  echo "The background watcher still runs the version from before. Restart it with: $DIR/bin/handoff watch install"
fi
