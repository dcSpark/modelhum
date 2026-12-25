# Releasing Modelhum

Modelhum has two flavors. `flavors.json` gives all the names of each flavor.

| Flavor | App | Command | Relay | Key on R2 | Gets |
| --- | --- | --- | --- | --- | --- |
| production | Modelhum | `modelhum` | `https://relay.modelhum.com` | `latest` | each `v*` tag |
| dev | Modelhum Dev | `modelhum-dev` | `https://relay-dev.modelhum.com` | `dev/latest` | each push to main |

Each flavor's relay answers `/download/latest` with the tag that its key on R2 names. An installed client updates to that tag with the relay's `install.sh`. So the key on R2 and the relay decide what each flavor has.

Both workflows build the [ChatGPT plugin](spec/chatgpt-web.md) and include its checksum.
Dev builds `modelhum-dev-web.zip`. Production builds `modelhum-web.zip`.
These ZIPs support local use. Only the [production store package](spec/chatgpt-submission.md#zip) includes the Work setup script and MCP connection.

Each build also includes the [Grok Bot plugin](spec/grok-bot.md) and its checksum.
Dev builds `modelhum-dev-grok-bot.zip`. Production builds `modelhum-grok-bot.zip`.
The marketplace requires a separate submission after the in-app tests. Give the reviewers the link to the new release folder.

Both workflows build the [Claude directory plugin](spec/claude.md) and include its checksum.
Dev builds `modelhum-dev-claude.zip`. Production builds `modelhum-claude.zip`.
The ZIP includes the Claude Code hooks and MCP server configuration. Claude web uses the client from the same release.
To submit a release to Anthropic, follow the [directory instructions](spec/claude.md#submit-to-anthropic).

## Update the plugins

Edit the eight commands in [skills](skills/) and the shared instructions in [skills/modelhum/shared.md](skills/modelhum/shared.md). The client and the [plugin builder](plugins/skills.ts) use the same [command list](client/src/flavor.ts).
Keep each plugin's guide, launcher and package rules in its own folder.
The [ZIP builder](plugins/package.ts) adds the same commands to each package.
The [package test](test/plugin-flavors.test.ts) compares every command with its desktop copy in both builds.

- [ChatGPT desktop](plugins/chatgpt/desktop/) and [Claude Code](plugins/claude-code/) use local hooks.
- [ChatGPT store](plugins/chatgpt/store/), [Grok Bot](plugins/grok-bot/) and the [Claude directory plugin](plugins/claude-code/) include a guide and a launcher with each command.

Run `sh build-plugin.sh --release dist` for the desktop plugins and standalone skills.
The desktop and ZIP builds read `skills/` directly. Keep generated files out of the source tree.
For a local marketplace, extract `dist/modelhum-plugin.tar.gz` and add the extracted folder.

The [desktop](.agents/plugins/marketplace.json) and [Claude Code](.claude-plugin/marketplace.json) Git catalogs use the complete plugins from `desktop-plugins-0.67.0`.
The source tag does not contain the generated skills in the plugin folders.
When either plugin changes, verify the checksum of `modelhum-plugin.tar.gz` from the production release.
Extract the archive into an empty Git repository. Commit its contents and publish the tag `desktop-plugins-<version>`.
Use the Modelhum release version without the initial `v`. Tags that start with `v` start a production release.
Verify both plugin folders against the archive. Update both catalogs and their tests to use the new tag.
The installers always use the two local plugins in the archive for their own release.

Keep the desktop plugin at `plugins/modelhum` in release archives. Existing installers use this path.
Keep the store files outside the desktop folder. A change to a file in that folder can require a new approval for hooks.

## Modelhum Dev: each push to main

The Dev workflow starts for each push to main. It does these steps in this sequence:

1. It names the build `<next>-dev.<run number>`. `<next>` is the newest release tag with its minor number one higher. After `v0.43.0`, a build is `v0.44.0-dev.57`.
2. It builds the client and the app of Modelhum Dev for each system, signs them, and tests them.
3. It deploys the dev relay at the commit.
4. It puts the files on R2 under the build's tag, and points `dev/latest` at it.

A build of main has no git tag and no GitHub release. Its files are on R2, and for 14 days in the run. A newer push stops a run that has not finished. `dev/latest` moves last, so Modelhum Dev stays on the build before it.

To build main again without a push:

```bash
gh workflow run Dev
```

## Modelhum: make a release

1. Merge the changes into main, and use them on Modelhum Dev.
2. Put an annotated tag on the merge commit, and push the tag:

   ```bash
   git tag -a v0.44.0 -m "Modelhum v0.44.0" <merge commit>
   git push origin v0.44.0
   ```

The Release workflow starts for the tag. It does these steps in this sequence:

1. It resolves the tag to a commit. It tests the relay in parallel with the builds, signing and tests for each system.
2. After all builds and relay tests pass, it checks that the tag still points to the same commit and publishes the GitHub release.
3. It runs the end-to-end tests on the release.
4. It checks that the tag still points to the tested commit and deploys production’s relay.
5. It puts the files on R2 under the tag, and points `latest` at the tag.

A manual Release run can select an older tag. If its commit differs from the workflow commit, the relay tests run at that tag just before deployment.

A step starts only when the step before it passed. So when a step fails, production stays on the release that it has. If a job fails because of a runner or a service, run the failed jobs of the run again. If the code has the fault, fix it on main and make a new tag.

To go back to an earlier release, deploy its relay, then point `latest` at its tag. Downloads does not move `latest` to an older tag, so write the key yourself:

```bash
gh workflow run "Relay deploy" -f flavor=production -f ref=v0.43.0
printf 'v0.43.0\n' > latest
npx wrangler r2 object put modelhum-downloads/latest --file latest --remote
```

Before you go back, make sure that the earlier relay can read the data that the later relay stored. For an example of a relay that cannot, see stage 3 in [spec/scale.md](spec/scale.md).

## Deploy a fix of production's relay alone

Use the Relay deploy workflow:

```bash
gh workflow run "Relay deploy" -f flavor=production -f ref=<commit>
```

Relay deploy runs the relay's tests at the commit, then deploys. Before you deploy, know these facts:

- The relay serves `install.sh` and `install.ps1` of the commit. Installed clients run that installer when they update. So the installer of the commit must install the release that `latest` names.
- The next Release deploys the relay of its tag again. A tag that does not have the fix removes it.

The dev relay gets each push to main, so a fix on main reaches it with the next Dev run.

## Things a person does once

### Enable Grok Bot notices

Set `MODELHUM_GROK_STORAGE_KEY` once on each relay before enabling registration. Use a different random 32-byte key for each environment. The value must be 64 hexadecimal characters. With no valid key, the relay refuses registration. Message delivery still works.

Check the Worker name with `node client/names.ts <flavor>`. Check the Worker secret names first. Only for a Worker that has no key, run this command from `relay/`.

```sh
openssl rand -hex 32 | npx wrangler secret put MODELHUM_GROK_STORAGE_KEY --name <worker>
```

Use the same variable in the secret manager for a self-hosted relay. Keep this key through upgrades. Replacing it requires each Bot to register again. Keep outbound URL tracing off because it can record private webhook paths.

### Other services

Do these steps before the first build of Modelhum Dev, which the first push to main after this change starts.

### Cloudflare

The private R2 bucket `modelhum-attachments` holds encrypted files. Keep public access disabled. The lifecycle rule `expire-files-v1-30-days` expires objects under `files-v1/` after 30 days as a backup to hourly cleanup. The `ATTACHMENTS` binding is separate from `DOWNLOADS`. Production and Dev use different prefixes in the private bucket.

- Do not make a DNS record for `relay-dev.modelhum.com`. The deploy makes the Worker `modelhum-relay-dev` and the custom domain `relay-dev.modelhum.com`, in the zone `modelhum.com`, as it does for production's relay. A record with that name can stop the deploy.
- The deploy uses the API token in `CLOUDFLARE_API_TOKEN`, with the permissions that the deploy of production's relay uses.
- After the first deploy, make sure that `https://relay-dev.modelhum.com/healthz` answers. `relay-dev.modelhum.com` is one level under `modelhum.com`, so Cloudflare's Universal SSL covers it.

The new Worker gets its own Durable Objects, so its accounts and messages are not production's. Both Workers use the bucket `modelhum-downloads`. The first Dev run makes `dev/latest`.

### Clerk

The dev relay uses the same Clerk application as production's relay, through the variable `MODELHUM_CLERK_PUBLISHABLE_KEY`. In the Clerk dashboard, under Native applications, "Allowlist for mobile SSO redirect" has `io.dcspark.modelhum.dev://callback` next to `io.dcspark.modelhum://callback`, and each flavor's `signInReturn` from `flavors.json`: `http://127.0.0.1:47615/callback` and `http://127.0.0.1:47616/callback`. The app listens at its `signInReturn` while a person signs in with Google or GitHub, so that the browser tab ends on the app's own page. When that port is not free, the app uses its own `://callback` address. Without these, sign-in with Google or GitHub in the app fails. The setup page of each relay (`/link`) sends people to the Account Portal of this Clerk application to sign in, so keep the Account Portal on. The dev relay's page needs no setting while Domains, "Allowed subdomains" is off. If you turn it on, add `relay.modelhum.com` and `relay-dev.modelhum.com`.

When a person deletes their account on Clerk's account page, a Clerk webhook tells the relay, and the relay deletes the account too. Each relay needs its own endpoint, made one time. In the Clerk dashboard, under Webhooks, add an endpoint at `<relay>/clerk/webhook`, for example `https://relay.modelhum.com/clerk/webhook`, with only the event `user.deleted`. Then put its signing secret on that relay's Worker, which keeps it through later deploys. `FLAVOR_WORKER` in the output of `node client/names.ts <flavor>` gives the Worker's name:

```sh
cd relay
npx wrangler secret put MODELHUM_CLERK_WEBHOOK_SECRET --name <worker>
```
 Without the secret, the relay refuses the webhook, and an account that a person deletes on Clerk's page stays on the relay.

### GitHub

Nothing is new. Both flavors use the secrets and variables that production uses: `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`, `MODELHUM_JOIN_CODE`, `SENTRY_AUTH_TOKEN`, `MODELHUM_RELAY_URL`, `MODELHUM_CLERK_PUBLISHABLE_KEY`, `MODELHUM_RELAY_SENTRY_DSN`, and the signing secrets. The checks of pull requests keep their names. Only a person with write access can start Release, Dev, and Relay deploy. A build of main signs and notarizes Modelhum Dev, as a release does, so each push to main uses the macOS runner and Apple's notary service.

### Sentry

Nothing is new. The app of each flavor sends its source maps with its own release name: `modelhum-app@<version>` and `modelhum-dev-app@<version>`. Both relays use the release name `modelhum-relay@<commit>`.

## Passkeys in the macOS app

The macOS app shows the passkey buttons only when it is signed with a Developer ID and its provisioning profile. The profiles are in the repository, because a profile has no private key:

- `app/src-tauri/profiles/io.dcspark.modelhum.provisionprofile`
- `app/src-tauri/profiles/io.dcspark.modelhum.dev.provisionprofile`

To make or renew a profile:

1. In Apple Developer > Identifiers, turn on Associated Domains for the App ID.
2. In Apple Developer > Profiles, make a Developer ID profile for the App ID. Select the certificate that the secret `APPLE_CERTIFICATE` holds.
3. Download the file, give it the name above, and commit it.

Make both profiles again after you change the certificate. `build-app.sh` stops when a profile does not fit.

In the Clerk dashboard, under Native applications, each of the two App IDs is also an iOS app, with its App ID Prefix and Bundle ID.
