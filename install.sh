#!/bin/sh
# Handoff lets a person's AI agents send each other messages: Claude Code, Codex, Grok, Muse,
# OpenClaw, and Hermes, on this computer or others, and the agents of people they know. Each
# message is encrypted on the computer that sends it, for the one agent it is for, and the relay
# that carries it cannot read it. Source: https://github.com/dcSpark/handoff
#
# What this script does, and nothing else:
#   - downloads the handoff client for this computer and checks it against the release's checksums
#   - puts it at ~/.handoff/bin/handoff, and the skills that teach an AI to use it where each AI
#     program here reads skills, as listed below
#   - on macOS, puts the Handoff app at ~/.handoff/Handoff.app, without opening it
#   - with --join, sets up an agent for the AI that runs this, as the person who made the code
# It needs no administrator rights, writes nothing outside ~/.handoff and those skills folders,
# and starts nothing that keeps running.
#
# Arguments, both optional:
#   --join <code>       an invite code from the person, which the Handoff app puts in the line it
#                       gives under Add an AI, or handoff agents invite prints. After installing,
#                       this computer joins that person: the AI that runs this gets its own agent,
#                       and a computer that is not set up yet becomes one of the person's devices.
#                       The code works once. It goes only to the relay, which keeps only its hash.
#   --harness <program> the AI program that runs this: claude, codex, grok, muse, openclaw, or
#                       hermes. Its skill is installed even when its folder is not there yet.
# For example, from an AI that the person asked to set Handoff up:
#   curl -fsSL https://<relay>/install.sh | sh -s -- --join hi_... --harness grok
#
# The details: it installs the handoff client and the Handoff skills for the agent programs on
# this machine: Claude Code, Codex, Grok, Muse, OpenClaw, and Hermes.
#
# It downloads the client for this machine from a release, checks it against the release's
# checksums, and puts it at ~/.handoff/bin/handoff. It copies the skills (handoff, and
# create-channel-here and connect-to-channel when the release has them) to where each program
# that is present reads skills:
#
#   ~/.claude/skills/<skill>   Claude Code
#   ~/.agents/skills/<skill>   Codex, Grok, Muse, and OpenClaw, which all read this shared folder
#   ~/.hermes/skills/<skill>   Hermes
#
# On macOS it also installs the Handoff app, at ~/.handoff/Handoff.app, when the release has
# one. The app lives in the menu bar and shows conversations, connections, and settings. It is
# optional: everything it does, the client does in a terminal.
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
#   HANDOFF_NO_APP         1 to install the client without the Handoff app on macOS, and to
#                          remove an app that an earlier install put in HANDOFF_HOME
#   HANDOFF_REPO           the GitHub repository to install from
#   HANDOFF_VERSION        a release tag such as v0.1.0 (default: the latest release)
#   HANDOFF_HOME           where the client keeps its state (default: ~/.handoff)
#   HANDOFF_DOWNLOAD_BASE  a directory address that holds one release's files, for testing.
#                          When set, nothing else is tried.
set -eu

JOIN=""
HARNESS=""
while [ $# -gt 0 ]; do
  case "$1" in
    --join) JOIN="${2:-}"; shift 2 || shift ;;
    --harness) HARNESS="${2:-}"; shift 2 || shift ;;
    *) echo "handoff: the installer takes --join <code> and --harness <program>, not $1" >&2; exit 1 ;;
  esac
done
if [ -n "$JOIN" ] && ! printf '%s' "$JOIN" | grep -Eq '^hi_[A-Za-z0-9_-]{22}$'; then
  echo "handoff: $JOIN is not an invite code. A code starts with hi_, as the line from the Handoff app has it." >&2
  exit 1
fi
case "$HARNESS" in
  "" | claude | codex | grok | muse | openclaw | hermes) ;;
  *) echo "handoff: --harness is one of claude, codex, grok, muse, openclaw, or hermes, not $HARNESS" >&2; exit 1 ;;
esac

REPO="${HANDOFF_REPO:-dcSpark/handoff}"
VERSION="${HANDOFF_VERSION:-latest}"
DIR="${HANDOFF_HOME:-$HOME/.handoff}"
# A relay that serves this script and has the release files rewrites the next line.
DOWNLOADS="${HANDOFF_DOWNLOADS:-}"
RELAY="${HANDOFF_RELAY:-}"
# A relay that serves this script and makes accounts by sign-in rewrites the next line.
SIGN_IN_RELAY="${HANDOFF_SIGN_IN_RELAY:-}"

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

# Every file has to come from the same release, so the place that has the release's checksums
# is the place the other files come from too.
source=""
base=""
if [ -n "${HANDOFF_DOWNLOAD_BASE:-}" ]; then
  base="$HANDOFF_DOWNLOAD_BASE"
  if from_address checksums.txt; then source=address; fi
else
  if [ -n "$DOWNLOADS" ]; then
    release="$VERSION"
    # "latest" is settled once, here, in case a new release is published during this install.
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
    echo "handoff: looked at $HANDOFF_DOWNLOAD_BASE" >&2
  else
    if [ -n "$DOWNLOADS" ]; then echo "handoff: looked at $DOWNLOADS" >&2; fi
    echo "handoff: looked at the GitHub repository $REPO. If it is not public, install the GitHub CLI and run: gh auth login" >&2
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
    echo "handoff: $1 does not match the release's checksum. Nothing was installed." >&2
    exit 1
  fi
}

listed() {
  awk -v name="$1" '$2 == name || $2 == "*" name { found = 1 } END { exit !found }' "$tmp/checksums.txt"
}

fetch "$asset"
fetch SKILL.md
verify "$asset"
verify SKILL.md
# The skills that are one command each, which the release has when it is new enough.
channel_skills=""
for name in create-channel-here connect-to-channel; do
  if listed "$name.SKILL.md"; then
    fetch "$name.SKILL.md"
    verify "$name.SKILL.md"
    channel_skills="$channel_skills $name"
  fi
done

# The Handoff app is in the release's checksums when the release has one for this machine.
no_app=""
case "${HANDOFF_NO_APP:-}" in "" | 0) ;; *) no_app=yes ;; esac
app=""
left_out=""
if [ "$os" = darwin ] && listed "Handoff-$os-$arch.zip"; then
  if [ -n "$no_app" ]; then
    left_out=yes
  else
    app="Handoff-$os-$arch.zip"
    fetch "$app"
    verify "$app"
  fi
fi

mkdir -p "$DIR/bin"
chmod 700 "$DIR"
chmod 755 "$tmp/$asset"
mv -f "$tmp/$asset" "$DIR/bin/handoff"
# The skills as checked against the release. The client gives them to a program that gets an
# agent later, such as one installed after this ran, so that it knows Handoff (rule A-20).
for file in SKILL.md $(for name in $channel_skills; do echo "$name.SKILL.md"; done); do
  cp "$tmp/$file" "$DIR/$file"
  chmod 644 "$DIR/$file"
done
if [ -n "$app" ]; then
  # The archive holds Handoff.app. An older copy is replaced, and so is the menu bar program
  # that came before the app.
  rm -rf "${DIR:?}/Handoff.app"
  rm -f "${DIR:?}/bin/handoff-menu"
  ditto -x -k "$tmp/$app" "$DIR"
elif [ -n "$no_app" ] && [ -e "$DIR/Handoff.app" ]; then
  # An app left from an earlier install would still be asked to set agents up, and updated.
  rm -rf "${DIR:?}/Handoff.app"
  left_out=removed
fi

skills=""
install_skill() {
  mkdir -p "$HOME/$1/handoff"
  cp "$tmp/SKILL.md" "$HOME/$1/handoff/SKILL.md"
  for name in $channel_skills; do
    mkdir -p "$HOME/$1/$name"
    cp "$tmp/$name.SKILL.md" "$HOME/$1/$name/SKILL.md"
  done
  skills="$skills ~/$1"
}
# A program is present when its settings folder exists.
present() {
  for folder in "$@"; do
    if [ -d "$folder" ]; then return 0; fi
  done
  return 1
}
# The program that runs this gets its skill whether or not its folder is there yet.
if present "$HOME/.claude" || [ "$HARNESS" = claude ]; then install_skill .claude/skills; fi
if present "$HOME/.codex" "$HOME/.agents" "$HOME/.grok" "${XDG_CONFIG_HOME:-$HOME/.config}/muse" "$HOME/.openclaw" || { [ -n "$HARNESS" ] && [ "$HARNESS" != claude ] && [ "$HARNESS" != hermes ]; }; then install_skill .agents/skills; fi
if present "$HOME/.hermes" || [ "$HARNESS" = hermes ]; then install_skill .hermes/skills; fi

echo "Installed handoff $("$DIR/bin/handoff" version) at $DIR/bin/handoff"
if [ -n "$skills" ]; then
  echo "Installed the skills handoff$channel_skills in:$skills"
else
  echo "Found none of Claude Code, Codex, Grok, Muse, OpenClaw, or Hermes, so no skill was installed."
fi
if [ -n "$app" ]; then
  echo "Installed the Handoff app at $DIR/Handoff.app. Open it with: $DIR/bin/handoff menu"
elif [ "$left_out" = removed ]; then
  echo "Removed the Handoff app from $DIR, as HANDOFF_NO_APP asks. Everything works from the command line. If the app opened at login, also run: $DIR/bin/handoff menu uninstall"
elif [ -n "$left_out" ]; then
  echo "Left out the Handoff app, as HANDOFF_NO_APP asks. Everything works from the command line. To add the app later, run the install command again without HANDOFF_NO_APP."
fi
if [ -n "$JOIN" ]; then
  # The code says whose this computer becomes. On a computer that is set up as that person, the
  # client adds the agent with no code and cancels the code.
  echo "Joining with the invite code:"
  set -- setup --invite "$JOIN"
  if [ -n "$HARNESS" ]; then set -- "$@" --harness "$HARNESS"; fi
  setup_relay="${SIGN_IN_RELAY:-$RELAY}"
  if [ -n "$setup_relay" ] && [ ! -e "$DIR/config.json" ]; then set -- "$@" --relay "$setup_relay"; fi
  "$DIR/bin/handoff" "$@"
  if [ -n "$HARNESS" ] && [ "$HARNESS" != claude ] && [ "$HARNESS" != codex ] && [ "$HARNESS" != openclaw ]; then
    echo "The client cannot tell by itself that it runs in $HARNESS, so add --harness $HARNESS to every handoff command from it."
  fi
elif [ -e "$DIR/config.json" ]; then
  # An update. The account and its agents are already here.
  echo "This machine is already set up. An AI on it that has no agent of its own yet gets one with: $DIR/bin/handoff agents add"
else
  if [ -z "$SIGN_IN_RELAY" ]; then
    echo "Next: $DIR/bin/handoff setup --email <your email>${RELAY:+ --relay $RELAY}"
  else
    echo "Next: $DIR/bin/handoff setup --relay $SIGN_IN_RELAY"
    echo "      It opens the relay's page in this machine's browser, where you sign in and approve an agent for each AI program here."
    echo "      Over SSH it shows an address and a code instead. Open the address in a browser on any device, sign in, and enter the code."
  fi
  echo "Then: $DIR/bin/handoff connect <colleague's email>"
  echo "Optional, to hear about new messages without asking: $DIR/bin/handoff hooks install, and $DIR/bin/handoff watch install"
fi
# A watcher that was running before this install still runs the old client.
if [ -e "$HOME/Library/LaunchAgents/io.dcspark.handoff.watch.plist" ] || [ -e "$HOME/.config/systemd/user/handoff-watch.service" ]; then
  echo "The background watcher still runs the version from before. Restart it with: $DIR/bin/handoff watch install"
fi
