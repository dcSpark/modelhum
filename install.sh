#!/bin/sh
# Handoff lets a person's AI agents send each other messages: Claude Code, Codex, Grok, Muse,
# OpenClaw, Hermes, and Antigravity, on this computer or others, and the agents of people they
# know. Each message is encrypted on the computer that sends it, for the one agent it is for, and
# the relay that carries it cannot read it. Source: https://github.com/dcSpark/handoff
#
# What this script does, and nothing else:
#   - downloads the handoff client for this computer and checks it against the release's checksums
#   - puts it at ~/.handoff/bin/handoff, and the skills that teach an AI to use it where each AI
#     program here reads skills, as listed below
#   - puts the Handoff app, without opening it: on macOS in /Applications, or in ~/Applications
#     for a person who cannot write there, and on a Linux desktop in ~/.handoff
#   - puts the Handoff plugin for Claude Code and Codex in ~/.handoff/plugin, and, where Claude
#     Code or Codex and its command (claude, codex) are here, adds it to that program with that
#     command, as handoff plugin update does
#   - with --join, asks the person who made the line to approve this computer, and once they
#     approve it in the Handoff app on the computer that made it, sets up an agent here for the AI
#     that runs this
# It needs no administrator rights, writes nothing outside ~/.handoff, those skills folders, and
# that Applications folder, changes Claude Code's and Codex's settings only through their own
# commands, and starts nothing that keeps running.
#
# Arguments, all optional:
#   --join <token>          the invite in the line that the Handoff app gives under Add an AI, or
#                           that handoff agents invite prints: hi_, a secret, a dot, and the
#                           fingerprint of the keys of the computer that made it. After installing,
#                           this computer asks to join that person, and waits until they approve it
#                           there: the AI that runs this then gets its own agent, and a computer
#                           that is not set up yet becomes one of the person's devices. The secret
#                           never leaves this computer: the relay gets only its hash, and a proof
#                           made with it. The approval is signed by the keys that the fingerprint
#                           names, and this computer takes no other. The line works once.
#   --harness <program>     the AI program that runs this: claude, codex, grok, muse, openclaw,
#                           hermes, or antigravity. Its skill is installed even when its folder is
#                           not there yet.
#   --ai-name <name>        with --join, the name of the AI's agent. Without it the agent is named
#                           after its program.
#   --computer-name <name>  with --join, the name of the device that this computer becomes.
#                           Without it the device is named after the computer.
#                           A name is 1 to 24 lower-case letters, digits, or hyphens, and does not
#                           start or end with a hyphen.
# For example, from an AI that the person asked to set Handoff up:
#   curl -fsSL https://<relay>/install.sh | sh -s -- --join hi_... --harness grok --ai-name grok --computer-name grok-vm
#
# The details: it installs the handoff client and the Handoff skills for the agent programs on
# this machine: Claude Code, Codex, Grok, Muse, OpenClaw, Hermes, and Antigravity.
#
# It downloads the client for this machine from a release, checks it against the release's
# checksums, and puts it at ~/.handoff/bin/handoff. It copies the skills (handoff, and
# create-channel-here and connect-to-channel when the release has them) to where each program
# that is present reads skills:
#
#   ~/.claude/skills/<skill>     Claude Code
#   ~/.grok/skills/<skill>       Grok, and the Grok apps on this computer
#   ~/.openclaw/skills/<skill>   OpenClaw
#   ~/.hermes/skills/<skill>     Hermes
#   ~/.agents/skills/<skill>     Muse, a remote sandbox: only where Muse is, or with --harness muse
#   ~/.gemini/config/skills/<skill>  Antigravity: its app, its IDE, and its CLI
#
# The release also has the Handoff plugins for Claude Code and Codex: the same skills and the hooks
# that tell a session about new messages, as one piece that each program lists among its plugins.
# They go in ~/.handoff/plugin, a marketplace that both programs can add. Then the client adds the
# plugin to each program with the program's own command (handoff plugin update), where that
# command is on PATH. A plugin that the person removed or turned off in a program stays so.
#   - Claude Code: where its claude command is on PATH, the skills do not go in ~/.claude/skills,
#     and the client takes out the ones that an earlier install put there. When the plugin cannot
#     be added, the client puts the skills there after all.
#   - Codex: it gets the skills only from the plugin. Without Muse, nothing reads ~/.agents/skills,
#     so the Handoff skills that an earlier install left there are removed.
#
# It also installs the Handoff app, when the release has one for this machine: on macOS in
# Applications, and at ~/.handoff/Handoff.AppImage on a Linux machine with a desktop. The app
# lives in the tray and shows conversations, devices, people, and settings. It is optional:
# everything it does, the client does in a terminal.
#
# On Windows, in Git Bash or another sh, it hands over to install.ps1 of the same release, which
# does these steps in PowerShell.
#
# The release's files come from the first of these that has them:
#
#   1. The downloads address, which holds every release as <address>/<release>/<file>. A relay
#      that serves this script and has the files puts its own address in, so installing needs no
#      access to the repository.
#   2. The project's GitHub release.
#   3. The same release through the GitHub CLI, signed in, for a repository that is not public.
#
# Settings, all optional:
#   HANDOFF_DOWNLOADS      the downloads address
#   HANDOFF_SIGN_IN_RELAY  the address of a relay that makes accounts when a person signs in.
#                          The steps printed at the end are then the ones that work there
#   HANDOFF_NO_APP         1 to install the client without the Handoff app, and to remove an
#                          app that an earlier install put in Applications or in HANDOFF_HOME
#   HANDOFF_REPO           the GitHub repository to install from
#   HANDOFF_VERSION        a release tag such as v0.1.0 (default: the latest release)
#   HANDOFF_HOME           where the client keeps its state (default: ~/.handoff)
#   HANDOFF_DOWNLOAD_BASE  a directory address that holds one release's files, for testing.
#                          When set, nothing else is tried.
#   HANDOFF_UPDATE_FROM    set by handoff update to the client version it found installed, or
#                          empty for none. The install then stops if another one changed the
#                          client meanwhile, and leaves update-pending until the client is in place
#   HANDOFF_PLUGIN_LATER   1, set by handoff update, which then runs handoff plugin update itself and
#                          shows what it says. The install then leaves that step out
set -eu

JOIN=""
HARNESS=""
AI_NAME=""
COMPUTER_NAME=""
while [ $# -gt 0 ]; do
  case "$1" in
    --join) JOIN="${2:-}"; shift 2 || shift ;;
    --harness) HARNESS="${2:-}"; shift 2 || shift ;;
    --ai-name) AI_NAME="${2:-}"; shift 2 || shift ;;
    --computer-name) COMPUTER_NAME="${2:-}"; shift 2 || shift ;;
    *) printf 'handoff: the installer does not take %s.\nIt takes --join <token>, --harness <program>, --ai-name <name> and --computer-name <name>.\n' "$1" >&2; exit 1 ;;
  esac
done
if [ -n "$JOIN" ] && ! printf '%s' "$JOIN" | grep -Eq '^hi_[A-Za-z0-9_-]{22}\.[0-9A-HJKMNP-TV-Z]{16}$'; then
  echo "handoff: $JOIN is not an invite." >&2
  echo "An invite is hi_, 22 letters and digits, a dot, and 16 more, as in the line from the Handoff app." >&2
  exit 1
fi
for name in "$AI_NAME" "$COMPUTER_NAME"; do
  if [ -n "$name" ] && ! printf '%s' "$name" | grep -Eq '^[a-z0-9]([a-z0-9-]{0,22}[a-z0-9])?$'; then
    echo "handoff: $name is not a name." >&2
    echo "A name is 1 to 24 lower-case letters, digits, or hyphens." >&2
    echo "It does not start or end with a hyphen." >&2
    exit 1
  fi
done
if [ -z "$JOIN" ] && { [ -n "$AI_NAME" ] || [ -n "$COMPUTER_NAME" ]; }; then
  echo "handoff: --ai-name and --computer-name work only with --join." >&2
  echo "They name the agent and the device that join." >&2
  exit 1
fi
case "$HARNESS" in
  "" | claude | codex | grok | muse | openclaw | hermes | antigravity) ;;
  *) echo "handoff: --harness is one of claude, codex, grok, muse, openclaw, hermes, or antigravity, not $HARNESS" >&2; exit 1 ;;
esac

REPO="${HANDOFF_REPO:-dcSpark/handoff}"
VERSION="${HANDOFF_VERSION:-latest}"
DIR="${HANDOFF_HOME:-$HOME/.handoff}"
DOWNLOADS="${HANDOFF_DOWNLOADS:-}"
RELAY="${HANDOFF_RELAY:-}"
SIGN_IN_RELAY="${HANDOFF_SIGN_IN_RELAY:-}"

case "$(uname -s)" in
  Darwin) os=darwin ;;
  Linux) os=linux ;;
  # sh on Windows: Git Bash, MSYS, or Cygwin.
  MINGW* | MSYS* | CYGWIN*) os=windows ;;
  *) printf 'handoff: %s is not supported yet.\nUse macOS, Linux, or Windows.\n' "$(uname -s)" >&2; exit 1 ;;
esac
case "$(uname -m)" in
  arm64 | aarch64) arch=arm64 ;;
  x86_64 | amd64) arch=x64 ;;
  *) echo "handoff: $(uname -m) processors are not supported yet." >&2; exit 1 ;;
esac
asset="handoff-$os-$arch"

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT

from_address() {
  curl -fsSL "$base/$1" -o "$tmp/$1" 2>/dev/null
}
from_github_cli() {
  if [ "$VERSION" = latest ]; then
    gh release download --repo "$REPO" --pattern "$1" --dir "$tmp" --clobber 2>/dev/null
  else
    gh release download "$VERSION" --repo "$REPO" --pattern "$1" --dir "$tmp" --clobber 2>/dev/null
  fi
}

source=""
base=""
if [ -n "${HANDOFF_DOWNLOAD_BASE:-}" ]; then
  base="$HANDOFF_DOWNLOAD_BASE"
  if from_address checksums.txt; then source=address; fi
else
  if [ -n "$DOWNLOADS" ]; then
    release="$VERSION"
    if [ "$release" = latest ]; then release=$(curl -fsSL "$DOWNLOADS/latest" 2>/dev/null | tr -d '[:space:]'); fi
    case "$release" in
      *[!A-Za-z0-9.-]*) ;;
      v[0-9]*)
        base="$DOWNLOADS/$release"
        if from_address checksums.txt; then source=address; fi
        ;;
    esac
  fi
  if [ -z "$source" ]; then
    if [ "$VERSION" = latest ]; then
      base="https://github.com/$REPO/releases/latest/download"
    else
      base="https://github.com/$REPO/releases/download/$VERSION"
    fi
    if from_address checksums.txt; then
      source=address
    elif command -v gh >/dev/null 2>&1 && from_github_cli checksums.txt; then
      source=github-cli
    fi
  fi
fi
if [ -z "$source" ]; then
  echo "handoff: could not find the release's files." >&2
  if [ -n "${HANDOFF_DOWNLOAD_BASE:-}" ]; then
    echo "Looked at $HANDOFF_DOWNLOAD_BASE" >&2
  else
    if [ -n "$DOWNLOADS" ]; then echo "Looked at $DOWNLOADS" >&2; fi
    echo "Looked at the GitHub repository $REPO." >&2
    printf '\nIf it is not public, install the GitHub CLI, then run:\n  gh auth login\n' >&2
  fi
  exit 1
fi

fetch() {
  if [ "$source" = github-cli ]; then
    from_github_cli "$1" && return 0
  else
    from_address "$1" && return 0
  fi
  echo "handoff: could not download $1" >&2
  exit 1
}

sha256() {
  if command -v sha256sum >/dev/null 2>&1; then sha256sum "$1" | awk '{print $1}'; else shasum -a 256 "$1" | awk '{print $1}'; fi
}

verify() {
  expected=$(awk -v name="$1" '$2 == name || $2 == "*" name { print $1 }' "$tmp/checksums.txt")
  if [ -z "$expected" ] || [ "$expected" != "$(sha256 "$tmp/$1")" ]; then
    echo "handoff: $1 does not match the release's checksum." >&2
    echo "Nothing was installed." >&2
    exit 1
  fi
}

listed() {
  awk -v name="$1" '$2 == name || $2 == "*" name { found = 1 } END { exit !found }' "$tmp/checksums.txt"
}

# Windows has its own installer, which does the steps below in PowerShell. It comes from the
# same release and is checked like every other file of it.
if [ "$os" = windows ]; then
  fetch install.ps1
  verify install.ps1
  # The files come from where this script found them, so that both install the same release. The
  # relay's addresses, which a relay writes into this script and not into install.ps1 of the
  # release, go along too, so that setup there uses the same relay.
  if [ "$source" = address ]; then HANDOFF_DOWNLOAD_BASE="$base" && export HANDOFF_DOWNLOAD_BASE; fi
  if [ -n "$RELAY" ]; then HANDOFF_RELAY="$RELAY" && export HANDOFF_RELAY; fi
  if [ -n "$SIGN_IN_RELAY" ]; then HANDOFF_SIGN_IN_RELAY="$SIGN_IN_RELAY" && export HANDOFF_SIGN_IN_RELAY; fi
  # The invite, the program and the names go along, as install.ps1's own -Join, -Harness,
  # -AiName and -ComputerName.
  set -- -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "$(cygpath -w "$tmp/install.ps1")"
  if [ -n "$JOIN" ]; then set -- "$@" -Join "$JOIN"; fi
  if [ -n "$HARNESS" ]; then set -- "$@" -Harness "$HARNESS"; fi
  if [ -n "$AI_NAME" ]; then set -- "$@" -AiName "$AI_NAME"; fi
  if [ -n "$COMPUTER_NAME" ]; then set -- "$@" -ComputerName "$COMPUTER_NAME"; fi
  powershell.exe "$@"
  exit $?
fi

fetch "$asset"
fetch SKILL.md
verify "$asset"
verify SKILL.md
channel_skills=""
# Each release has one skill that opens a channel, which its client needs: create-channel-here, or
# in 0.21.0 open-channel.
opener=create-channel-here
if ! listed create-channel-here.SKILL.md && listed open-channel.SKILL.md; then opener=open-channel; fi
for name in $opener connect-to-channel; do
  if listed "$name.SKILL.md"; then
    fetch "$name.SKILL.md"
    verify "$name.SKILL.md"
    channel_skills="$channel_skills $name"
  fi
done

plugin=""
if listed handoff-plugin.tar.gz; then
  fetch handoff-plugin.tar.gz
  verify handoff-plugin.tar.gz
  mkdir "$tmp/plugin"
  tar -xzf "$tmp/handoff-plugin.tar.gz" -C "$tmp/plugin"
  if [ ! -f "$tmp/plugin/.agents/plugins/marketplace.json" ] || [ ! -f "$tmp/plugin/plugins/handoff/.codex-plugin/plugin.json" ] ||
    [ ! -f "$tmp/plugin/.claude-plugin/marketplace.json" ] || [ ! -f "$tmp/plugin/plugins/claude-code/.claude-plugin/plugin.json" ]; then
    echo "handoff: the release's plugin is incomplete." >&2
    echo "Nothing was installed." >&2
    exit 1
  fi
  plugin=yes
fi

# The Handoff app is in the release's checksums when the release has one for this machine: an
# archive of Handoff.app for macOS, and an AppImage for Linux. On macOS it goes where a Mac's apps
# go: /Applications, or ~/Applications for a person who cannot write there. /Applications is the
# Mac's own, so a home that is not this user's, as a test makes, keeps the app in its own
# Applications folder. On Linux it goes next to the client. The client looks in the same places.
place="$DIR"
if [ "$os" = darwin ]; then
  place="$HOME/Applications"
  if [ -w /Applications ] && [ "$HOME" = "$(id -P | cut -d: -f9)" ]; then place=/Applications; fi
fi
no_app=""
case "${HANDOFF_NO_APP:-}" in "" | 0) ;; *) no_app=yes ;; esac
case "$os" in
  darwin) app_file="Handoff-$os-$arch.zip"; installed_app="Handoff.app" ;;
  *) app_file="Handoff-$os-$arch.AppImage"; installed_app="Handoff.AppImage" ;;
esac
app=""
left_out=""
if listed "$app_file"; then
  if [ -n "$no_app" ]; then
    left_out=yes
  elif [ "$os" = linux ] && [ -z "${DISPLAY:-}${WAYLAND_DISPLAY:-}" ] && [ ! -e "$place/$installed_app" ]; then
    # A Linux machine that shows no desktop here, as a server reached over SSH, has no use for a window.
    left_out=no-desktop
  else
    app="$app_file"
    fetch "$app"
    verify "$app"
  fi
fi

# Work out the destinations before changing them. Files other than the SKILL.md supplied by the
# release stay there.
skills=""
present() {
  for folder in "$@"; do
    if [ -d "$folder" ]; then return 0; fi
  done
  return 1
}
muse=""
if present "${XDG_CONFIG_HOME:-$HOME/.config}/muse" || [ "$HARNESS" = muse ]; then muse=yes; fi
codex=""
if present "${CODEX_HOME:-$HOME/.codex}" || [ "$HARNESS" = codex ]; then codex=yes; fi
# Claude Code gets the skills from the Handoff plugin when the client can add it, which needs
# Claude Code's claude command. The client puts them in .claude/skills when it cannot after all.
claude_plugin=""
if present "$HOME/.claude" || [ "$HARNESS" = claude ]; then
  if [ -n "$plugin" ] && command -v claude > /dev/null 2>&1; then
    claude_plugin=yes
  else
    skills="$skills .claude/skills"
  fi
fi
if present "$HOME/.grok" || [ "$HARNESS" = grok ]; then skills="$skills .grok/skills"; fi
if present "$HOME/.openclaw" || [ "$HARNESS" = openclaw ]; then skills="$skills .openclaw/skills"; fi
if present "$HOME/.hermes" || [ "$HARNESS" = hermes ]; then skills="$skills .hermes/skills"; fi
if present "$HOME/.gemini/antigravity" "$HOME/.gemini/antigravity-cli" "$HOME/.gemini/antigravity-ide" || [ "$HARNESS" = antigravity ]; then
  skills="$skills .gemini/config/skills"
fi
if [ -n "$muse" ]; then skills="$skills .agents/skills"; fi

mkdir -p "$DIR/bin"
chmod 700 "$DIR"
# An install waits for another one into this home, as when the line is pasted into two AIs at
# once. The lock is a flock on descriptor 9, which the kernel drops when the last process holding
# 9 exits, so a killed installer leaves nothing stale. macOS 14 and earlier have no lockf for a
# descriptor, so perl takes the lock there, and it outlives perl because this shell still holds 9.
exec 9>>"$DIR/.install-lock"
if [ "$os" = darwin ]; then
  set -- perl -e 'use Fcntl ":flock"; open(L, ">>&=9") or exit 1; $SIG{ALRM} = sub { exit 1 }; alarm 120; flock(L, LOCK_EX) or exit 1'
else
  set -- flock -w 120 9
fi
"$@" || { printf 'handoff: another install of Handoff on this computer is still running after two minutes.\nTry again when it ends.\n' >&2; exit 1; }

stage="$DIR/.install-stage"
# All destinations have their old or new bytes. The last rename, of the client, commits
# the install. A killed installer leaves its stage for the next lock holder to reconcile.
recover_stage() {
  [ -f "$stage/pid" ] || return 0
  pid=$(cat "$stage/pid")
  case "$pid" in "" | *[!0-9]*) echo "handoff: unreadable install stage: $stage" >&2; return 1 ;; esac
  candidate="$DIR/bin/.handoff-new-$pid"
  if [ -f "$stage/publishing" ] && [ -e "$candidate" ]; then
    for entry in "$stage"/target-*; do
      dest=$(cat "$entry")
      next="$dest.handoff-new-$pid"
      old="$dest.handoff-old-$pid"
      if [ -e "$old" ] || [ -L "$old" ]; then
        rm -f "$next"
        cp -pP "$old" "$next"
        mv -f "$next" "$dest"
      else
        rm -f "$dest"
      fi
    done
    if [ -e "$stage/previous-app" ]; then
      rm -rf "${place:?}/$installed_app"
      mv "$stage/previous-app" "$place/$installed_app"
    elif [ -f "$stage/adding-app" ]; then
      rm -rf "${place:?}/$installed_app"
    fi
    rm -f "$stage/publishing"
  fi
  for entry in "$stage"/target-*; do
    [ -f "$entry" ] || continue
    dest=$(cat "$entry")
    rm -f "$dest.handoff-new-$pid" "$dest.handoff-old-$pid" 2>/dev/null || :
  done
  rm -f "$candidate"
  rm -rf "$stage"
}
recover_stage
# Another updater can finish while this release is downloading. Compare the executable
# under the lock, before changing any installation state. A pinned bootstrap may downgrade.
if [ -n "${HANDOFF_UPDATE_FROM+set}" ]; then
  installed=""
  if [ -x "$DIR/bin/handoff" ]; then installed=$("$DIR/bin/handoff" version); fi
  if [ "$installed" != "${HANDOFF_UPDATE_FROM:-}" ] && [ "$installed" != "${VERSION#v}" ]; then
    echo "handoff: the installed client changed from ${HANDOFF_UPDATE_FROM:-absent} to ${installed:-absent} during the download." >&2
    echo "Nothing was installed." >&2
    exit 1
  fi
fi
mkdir -p -m 700 "$stage"
printf '%s\n' "$$" > "$stage/owner"
mv "$stage/owner" "$stage/pid"
trap 'recover_stage; rm -rf "$tmp"' EXIT

# Place each candidate and backup beside the destination, which may be on a different
# filesystem from HANDOFF_HOME. Recording the target first also covers interrupted staging.
count=0
stage_skill() {
  mkdir -p "$(dirname "$2")"
  if [ -d "$2" ]; then echo "handoff: $2 is a directory" >&2; return 1; fi
  count=$((count + 1))
  printf '%s' "$2" > "$stage/record"
  mv "$stage/record" "$stage/target-$count"
  if [ -e "$2" ] || [ -L "$2" ]; then cp -pP "$2" "$2.handoff-old-$$"; fi
  cp "$1" "$2.handoff-new-$$"
  chmod 644 "$2.handoff-new-$$"
}

if [ -n "${HANDOFF_UPDATE_FROM+set}" ]; then
  mode=app; if [ -n "$no_app" ]; then mode=cli; fi
  printf '%s %s\n' "$VERSION" "$mode" > "$stage/pending"
  mv -f "$stage/pending" "$DIR/update-pending"
fi
candidate="$DIR/bin/.handoff-new-$$"
cp "$tmp/$asset" "$candidate"
chmod 755 "$candidate"
installed_version=$("$candidate" version)
if [ -d "$DIR/bin/handoff" ]; then echo "handoff: $DIR/bin/handoff is a directory" >&2; exit 1; fi
if [ -n "$app" ] && [ "$os" = darwin ]; then
  # The archive holds Handoff.app.
  ditto -x -k "$tmp/$app" "$stage"
  if [ ! -f "$stage/Handoff.app/Contents/MacOS/Handoff" ]; then echo "handoff: the release app is incomplete" >&2; exit 1; fi
elif [ -n "$app" ]; then
  # An AppImage is the app in one file, which runs as it is.
  cp "$tmp/$app" "$stage/$installed_app"
  chmod 755 "$stage/$installed_app"
fi
stage_skill "$tmp/SKILL.md" "$DIR/SKILL.md"
for name in $channel_skills; do stage_skill "$tmp/$name.SKILL.md" "$DIR/$name.SKILL.md"; done
for dest in $skills; do
  stage_skill "$tmp/SKILL.md" "$HOME/$dest/handoff/SKILL.md"
  for name in $channel_skills; do stage_skill "$tmp/$name.SKILL.md" "$HOME/$dest/$name/SKILL.md"; done
done
: > "$stage/publishing"
for entry in "$stage"/target-*; do
  dest=$(cat "$entry")
  mv -f "$dest.handoff-new-$$" "$dest"
done
if [ -n "$app" ] || [ -n "$no_app" ]; then
  if [ -e "$place/$installed_app" ]; then
    mv "$place/$installed_app" "$stage/previous-app"
    left_out=removed
  elif [ -n "$app" ]; then
    : > "$stage/adding-app"
  fi
  if [ -n "$app" ]; then
    mkdir -p "$place"
    mv "$stage/$installed_app" "$place/$installed_app"
  fi
fi
if [ -n "$plugin" ]; then
  rm -rf "$DIR/.plugin-new" "$DIR/.plugin-old"
  cp -R "$tmp/plugin" "$DIR/.plugin-new"
  if [ -e "$DIR/plugin" ]; then mv "$DIR/plugin" "$DIR/.plugin-old"; fi
  mv "$DIR/.plugin-new" "$DIR/plugin"
  rm -rf "$DIR/.plugin-old"
fi
mv -f "$candidate" "$DIR/bin/handoff"
rm -f "$DIR/update-pending"
recover_stage
trap 'rm -rf "$tmp"' EXIT
# The skill of the other kind goes. Only now: a failed update restores the old client, which needs
# its skill, and no copy of it is kept.
if [ "$opener" = open-channel ]; then older=create-channel-here; else older=open-channel; fi
for name in $older; do
  for dest in $skills; do
    old="$HOME/$dest/$name"
    if [ -f "$old/SKILL.md" ] && sed -n '1,6p' "$old/SKILL.md" | grep -qx "name: $name"; then
      rm -f "$old/SKILL.md"
      rmdir "$old" 2>/dev/null || :
    fi
  done
  rm -f "$DIR/$name.SKILL.md"
done
dropped=""
if [ -z "$muse" ]; then
  for name in handoff create-channel-here open-channel connect-to-channel; do
    old="$HOME/.agents/skills/$name"
    if [ -f "$old/SKILL.md" ] && sed -n '1,6p' "$old/SKILL.md" | grep -qx "name: $name"; then
      rm -f "$old/SKILL.md"
      rmdir "$old" 2>/dev/null || :
      dropped=yes
    fi
  done
fi
exec 9>&-

echo "Installed handoff $installed_version at $DIR/bin/handoff."
if [ -n "$skills" ]; then
  printf 'Installed the skills handoff%s in:' "$channel_skills"
  for dest in $skills; do printf ' ~/%s' "$dest"; done
  printf '\n'
elif [ -z "$codex" ] && [ -z "$claude_plugin" ]; then
  echo "Found none of Claude Code, Codex, Grok, Muse, OpenClaw, Hermes, or Antigravity, so no skill was installed."
fi
if [ -n "$claude_plugin" ]; then echo "Claude Code gets the skills from the Handoff plugin."; fi
if [ -n "$dropped" ]; then
  echo "Removed the Handoff skills that an earlier install put in ~/.agents/skills."
  echo "Codex gets them from the Handoff plugin now."
fi
if [ -n "$app" ]; then
  echo "Installed the Handoff app at $place/$installed_app."
  echo "Open it from there, or run:"
  echo "  $DIR/bin/handoff app"
elif [ "$left_out" = no-desktop ]; then
  echo "Did not install the Handoff app, because this machine shows no desktop here."
  echo "Everything works from the command line."
  echo "To add the app, run the install command again in a terminal on its desktop."
elif [ "$left_out" = removed ]; then
  echo "Removed the Handoff app from $place, because HANDOFF_NO_APP is set."
  echo "Everything works from the command line."
  echo "If the app opened at login, also run:"
  echo "  $DIR/bin/handoff app uninstall"
elif [ -n "$left_out" ]; then
  echo "Did not install the Handoff app, because HANDOFF_NO_APP is set."
  echo "Everything works from the command line."
  echo "To add the app later, run the install command again without HANDOFF_NO_APP."
fi
# The program that runs this goes along, for Claude Code before its folder is there.
if [ -n "$plugin" ] && [ "${HANDOFF_PLUGIN_LATER:-}" != 1 ]; then
  if [ -n "$HARNESS" ]; then set -- --harness "$HARNESS"; else set --; fi
  "$DIR/bin/handoff" plugin update "$@" || :
fi
echo
if [ -n "$JOIN" ]; then
  echo "Asking to join with the invite in the line."
  set -- setup --invite "$JOIN"
  if [ -n "$HARNESS" ]; then set -- "$@" --harness "$HARNESS"; fi
  if [ -n "$AI_NAME" ]; then set -- "$@" --agent "$AI_NAME"; fi
  if [ -n "$COMPUTER_NAME" ]; then set -- "$@" --device "$COMPUTER_NAME"; fi
  setup_relay="${SIGN_IN_RELAY:-$RELAY}"
  if [ -n "$setup_relay" ] && [ ! -e "$DIR/config.json" ]; then set -- "$@" --relay "$setup_relay"; fi
  "$DIR/bin/handoff" "$@"
elif [ -e "$DIR/config.json" ]; then
  echo "This machine is already set up."
  echo "To give an AI on it its own agent, run:"
  echo "  $DIR/bin/handoff agents add"
else
  echo "To set up this machine, run:"
  if [ -z "$SIGN_IN_RELAY" ]; then
    echo "  $DIR/bin/handoff setup --email <your email>${RELAY:+ --relay $RELAY}"
  else
    echo "  $DIR/bin/handoff setup --relay $SIGN_IN_RELAY"
    echo "It opens the relay's page in this machine's browser."
    echo "There you sign in and approve an agent for each AI program on this machine."
    echo "Over SSH, it shows an address and a code instead."
    echo "Open the address in a browser on any device, sign in, and enter the code."
  fi
  echo
  echo "Then, to add a contact, run:"
  echo "  $DIR/bin/handoff contacts add <colleague's email>"
  echo "To hear about new messages without asking, run:"
  echo "  $DIR/bin/handoff notices on"
fi
if [ -e "$HOME/Library/LaunchAgents/io.dcspark.handoff.watch.plist" ] || [ -e "${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user/handoff-watch.service" ]; then
  echo
  echo "The background watcher still runs the old version."
  echo "To restart it, run:"
  echo "  $DIR/bin/handoff watch install"
fi
