# Releasing Modelhum

Modelhum has two flavors. `flavors.json` gives all the names of each flavor.

| Flavor | App | Command | Relay | Key on R2 |
| --- | --- | --- | --- | --- |
| production | Modelhum | `modelhum` | `https://relay.modelhum.com` | `latest` |
| experimental | Modelhum Experimental | `modelhum-experimental` | `https://experimental.relay.modelhum.com` | `experimental/latest` |

Each release tag has the files of both flavors. Experimental gets each release. Production gets a release only when a person promotes it.

Each flavor's relay answers `/download/latest` with the tag that its key on R2 names. An installed client updates to that tag with the relay's `install.sh`. So the key on R2 and the relay decide what each flavor has.

A merge to main deploys no relay.

## Make a release

1. Merge the changes into main.
2. Put an annotated tag on the merge commit, and push the tag:

   ```bash
   git tag -a v0.40.0 -m "Modelhum v0.40.0" <merge commit>
   git push origin v0.40.0
   ```

The Release workflow starts for the tag. It does these steps in this sequence:

1. It builds the client and the app of each flavor for each system, signs them, and tests them.
2. It publishes one GitHub release with the files of both flavors. The release is a prerelease.
3. It runs the end-to-end tests on the release.
4. It deploys the experimental relay at the tag.
5. It puts the files on R2 under the tag, and points `experimental/latest` at the tag.

Production does not change.

If a job fails because of a runner or a service, run the failed jobs of the run again. If the code has the fault, fix it on main and make a new tag.

## Give a release to production

Use the release on Modelhum Experimental first. Then start the Promote workflow for its tag:

```bash
gh workflow run Promote -f tag=v0.40.0
```

Promote does these steps in this sequence:

1. It makes sure that the release is published, and that R2 has its files.
2. It deploys production's relay at the tag.
3. It points `latest` on R2 at the tag.
4. It marks the GitHub release as the latest release, and not as a prerelease. `install.sh` uses the latest GitHub release when R2 does not answer.

A step starts only when the step before it passed. So when a step fails, production stays on the release that it has. Fix the cause, then run Promote again. Each step gives the same result when it runs again.

To go back to an earlier release, promote its tag. Promote shows the tag that `latest` named before it changed. Promote also deploys the relay of that tag. Before you go back, make sure that the earlier relay can read the data that the later relay stored. For an example of a relay that cannot, see stage 3 in [spec/scale.md](spec/scale.md).

Promote works for tags that Release published with these workflows. A tag from before them has no `.github/scripts/relay-tests.sh`, so the relay deploy stops.

## Deploy a fix of the relay alone

Use the Relay deploy workflow. Deploy the fix to the experimental relay first:

```bash
gh workflow run "Relay deploy" -f flavor=experimental -f ref=<commit>
```

When the experimental relay works, deploy the fix to production's relay:

```bash
gh workflow run "Relay deploy" -f flavor=production -f ref=<commit>
```

Relay deploy runs the relay's tests at the commit, then deploys. Before you deploy, know these facts:

- The relay serves `install.sh` and `install.ps1` of the commit. Installed clients run that installer when they update. So the installer of the commit must install the release that the flavor's key on R2 names.
- The next Release or Promote deploys the relay of its tag again. A tag that does not have the fix removes it.

## Things a person does once

Do these steps before the first release of Modelhum Experimental.

### Cloudflare

- Do not make a DNS record for `experimental.relay.modelhum.com`. The deploy makes the Worker `modelhum-relay-experimental` and the custom domain `experimental.relay.modelhum.com`, in the zone `modelhum.com`, as it does for production's relay. A record with that name can stop the deploy.
- The deploy uses the API token in `CLOUDFLARE_API_TOKEN`, with the permissions that the deploy of production's relay uses.
- After the first deploy, make sure that `https://experimental.relay.modelhum.com/healthz` answers. Cloudflare's Universal SSL covers only one level of names under `modelhum.com`. If the address has no certificate, look at the certificate of the custom domain in the Cloudflare dashboard.

The new Worker gets its own Durable Objects, so its accounts and messages are not production's. Both Workers use the bucket `modelhum-downloads`. The first Release makes `experimental/latest`.

### Clerk

The experimental relay uses the same Clerk application as production's relay, through the variable `MODELHUM_CLERK_PUBLISHABLE_KEY`. In the Clerk dashboard, add `https://experimental.relay.modelhum.com` to each setting that names `https://relay.modelhum.com`, such as the allowed origins and the allowed redirect URLs. Also add the address that the Modelhum Experimental app signs in through, `io.dcspark.modelhum.experimental://callback`, where Clerk has `io.dcspark.modelhum://callback`. If you do not, sign-in on the experimental relay's page or in the Modelhum Experimental app fails.

### GitHub

Nothing is new. Both flavors use the secrets and variables that production uses: `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`, `MODELHUM_JOIN_CODE`, `SENTRY_AUTH_TOKEN`, `MODELHUM_RELAY_URL`, `MODELHUM_CLERK_PUBLISHABLE_KEY`, `MODELHUM_RELAY_SENTRY_DSN`, and the signing secrets. The checks of pull requests keep their names. Only a person with write access can start Promote and Relay deploy.

### Sentry

Nothing is new. The app of each flavor sends its source maps with its own release name: `modelhum-app@<version>` and `modelhum-experimental-app@<version>`. Both relays use the release name `modelhum-relay@<commit>`.
