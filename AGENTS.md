# For agents working in this repository

## Nothing may appear on the person's screen

The person works on this Mac while you do. Do not open a window, a menu bar item, or a browser on it.

- **Never start the Handoff macOS app here.** Not by running it, and not through a test. `test/app.test.ts` starts the real app, so it is skipped unless `HANDOFF_APP_TESTS=1` is set. Do not set it on a person's machine. The "Handoff app (macOS)" job in CI sets it, and that is where those tests run. To check a change to `app/`, push and read that job. On dcSpark's own Mac, which may be a person's too, that job runs them only when the repository variable `HANDOFF_APP_TESTS_ON_OWN_MAC` is `yes`. Without it the job builds the app and warns that its tests did not run.
- **A browser is headless Chrome, always.** For example `chrome --headless=new --remote-debugging-port=<port>`, driven over the DevTools protocol. Do not use a browser with a window, a browser pane, or a preview.
- Building the app (`sh build-app.sh`) opens nothing and is fine. Starting what it built is not.
- When you run the tests, a plain `node --test 'test/**/*.test.ts'` is safe: the app tests skip themselves.

## Tests never touch the real setup

Use a temp directory for `HOME` and `HANDOFF_HOME`. Never read or write the real `~/.handoff`. Never contact the deployed relay from a test or a repro.

## Comments

When a comment explains surprising behavior in code we own, first try a clearer name, type, or function boundary. Delete narration, section banners, commented-out code, and explanations made redundant by the change.

Keep license notices, tool directives, and comments consumed as data. For example, the archived model documentation reads invariant descriptions from TLA+ comments. Keep public API contracts and short explanations of external constraints that a reader could miss. Name the platform, protocol, or dependency that imposes the constraint and link to the relevant issue or specification when it explains why.

Treat a lint or TypeScript suppression as a finding. Fix the underlying type or behavior when the rule protects correctness or safety. Keep a narrow suppression only for a demonstrable false positive or a style-only exception. When a comment says “do not remove,” trace what depends on it and use a type, test, or runtime check when the project can enforce the requirement.
