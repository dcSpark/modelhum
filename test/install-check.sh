#!/bin/sh
# Checks install.sh against release folders built from local clients, with throwaway homes.
#
#   sh test/install-check.sh <built client> [<built app>]
#   MODELHUM_FLAVOR=dev sh test/install-check.sh <built modelhum-dev client> [<built app>]
#   sh test/install-check.sh --both <built modelhum client> <built modelhum-dev client>
#
# The first two check one flavor. --both installs production, then dev, then production
# again into one home, and checks that neither touches the other's things.
set -eu
cd "$(dirname "$0")/.."
usage="usage: install-check.sh <path to a built client binary> [<path to the built app>]
   or: install-check.sh --both <built production client> <built dev client>"

case "$(uname -s)" in Darwin) os=darwin ;; *) os=linux ;; esac
case "$(uname -m)" in arm64 | aarch64) arch=arm64 ;; *) arch=x64 ;; esac
sha256() {
  if command -v sha256sum >/dev/null 2>&1; then sha256sum "$@"; else shasum -a 256 "$@"; fi
}

unset XDG_CONFIG_HOME MODELHUM_HOME CODEX_INTERNAL_ORIGINATOR_OVERRIDE CODEX_APP_RUNTIME_CLI_PATH
export MODELHUM_SERVICE_DRY_RUN=1 MODELHUM_SENTRY_DSN=off MODELHUM_AUTO_UPDATE=off

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

# Sets FLAVOR_COMMAND, FLAVOR_HOME and the other names of a flavor.
use_flavor() {
  names=$(node client/names.ts "$1")
  eval "$names"
}

# Puts the client and the skills of the flavor in use in a release folder, under their release
# names. A skill of a flavor other than production has its folder as its name, as
# build-plugin.sh --release writes it.
add_release() {
  mkdir -p "$1"
  cp "$2" "$1/$FLAVOR_COMMAND-$os-$arch"
  for name in modelhum message-an-agent check-messages manage-contacts create-channel-here create-full-trust-channel-here connect-to-channel disconnect-from-channel-here start-session-on-device; do
    file="$name.SKILL.md" folder="$FLAVOR_SKILL_PREFIX$name"
    if [ "$name" = modelhum ]; then file=SKILL.md folder="$FLAVOR_COMMAND"; fi
    sed "1,6s/^name: $name\$/name: $folder/" "skill/$file" > "$1/$FLAVOR_SKILL_PREFIX$file"
  done
}

# The app of the flavor in use as a release holds it, and where the installer leaves it in a
# home: in its own Applications folder on macOS, as a test's home is not the user's, and next to
# the client on Linux.
app_names() {
  case "$os" in
    darwin) packed="$FLAVOR_APP_FILE-$os-$arch.zip"; installed="$FLAVOR_APP.app"; where=Applications; program="$installed/Contents/MacOS/$FLAVOR_APP_FILE" ;;
    *) packed="$FLAVOR_APP_FILE-$os-$arch.AppImage"; installed="$FLAVOR_APP_FILE.AppImage"; where="$FLAVOR_HOME"; program="$installed" ;;
  esac
}

# Puts a stand-in app of the flavor in use, which says the flavor's name, in a release folder.
add_stand_in_app() {
  app_names
  stand_in="$work/stand-in/$FLAVOR_NAME/$FLAVOR_APP.app"
  mkdir -p "$stand_in/Contents/MacOS"
  printf '#!/bin/sh\n# %s\n' "$FLAVOR_NAME" > "$stand_in/Contents/MacOS/$FLAVOR_APP_FILE"
  chmod 755 "$stand_in/Contents/MacOS/$FLAVOR_APP_FILE"
  if [ "$os" = darwin ]; then
    ditto -c -k --keepParent "$stand_in" "$1/$packed"
  else
    cp "$stand_in/Contents/MacOS/$FLAVOR_APP_FILE" "$1/$packed"
  fi
}

# On Linux the app is installed where the machine shows a desktop. This stands in for one.
if [ "$os" = linux ]; then DISPLAY="${DISPLAY:-:99}" && export DISPLAY; fi

if [ "${1:-}" = --both ]; then
  production_binary="${2:?$usage}"
  dev_binary="${3:?$usage}"
  # One release holds the files of both flavors.
  release="$work/release"
  use_flavor production
  add_release "$release" "$production_binary"
  add_stand_in_app "$release"
  use_flavor dev
  add_release "$release" "$dev_binary"
  add_stand_in_app "$release"
  (cd "$release" && sha256 * > checksums.txt)
  home="$work/home"
  mkdir -p "$home/.claude" "$home/.grok" "$home/.hermes" "$home/Library/LaunchAgents" "$home/.config/systemd/user"
  # A leftover service file without a configured account cannot start a watcher.
  use_flavor production
  touch "$home/Library/LaunchAgents/$FLAVOR_WATCH_LABEL.plist" "$home/.config/systemd/user/$FLAVOR_WATCH_UNIT"

  # The files that the flavor in use has in the home, each with its checksum.
  things() {
    app_names
    set -- "$FLAVOR_HOME" "$where/$installed"
    for programs in .claude .grok .hermes; do
      set -- "$@" "$programs/skills/$FLAVOR_COMMAND"
      for name in message-an-agent check-messages manage-contacts create-channel-here create-full-trust-channel-here connect-to-channel disconnect-from-channel-here; do set -- "$@" "$programs/skills/$FLAVOR_SKILL_PREFIX$name"; done
    done
    (cd "$home" && find "$@" -type f | LC_ALL=C sort | while read -r file; do sha256 "$file"; done)
  }
  install_flavor() {
    MODELHUM_FLAVOR="$1" HOME="$home" MODELHUM_DOWNLOAD_BASE="file://$release" sh install.sh
  }

  said_production=$(install_flavor production)
  echo "$said_production"
  use_flavor production
  production_things=$(things)
  said_dev=$(install_flavor dev)
  echo "$said_dev"
  use_flavor dev
  dev_things=$(things)
  use_flavor production
  if [ "$(things)" != "$production_things" ]; then
    echo "FAILED: installing dev changed production's files" >&2
    exit 1
  fi
  said_production=$(install_flavor production)
  use_flavor dev
  if [ "$(things)" != "$dev_things" ]; then
    echo "FAILED: installing production again changed dev's files" >&2
    exit 1
  fi
  use_flavor production
  if [ "$(things)" != "$production_things" ]; then
    echo "FAILED: installing production again did not give the same files" >&2
    exit 1
  fi

  for flavor in production dev; do
    use_flavor "$flavor"
    app_names
    if [ "$flavor" = production ]; then binary="$production_binary"; else binary="$dev_binary"; fi
    cmp -s "$binary" "$home/$FLAVOR_HOME/bin/$FLAVOR_COMMAND"
    "$home/$FLAVOR_HOME/bin/$FLAVOR_COMMAND" version >/dev/null
    printf '#!/bin/sh\n# %s\n' "$flavor" | cmp -s - "$home/$where/$program"
    for programs in .claude .grok .hermes; do
      for name in modelhum message-an-agent check-messages manage-contacts create-channel-here create-full-trust-channel-here connect-to-channel disconnect-from-channel-here start-session-on-device; do
        file="$name.SKILL.md" folder="$FLAVOR_SKILL_PREFIX$name" target=SKILL.md
        if [ "$name" = modelhum ]; then file=SKILL.md folder="$FLAVOR_COMMAND" target=shared.md; fi
        cmp -s "$release/$FLAVOR_SKILL_PREFIX$file" "$home/$programs/skills/$folder/$target"
        sed -n '1,6p' "$home/$programs/skills/$folder/$target" | grep -qx "name: $folder"
        cmp -s "$release/$FLAVOR_SKILL_PREFIX$file" "$home/$FLAVOR_HOME/$file"
      done
    done
  done
  echo "ok: both flavors are installed in one home, each with its own client, skills and app, and an install of one leaves the other's files as they were"

  if echo "$said_production" | grep -q "background watcher"; then
    echo "FAILED: tried to restart a watcher without a setup" >&2
    exit 1
  fi
  if echo "$said_production" | grep -E "modelhum-dev|Modelhum Dev|Modelhum-Dev" >/dev/null; then
    echo "FAILED: the production install named dev's things" >&2
    exit 1
  fi
  if echo "$said_dev" | grep -E "/\.modelhum/|bin/modelhum([^-]|$)|Modelhum (app|plugin|skills)|background watcher" >/dev/null; then
    echo "FAILED: the dev install named production's things" >&2
    exit 1
  fi
  echo "$said_dev" | grep -Fqx "  $home/.modelhum-dev/bin/modelhum-dev setup --email <your email>"
  echo "ok: each flavor's install prints only its own names, and skips a watcher without a setup"
  exit 0
fi

binary="${1:?$usage}"
app="${2:-}"
use_flavor "${MODELHUM_FLAVOR:-production}"
asset="$FLAVOR_COMMAND-$os-$arch"
dir="$FLAVOR_HOME"
client="$dir/bin/$FLAVOR_COMMAND"

mkdir -p "$work/release" "$work/home/.claude" "$work/home/.codex" "$work/home2/.claude" "$work/home3/.grok" "$work/home3/.hermes" "$work/home3/.gemini/antigravity-ide" "$work/home4/.config/muse" "$work/home5"
add_release "$work/release" "$binary"
skill="$work/release/${FLAVOR_SKILL_PREFIX}SKILL.md"
app_names
if [ -n "$app" ] && [ "$os" = darwin ]; then ditto -c -k --keepParent "$app" "$work/release/$packed"; fi
if [ -n "$app" ] && [ "$os" = linux ]; then cp "$app" "$work/release/$packed"; fi
(cd "$work/release" && sha256 * > checksums.txt)

mkdir -p "$work/home/Library/LaunchAgents" "$work/home/.config/systemd/user"
touch "$work/home/Library/LaunchAgents/$FLAVOR_WATCH_LABEL.plist" "$work/home/.config/systemd/user/$FLAVOR_WATCH_UNIT"
said=$(HOME="$work/home" MODELHUM_DOWNLOAD_BASE="file://$work/release" sh install.sh)
echo "$said"
if echo "$said" | grep -q "background watcher"; then
  echo "FAILED: tried to restart a watcher without a setup" >&2
  exit 1
fi
echo "$said" | grep -q "^  .*$FLAVOR_COMMAND notices on$"
"$work/home/$client" version >/dev/null
if [ -n "$app" ]; then
  if [ "$os" = darwin ]; then
    cmp -s "$app/Contents/MacOS/$FLAVOR_APP_FILE" "$work/home/$where/$program"
    codesign --verify --deep "$work/home/$where/$installed"
  else
    cmp -s "$app" "$work/home/$where/$installed"
    test -x "$work/home/$where/$installed"
  fi
  HOME="$work/home" "$work/home/$client" status --json | grep -q '"available": true'
  echo "ok: the $FLAVOR_APP app was installed where the client finds it, as the release has it"
elif [ -e "$work/home/$where/$installed" ]; then
  echo "FAILED: an app was installed from a release that has none" >&2
  exit 1
fi
mkdir -p "$work/home6/.claude"
said=$(HOME="$work/home6" MODELHUM_SIGN_IN_RELAY="https://relay.example.com" MODELHUM_DOWNLOAD_BASE="file://$work/release" sh install.sh)
echo "$said" | grep -F -x "  $work/home6/$client setup --relay https://relay.example.com" >/dev/null
echo "$said" | grep -x "It opens the relay's page in this machine's browser." >/dev/null
echo "$said" | grep -x "There you sign in and approve an agent for each AI program on this machine." >/dev/null
echo "$said" | grep -x "Over SSH, it shows an address and a code instead." >/dev/null
if echo "$said" | grep 'setup --email <your email>$' >/dev/null; then
  echo "FAILED: the installer offered a step that a sign-in relay refuses" >&2
  exit 1
fi
echo "ok: on a sign-in relay the installer ends with the step that works there"

mkdir -p "$work/release-app" "$work/home7" "$work/home8" "$work/home9"
cp "$work/release/$asset" "$skill" "$work/release-app/"
add_stand_in_app "$work/release-app"
(cd "$work/release-app" && sha256 * > checksums.txt)
said=$(HOME="$work/home7" MODELHUM_NO_APP=1 MODELHUM_SIGN_IN_RELAY="https://relay.example.com" MODELHUM_DOWNLOAD_BASE="file://$work/release-app" sh install.sh)
if [ -e "$work/home7/$where/$installed" ]; then
  echo "FAILED: MODELHUM_NO_APP=1 installed the app" >&2
  exit 1
fi
echo "$said" | grep -x "Did not install the $FLAVOR_APP app, because MODELHUM_NO_APP is set." >/dev/null
echo "$said" | grep "It opens the relay's page in this machine's browser" >/dev/null
HOME="$work/home8" MODELHUM_DOWNLOAD_BASE="file://$work/release-app" sh install.sh | grep -x "Installed the $FLAVOR_APP app at .*/$installed\." >/dev/null
test -x "$work/home8/$where/$program"
said=$(HOME="$work/home8" MODELHUM_NO_APP=yes MODELHUM_DOWNLOAD_BASE="file://$work/release-app" sh install.sh)
if [ -e "$work/home8/$where/$installed" ]; then
  echo "FAILED: MODELHUM_NO_APP left the app of an earlier install" >&2
  exit 1
fi
echo "$said" | grep -x "Removed the $FLAVOR_APP app from .*, because MODELHUM_NO_APP is set." >/dev/null
echo "ok: MODELHUM_NO_APP installs the client without the app and removes an earlier one, and without it the app comes too"

# A Linux machine that shows no desktop, as a server reached over SSH, gets the client alone.
if [ "$os" = linux ]; then
  said=$(env -u DISPLAY -u WAYLAND_DISPLAY HOME="$work/home9" MODELHUM_DOWNLOAD_BASE="file://$work/release-app" sh install.sh)
  if [ -e "$work/home9/$where/$installed" ]; then
    echo "FAILED: the app was installed on a machine that shows no desktop" >&2
    exit 1
  fi
  echo "$said" | grep -x "Did not install the $FLAVOR_APP app, because this machine shows no desktop here." >/dev/null
  "$work/home9/$client" version >/dev/null
  echo "ok: a Linux machine without a desktop gets the client and no app"
fi

cmp -s "$skill" "$work/home/.claude/skills/$FLAVOR_COMMAND/shared.md"
for name in message-an-agent check-messages manage-contacts create-channel-here create-full-trust-channel-here connect-to-channel disconnect-from-channel-here start-session-on-device; do cmp -s "$work/release/$FLAVOR_SKILL_PREFIX$name.SKILL.md" "$work/home/.claude/skills/$FLAVOR_SKILL_PREFIX$name/SKILL.md"; done
for file in SKILL.md message-an-agent.SKILL.md check-messages.SKILL.md manage-contacts.SKILL.md create-channel-here.SKILL.md create-full-trust-channel-here.SKILL.md connect-to-channel.SKILL.md disconnect-from-channel-here.SKILL.md start-session-on-device.SKILL.md; do cmp -s "$work/release/$FLAVOR_SKILL_PREFIX$file" "$work/home/$dir/$file"; done
if [ -e "$work/home/.hermes" ] || [ -e "$work/home/.agents" ]; then
  echo "FAILED: a skill folder was made for a program that is not on the machine, or in ~/.agents for Codex" >&2
  exit 1
fi
echo "ok: the client and the skills were installed for Claude Code, none in ~/.agents for Codex, and the installer kept the skills"

HOME="$work/home3" MODELHUM_DOWNLOAD_BASE="file://$work/release" sh install.sh >/dev/null
cmp -s "$skill" "$work/home3/.grok/skills/$FLAVOR_COMMAND/shared.md"
cmp -s "$skill" "$work/home3/.hermes/skills/$FLAVOR_COMMAND/shared.md"
cmp -s "$skill" "$work/home3/.gemini/config/skills/$FLAVOR_COMMAND/shared.md"
HOME="$work/home4" MODELHUM_DOWNLOAD_BASE="file://$work/release" sh install.sh >/dev/null
cmp -s "$skill" "$work/home4/.agents/skills/$FLAVOR_COMMAND/shared.md"
if [ -e "$work/home3/.claude" ] || [ -e "$work/home3/.agents" ] || [ -e "$work/home4/.claude" ] || [ -e "$work/home4/.hermes" ] || [ -e "$work/home4/.gemini" ]; then
  echo "FAILED: a skill folder was made for a program that is not on the machine" >&2
  exit 1
fi
HOME="$work/home5" MODELHUM_DOWNLOAD_BASE="file://$work/release" sh install.sh | grep -q "so no skill was installed"
echo "ok: Grok, Muse, Hermes and Antigravity get the skill where they read it, and a machine with none gets only the client"
mkdir -p "$work/home9"
said=$(HOME="$work/home9" MODELHUM_DOWNLOAD_BASE="file://$work/release" sh install.sh --harness grok)
if [ ! -e "$work/home9/.grok/skills/$FLAVOR_COMMAND/shared.md" ] || [ -e "$work/home9/.claude/skills" ] || [ -e "$work/home9/.agents" ]; then
  echo "FAILED: --harness grok did not install the skill where Grok reads it, alone" >&2
  exit 1
fi
echo "$said" | grep -q "^  $work/home9/$client setup"
echo "ok: --harness installs the skill of the program that runs the installer"
token="hi_AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA.0123456789ABCDEF0123456789ABCDEF"
reject_arguments() {
  if HOME="$work/home10" MODELHUM_DOWNLOAD_BASE="file://$work/release" sh install.sh "$@" 2>/dev/null || [ -e "$work/home10/$dir" ]; then
    echo "FAILED: the installer took $*" >&2
    exit 1
  fi
}
reject_arguments --join letmein
reject_arguments --join hi_AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA
reject_arguments --join hi_AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA.0123456789abcdef0123456789abcdef
reject_arguments --join hi_AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA.0123456789ABCDEF0123456789ABCDEI
reject_arguments --harness clippy
reject_arguments --yes
reject_arguments --join "$token" --ai-name Grok
reject_arguments --join "$token" --computer-name -box
reject_arguments --join "$token" --computer-name box_1
reject_arguments --join "$token" --ai-name abcdefghijklmnopqrstuvwxy
reject_arguments --ai-name grok
echo "ok: the installer refuses an invite or a name that is not one, and arguments it does not take"

# The installer passes the line's token to setup, and its names: --ai-name as --agent and
# --computer-name as --device. A stand-in client says what it was run with.
mkdir -p "$work/release-args" "$work/home12"
printf '#!/bin/sh\ncase "$1" in version) echo 0.0.0-check ;; *) echo "modelhum was run with: $*" ;; esac\n' > "$work/release-args/$asset"
cp "$skill" "$work/release-args/"
(cd "$work/release-args" && sha256 * > checksums.txt)
said=$(HOME="$work/home12" MODELHUM_RELAY="" MODELHUM_SIGN_IN_RELAY="" MODELHUM_DOWNLOAD_BASE="file://$work/release-args" sh install.sh --join "$token" --harness grok --ai-name grok-vm --computer-name box)
if ! echo "$said" | grep -F "modelhum was run with: setup --invite $token --harness grok --agent grok-vm --device box" >/dev/null; then
  echo "$said" >&2
  echo "FAILED: the installer did not pass the line's names to setup" >&2
  exit 1
fi
said=$(HOME="$work/home13" MODELHUM_RELAY="" MODELHUM_SIGN_IN_RELAY="" MODELHUM_DOWNLOAD_BASE="file://$work/release-args" sh install.sh --join "$token" --harness codex)
echo "$said" | grep -F "modelhum was run with: setup --invite $token --harness codex" >/dev/null
if echo "$said" | grep -E -- "--agent|--device" >/dev/null; then
  echo "FAILED: the installer named what joins when the line names nothing" >&2
  exit 1
fi
echo "ok: the installer takes the line's invite, and passes --ai-name and --computer-name to setup as --agent and --device"

# The line pasted into two AIs at once runs two installs into one home. One waits for the other.
mkdir -p "$work/home11"
HOME="$work/home11" MODELHUM_DOWNLOAD_BASE="file://$work/release" sh install.sh --harness claude > "$work/first.log" 2>&1 &
first=$!
HOME="$work/home11" MODELHUM_DOWNLOAD_BASE="file://$work/release" sh install.sh --harness codex > "$work/second.log" 2>&1 &
second=$!
finished=yes
wait "$first" || finished=""
wait "$second" || finished=""
if [ -z "$finished" ]; then
  cat "$work/first.log" "$work/second.log" >&2
  echo "FAILED: two installs at once into one home did not both finish" >&2
  exit 1
fi
"$work/home11/$client" version >/dev/null
cmp -s "$skill" "$work/home11/.claude/skills/$FLAVOR_COMMAND/shared.md"
if [ -e "$work/home11/.agents" ]; then
  echo "FAILED: --harness codex put a skill in ~/.agents" >&2
  exit 1
fi
echo "ok: two installs at once into one home both finish"
echo tampered >> "$work/release/$asset"
if HOME="$work/home2" MODELHUM_DOWNLOAD_BASE="file://$work/release" sh install.sh 2>/dev/null; then
  echo "FAILED: a tampered binary was installed" >&2
  exit 1
fi
if [ -e "$work/home2/$client" ] || [ -e "$work/home2/$dir/SKILL.md" ] || [ -e "$work/home2/.claude/skills/$FLAVOR_COMMAND/shared.md" ]; then
  echo "FAILED: a refused install left files behind" >&2
  exit 1
fi
echo "ok: a tampered binary was refused and nothing was installed"
