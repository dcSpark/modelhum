#!/bin/sh
# Checks lite/install.sh against a release directory built from a local binary, with a
# throwaway home directory. Usage: sh lite/test/install-check.sh <path to a built handoff binary>
set -eu
cd "$(dirname "$0")/../.."
binary="${1:?usage: install-check.sh <path to a built handoff binary>}"

case "$(uname -s)" in Darwin) os=darwin ;; *) os=linux ;; esac
case "$(uname -m)" in arm64 | aarch64) arch=arm64 ;; *) arch=x64 ;; esac
asset="handoff-$os-$arch"
sha256() {
  if command -v sha256sum >/dev/null 2>&1; then sha256sum "$@"; else shasum -a 256 "$@"; fi
}

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
mkdir -p "$work/release" "$work/home/.claude" "$work/home/.codex" "$work/home2/.claude"
cp "$binary" "$work/release/$asset"
cp lite/skill/SKILL.md "$work/release/SKILL.md"
(cd "$work/release" && sha256 "$asset" SKILL.md > checksums.txt)

HOME="$work/home" HANDOFF_DOWNLOAD_BASE="file://$work/release" sh lite/install.sh
"$work/home/.handoff/bin/handoff" version >/dev/null
cmp -s lite/skill/SKILL.md "$work/home/.claude/skills/handoff/SKILL.md"
cmp -s lite/skill/SKILL.md "$work/home/.agents/skills/handoff/SKILL.md"
echo "ok: the client and both skills were installed"

# A file that does not match the release's checksums installs nothing.
echo tampered >> "$work/release/$asset"
if HOME="$work/home2" HANDOFF_DOWNLOAD_BASE="file://$work/release" sh lite/install.sh 2>/dev/null; then
  echo "FAILED: a tampered binary was installed" >&2
  exit 1
fi
if [ -e "$work/home2/.handoff/bin/handoff" ] || [ -e "$work/home2/.claude/skills/handoff/SKILL.md" ]; then
  echo "FAILED: a refused install left files behind" >&2
  exit 1
fi
echo "ok: a tampered binary was refused and nothing was installed"
