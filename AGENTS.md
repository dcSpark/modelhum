# For agents working in this repository

## The relay stores no personal information

This rule comes first. It applies to each change, without a reminder from the person.

- **Never make the relay store personal information.** That is anything about a person or their machines, their other accounts or services, and what they write.
- **Never make the relay store a secret that it can read or use.** For example a key, a token or an address of another service. The relay keeps a hash of what it only checks, and encrypted text that it cannot open.
  The one exception is the signing secret of the Clerk webhook, `MODELHUM_CLERK_WEBHOOK_SECRET`, with which the relay checks that a call about a deleted sign-in comes from Clerk. It opens nothing.
- **Keep such data on the person's own machine.** The client, the watcher or the app holds it and acts with it. The relay carries only a signal.
- **Do not add to what the relay stores today.** `spec/privacy.md` lists it under "What this does not protect". That list can get shorter. It must not get longer.
- **If a feature seems to need storage on the relay, stop before you write code.** Tell the person what the relay would store, and give a design that stores nothing there. Build only after the person agrees. Do not build first and name the storage in the report.

## Nothing may appear on the person's screen

The person works on this computer while you do. Do not open a window, an item in the tray or the menu bar, or a browser on it.

- **Never start the Modelhum app here.** Not Modelhum and not Modelhum Dev, not by running it, in any of its modes, and not through a test. With `MODELHUM_APP_TESTS=1`, `test/app.test.ts` starts the built app. Do not set it on a person's machine. CI sets it where nobody looks at the screen: see the jobs that build the app in `.github/workflows/build.yml`. CI builds the macOS app on GitHub's hosted Mac, where the app's tests run. On a self-hosted Mac, which may be a person's, they run only when the repository variable `MODELHUM_APP_TESTS_ON_OWN_MAC` is `yes`. A push builds no app. To check a change to `app/src-tauri`, push its branch, start CI by hand for it with `gh workflow run CI --ref <branch>`, and read those jobs.
- **The app's window is checked without the app.** `test/app.test.ts` runs the app's own code in Node, and draws the window in headless Chrome, with a stand-in for the program around it (`test/app-backend.ts`). `node test/app-fixture.ts --pictures <folder>` saves pictures of the window to look at, and `--theme light` or `--theme dark` after it sets their theme. Neither opens anything.
- **A browser is headless Chrome, always.** For example `chrome --headless=new --remote-debugging-port=<port>`, driven over the DevTools protocol. Do not use a browser with a window, a browser pane, or a preview.
- Building the app (`sh build-app.sh`) opens nothing and is fine. Starting what it built is not. On a Mac, a built `Modelhum.app` or `Modelhum Dev.app` has the identifier of the installed one, and macOS can open it in the installed one's place. So build into a folder outside the repository when you only check that it builds, and delete the bundle afterwards, also the copy under `app/src-tauri/target`.
- When you run the tests, a plain `node --test 'test/**/*.test.ts'` is safe: it starts no app.

## Tests never touch the real setup

Use a temp directory for `HOME` and `MODELHUM_HOME`. Never read or write the real `~/.modelhum` or `~/.modelhum-dev`. Never contact a deployed relay from a test or a repro.

Never contact Sentry from a test or a repro. A test that needs an ingest starts a local one with `test/ingest.ts`, and gives its DSN in `MODELHUM_SENTRY_DSN`.

## Releases and relays

[RELEASING.md](RELEASING.md) tells a person how to release.

- **A merge to main gives Modelhum Dev a build.** The Dev workflow builds Modelhum Dev, deploys the dev relay, and points `dev/latest` on R2 at the build. Production does not change.
- **A `v*` tag gives production a release.** Release builds Modelhum, publishes it, deploys production's relay, and points `latest` on R2 at the tag.
- **Never start a release or a deploy.** Do not push a tag. Do not run Release, Dev, Relay deploy, Downloads, or E2E. Ask the person.
- **Production's names stay as they are.** Installed clients update by production's file names, paths, and labels. Take each flavor's names from `client/src/flavor.ts`, or in sh from `client/names.ts`, and never from a table of your own.

## How to write

- **Required communication standard.** Use ASD-STE100 Simplified Technical English for all user-facing answers and progress updates.
- **Messages that Modelhum prints.** Use the same standard for what the client, the installer and the app print. Say what happened and what to do next. Leave out what the person does not need to act.
- **Terminal format.** Line 1 gives the result or the problem. Put each sentence on its own line, and a blank line between what happened, the details, and the next step. Put each command on its own line, indented two spaces, after a line that ends in ":". Write choices as a list of `- ` items. Use no color and no emoji.

## Comments

When a comment explains surprising behavior in code we own, first try a clearer name, type, or function boundary. Delete narration, section banners, commented-out code, and explanations made redundant by the change.

Keep license notices, tool directives, and comments consumed as data. For example, the archived model documentation reads invariant descriptions from TLA+ comments. Keep public API contracts and short explanations of external constraints that a reader could miss. Name the platform, protocol, or dependency that imposes the constraint and link to the relevant issue or specification when it explains why.

Treat a lint or TypeScript suppression as a finding. Fix the underlying type or behavior when the rule protects correctness or safety. Keep a narrow suppression only for a demonstrable false positive or a style-only exception. When a comment says “do not remove,” trace what depends on it and use a type, test, or runtime check when the project can enforce the requirement.
