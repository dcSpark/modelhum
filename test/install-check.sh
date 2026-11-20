#!/bin/sh
# Checks install.sh against a release directory built from a local binary, with a
# throwaway home directory.
# Usage: sh test/install-check.sh <path to a built handoff binary> [<path to a built Handoff.app>]
set -eu
cd "$(dirname "$0")/.."
binary="${1:?usage: install-check.sh <path to a built handoff binary> [<path to a built Handoff.app>]}"
app="${2:-}"

case "$(uname -s)" in Darwin) os=darwin ;; *) os=linux ;; esac
case "$(uname -m)" in arm64 | aarch64) arch=arm64 ;; *) arch=x64 ;; esac
asset="handoff-$os-$arch"
sha256() {
  if command -v sha256sum >/dev/null 2>&1; then sha256sum "$@"; else shasum -a 256 "$@"; fi
}

# The throwaway homes below stand in for whole machines, so a settings folder that the real
# environment points to must not be looked at instead.
unset XDG_CONFIG_HOME

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
mkdir -p "$work/release" "$work/home/.claude" "$work/home/.codex" "$work/home2/.claude" "$work/home3/.grok" "$work/home3/.hermes" "$work/home4/.config/muse" "$work/home5"
cp "$binary" "$work/release/$asset"
cp skill/SKILL.md skill/create-channel-here.SKILL.md skill/connect-to-channel.SKILL.md "$work/release/"
if [ -n "$app" ]; then ditto -c -k --keepParent "$app" "$work/release/Handoff-$os-$arch.zip"; fi
(cd "$work/release" && sha256 * > checksums.txt)

# This home had a watcher from an earlier install, so the installer says how to restart it.
mkdir -p "$work/home/Library/LaunchAgents" "$work/home/.config/systemd/user"
touch "$work/home/Library/LaunchAgents/io.dcspark.handoff.watch.plist" "$work/home/.config/systemd/user/handoff-watch.service"
said=$(HOME="$work/home" HANDOFF_DOWNLOAD_BASE="file://$work/release" sh install.sh)
echo "$said"
echo "$said" | grep -q "^The background watcher still runs the old version.$"
echo "$said" | grep -q "^  .*handoff notices on$"
"$work/home/.handoff/bin/handoff" version >/dev/null
if [ -n "$app" ]; then
  cmp -s "$app/Contents/MacOS/Handoff" "$work/home/Applications/Handoff.app/Contents/MacOS/Handoff"
  codesign --verify --deep "$work/home/Applications/Handoff.app"
  HOME="$work/home" "$work/home/.handoff/bin/handoff" status --json | grep -q '"available": true'
  echo "ok: the Handoff app was installed in Applications, where the client finds it, with its signature intact"
elif [ -e "$work/home/Applications/Handoff.app" ]; then
  echo "FAILED: an app was installed from a release that has none" >&2
  exit 1
fi
# On a relay that makes accounts by sign-in, the next step is the relay's page, with or without the app.
mkdir -p "$work/home6/.claude"
said=$(HOME="$work/home6" HANDOFF_SIGN_IN_RELAY="https://relay.example.com" HANDOFF_DOWNLOAD_BASE="file://$work/release" sh install.sh)
echo "$said" | grep -F -x "  $work/home6/.handoff/bin/handoff setup --relay https://relay.example.com" >/dev/null
echo "$said" | grep -x "It opens the relay's page in this machine's browser." >/dev/null
echo "$said" | grep -x "There you sign in and approve an agent for each AI program on this machine." >/dev/null
echo "$said" | grep -x "Over SSH, it shows an address and a code instead." >/dev/null
if echo "$said" | grep 'setup --email <your email>$' >/dev/null; then
  echo "FAILED: the installer offered a step that a sign-in relay refuses" >&2
  exit 1
fi
echo "ok: on a sign-in relay the installer ends with the step that works there"

# A stand-in app is enough to check HANDOFF_NO_APP, so this runs on any Mac.
if [ "$os" = darwin ]; then
  mkdir -p "$work/stand-in/Handoff.app/Contents/MacOS" "$work/release-app" "$work/home7" "$work/home8"
  printf '#!/bin/sh\n' > "$work/stand-in/Handoff.app/Contents/MacOS/Handoff"
  cp "$work/release/$asset" "$work/release/SKILL.md" "$work/release-app/"
  ditto -c -k --keepParent "$work/stand-in/Handoff.app" "$work/release-app/Handoff-$os-$arch.zip"
  (cd "$work/release-app" && sha256 * > checksums.txt)
  said=$(HOME="$work/home7" HANDOFF_NO_APP=1 HANDOFF_SIGN_IN_RELAY="https://relay.example.com" HANDOFF_DOWNLOAD_BASE="file://$work/release-app" sh install.sh)
  if [ -e "$work/home7/Applications/Handoff.app" ]; then
    echo "FAILED: HANDOFF_NO_APP=1 installed the app" >&2
    exit 1
  fi
  echo "$said" | grep -x "Did not install the Handoff app, because HANDOFF_NO_APP is set." >/dev/null
  echo "$said" | grep "It opens the relay's page in this machine's browser" >/dev/null
  HOME="$work/home8" HANDOFF_DOWNLOAD_BASE="file://$work/release-app" sh install.sh >/dev/null
  test -e "$work/home8/Applications/Handoff.app/Contents/MacOS/Handoff"
  said=$(HOME="$work/home8" HANDOFF_NO_APP=yes HANDOFF_DOWNLOAD_BASE="file://$work/release-app" sh install.sh)
  if [ -e "$work/home8/Applications/Handoff.app" ]; then
    echo "FAILED: HANDOFF_NO_APP left the app of an earlier install" >&2
    exit 1
  fi
  echo "$said" | grep -x "Removed the Handoff app from .*, because HANDOFF_NO_APP is set." >/dev/null
  echo "ok: HANDOFF_NO_APP installs the client without the app and removes an earlier one, and without it the app comes too"
fi

for folder in .claude/skills .agents/skills; do
  cmp -s skill/SKILL.md "$work/home/$folder/handoff/SKILL.md"
  for name in create-channel-here connect-to-channel; do cmp -s "skill/$name.SKILL.md" "$work/home/$folder/$name/SKILL.md"; done
done
# The installer keeps the checked skills, which the client gives to a program that gets an agent later (rule A-20).
for file in SKILL.md create-channel-here.SKILL.md connect-to-channel.SKILL.md; do cmp -s "skill/$file" "$work/home/.handoff/$file"; done
if [ -e "$work/home/.hermes" ]; then
  echo "FAILED: a skill folder was made for a program that is not on the machine" >&2
  exit 1
fi
echo "ok: the client and the three skills were installed for both programs, and the installer kept the skills"

# The skill goes where each program that is present reads it, and nowhere else.
HOME="$work/home3" HANDOFF_DOWNLOAD_BASE="file://$work/release" sh install.sh >/dev/null
cmp -s skill/SKILL.md "$work/home3/.agents/skills/handoff/SKILL.md"
cmp -s skill/SKILL.md "$work/home3/.hermes/skills/handoff/SKILL.md"
HOME="$work/home4" HANDOFF_DOWNLOAD_BASE="file://$work/release" sh install.sh >/dev/null
cmp -s skill/SKILL.md "$work/home4/.agents/skills/handoff/SKILL.md"
if [ -e "$work/home3/.claude" ] || [ -e "$work/home4/.claude" ] || [ -e "$work/home4/.hermes" ]; then
  echo "FAILED: a skill folder was made for a program that is not on the machine" >&2
  exit 1
fi
HOME="$work/home5" HANDOFF_DOWNLOAD_BASE="file://$work/release" sh install.sh | grep -q "so no skill was installed"
echo "ok: Grok, Muse and Hermes get the skill where they read it, and a machine with none gets only the client"
# --harness names the program that runs the installer, whose skill is installed even when its
# folder is not there yet, as on a computer that an AI such as Grok runs on.
mkdir -p "$work/home9"
said=$(HOME="$work/home9" HANDOFF_DOWNLOAD_BASE="file://$work/release" sh install.sh --harness grok)
if [ ! -e "$work/home9/.agents/skills/handoff/SKILL.md" ] || [ -e "$work/home9/.claude/skills" ]; then
  echo "FAILED: --harness grok did not install the skill where Grok reads it, alone" >&2
  exit 1
fi
echo "$said" | grep -q "^  $work/home9/.handoff/bin/handoff setup"
echo "ok: --harness installs the skill of the program that runs the installer"
# An invite that is not one, a name that is not one, or an argument that the installer does not
# take, is refused before anything is downloaded.
token="hi_AAAAAAAAAAAAAAAAAAAAAA.0123456789ABCDEF"
for wrong in "--join letmein" "--join hi_AAAAAAAAAAAAAAAAAAAAAA" "--join hi_AAAAAAAAAAAAAAAAAAAAAA.0123456789abcdef" "--join hi_AAAAAAAAAAAAAAAAAAAAAA.0123456789ABCDEI" \
  "--harness clippy" "--yes" "--join $token --ai-name Grok" "--join $token --computer-name -box" "--join $token --computer-name box_1" \
  "--join $token --ai-name abcdefghijklmnopqrstuvwxy" "--ai-name grok"; do
  # shellcheck disable=SC2086
  if HOME="$work/home10" HANDOFF_DOWNLOAD_BASE="file://$work/release" sh install.sh $wrong 2>/dev/null || [ -e "$work/home10/.handoff" ]; then
    echo "FAILED: the installer took $wrong" >&2
    exit 1
  fi
done
echo "ok: the installer refuses an invite or a name that is not one, and arguments it does not take"

# The installer passes the line's token to setup, and its names: --ai-name as --agent and
# --computer-name as --device. A stand-in client says what it was run with.
mkdir -p "$work/release-args" "$work/home12"
printf '#!/bin/sh\ncase "$1" in version) echo 0.0.0-check ;; *) echo "handoff was run with: $*" ;; esac\n' > "$work/release-args/$asset"
cp skill/SKILL.md "$work/release-args/"
(cd "$work/release-args" && sha256 * > checksums.txt)
said=$(HOME="$work/home12" HANDOFF_RELAY="" HANDOFF_SIGN_IN_RELAY="" HANDOFF_DOWNLOAD_BASE="file://$work/release-args" sh install.sh --join "$token" --harness grok --ai-name grok-vm --computer-name box)
if ! echo "$said" | grep -F "handoff was run with: setup --invite $token --harness grok --agent grok-vm --device box" >/dev/null; then
  echo "$said" >&2
  echo "FAILED: the installer did not pass the line's names to setup" >&2
  exit 1
fi
said=$(HOME="$work/home13" HANDOFF_RELAY="" HANDOFF_SIGN_IN_RELAY="" HANDOFF_DOWNLOAD_BASE="file://$work/release-args" sh install.sh --join "$token" --harness codex)
echo "$said" | grep -F "handoff was run with: setup --invite $token --harness codex" >/dev/null
if echo "$said" | grep -E -- "--agent|--device" >/dev/null; then
  echo "FAILED: the installer named what joins when the line names nothing" >&2
  exit 1
fi
echo "ok: the installer takes the line's invite, and passes --ai-name and --computer-name to setup as --agent and --device"

# The line pasted into two AIs at once runs two installs into one home. One waits for the other.
mkdir -p "$work/home11"
HOME="$work/home11" HANDOFF_DOWNLOAD_BASE="file://$work/release" sh install.sh --harness claude > "$work/first.log" 2>&1 &
first=$!
HOME="$work/home11" HANDOFF_DOWNLOAD_BASE="file://$work/release" sh install.sh --harness codex > "$work/second.log" 2>&1 &
second=$!
finished=yes
wait "$first" || finished=""
wait "$second" || finished=""
if [ -z "$finished" ]; then
  cat "$work/first.log" "$work/second.log" >&2
  echo "FAILED: two installs at once into one home did not both finish" >&2
  exit 1
fi
"$work/home11/.handoff/bin/handoff" version >/dev/null
cmp -s skill/SKILL.md "$work/home11/.claude/skills/handoff/SKILL.md"
cmp -s skill/SKILL.md "$work/home11/.agents/skills/handoff/SKILL.md"
echo "ok: two installs at once into one home both finish"

# A file that does not match the release's checksums installs nothing.
echo tampered >> "$work/release/$asset"
if HOME="$work/home2" HANDOFF_DOWNLOAD_BASE="file://$work/release" sh install.sh 2>/dev/null; then
  echo "FAILED: a tampered binary was installed" >&2
  exit 1
fi
if [ -e "$work/home2/.handoff/bin/handoff" ] || [ -e "$work/home2/.handoff/SKILL.md" ] || [ -e "$work/home2/.claude/skills/handoff/SKILL.md" ]; then
  echo "FAILED: a refused install left files behind" >&2
  exit 1
fi
echo "ok: a tampered binary was refused and nothing was installed"

