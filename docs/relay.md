# Run a relay

The same relay code runs in two places.

**Cloudflare Workers** is where the project's relay runs. [relay/src/worker.ts](../relay/src/worker.ts) puts the relay in one Durable Object with a SQLite database, configured in [relay/wrangler.jsonc](../relay/wrangler.jsonc). The Relay workflow deploys it. By hand, from `relay`:

```bash
npx wrangler deploy
```

```bash
npx wrangler secret put HANDOFF_JOIN_CODE
```

`npx wrangler dev` runs it on your machine on Cloudflare's local runtime.

The release files are in a Cloudflare R2 bucket, `handoff-downloads`, that the relay is bound to. The Downloads workflow makes the bucket and puts each release in it, as `<tag>/<file>`, with the newest release's tag in `latest`. That workflow has to run once before a deploy, because a deploy fails when the bucket is missing. R2 is switched on for a Cloudflare account once, in the dashboard.

**A container** runs it anywhere else. It has no dependencies beyond Node, and needs a volume for its SQLite file and HTTPS in front of it.

```bash
docker run -d -p 8080:8080 -v handoff-data:/data -e HANDOFF_JOIN_CODE=choose-a-code ghcr.io/dcspark/handoff-relay:latest
```

| Setting | Meaning |
| --- | --- |
| `HANDOFF_JOIN_CODE` | When set, `handoff setup` needs `--join-code`. Set it on a relay that anyone can reach |
| `HANDOFF_PUBLIC_URL` | The relay's public address, shown on its front page. Defaults to the address of the request |
| `HANDOFF_INSTALL_COMMAND` | The install command shown on the front page. Without it, the command fetches the installer from the relay itself |
| `HANDOFF_CLERK_PUBLISHABLE_KEY` | A Clerk application's publishable key, which is public. When set, people sign in with that application, and accounts are only made by signing in |
| `HANDOFF_CLERK_AUDIENCE` | When set, a sign-in token must name this audience |
| `HANDOFF_DOWNLOADS_DIR` | Container only. A folder with the release files, as `<folder>/<tag>/<file>` and the newest tag in `<folder>/latest`. When set, the relay serves them. On Cloudflare the R2 bucket does this |
| `PORT` | Container only. Port to listen on. The image uses 8080 |
| `HANDOFF_DB` | Container only. Path of the SQLite file. The image uses `/data/relay.db` |

`GET /` on the relay returns a page for people when a browser asks, and the same steps as plain text to anything else, such as an agent. `GET /install.sh` serves the installer, and `GET /install.ps1` the one for Windows, `GET /link` is where a person signs in and approves a machine on a relay with sign-in, `GET /v1/config` says how the relay makes accounts, and `GET /healthz` reports the version.

A relay that has the release files serves them too, and the installer it serves fetches them from it: `GET /download/latest` gives the newest release's tag, `GET /download/latest/<file>` a file of that release, and `GET /download/<tag>/<file>` a file of a named one, such as `/download/v0.4.0/checksums.txt`. The installer checks every file against the release's checksums before it installs anything.

For sign-in, the Clerk application has to put the person's email into its session tokens. In the Clerk Dashboard, under Sessions, customize the session token with:

```json
{ "email": "{{user.primary_email_address}}", "email_verified": "{{user.email_verified}}", "name": "{{user.full_name}}" }
```

The app also needs Clerk's Native API switched on for the application, under Native applications.

The page at `/link` loads Clerk's script from the Clerk application's own address, which is in the publishable key. A development instance of Clerk, whose key starts with `pk_test_`, works at any address. A production instance keeps its sign-in on its own domain, so the relay has to be served under the domain that the Clerk application is set up for.
