#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
binary="${1:?usage: install-check.sh <path to a built modelhum binary> [<path to the built app>]}"
app="${2:-}"

case "$(uname -s)" in Darwin) os=darwin ;; *) os=linux ;; esac
case "$(uname -m)" in arm64 | aarch64) arch=arm64 ;; *) arch=x64 ;; esac
asset="modelhum-$os-$arch"
sha256() {
  if command -v sha256sum >/dev/null 2>&1; then sha256sum "$@"; else shasum -a 256 "$@"; fi
}

unset XDG_CONFIG_HOME

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
mkdir -p "$work/release" "$work/home/.claude" "$work/home/.codex" "$work/home2/.claude" "$work/home3/.grok" "$work/home3/.hermes" "$work/home3/.gemini/antigravity-ide" "$work/home4/.config/muse" "$work/home5"
cp "$binary" "$work/release/$asset"
cp skill/SKILL.md skill/create-channel-here.SKILL.md skill/connect-to-channel.SKILL.md "$work/release/"
# The app as a release holds it, and where the installer leaves it in a home: in its own
# Applications folder on macOS, as a test's home is not the user's, and next to the client on Linux.
case "$os" in
  darwin) packed="Modelhum-$os-$arch.zip"; installed=Modelhum.app; where=Applications ;;
  *) packed="Modelhum-$os-$arch.AppImage"; installed=Modelhum.AppImage; where=.modelhum ;;
esac
if [ -n "$app" ] && [ "$os" = darwin ]; then ditto -c -k --keepParent "$app" "$work/release/$packed"; fi
if [ -n "$app" ] && [ "$os" = linux ]; then cp "$app" "$work/release/$packed"; fi
(cd "$work/release" && sha256 * > checksums.txt)
# On Linux the app is installed where the machine shows a desktop. This stands in for one.
if [ "$os" = linux ]; then DISPLAY="${DISPLAY:-:99}" && export DISPLAY; fi

mkdir -p "$work/home/Library/LaunchAgents" "$work/home/.config/systemd/user"
touch "$work/home/Library/LaunchAgents/io.dcspark.modelhum.watch.plist" "$work/home/.config/systemd/user/modelhum-watch.service"
said=$(HOME="$work/home" MODELHUM_DOWNLOAD_BASE="file://$work/release" sh install.sh)
echo "$said"
echo "$said" | grep -q "^The background watcher still runs the old version.$"
echo "$said" | grep -q "^  .*modelhum notices on$"
"$work/home/.modelhum/bin/modelhum" version >/dev/null
if [ -n "$app" ]; then
  if [ "$os" = darwin ]; then
    cmp -s "$app/Contents/MacOS/Modelhum" "$work/home/$where/Modelhum.app/Contents/MacOS/Modelhum"
    codesign --verify --deep "$work/home/$where/Modelhum.app"
  else
    cmp -s "$app" "$work/home/$where/Modelhum.AppImage"
    test -x "$work/home/$where/Modelhum.AppImage"
  fi
  HOME="$work/home" "$work/home/.modelhum/bin/modelhum" status --json | grep -q '"available": true'
  echo "ok: the Modelhum app was installed where the client finds it, as the release has it"
elif [ -e "$work/home/$where/$installed" ]; then
  echo "FAILED: an app was installed from a release that has none" >&2
  exit 1
fi
mkdir -p "$work/home6/.claude"
said=$(HOME="$work/home6" MODELHUM_SIGN_IN_RELAY="https://relay.example.com" MODELHUM_DOWNLOAD_BASE="file://$work/release" sh install.sh)
echo "$said" | grep -F -x "  $work/home6/.modelhum/bin/modelhum setup --relay https://relay.example.com" >/dev/null
echo "$said" | grep -x "It opens the relay's page in this machine's browser." >/dev/null
echo "$said" | grep -x "There you sign in and approve an agent for each AI program on this machine." >/dev/null
echo "$said" | grep -x "Over SSH, it shows an address and a code instead." >/dev/null
if echo "$said" | grep 'setup --email <your email>$' >/dev/null; then
  echo "FAILED: the installer offered a step that a sign-in relay refuses" >&2
  exit 1
fi
echo "ok: on a sign-in relay the installer ends with the step that works there"

mkdir -p "$work/stand-in/Modelhum.app/Contents/MacOS" "$work/release-app" "$work/home7" "$work/home8" "$work/home9"
printf '#!/bin/sh\n' > "$work/stand-in/Modelhum.app/Contents/MacOS/Modelhum"
chmod 755 "$work/stand-in/Modelhum.app/Contents/MacOS/Modelhum"
cp "$work/release/$asset" "$work/release/SKILL.md" "$work/release-app/"
if [ "$os" = darwin ]; then
  ditto -c -k --keepParent "$work/stand-in/Modelhum.app" "$work/release-app/$packed"
  program="$installed/Contents/MacOS/Modelhum"
else
  cp "$work/stand-in/Modelhum.app/Contents/MacOS/Modelhum" "$work/release-app/$packed"
  program="$installed"
fi
(cd "$work/release-app" && sha256 * > checksums.txt)
said=$(HOME="$work/home7" MODELHUM_NO_APP=1 MODELHUM_SIGN_IN_RELAY="https://relay.example.com" MODELHUM_DOWNLOAD_BASE="file://$work/release-app" sh install.sh)
if [ -e "$work/home7/$where/$installed" ]; then
  echo "FAILED: MODELHUM_NO_APP=1 installed the app" >&2
  exit 1
fi
echo "$said" | grep -x "Did not install the Modelhum app, because MODELHUM_NO_APP is set." >/dev/null
echo "$said" | grep "It opens the relay's page in this machine's browser" >/dev/null
HOME="$work/home8" MODELHUM_DOWNLOAD_BASE="file://$work/release-app" sh install.sh | grep -x "Installed the Modelhum app at .*/$installed\." >/dev/null
test -x "$work/home8/$where/$program"
said=$(HOME="$work/home8" MODELHUM_NO_APP=yes MODELHUM_DOWNLOAD_BASE="file://$work/release-app" sh install.sh)
if [ -e "$work/home8/$where/$installed" ]; then
  echo "FAILED: MODELHUM_NO_APP left the app of an earlier install" >&2
  exit 1
fi
echo "$said" | grep -x "Removed the Modelhum app from .*, because MODELHUM_NO_APP is set." >/dev/null
echo "ok: MODELHUM_NO_APP installs the client without the app and removes an earlier one, and without it the app comes too"

# A Linux machine that shows no desktop, as a server reached over SSH, gets the client alone.
if [ "$os" = linux ]; then
  said=$(env -u DISPLAY -u WAYLAND_DISPLAY HOME="$work/home9" MODELHUM_DOWNLOAD_BASE="file://$work/release-app" sh install.sh)
  if [ -e "$work/home9/$where/$installed" ]; then
    echo "FAILED: the app was installed on a machine that shows no desktop" >&2
    exit 1
  fi
  echo "$said" | grep -x "Did not install the Modelhum app, because this machine shows no desktop here." >/dev/null
  "$work/home9/.modelhum/bin/modelhum" version >/dev/null
  echo "ok: a Linux machine without a desktop gets the client and no app"
fi

cmp -s skill/SKILL.md "$work/home/.claude/skills/modelhum/SKILL.md"
for name in create-channel-here connect-to-channel; do cmp -s "skill/$name.SKILL.md" "$work/home/.claude/skills/$name/SKILL.md"; done
for file in SKILL.md create-channel-here.SKILL.md connect-to-channel.SKILL.md; do cmp -s "skill/$file" "$work/home/.modelhum/$file"; done
if [ -e "$work/home/.hermes" ] || [ -e "$work/home/.agents" ]; then
  echo "FAILED: a skill folder was made for a program that is not on the machine, or in ~/.agents for Codex" >&2
  exit 1
fi
echo "ok: the client and the three skills were installed for Claude Code, none in ~/.agents for Codex, and the installer kept the skills"

HOME="$work/home3" MODELHUM_DOWNLOAD_BASE="file://$work/release" sh install.sh >/dev/null
cmp -s skill/SKILL.md "$work/home3/.grok/skills/modelhum/SKILL.md"
cmp -s skill/SKILL.md "$work/home3/.hermes/skills/modelhum/SKILL.md"
cmp -s skill/SKILL.md "$work/home3/.gemini/config/skills/modelhum/SKILL.md"
HOME="$work/home4" MODELHUM_DOWNLOAD_BASE="file://$work/release" sh install.sh >/dev/null
cmp -s skill/SKILL.md "$work/home4/.agents/skills/modelhum/SKILL.md"
if [ -e "$work/home3/.claude" ] || [ -e "$work/home3/.agents" ] || [ -e "$work/home4/.claude" ] || [ -e "$work/home4/.hermes" ] || [ -e "$work/home4/.gemini" ]; then
  echo "FAILED: a skill folder was made for a program that is not on the machine" >&2
  exit 1
fi
HOME="$work/home5" MODELHUM_DOWNLOAD_BASE="file://$work/release" sh install.sh | grep -q "so no skill was installed"
echo "ok: Grok, Muse, Hermes and Antigravity get the skill where they read it, and a machine with none gets only the client"
mkdir -p "$work/home9"
said=$(HOME="$work/home9" MODELHUM_DOWNLOAD_BASE="file://$work/release" sh install.sh --harness grok)
if [ ! -e "$work/home9/.grok/skills/modelhum/SKILL.md" ] || [ -e "$work/home9/.claude/skills" ] || [ -e "$work/home9/.agents" ]; then
  echo "FAILED: --harness grok did not install the skill where Grok reads it, alone" >&2
  exit 1
fi
echo "$said" | grep -q "^  $work/home9/.modelhum/bin/modelhum setup"
echo "ok: --harness installs the skill of the program that runs the installer"
token="hi_AAAAAAAAAAAAAAAAAAAAAA.0123456789ABCDEF"
reject_arguments() {
  if HOME="$work/home10" MODELHUM_DOWNLOAD_BASE="file://$work/release" sh install.sh "$@" 2>/dev/null || [ -e "$work/home10/.modelhum" ]; then
    echo "FAILED: the installer took $*" >&2
    exit 1
  fi
}
reject_arguments --join letmein
reject_arguments --join hi_AAAAAAAAAAAAAAAAAAAAAA
reject_arguments --join hi_AAAAAAAAAAAAAAAAAAAAAA.0123456789abcdef
reject_arguments --join hi_AAAAAAAAAAAAAAAAAAAAAA.0123456789ABCDEI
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
cp skill/SKILL.md "$work/release-args/"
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

# A machine that has Handoff, as Modelhum was named up to 0.27.0. Stand-ins for its client and for
# the claude and codex commands write down what they were run with.
if echo "$said" | grep -F "Handoff" >/dev/null; then
  echo "FAILED: an install on a machine without Handoff spoke of Handoff" >&2
  exit 1
fi
mkdir -p "$work/home14/.handoff/bin" "$work/tools" "$work/home14/Library/LaunchAgents" "$work/home14/.config/autostart"
printf '#!/bin/sh\necho "handoff $*" >> "%s"\n' "$work/handoff.log" > "$work/home14/.handoff/bin/handoff"
for tool in claude codex; do printf '#!/bin/sh\necho "%s $*" >> "%s"\n' "$tool" "$work/tools.log" > "$work/tools/$tool"; done
chmod +x "$work/home14/.handoff/bin/handoff" "$work/tools/claude" "$work/tools/codex"
touch "$work/home14/.handoff/keys.json" "$work/home14/Library/LaunchAgents/io.dcspark.handoff.menu.plist" "$work/home14/.config/autostart/io.dcspark.handoff.desktop"
said=$(HOME="$work/home14" PATH="$work/tools:$PATH" MODELHUM_SERVICE_DRY_RUN=1 MODELHUM_DOWNLOAD_BASE="file://$work/release" sh install.sh)
echo "$said" | grep -x "Modelhum replaces Handoff on this machine." >/dev/null
echo "$said" | grep -F -x "The files of Handoff stay in $work/home14/.handoff. They hold its keys and messages." >/dev/null
test "$(cat "$work/handoff.log")" = "handoff watch stop
handoff app uninstall"
for line in "claude plugin uninstall handoff@handoff" "claude plugin marketplace remove handoff" "codex plugin remove handoff@handoff" "codex plugin marketplace remove handoff"; do
  grep -F -x "$line" "$work/tools.log" >/dev/null
done
test -e "$work/home14/.handoff/keys.json"
if [ -n "$app" ]; then
  echo "$said" | grep -x "The Modelhum app opens at login now, as the Handoff app did." >/dev/null
  if [ "$os" = darwin ]; then test -e "$work/home14/Library/LaunchAgents/io.dcspark.modelhum.menu.plist"; else test -e "$work/home14/.config/autostart/io.dcspark.modelhum.desktop"; fi
fi
echo "ok: an install next to Handoff stops its watcher and app, removes its plugins, and leaves its files"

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
"$work/home11/.modelhum/bin/modelhum" version >/dev/null
cmp -s skill/SKILL.md "$work/home11/.claude/skills/modelhum/SKILL.md"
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
if [ -e "$work/home2/.modelhum/bin/modelhum" ] || [ -e "$work/home2/.modelhum/SKILL.md" ] || [ -e "$work/home2/.claude/skills/modelhum/SKILL.md" ]; then
  echo "FAILED: a refused install left files behind" >&2
  exit 1
fi
echo "ok: a tampered binary was refused and nothing was installed"

