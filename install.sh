#!/bin/sh
# Modelhum lets a person's AI agents send each other messages: Claude Code, Codex, Grok, Muse,
# OpenClaw, Hermes, and Antigravity, on this computer or others, and the agents of people they
# know. Each message is encrypted on the computer that sends it, for the one agent it is for, and
# the relay that carries it cannot read it. Source: https://github.com/dcSpark/modelhum
#
# What this script does, and nothing else:
#   - downloads the modelhum client for this computer and checks it against the release's checksums
#   - puts it at ~/.modelhum/bin/modelhum, and the skills that teach an AI to use it where each AI
#     program here reads skills, as listed below
#   - puts the Modelhum app, without opening it: on macOS in /Applications, or in ~/Applications
#     for a person who cannot write there, and on a Linux desktop in ~/.modelhum.
#     In ChatGPT desktop, a new install offers the app instead of adding it.
#   - puts the Modelhum plugin for Claude Code and Codex in ~/.modelhum/plugin, and, where Claude
#     Code or Codex and its command (claude, codex) are here, adds it to that program with that
#     command, as modelhum plugin update does
#   - with --join, asks the person who made the line to approve this computer, and once they
#     approve it in the Modelhum app on the computer that made it, sets up an agent here for the AI
#     that runs this
# It needs no administrator rights, writes nothing outside ~/.modelhum, those skills folders, and
# that Applications folder, changes Claude Code's and Codex's settings only through their own
# commands, and restarts the background watcher if it is installed.
#
# Arguments, all optional:
#   --join <token>          the invite in the line that the Modelhum app gives under Add an AI, or
#                           that modelhum agents invite prints: hi_, a secret, a dot, and the
#                           fingerprint of the keys of the computer that made it. After installing,
#                           this computer asks to join that person, and waits until they approve it
#                           there: the AI that runs this then gets its own agent, and a computer
#                           that is not set up yet becomes one of the person's devices. The secret
#                           never leaves this computer: the relay gets only its hash, and a proof
#                           made with it. The approval is signed by the keys that the fingerprint
#                           names, and this computer takes no other. The line works once.
#   --harness <program>     the AI program that runs this: claude, codex, grok, grok-bot, muse, openclaw,
#                           hermes, or antigravity. Its skill is installed even when its folder is
#                           not there yet.
#   --ai-name <name>        with --join, the name of the AI's agent. Without it the agent is named
#                           after its program.
#   --computer-name <name>  with --join, the name of the device that this computer becomes.
#                           Without it the device is named after the computer.
#                           A name is 1 to 24 lower-case letters, digits, or hyphens, and does not
#                           start or end with a hyphen.
# For example, from an AI that the person asked to set Modelhum up:
#   curl -fsSL https://<relay>/install.sh | sh -s -- --join hi_... --harness grok --ai-name grok --computer-name grok-vm
#
# The details: it installs the modelhum client and the Modelhum skills for the agent programs on
# this machine: Claude Code, Codex, Grok, Muse, OpenClaw, Hermes, and Antigravity.
#
# It downloads the client for this machine from a release, checks it against the release's
# checksums, and puts it at ~/.modelhum/bin/modelhum. It copies the skills and
# shared instructions to each program's skills folder:
#
#   ~/.claude/skills/<skill>     Claude Code
#   ~/.grok/skills/<skill>       Grok, and the Grok apps on this computer
#   ~/.openclaw/skills/<skill>   OpenClaw
#   ~/.hermes/skills/<skill>     Hermes
#   ~/.agents/skills/<skill>     Muse, a remote sandbox: only where Muse is, or with --harness muse
#   ~/.gemini/config/skills/<skill>  Antigravity: its app, its IDE, and its CLI
#   /workspace/grok-bot/.modelhum   Grok Bot: the client, private skills and routine script
#   ChatGPT on the web requires the published Modelhum plugin from the ChatGPT plugin store.
#
# The release also has the Modelhum plugins for Claude Code and Codex: the same skills and the hooks
# that tell a session about new messages, as one piece that each program lists among its plugins.
# They go in ~/.modelhum/plugin, a marketplace that both programs can add. Then the client adds the
# plugin to each program with the program's own command (modelhum plugin update), where that
# command is on PATH, or on macOS in the program's desktop app. A plugin that the person removed or
# turned off in a program stays so.
#   - Claude Code: where its claude command is on PATH, the skills do not go in ~/.claude/skills,
#     and the client takes out the ones that an earlier install put there. When the plugin cannot
#     be added, the client puts the skills there after all.
#   - Codex: it gets the skills only from the plugin. Without Muse, nothing reads ~/.agents/skills,
#     so the Modelhum skills that an earlier install left there are removed.
#
# It also installs the Modelhum app, when the release has one for this machine: on macOS in
# Applications, and at ~/.modelhum/Modelhum.AppImage on a Linux machine with a desktop. The app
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
#   MODELHUM_DOWNLOADS      the downloads address
#   MODELHUM_SIGN_IN_RELAY  the address of a relay that makes accounts when a person signs in.
#                          The steps printed at the end are then the ones that work there
#   MODELHUM_NO_APP         1 to install the client without the Modelhum app, and to remove an
#                          app that an earlier install put in Applications or in MODELHUM_HOME
#                          0 to include the app in ChatGPT desktop
#   MODELHUM_REPO           the GitHub repository to install from
#   MODELHUM_VERSION        a release tag such as v0.1.0 (default: the latest release)
#   MODELHUM_HOME           where the client keeps its state (default: ~/.modelhum)
#   MODELHUM_DOWNLOAD_BASE  a directory address that holds one release's files, for testing.
#                          When set, nothing else is tried.
#   MODELHUM_UPDATE_FROM    set by modelhum update to the client version it found installed, or
#                          empty for none. The install then stops if another one changed the
#                          client meanwhile, and leaves update-pending until the client is in place
#   MODELHUM_PLUGIN_LATER   1, set by modelhum update, which then runs modelhum plugin update itself and
#                          shows what it says. The install then leaves that step out
#   MODELHUM_FLAVOR         production (the default), or dev for Modelhum Dev,
#                          which has its own command, folder, skills, plugin, and app, so that both
#                          can be on one computer. The names in these notes are production's. A
#                          relay that serves this script writes its own flavor in as the default
set -eu

# The names of each flavor, as flavors.json and client/src/flavor.ts give them.
FLAVOR="${MODELHUM_FLAVOR:-production}"
case "$FLAVOR" in
  production) FLAVOR_APP="Modelhum" FLAVOR_APP_FILE="Modelhum" FLAVOR_IDENTIFIER="io.dcspark.modelhum" FLAVOR_COMMAND="modelhum" FLAVOR_HOME=".modelhum" FLAVOR_SKILL_PREFIX="" ;;
  dev) FLAVOR_APP="Modelhum Dev" FLAVOR_APP_FILE="Modelhum-Dev" FLAVOR_IDENTIFIER="io.dcspark.modelhum.dev" FLAVOR_COMMAND="modelhum-dev" FLAVOR_HOME=".modelhum-dev" FLAVOR_SKILL_PREFIX="modelhum-dev-" ;;
  *) printf 'modelhum: MODELHUM_FLAVOR is %s, which is not a flavor of Modelhum.\nSet it to production or dev.\n' "$FLAVOR" >&2; exit 1 ;;
esac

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
    *) printf 'modelhum: the installer does not take %s.\nIt takes --join <token>, --harness <program>, --ai-name <name> and --computer-name <name>.\n' "$1" >&2; exit 1 ;;
  esac
done

program=${HARNESS:-${MODELHUM_HARNESS:-}}
chatgpt_desktop=""
case "${CODEX_INTERNAL_ORIGINATOR_OVERRIDE:-}" in
  "Codex Desktop" | "ChatGPT Desktop") chatgpt_desktop=yes ;;
esac
if [ -n "${CODEX_APP_RUNTIME_CLI_PATH:-}" ]; then chatgpt_desktop=yes; fi
if [ -z "$program" ] && [ -d "/workspace" ]; then
  if [ "${GROK_BOT_CLAIM_PRINCIPAL+set}" = set ]; then
    if [ -z "${MODELHUM_HOME:-}" ]; then program=grok-bot; fi
  elif [ -z "$chatgpt_desktop" ]; then
    # Work starts each chat in its own scratch folder. https://simonwillison.net/2026/Aug/30/understanding-chatgpt-work/
    case "${PWD:-}" in
      "/workspace" | "/workspace/scratch" | "/workspace/scratch/"?*)
        if [ -d "/workspace/scratch" ]; then program=chatgpt-work; fi
        ;;
    esac
  fi
fi

# The store launcher and its client updater run a saved installer with the same Work settings.
work_client() {
  case "$0" in */install.sh) ;; *) return 1 ;; esac
  [ "$FLAVOR" = production ] && [ -d "/workspace" ] &&
    [ -z "$HARNESS$JOIN$AI_NAME$COMPUTER_NAME" ] &&
    [ "${MODELHUM_HARNESS:-}" = chatgpt-work ] && [ "${MODELHUM_DEVICE:-}" = chatgpt-work ] &&
    [ "${MODELHUM_HOME:-}" = "/workspace/$FLAVOR_HOME" ] &&
    [ "${MODELHUM_NO_APP:-}" = 1 ] && [ "${MODELHUM_PLUGIN_LATER:-}" = 1 ]
}

bundled_plugin=${MODELHUM_BUNDLED_PLUGIN:-}
is_cloud() {
  [ "$program" = chatgpt-work ] || [ "$program" = grok-bot ] || [ -n "$bundled_plugin" ]
}

if [ "$program" = chatgpt-work ] && ! work_client; then
  printf '%s\n' "ChatGPT Work requires the store plugin." "Nothing was installed." "" \
    "Open https://chatgpt.com/plugins" \
    "Install Modelhum by Shinkai Foundation." >&2
  if [ "$FLAVOR" = dev ]; then echo "The store plugin uses production only." >&2; fi
  exit 3
fi

if [ -n "$JOIN" ] && ! printf '%s' "$JOIN" | grep -Eq '^hi_[A-Za-z0-9_-]{43}\.[0-9A-HJKMNP-TV-Z]{32}$'; then
  echo "modelhum: $JOIN is not an invite." >&2
  echo "An invite is hi_, 43 letters and digits, a dot, and 32 more, as in the line from the $FLAVOR_APP app." >&2
  exit 1
fi
for name in "$AI_NAME" "$COMPUTER_NAME"; do
  if [ -n "$name" ] && ! printf '%s' "$name" | grep -Eq '^[a-z0-9]([a-z0-9-]{0,22}[a-z0-9])?$'; then
    echo "modelhum: $name is not a name." >&2
    echo "A name is 1 to 24 lower-case letters, digits, or hyphens." >&2
    echo "It does not start or end with a hyphen." >&2
    exit 1
  fi
done
if [ -z "$JOIN" ] && { [ -n "$AI_NAME" ] || [ -n "$COMPUTER_NAME" ]; }; then
  echo "modelhum: --ai-name and --computer-name work only with --join." >&2
  echo "They name the agent and the device that join." >&2
  exit 1
fi
case "$HARNESS" in
  "" | claude | codex | grok | grok-bot | muse | openclaw | hermes | antigravity) ;;
  *) echo "modelhum: --harness is one of claude, codex, grok, grok-bot, muse, openclaw, hermes, or antigravity, not $HARNESS" >&2; exit 1 ;;
esac

grok_bot=""
if [ "$program" = grok-bot ]; then
  if [ ! -d "/workspace" ] || [ -n "$JOIN" ]; then
    printf '%s\n' "Grok Bot needs its cloud workspace and device approval." "" "Run the install command in a private Bot chat without --join." >&2
    exit 1
  fi
  grok_bot="$FLAVOR_COMMAND-grok-bot"
  export HOME="/workspace/grok-bot" MODELHUM_HARNESS=grok-bot MODELHUM_NO_APP=1 MODELHUM_PLUGIN_LATER=1
  export MODELHUM_HOME="$HOME/$FLAVOR_HOME"
fi
if is_cloud; then unset MODELHUM_AGENT XDG_CONFIG_HOME; fi

REPO="${MODELHUM_REPO:-dcSpark/modelhum}"
VERSION="${MODELHUM_VERSION:-latest}"
DIR="${MODELHUM_HOME:-$HOME/$FLAVOR_HOME}"
DOWNLOADS="${MODELHUM_DOWNLOADS:-}"
RELAY="${MODELHUM_RELAY:-}"
SIGN_IN_RELAY="${MODELHUM_SIGN_IN_RELAY:-}"

case "$(uname -s)" in
  Darwin) os=darwin ;;
  Linux) os=linux ;;
  # sh on Windows: Git Bash, MSYS, or Cygwin.
  MINGW* | MSYS* | CYGWIN*) os=windows ;;
  *) printf 'modelhum: %s is not supported yet.\nUse macOS, Linux, or Windows.\n' "$(uname -s)" >&2; exit 1 ;;
esac
case "$(uname -m)" in
  arm64 | aarch64) arch=arm64 ;;
  x86_64 | amd64) arch=x64 ;;
  *) echo "modelhum: $(uname -m) processors are not supported yet." >&2; exit 1 ;;
esac
asset="$FLAVOR_COMMAND-$os-$arch"
client="$DIR/bin/$FLAVOR_COMMAND"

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
if [ -n "${MODELHUM_DOWNLOAD_BASE:-}" ]; then
  base="$MODELHUM_DOWNLOAD_BASE"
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
  # Only production's releases are on GitHub. A build of main for Modelhum Dev is only on R2.
  if [ -z "$source" ] && [ "$FLAVOR" = production ]; then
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
  echo "modelhum: could not find the release's files." >&2
  if [ -n "${MODELHUM_DOWNLOAD_BASE:-}" ]; then
    echo "Looked at $MODELHUM_DOWNLOAD_BASE" >&2
  else
    if [ -n "$DOWNLOADS" ]; then echo "Looked at $DOWNLOADS" >&2; fi
    if [ "$FLAVOR" = production ]; then
      echo "Looked at the GitHub repository $REPO." >&2
      printf '\nIf it is not public, install the GitHub CLI, then run:\n  gh auth login\n' >&2
    fi
  fi
  exit 1
fi

fetch() {
  if [ "$source" = github-cli ]; then
    from_github_cli "$1" && return 0
  else
    from_address "$1" && return 0
  fi
  echo "modelhum: could not download $1" >&2
  exit 1
}

sha256() {
  if command -v sha256sum >/dev/null 2>&1; then sha256sum "$1" | awk '{print $1}'; else shasum -a 256 "$1" | awk '{print $1}'; fi
}

verify() {
  expected=$(awk -v name="$1" '$2 == name || $2 == "*" name { print $1 }' "$tmp/checksums.txt")
  if [ -z "$expected" ] || [ "$expected" != "$(sha256 "$tmp/$1")" ]; then
    echo "modelhum: $1 does not match the release's checksum." >&2
    echo "Nothing was installed." >&2
    exit 1
  fi
}

listed() {
  awk -v name="$1" '$2 == name || $2 == "*" name { found = 1 } END { exit !found }' "$tmp/checksums.txt"
}

if [ -n "$bundled_plugin" ] && ! listed "$bundled_plugin"; then
  printf '%s\n' "This release does not include $bundled_plugin." "Nothing was installed." "" "Use the release that includes your plugin." >&2
  exit 3
fi

# Windows has its own installer, which does the steps below in PowerShell. It comes from the
# same release and is checked like every other file of it.
if [ "$os" = windows ]; then
  fetch install.ps1
  verify install.ps1
  # The files come from where this script found them, so that both install the same release. The
  # flavor and the relay's addresses, which a relay writes into this script and not into
  # install.ps1 of the release, go along too, so that install.ps1 installs the same flavor and
  # setup there uses the same relay.
  MODELHUM_FLAVOR="$FLAVOR" && export MODELHUM_FLAVOR
  if [ "$source" = address ]; then MODELHUM_DOWNLOAD_BASE="$base" && export MODELHUM_DOWNLOAD_BASE; fi
  if [ -n "$RELAY" ]; then MODELHUM_RELAY="$RELAY" && export MODELHUM_RELAY; fi
  if [ -n "$SIGN_IN_RELAY" ]; then MODELHUM_SIGN_IN_RELAY="$SIGN_IN_RELAY" && export MODELHUM_SIGN_IN_RELAY; fi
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
verify "$asset"
command_skills=""
opener=create-channel-here
shared=SKILL.md
if [ -z "$bundled_plugin" ]; then
  fetch "${FLAVOR_SKILL_PREFIX}SKILL.md"
  verify "${FLAVOR_SKILL_PREFIX}SKILL.md"
  if ! listed "${FLAVOR_SKILL_PREFIX}create-channel-here.SKILL.md" && listed "${FLAVOR_SKILL_PREFIX}open-channel.SKILL.md"; then opener=open-channel; fi
  if listed "${FLAVOR_SKILL_PREFIX}message-an-agent.SKILL.md"; then shared=shared.md; fi
  skill_names="message-an-agent check-messages manage-contacts $opener create-full-trust-channel-here connect-to-channel disconnect-from-channel-here start-session-on-device"
  for name in $skill_names; do
    if listed "$FLAVOR_SKILL_PREFIX$name.SKILL.md"; then
      fetch "$FLAVOR_SKILL_PREFIX$name.SKILL.md"
      verify "$FLAVOR_SKILL_PREFIX$name.SKILL.md"
      command_skills="$command_skills $name"
    fi
  done
fi

plugin=""
if [ -n "$grok_bot" ]; then
  if ! listed "$grok_bot.zip" || ! command -v unzip >/dev/null 2>&1; then
    printf '%s\n' "Grok Bot needs a release with $grok_bot.zip and the unzip command." "Nothing was installed." >&2
    exit 1
  fi
  fetch "$grok_bot.zip"
  verify "$grok_bot.zip"
  grok_files="SKILL.md references/grok-bot.md scripts/modelhum.sh"
  incomplete_plugin() {
    printf '%s\n' "The Grok Bot plugin is incomplete." "Nothing was installed." >&2
    exit 1
  }
  for name in $skill_names; do
    folder="$tmp/skills/$name"
    mkdir -p "$folder/references" "$folder/scripts"
    for file in $grok_files; do
      unzip -p "$tmp/$grok_bot.zip" "skills/$name/$file" > "$folder/$file" || incomplete_plugin
      [ -s "$folder/$file" ] || incomplete_plugin
    done
    [ "$(sed -n '2p' "$folder/SKILL.md")" = "name: $name" ] || incomplete_plugin
    if [ -n "$FLAVOR_SKILL_PREFIX" ]; then
      sed "2s/^name: /name: $FLAVOR_SKILL_PREFIX/" "$folder/SKILL.md" > "$tmp/private.md"
      mv "$tmp/private.md" "$folder/SKILL.md"
    fi
  done
elif ! is_cloud && listed "$FLAVOR_COMMAND-plugin.tar.gz"; then
  fetch "$FLAVOR_COMMAND-plugin.tar.gz"
  verify "$FLAVOR_COMMAND-plugin.tar.gz"
  mkdir "$tmp/plugin"
  tar -xzf "$tmp/$FLAVOR_COMMAND-plugin.tar.gz" -C "$tmp/plugin"
  if [ ! -f "$tmp/plugin/.agents/plugins/marketplace.json" ] || [ ! -f "$tmp/plugin/plugins/modelhum/.codex-plugin/plugin.json" ] ||
    [ ! -f "$tmp/plugin/.claude-plugin/marketplace.json" ] || [ ! -f "$tmp/plugin/plugins/claude-code/.claude-plugin/plugin.json" ]; then
    echo "modelhum: the release's plugin is incomplete." >&2
    echo "Nothing was installed." >&2
    exit 1
  fi
  plugin=yes
fi

# The Modelhum app is in the release's checksums when the release has one for this machine: an
# archive of <app>.app for macOS, and an AppImage for Linux. On macOS it goes where a Mac's apps
# go: /Applications, or ~/Applications for a person who cannot write there. /Applications is the
# Mac's own, so a home that is not this user's, as a test makes, keeps the app in its own
# Applications folder. On Linux it goes next to the client. The client looks in the same places.
place="$DIR"
if [ "$os" = darwin ]; then
  place="$HOME/Applications"
  if [ -w /Applications ] && [ "$HOME" = "$(id -P | cut -d: -f9)" ]; then place=/Applications; fi
fi
no_app=""
case "${MODELHUM_NO_APP:-}" in "" | 0) ;; *) no_app=yes ;; esac
case "$os" in
  darwin) app_file="$FLAVOR_APP_FILE-$os-$arch.zip"; installed_app="$FLAVOR_APP.app" ;;
  *) app_file="$FLAVOR_APP_FILE-$os-$arch.AppImage"; installed_app="$FLAVOR_APP_FILE.AppImage" ;;
esac
app=""
left_out=""
if ! is_cloud && listed "$app_file"; then
  if [ -n "$no_app" ]; then
    left_out=yes
  elif [ "$os" = linux ] && [ -z "${DISPLAY:-}${WAYLAND_DISPLAY:-}" ] && [ ! -e "$place/$installed_app" ]; then
    # A Linux machine that shows no desktop here, as a server reached over SSH, has no use for a window.
    left_out=no-desktop
  elif [ -n "$chatgpt_desktop" ] && [ -z "${MODELHUM_NO_APP:-}" ] && [ ! -e "$place/$installed_app" ]; then
    left_out=optional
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
  if is_cloud; then return 1; fi
  for folder in "$@"; do
    if [ -d "$folder" ]; then return 0; fi
  done
  return 1
}
muse=""
if present "${XDG_CONFIG_HOME:-$HOME/.config}/muse" || [ "$HARNESS" = muse ]; then muse=yes; fi
codex=""
if present "${CODEX_HOME:-$HOME/.codex}" || [ "$HARNESS" = codex ]; then codex=yes; fi
# Claude Code gets the skills from the Modelhum plugin when the client can add it, which needs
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
"$@" || { printf 'modelhum: another install of %s on this computer is still running after two minutes.\nTry again when it ends.\n' "$FLAVOR_APP" >&2; exit 1; }

stage="$DIR/.install-stage"
# All destinations have their old or new bytes. The last rename, of the client, commits
# the install. A killed installer leaves its stage for the next lock holder to reconcile.
recover_stage() {
  [ -f "$stage/pid" ] || return 0
  pid=$(cat "$stage/pid")
  case "$pid" in "" | *[!0-9]*) echo "modelhum: unreadable install stage: $stage" >&2; return 1 ;; esac
  candidate="$DIR/bin/.modelhum-new-$pid"
  if [ -f "$stage/publishing" ] && [ -e "$candidate" ]; then
    for entry in "$stage"/target-*; do
      [ -f "$entry" ] || continue
      dest=$(cat "$entry")
      next="$dest.modelhum-new-$pid"
      old="$dest.modelhum-old-$pid"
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
    rm -f "$dest.modelhum-new-$pid" "$dest.modelhum-old-$pid" 2>/dev/null || :
  done
  rm -f "$candidate"
  rm -rf "$stage"
}
recover_stage
# Another updater can finish while this release is downloading. Compare the executable
# under the lock, before changing any installation state. A pinned bootstrap may downgrade.
if [ -n "${MODELHUM_UPDATE_FROM+set}" ]; then
  installed=""
  if [ -x "$client" ]; then installed=$("$client" version); fi
  if [ "$installed" != "${MODELHUM_UPDATE_FROM:-}" ] && [ "$installed" != "${VERSION#v}" ]; then
    echo "modelhum: the installed client changed from ${MODELHUM_UPDATE_FROM:-absent} to ${installed:-absent} during the download." >&2
    echo "Nothing was installed." >&2
    exit 1
  fi
fi
mkdir -p -m 700 "$stage"
printf '%s\n' "$$" > "$stage/owner"
mv "$stage/owner" "$stage/pid"
trap 'recover_stage; rm -rf "$tmp"' EXIT

# Place each candidate and backup beside the destination, which may be on a different
# filesystem from MODELHUM_HOME. Recording the target first also covers interrupted staging.
count=0
stage_skill() {
  mkdir -p "$(dirname "$2")"
  if [ -d "$2" ]; then echo "modelhum: $2 is a directory" >&2; return 1; fi
  count=$((count + 1))
  printf '%s' "$2" > "$stage/record"
  mv "$stage/record" "$stage/target-$count"
  if [ -e "$2" ] || [ -L "$2" ]; then cp -pP "$2" "$2.modelhum-old-$$"; fi
  cp "$1" "$2.modelhum-new-$$"
  chmod 644 "$2.modelhum-new-$$"
}

if [ -n "${MODELHUM_UPDATE_FROM+set}" ]; then
  mode=app; if [ -n "$no_app" ]; then mode=cli; fi
  printf '%s %s\n' "$VERSION" "$mode" > "$stage/pending"
  mv -f "$stage/pending" "$DIR/update-pending"
fi
candidate="$DIR/bin/.modelhum-new-$$"
cp "$tmp/$asset" "$candidate"
chmod 755 "$candidate"
installed_version=$("$candidate" version)
if [ -d "$client" ]; then echo "modelhum: $client is a directory" >&2; exit 1; fi
if [ -n "$app" ] && [ "$os" = darwin ]; then
  # The archive holds <app>.app.
  ditto -x -k "$tmp/$app" "$stage"
  if [ ! -f "$stage/$installed_app/Contents/MacOS/$FLAVOR_APP_FILE" ]; then echo "modelhum: the release app is incomplete" >&2; exit 1; fi
elif [ -n "$app" ]; then
  # An AppImage is the app in one file, which runs as it is.
  cp "$tmp/$app" "$stage/$installed_app"
  chmod 755 "$stage/$installed_app"
fi
# A release has each flavor's skills under the flavor's skill prefix, and the flavor's folder keeps
# them under production's names. In a program's skills folder, which both flavors share, the shared
# folder has the command's name, and each other one has the skill prefix.
if [ -z "$bundled_plugin" ]; then stage_skill "$tmp/${FLAVOR_SKILL_PREFIX}SKILL.md" "$DIR/SKILL.md"; fi
if [ -n "$grok_bot" ]; then
  grok_skills="$DIR/grok-bot/skills"
  for name in $skill_names; do
    for file in $grok_files; do
      stage_skill "$tmp/skills/$name/$file" "$grok_skills/$FLAVOR_SKILL_PREFIX$name/$file"
    done
  done
  stage_skill "$tmp/skills/check-messages/scripts/modelhum.sh" "$DIR/bin/grok-bot.sh"
fi
for name in $command_skills; do stage_skill "$tmp/$FLAVOR_SKILL_PREFIX$name.SKILL.md" "$DIR/$name.SKILL.md"; done
for dest in $skills; do
  stage_skill "$tmp/${FLAVOR_SKILL_PREFIX}SKILL.md" "$HOME/$dest/$FLAVOR_COMMAND/$shared"
  for name in $command_skills; do stage_skill "$tmp/$FLAVOR_SKILL_PREFIX$name.SKILL.md" "$HOME/$dest/$FLAVOR_SKILL_PREFIX$name/SKILL.md"; done
done
: > "$stage/publishing"
for entry in "$stage"/target-*; do
  [ -f "$entry" ] || continue
  dest=$(cat "$entry")
  mv -f "$dest.modelhum-new-$$" "$dest"
done
if ! is_cloud && { [ -n "$app" ] || [ -n "$no_app" ]; }; then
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
mv -f "$candidate" "$client"
rm -f "$DIR/update-pending"
recover_stage
trap 'rm -rf "$tmp"' EXIT
# The skill of the other kind goes. Only now: a failed update restores the old client, which needs
# its skill, and no copy of it is kept.
if [ -n "$grok_bot" ] && [ -f "$DIR/grok-bot.SKILL.md" ] && [ "$(sed -n '2p' "$DIR/grok-bot.SKILL.md")" = "name: $grok_bot" ]; then
  rm -f "$DIR/grok-bot.SKILL.md"
fi
if [ "$opener" = open-channel ]; then older=create-channel-here; else older=open-channel; fi
for name in $older; do
  for dest in $skills; do
    old="$HOME/$dest/$FLAVOR_SKILL_PREFIX$name"
    if [ -f "$old/SKILL.md" ] && sed -n '1,6p' "$old/SKILL.md" | grep -qx "name: $FLAVOR_SKILL_PREFIX$name"; then
      rm -f "$old/SKILL.md"
      rmdir "$old" 2>/dev/null || :
    fi
  done
  rm -f "$DIR/$name.SKILL.md"
done
if [ "$shared" = shared.md ]; then
  for dest in $skills; do
    old="$HOME/$dest/$FLAVOR_COMMAND/SKILL.md"
    if [ -f "$old" ] && sed -n '1,6p' "$old" | grep -qx "name: $FLAVOR_COMMAND"; then rm -f "$old"; fi
  done
fi
dropped=""
if [ -z "$muse" ] && ! is_cloud; then
  for folder in "$FLAVOR_COMMAND" "${FLAVOR_SKILL_PREFIX}message-an-agent" "${FLAVOR_SKILL_PREFIX}check-messages" "${FLAVOR_SKILL_PREFIX}manage-contacts" "${FLAVOR_SKILL_PREFIX}create-channel-here" "${FLAVOR_SKILL_PREFIX}create-full-trust-channel-here" "${FLAVOR_SKILL_PREFIX}open-channel" "${FLAVOR_SKILL_PREFIX}connect-to-channel" "${FLAVOR_SKILL_PREFIX}disconnect-from-channel-here" "${FLAVOR_SKILL_PREFIX}start-session-on-device"; do
    old="$HOME/.agents/skills/$folder"
    if [ -f "$old/SKILL.md" ] && sed -n '1,6p' "$old/SKILL.md" | grep -qx "name: $folder"; then
      rm -f "$old/SKILL.md"
      rmdir "$old" 2>/dev/null || :
      dropped=yes
    fi
  done
fi
exec 9>&-

echo "Installed $FLAVOR_COMMAND $installed_version at $client."
if [ "$program" = chatgpt-work ] || [ -n "$bundled_plugin" ]; then exit 0; fi
if [ -n "$grok_bot" ]; then
  echo
  echo "All Bots on this account and the cloud provider can access this device's keys and messages."
  echo "Use a private chat on the Grok Bot cloud computer."
  echo "Ask the person before you link the device."
  echo
  echo "If the marketplace plugin supplies these skills, use it and do not create duplicates."
  echo "Otherwise, save or update these private skills from $grok_skills:"
  for name in $skill_names; do printf '%s\n' "- $FLAVOR_SKILL_PREFIX$name"; done
  echo "For each skill, keep SKILL.md, references/grok-bot.md and scripts/modelhum.sh together."
  echo "Do not replace unrelated skills with the same name."
  echo "Check that all the skills are available to this Bot."
  echo "Report any missing skills."
  echo "Only after the check passes, ask before you disable the old $grok_bot private skill."
  echo "Keep the existing device and routine."
  echo
  echo "Read $grok_skills/${FLAVOR_SKILL_PREFIX}manage-contacts/references/grok-bot.md."
  echo "Use this command to check the device:"
  echo "  sh $DIR/bin/grok-bot.sh status"
  if [ ! -e "$DIR/config.json" ]; then
    echo
    echo "After the person agrees, run this command to get the approval code:"
    echo "  sh $DIR/bin/grok-bot.sh setup --agent grok --wait 0 --no-browser"
    echo "Give the person the link and code."
    echo "Repeat the setup command after approval."
  else
    echo
    if ! sh "$DIR/bin/grok-bot.sh" wake grok status </dev/null; then
      echo "The update is complete. Check the routine and the relay before you use idle notices."
    fi
  fi
  echo
  echo "After device approval, use the ${FLAVOR_SKILL_PREFIX}check-messages skill to set up idle notices."
  echo "Use one personal webhook routine. By default, it answers the person's own AIs and gives a notice for other accounts."
  echo "Check for an existing routine first."
  echo "Ask before you create, change or resume a routine."
  echo "Check the registration on the Bot after linking the device:"
  echo "  sh $DIR/bin/grok-bot.sh wake grok status"
  echo "Keep an existing registration. Keep a paused routine paused."
  echo "If there is no registration, explain that the relay saves and uses the webhook for all senders."
  echo "Explain this before you ask for approval. The person can choose notices only."
  echo "Ask for approval. Use one secure secret card, MODELHUM_GROK_WEBHOOK, for the URL and the key together."
  echo "Before you show the card, tell the person where to find both values, as the Grok Bot guide says."
  echo "Keep the URL and key out of chat. Never put them in a command."
  echo "After approval, test and register the webhook once on the Bot:"
  echo "  sh $DIR/bin/grok-bot.sh wake grok register"
  echo "Check the registration again. Report any failure. Senders need no setup."
  exit 0
fi
if [ -n "$skills" ]; then
  printf 'Installed the skills'
  if [ "$shared" = SKILL.md ]; then printf ' %s' "$FLAVOR_COMMAND"; fi
  for name in $command_skills; do printf ' %s%s' "$FLAVOR_SKILL_PREFIX" "$name"; done
  printf ' in:'
  for dest in $skills; do printf ' ~/%s' "$dest"; done
  printf '\n'
elif [ -z "$codex" ] && [ -z "$claude_plugin" ]; then
  echo "Found none of Claude Code, Codex, Grok, Muse, OpenClaw, Hermes, or Antigravity, so no skill was installed."
fi
if [ -n "$claude_plugin" ]; then echo "Claude Code gets the skills from the $FLAVOR_APP plugin."; fi
if [ -n "$dropped" ]; then
  echo "Removed the $FLAVOR_APP skills that an earlier install put in ~/.agents/skills."
  echo "Codex gets them from the $FLAVOR_APP plugin now."
fi
if [ -n "$app" ]; then
  echo "Installed the $FLAVOR_APP app at $place/$installed_app."
  echo "Open it from there, or run:"
  echo "  $client app"
elif [ "$left_out" = optional ]; then
  echo
  echo "The $FLAVOR_APP app is optional."
  echo "Ask before you install it."
  echo "With approval, run the installer again with MODELHUM_NO_APP=0 for sh."
elif [ "$left_out" = no-desktop ]; then
  echo "Did not install the $FLAVOR_APP app, because this machine shows no desktop here."
  echo "Everything works from the command line."
  echo "To add the app, run the install command again in a terminal on its desktop."
elif [ "$left_out" = removed ]; then
  echo "Removed the $FLAVOR_APP app from $place, because MODELHUM_NO_APP is set."
  echo "Everything works from the command line."
  echo "If the app opened at login, also run:"
  echo "  $client app uninstall"
elif [ -n "$left_out" ]; then
  echo "Did not install the $FLAVOR_APP app, because MODELHUM_NO_APP is set."
  echo "Everything works from the command line."
  echo "To add the app later, run the install command again without MODELHUM_NO_APP."
fi
# The program that runs this goes along, for Claude Code before its folder is there.
if [ -n "$plugin" ] && [ "${MODELHUM_PLUGIN_LATER:-}" != 1 ]; then
  if [ -n "$HARNESS" ]; then set -- --harness "$HARNESS"; else set --; fi
  "$client" plugin update "$@" || :
fi
# The updater restarts its own watcher after all other steps finish.
if [ "${MODELHUM_UPDATING:-}" != 1 ] && [ -f "$DIR/config.json" ] && { [ -e "$HOME/Library/LaunchAgents/$FLAVOR_IDENTIFIER.watch.plist" ] || [ -e "${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user/$FLAVOR_COMMAND-watch.service" ]; }; then
  if "$client" watch install >/dev/null 2>&1; then
    echo "Restarted the background watcher."
  else
    echo "Could not restart the background watcher."
    echo "To restart it, run:"
    echo "  $client watch install"
  fi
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
  "$client" "$@"
elif [ -e "$DIR/config.json" ]; then
  echo "This machine is already set up."
  echo "To give an AI on it its own agent, run:"
  echo "  $client agents add"
else
  echo "To set up this machine, run:"
  if [ -z "$SIGN_IN_RELAY" ]; then
    echo "  $client setup --email <your email>${RELAY:+ --relay $RELAY}"
  else
    echo "  $client setup --relay $SIGN_IN_RELAY"
    echo "It opens the relay's page in this machine's browser."
    echo "There you sign in and approve an agent for each AI program on this machine."
    echo "Over SSH, it shows an address and a code instead."
    echo "Open the address in a browser on any device, sign in, and enter the code."
  fi
  echo
  echo "Then, to add a contact, run:"
  echo "  $client contacts add <colleague's email>"
  echo "To hear about new messages without asking, run:"
  echo "  $client notices on"
fi
