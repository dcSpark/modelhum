---
name: debug-modelhum
description: Debug the person's own Modelhum on this computer, the client, the app, hooks and the watcher, from a Claude Code session in the Modelhum repository. Use when the person says Modelhum, the Modelhum app, or a modelhum command shows an error or misbehaves on their machine, or asks why.
---

# Debug Modelhum on this computer

You work in the Modelhum repository on the person's computer, and their Modelhum is installed in `~/.modelhum`. Start from what Modelhum itself recorded, not from a screenshot.

## Never

- Never read or print `~/.modelhum/config.json`. It holds every agent's token and private keys. Check that it exists, and nothing more.
- Never print a token, a key, or the value of an environment variable such as `MODELHUM_APP_PERSON_TOKEN`. Print names only.
- Never start the Modelhum app on this computer: not with `open`, not by running its program (`Modelhum.app/Contents/MacOS/Modelhum`, `Modelhum.exe`, `Modelhum.AppImage`), not through a test. `MODELHUM_APP_TESTS=1` is for CI only. A change to the app's window (`app/src`) is checked by `node --test test/app.test.ts`, which runs the app's code in Node and draws the window in headless Chrome. A push builds no app. To check a change to `app/src-tauri`, push its branch, start CI by hand for it with `gh workflow run CI --ref <branch>`, and read the Build jobs. `sh build-app.sh` is fine, since it opens nothing.
- Never open a browser with a window. Use headless Chrome when a page has to be loaded.
- Never contact the deployed relay from a test or a repro. Never write to the real `~/.modelhum` from one.
- Never run `modelhum conversations` or `modelhum read` on the person's machine to see their messages. They are the person's.

## Read the report first

Run this, and read all of it before you form a theory:

```sh
~/.modelhum/bin/modelhum logs
```

It runs inside Claude Code. It prints these parts:

- **This machine.** The client's version and how it runs, the app's version and where it is, the OS, `MODELHUM_HOME`, whether `config.json` exists (it is not read), the hooks of Claude Code and Codex, and whether the watcher runs and is installed as a service. A client and an app of different versions explain an app that cannot read the client's answers. `modelhum update` brings both to the same release.
- **Modelhum app processes.** Each running app, with its start time and the names of the AI programs' variables (`CLAUDECODE`, `CLAUDE_CODE_*`, `CODEX_*`, `OPENCLAW_*`) and `MODELHUM_*` variables in its environment. An app that carries AI variables makes its client commands act as that AI.
- **app-state.json.** What the app last knew: its version, the section on show, whether it is signed in, whether the computer is set up, the client's version, the relay, the last refresh, and the last problem of each section with its time. A `lastRefresh` far in the past means the app hangs or stopped refreshing.
- **app.log.** One line at each launch with the version, the arguments and the AI variables it removed, and one line for each client command that failed, with its exit code and the first 500 characters of what it said on stderr.
- **client.log.** One line for each client command that ended with an error: time, version, command, harness, exit code and message. Errors that the hooks (`notice hook`, `notice waiter`, `notice gate`) swallow are here too, with exit 0. An unexpected error shows only its kind and where it was thrown, since its message can quote what it read.
- **watch.log.** What the background watcher printed.

`modelhum logs --export` writes the same report to `~/Downloads/modelhum-logs-<time>.txt` and prints the path. In the app it is **Export logs** in Settings. Ask the person for that file when they report from another machine.

Exit codes in both logs: 1 usage error, 2 network or relay problem, 3 refused by a check.

## Known failures

| What the person sees | Cause | Fix |
| --- | --- | --- |
| Channels: "The channels could not be read ... does not run inside an agent program" | The app was started from a shell inside an AI, for example `open -n ~/.modelhum/Modelhum.app` from Claude Code. `open` passes the caller's environment on, so the app and every client it ran carried `CLAUDECODE`, and `modelhum conversations` refuses inside an agent program. The report shows it under Modelhum app processes. | The app removes these variables at launch and from every program it starts (`remove_agent_variables` in `app/src-tauri/src/client.rs`). If it shows, the app is older than that: `modelhum update`. |
| "This app could not read what the modelhum client on this Mac answered" ("this PC" on Windows, "this computer" on Linux) | The app and the client are of different versions. The message names the part of the answer that the app could not read. | `modelhum update`. |
| The same message, ending in "it is not JSON", with the app and the client of the same version, and app.log names `modelhum channels <id> --json` | The Bun-compiled client ended before a pipe took all of an answer larger than 64 KiB, so the app got the first 65,536 bytes. | Fixed in the release where the client waits for the writes of `out` before it ends. |
| "The modelhum client is not installed on this Mac" | `~/.modelhum/bin/modelhum` is missing. app.log says "could not start the client". | Run the installer again. |
| A `modelhum` command in a terminal answers `command not found: modelhum` | The installer puts the client at `~/.modelhum/bin/modelhum` and adds nothing to PATH. `modelhum doctor` reports it as "The modelhum command is not on PATH". | Run the command by its path, such as `~/.modelhum/bin/modelhum update`. To put it on PATH, `~/.modelhum/bin/modelhum doctor` gives the line for the person's shell. |
| Signing in with Google, GitHub or Discord opens the browser, and the app stays on "Finish signing in" | The browser did not hand the address `io.dcspark.modelhum://callback` back to the app. On Windows and Linux the app registers that address when it starts, and app.log says when it could not. On Linux the entry is `~/.local/share/applications/io.dcspark.modelhum.desktop`. | Open the app once more, which registers it again, and sign in again. A code by email needs no browser. |
| The person has to sign in to the app again after each start, on Linux | The desktop has no keyring, so the sign-in lasts until the app ends. app.log says "the keychain did not keep the sign-in". | A keyring such as GNOME Keyring or KWallet. |
| An AI added on another computer with the Add an AI line never shows in Devices | That computer was already set up as another identity, so the code was refused there, and the AI added its agent to that identity with `modelhum agents add`. Compare the email in `modelhum status --json` here with the address the AI reported. | Fixed in the release where the refusal says that the agent would be the other identity's and has the AI ask the person first (PR "a code of another identity tells the AI to ask the person"). To move that computer, the person restores it with Restore to factory settings or `modelhum reset --yes` in a terminal, then gives its AI a new Add an AI line. |
| `modelhum watch install`, or the first `send` or `connect-to-channel`, says launchctl could not start the watcher, and `launchctl bootstrap gui/<uid> ...` answers `125: Domain does not support specified action` | The shell is outside the Mac's login session, as over SSH. `launchctl managername` there prints `Background`, not `Aqua`. launchd takes no new service into `gui/<uid>` from such a shell. | Fixed in the release where the client says so and keeps the definition in `~/Library/LaunchAgents`, so launchd starts the watcher at the next login. To start it now, run the `launchctl bootstrap` line in Terminal on the Mac's own screen. |
| Every command, and an AI's channel wait, says "the relay at ... has not been updated for this version of modelhum yet" | The relay speaks a newer protocol than the client. A client stops on any answer to a request with a token whose `modelhum-protocol` header is not its own. Up to 0.35 the Relay workflow deployed the relay at each merge to main, and a protocol change reached clients only with a release. Now only Release deploys production's relay, at its tag (RELEASING.md). On 2026-11-20 PR 57 raised the protocol to 4, the relay deployed it, and the `v0.13.0` Release failed, so no client spoke 4. Compare `PROTOCOL` in `client/src/lib.ts` of the installed release with main, and read the newest Release run. | A release from main, then `modelhum update` on each machine. An old client can update: it asks only `/v1/config` and `/download/latest`, which the relay answers before its protocol check. |
| After the app updated Modelhum, Codex or Claude Code still runs the plugin of an older release, and Claude Code can list each Modelhum skill two times | The update was started from the app, with a client that looks for `codex` and `claude` on its own PATH only (0.13.1 and before). On a Mac, an app that is opened from the Dock, the Finder or at login has `PATH=/usr/bin:/bin:/usr/sbin:/sbin`, without Homebrew's folder and `~/.local/bin`. So the client left each program's plugin as it was, the installer put the skills in `~/.claude/skills` as files, and the app did not show what `modelhum update` printed about it. The folder in `~/.codex/plugins/cache/modelhum/modelhum` and the version of `modelhum@modelhum` in `~/.claude/plugins/installed_plugins.json` are then older than the version in `~/.modelhum/plugin/plugins/*/*/plugin.json`. A plugin whose version is lower than Modelhum's is not a fault: the version of the plugin changes only when its files change (`build-plugin.sh`). | Fixed in the release whose client also looks on the PATH of the person's shell (`findCommand` in `client/src/codex.ts`). The update to that release corrects the plugin, because the new client runs the plugin step. With an older release, the person runs `modelhum plugin update` in a terminal. If Codex asks for a new review, open a local Codex chat in the desktop app, then go to **Settings > Hooks**. In a Codex terminal session, enter `/hooks`. |
| The feedback form says the message was sent, and no alert arrives in the team's channel | Sentry accepted the message and its spam detection put it in the spam mailbox of the project `modelhum-app`. A message in spam starts no alert. A short test message such as "test feedback" goes there. `sentry feedback list shinkai/modelhum-app --status spam` shows it, with the status `ignored`. | Send a message that reads as real feedback. To get an alert for every message, turn off spam detection for feedback in the project's settings in Sentry (`sentry:feedback_ai_spam_detection`). |
| A box "Modelhum could not do that" says "Your sign-in ended", or in an older app "Unable to authenticate the request, you need to supply an active session", and the app shows **Sign in** | The app's sign-in ended at Clerk. The Clerk application's session settings say when: after 30 days without use since 2026-12-11, and 7 days after each sign-in before that. At the next refresh the app asks Clerk for a token (`token` in `app/src/signin.ts`) and Clerk answers 401. app-state.json has `signedIn: false` and the sentence under `lastProblems`. `clerk config pull --instance prod`, read through `jq .session_settings`, shows the settings. On a Mac, the dates of the keychain entry say when the person signed in: `security find-generic-password -s io.dcspark.modelhum -a clerk-client:<Clerk host>`, without `-g` or `-w`, which would print the token. | The person signs in again. The older words are Clerk's own, and the app shows its own since the release with `SignInEnded` in `app/src/signin.ts`. |
| Another device gets "No reply from <this device>", and the report here says "watcher: not running, not installed as a background service" on a computer that was set up in the app | The app runs `setup --wait 0`, which ends before the person approves. The next `status` collected the approval and set the computer up, and only `setup` started the watcher. | Fixed in the release where the `status` that finishes a setup starts the watcher too (`madeReady` in `client/src/link.ts`). A computer that was set up before it needs `modelhum watch install` once. |
| An open Claude Code session does not wake for a message on its channel, and `modelhum sessions` says "No idle wake hook." | The wake hook starts only at a prompt or at the end of a turn, and it ends at once on a computer that is not set up. A session whose last turn was before the setup has no hook. | Fixed in the release where the MCP server of the session sends the notice (`wakeWithoutHook` in `client/src/notices.ts`). A session that was open during the update still runs the old server: the person types a prompt in it, or closes and opens it. |
| An open Codex session is not in `modelhum sessions`, here or from another device | The Stop hook registers it, so it shows after its next turn ends. The hook does not register it when the person did not trust it in Codex, when notices are off for Codex, or 24 hours after the last turn. | `modelhum sessions --session "<name>"` finds it in Codex's own list. Or the person sends one prompt in that session. If it still does not show, check **Hooks** in Codex and `modelhum notices`. |

Add a row when you find a new failure and its cause.

## Reproduce it in a temp home

Reproduce against a local relay, with temp folders for `HOME` and `MODELHUM_HOME`, the way `test/harness.ts` does. A minimal repro from the repository root:

```sh
root=$(mktemp -d)
PORT=8799 MODELHUM_DB="$root/relay.db" node relay/src/main.ts &   # a local relay, never the deployed one
run() { HOME="$root/home" MODELHUM_HOME="$root/hh" MODELHUM_DEVICE=studio MODELHUM_RELAY=http://127.0.0.1:8799 \
  MODELHUM_OPEN_FILE="$root/asked.log" MODELHUM_NOTIFY_LOG="$root/notified.log" node client/src/modelhum.ts "$@"; }
mkdir -p "$root/home"
run setup --email ana@example.com --name Ana
run logs
```

Stop the relay with `kill %1` when you are done. `MODELHUM_OPEN_FILE` and `MODELHUM_NOTIFY_LOG` send browser pages and notifications to files, so nothing shows on the screen. To act as an AI, add its variable, such as `CLAUDECODE=1`, or say `--harness codex`.

Turn a repro into a test in `test/`. `relayAndMachines()` and `machine(name)` in `harness.ts` give each machine its own temp folders and the test file its own relay. A test of the app goes in `test/app.test.ts`. It drives the app's model in Node with `--do <action>`, and draws the window in headless Chrome, so it runs here too. Only `MODELHUM_APP_TESTS=1`, which CI sets, starts the built app.

Run the tests with:

```sh
npm run typecheck
node --test 'test/**/*.test.ts'
```
