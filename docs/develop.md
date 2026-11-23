# Develop

You need Node 26. Building the client binary needs [Bun](https://bun.sh) 1.4.4, which builds it for all six targets from any of them. Building the app needs Bun too, for its window, and [Rust](https://rustup.rs) 1.90 or later, for the program around it. The app is built on the system it is for. On Linux that takes the libraries that [Tauri names](https://tauri.app/start/prerequisites/), and `libdbus-1-dev` for the keychain.

```bash
npm install
```

```bash
npm test
```

```bash
npm run relay
```

```bash
npm run build:client
```

```bash
npm run build:app
```

`sh build-client.sh <target> <file>` builds the client for one of `darwin-arm64`, `darwin-x64`, `linux-arm64`, `linux-x64`, `windows-arm64` and `windows-x64`. `sh build-app.sh [arm64|x64]` builds the app for this system, into `dist`: `Handoff.app` on macOS, `Handoff.AppImage` on Linux, and `Handoff.exe` on Windows, where it runs in Git Bash.

`npm run relay` starts a relay on `http://localhost:8787`, which is the default relay of a client built without `HANDOFF_DEFAULT_RELAY`. To try two people on one machine, give each a state folder with `HANDOFF_HOME`. `HANDOFF_DEVICE` stands in for the computer's name, so that two folders are two devices:

```bash
HANDOFF_HOME=/tmp/ana HANDOFF_DEVICE=studio node client/src/handoff.ts setup --email ana@example.com
```

To try two agents of one person on one machine, say which program each command runs in:

```bash
HANDOFF_HARNESS=codex node client/src/handoff.ts agents add
```

`HANDOFF_BIN=$PWD/dist/handoff node --test test/client.test.ts test/notices.test.ts` runs the end-to-end tests against a built binary, and `sh test/install-check.sh dist/handoff` checks the installer. On Windows, `test/install-check.ps1` checks `install.ps1`. Tests send desktop notifications to a file, so nothing pops up while they run.

The app's window asks everything of the program around it through one interface ([app/src/backend.ts](../app/src/backend.ts)). In the app that is the Rust side. The tests put a stand-in there, which runs the real client and asks the tests' relay ([test/app-backend.ts](../test/app-backend.ts)), so the app is checked without the app:

- `npm test` runs the app's model in Node. `Handoff --do <action>` does what a button does and prints what the app then knows ([app/src/perform.ts](../app/src/perform.ts)), and [test/app.test.ts](../test/app.test.ts) runs the same code. It opens nothing and needs no build.
- With the window built (`npm run build` in `app`) and Chrome on the machine, the same tests draw the window in headless Chrome and check each section. With `HANDOFF_SCREENSHOTS=<folder>` they save a picture of each step of the setup there. `node test/app-fixture.ts --pictures <folder>` draws the window with a small example, which is how the pictures in [app/screens](../app/screens) are made.
- With `HANDOFF_APP_TESTS=1`, the tests start the built app itself, with `--do`. That checks the Rust side and the web view of each system, and it puts the app's item in the tray, so only CI sets it. `Handoff --notify <text>` is the mode the watcher uses: it shows a notification as the app and ends, without the window or the tray. Under test it writes the text to the tests' file instead.

No run with `--do` uses the person's own sign-in, and the app uses that sign-in only at the relay it was built for, because an agent can change the relay address in `~/.handoff/config.json`. The tests stand in for Clerk with a signing key of their own ([test/fake-clerk.ts](../test/fake-clerk.ts)) and, for the app's sign-in screen, with a stand-in for the part of Clerk's API that the app uses. That checks the app's own steps, and not Clerk: a real sign-in is a person's to make.

On macOS the app's signature decides two things. Without `HANDOFF_SIGNING_IDENTITY`, [build-app.sh](../build-app.sh) signs the app locally. That is enough to run and test it, but macOS warns about a locally signed app that came through a browser. With `HANDOFF_SIGNING_IDENTITY` set to a Developer ID Application certificate in the keychain, the app is signed for distribution, and [notarize.sh](../notarize.sh) has Apple notarize it and attaches Apple's ticket. Both kinds of build use the hardened runtime, so the app that is tested behaves like the one that is released. [build-client.sh](../build-client.sh) signs the macOS client the same way, with the entitlement in [client/entitlements.plist](../client/entitlements.plist) that Bun's JavaScript engine needs under the hardened runtime, and notarize.sh has Apple notarize it with the app. A single program cannot carry Apple's ticket, so macOS gets it from Apple the first time it checks a downloaded client. The programs for Windows are not signed.

The app keeps the sign-in in the system's keychain. On macOS that ties an entry to the program that made it. Each locally signed build is a new program to the keychain, so macOS asks for permission again after a rebuild or an update. For a development build, `HANDOFF_KEYCHAIN_SERVICE=<any name>` makes the app use a fresh entry instead. Builds signed with the same Developer ID are the same program to the keychain, so an update does not ask.

The icons in the window come from the design system's icon file through [app/scripts/import-icons.py](../app/scripts/import-icons.py). The marks of the AI programs under **Works with** in Add an AI come from LobeHub's icon set (`@lobehub/icons-static-svg`, MIT licence) through [app/scripts/import-program-icons.py](../app/scripts/import-program-icons.py). The app's own icon, which also shows on its notifications, and its mark in the tray are drawn in [app/icon.svg](../app/icon.svg) and [app/tray.svg](../app/tray.svg), and `npm run icons` in `app` makes the files of each system from them.

## CI/CD

Five GitHub Actions workflows live in [.github/workflows](../.github/workflows):

- **CI** runs on every push and pull request, on dcSpark's own runners: typecheck, all tests, the app's window drawn in headless Chrome, the models, and, when a change touches them, a build of the client and the app for each system. A pull request builds macOS on arm64 and Linux on x64. On `main`, and when started by hand with `gh workflow run CI --ref main`, it builds macOS, Linux and Windows on arm64 and x64, signs the macOS app and client with the Developer ID and has Apple notarize them, when the Apple secrets below are set, and signs the Windows app and client with dcSpark's EV certificate, when `EV_CODE_SIGNING_CERTIFICATE` is set. That checks signing before a release needs it. The run keeps the clients and the packed apps as downloads for a week.
- **Build** is what CI and Release call for those builds. The macOS app is built on dcSpark's Mac. The Linux app is built on a Linux runner of each processor, inside the container of [app/build/Dockerfile](../app/build/Dockerfile), so that nothing it needs is installed on a machine that a person also works on. The repository goes into the container with `docker cp`, so this also works on a runner that is itself a container. Each runner runs the end-to-end tests against the client it can run (in a release), starts the built app for its tests where nobody sees it (in the container on Linux, and on the Mac only when the variable `HANDOFF_APP_TESTS_ON_OWN_MAC` is `yes`), and checks the installer of that system. What can be kept between builds is kept where they run: on the Mac the Rust toolchain, cargo's downloads and builds, and npm's cache in the runner's tool folder; for the container its image, and cargo's downloads and builds, npm's cache and Tauri's tools in the Docker volume `handoff-build-cache`. The Windows app is built on a Linux runner in the same container, with [cargo-xwin](https://github.com/rust-cross/cargo-xwin): `sh app/build/container.sh windows-x64` (or `windows-arm64`) builds it on any machine with Docker, as `sh app/build/container.sh linux-x64` builds the Linux app. Nothing runs the Windows programs in CI, because there is no Windows machine.
- **Relay** runs when the relay or the client changes on `main`. It runs the end-to-end tests against the relay on Cloudflare's local Workers runtime and deploys the relay to Cloudflare Workers. It also builds the container image, checks that it answers, and publishes it to `ghcr.io/dcspark/handoff-relay`.
- **Release** runs on a tag such as `v0.1.0`: it builds the client and the app for macOS, Linux and Windows, each on arm64 and x64, and publishes a GitHub release with the clients, the apps, the skills, the two installers, and their checksums. With the Apple secrets set, the macOS app and client are signed with the Developer ID and notarized. Without them they are signed locally and the run says so. With `EV_CODE_SIGNING_CERTIFICATE` set, the Windows app and client are signed with dcSpark's EV certificate. Without it they are not signed and the run says so. If a tag's run does not start, the same workflow can be started by hand for that tag: `gh workflow run Release --ref main -f tag=v0.3.0`.
- **Downloads** puts a published release's files on Cloudflare R2, where the relay serves them. Release runs it after publishing. It can be started by hand for a release that already exists: `gh workflow run Downloads --ref main -f tag=v0.4.0`.

Repository settings the workflows read:

| Setting | Kind | Used for |
| --- | --- | --- |
| `CLOUDFLARE_API_TOKEN` | Secret | Deploying the relay and putting releases on R2. A token with the "Edit Cloudflare Workers" template is enough, because it includes "Workers R2 Storage: Edit" |
| `CLOUDFLARE_ACCOUNT_ID` | Secret | The Cloudflare account to deploy to |
| `HANDOFF_JOIN_CODE` | Secret, optional | The code people need at `handoff setup` |
| `APPLE_CERTIFICATE` | Secret, optional | The Developer ID Application certificate with its private key, a `.p12` file, in base64. Setting it switches signing and notarization on |
| `APPLE_CERTIFICATE_PASSWORD` | Secret, with the certificate | The password of the `.p12` file |
| `APPLE_SIGNING_IDENTITY` | Secret, optional | The identity to sign with, such as `Developer ID Application: Example Inc (ABCDE12345)`. Without it, the Developer ID identity in the certificate is used |
| `APPLE_ID` | Secret, with the certificate | The Apple ID that asks Apple to notarize |
| `APPLE_PASSWORD` | Secret, with the certificate | An app-specific password of that Apple ID |
| `APPLE_TEAM_ID` | Secret, with the certificate | The developer team's ID |
| `EV_CODE_SIGNING_CERTIFICATE` | Secret, optional | dcSpark's EV code-signing certificate, in PEM. Its private key is in Google Cloud KMS, not here. Setting it switches Windows signing on |
| `HANDOFF_RELAY_URL` | Variable | The relay's public address. A release builds it into the binaries as the default relay, so set it before tagging |
| `HANDOFF_CLERK_PUBLISHABLE_KEY` | Variable, optional | Switches sign-in on at the next relay deploy. Set it only once the Clerk application is ready, because from then on accounts are only made by signing in |
| `HANDOFF_APP_TESTS_ON_OWN_MAC` | Variable, optional | `yes` runs the app's tests, which start the built app, on dcSpark's Mac. Without it the Mac builds the app and says that its tests did not run |

Until the two Cloudflare secrets exist, the Relay workflow tests everything and skips the deploy with a notice.

The Apple secrets have the names that dcSpark's other apps use, so the same values work here. They sign and notarize the macOS client too, so macOS also opens a client that came through a browser. The Windows app and client are signed as dcSpark's other Windows apps are, with the same certificate and the same secret name. Its private key is the key `EVCodeSigning` in Google Cloud KMS (project `shinkai-412316`, key ring `shinkai-apps`), which signs each file's digest and never gives the key out. The job signs in to Google Cloud with its own GitHub token, through the workload identity provider `shinkai-apps` and the service account `github-ksm-ev-code-signing`, so the repository holds no Google key. [jsign](https://github.com/ebourg/jsign) signs and has GlobalSign timestamp the signature, so it stays valid after the certificate expires.

A deploy shows at the relay's address at once. The relay's Durable Objects take the new code when it is deployed (`code_update_strategy` in `relay/wrangler.jsonc`), because the new Worker can call methods that an object's old code does not have. Cloudflare's default lets an active object keep its old code for up to five minutes, and on a twin of the relay that made each agent's request fail for those five minutes. A request that is in flight at the deploy can fail, and a watcher's socket closes and opens again. `curl <relay address>/healthz` shows which commit is running.
