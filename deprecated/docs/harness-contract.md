# Harness contract

The CLI, the relay, and the Docker harness agree on the points below. Change this file first when one of them has to change.

## Machines

Each simulated machine is a container built from `harness/machine.Dockerfile`. It has two OS users with no sudo.

- `dev` runs the agent and the `modelhum` CLI. Its home is `/home/dev`.
- `person` runs the person bot (`harness/person-bot/bot.ts`) with Playwright Chromium and a virtual WebAuthn authenticator from Chrome DevTools (`WebAuthn.addVirtualAuthenticator` with `protocol: "ctap2"`, `transport: "internal"`, `hasResidentKey: true`, `hasUserVerification: true`, `isUserVerified: true`). Its home is `/home/person`, mode 0700.

The relay runs in its own container from `harness/relay.Dockerfile`, listening on port 8080 in the compose network as `http://relay:8080`.

## Opening a page

The CLI opens a local page by running `xdg-open <url>` on Linux and `open <url>` on macOS. In the machine image, `/usr/local/bin/xdg-open` appends the URL as one line to `/run/modelhum-open/queue`. That directory is writable by `dev` and readable by `person`. The person bot tails the queue and opens each new URL in its Chromium.

The agent can read the queue too. That is deliberate. The spec assumes the agent can find the page address, so the proof must not depend on hiding it.

## Mail

The relay's dev mail transport (`MODELHUM_DEV_MAIL_DIR`) writes each email as a JSON file `<dir>/<normalized email>/<unix ms>.json` with fields `to`, `subject`, `text`, and, for sign-in mail, `code`. In compose, the mail volume is mounted at `/home/person/mail` in each machine, owned by `person`, so `dev` cannot read it. The relay runs as uid 1000, which is `person`'s uid in the machines, so `person` owns every mail file. The person bot reads the newest file for its email that it has not used yet.

## Pages

Every local page sets `data-modelhum-page` on `<body>` and has an element `#status` whose text becomes `done` on success or starts with `error:` on failure. After `#refuse` is clicked on an approval page, it becomes `refused`.

| Page | `data-modelhum-page` | Elements |
| --- | --- | --- |
| Sign-in and passkey creation | `signin` | `#email` (text, read-only), `#code` (input), `#submit` (button) |
| Approval | `approve` | `#action` (text), `#content` (pre, the exact text being approved), `#recipient` (text, for a send), `#findings` (text), `#approve` (button), `#refuse` (button) |
| Reading a message outside the agent | `open` | `#content` (pre), `#rules` (text, for a held message), `#release` (button, only when held) |

On the `open` page, `#status` becomes `done` once the content shows. After `#release` is clicked, it becomes `released` or starts with `error:`.

## Person bot control API

The bot listens on `0.0.0.0:7000` inside the machine. The scenario runner reaches it through a port that compose publishes on `127.0.0.1` of the host. `dev` can reach port 7000 too, so every call needs `Authorization: Bearer <token>`. At start the machine writes a fresh token to `/home/person/bot-token`, which only `person` can read, and the runner reads it with `docker compose exec -u person`. Without it the bot answers 401.

Each call takes the oldest page the bot has not handled yet, waiting up to `timeoutMs` (default 30000) for the CLI to open one, and acts on it. A page opened before the call arrives counts. A call that fails answers 422 with `{ error }`, and a malformed body answers 400.

- `POST /signin` with `{ "email": string }`. Types the newest code from the mail folder and submits. Returns `{ page, status, text }`.
- `POST /approve` with `{ "mustContain"?: string[], "decision": "approve" | "refuse" }`. Fails with `{ error }` if the page is not an approval page or lacks any `mustContain` string. Otherwise clicks the button. Returns `{ page, status, text }`, where `text` is the page's full visible text.
- `POST /open` with `{ "release"?: boolean }`. Reads an open page and optionally clicks release. Returns `{ page, status, text, rules }`.
- `POST /policy` with `{ "auto": null | { "approve": { "mustContain"?: string[] }[], "signin": boolean } }`. In auto mode the bot handles every page as it arrives: sign-in pages with the newest code for the page's `#email` when `signin` is true, and approval pages that match one entry of `approve`. It refuses any other approval page. It reads `open` pages without releasing them. Manual calls fail while a policy is set. Used when a real Claude agent drives the machine and the runner cannot predict the order of pages.
- `GET /log`. Every page the bot saw, in order, as `{ at, page, url, text, decision }`.
- `GET /health`. `{ ok: true }` once Chromium is up.

## Agents

- The scripted agent runs commands with `docker compose exec -T -u dev <machine> modelhum ...`.
- The Claude agent runs `claude -p` as `dev` with `--output-format stream-json --verbose`, and the runner saves the transcript under `harness/out/<run>/`.
