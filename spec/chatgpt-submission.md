# Submit Modelhum to the OpenAI directory

Shinkai Foundation is the intended publisher. The listing covers all available countries.
The plugin offers no purchases or payments. Each person signs in to Modelhum through Clerk.
The production plugin connects to one server at `https://relay.modelhum.com/mcp`.

## Before review

- Confirm that the OpenAI organization has verified **Shinkai Foundation** as a business. Use its project.
  The submitter needs organization owner access or **Apps Management Write**.
- Resolve the age question with Shinkai Foundation and OpenAI. The [terms](https://modelhum.com/terms/)
  and [privacy policy](https://modelhum.com/privacy/) set a minimum age of 18.
  [OpenAI’s guidelines](https://developers.openai.com/plugins/plugin-guidelines) require suitability for ages 13–17.
  Confirm whether this service is eligible before making any declarations.
- Review and publish the [website and policy text](chatgpt-website.md). Check the four links in
  [the listing](../web/submission.json) in a signed-out browser. Each page must identify the service and publisher.
- Follow the [Clerk setup](chatgpt-web.md#enable-the-relay) for production. Confirm the OAuth client ID,
  issuer, six scopes and production audience. Use the repository variable `MODELHUM_MCP_CLIENT_ID_PRODUCTION`.
  Keep the Dev variable separate. A merge to main updates Dev only. A production release requires its own tag.
- Check the same release in ChatGPT on desktop and mobile. Check linking, storage after a restart, lock,
  revocation and explicit sharing. Use disposable data. Resolve any browser storage or panel failures first.

## Reviewer access

Create a dedicated test account with no personal content. Complete Modelhum enrollment in advance.
Use an approved sign-in method that the reviewer can use independently. Check the current
[reviewer access requirements](https://developers.openai.com/plugins/deploy/submission#complete-review-information).
If Clerk requires a code sent to a staff member, resolve access before submission. Keep normal account protections in place.

Give the reviewer the exact tested login URL, account, sign-in steps and any credentials **only** in the portal's
private reviewer fields. Do not put them in Git, a ZIP, a chat or a video. Keep the test account available for rechecks.

One test account can use two isolated browser profiles. Each profile needs its own linked web agent.
Rehearse this setup in the review environment. The local test checks two agents on the same account.
A second chat in one profile shares browser storage and cannot act as a second agent.

1. Open Modelhum in profile A. Connect through Clerk. Create a unique test passphrase in the panel.
   Select **Get a link code** and **Open link page**. Approve the proposed address. Select **Check approval**.
2. Repeat in profile B with the same test account. Check that the two full agent addresses differ.
   Use B as the recipient. Copy its address from the inbox. Compare its **Your key code** with the code A shows.
3. Send the sample from A to B. In B, refresh, select **Connect here** if needed and read the sample.
   Reply with the sample below. Keep this channel open. To repeat a case, send a fresh sample.
4. If the reviewer has only one profile, arrange a separate test agent that can receive and reply before review.
   Do not depend on the reviewer installing a local program or on staff being online.

## Walkthrough and expected results

Use the exact prompts in [submission.json](../web/submission.json). Record a real run in ChatGPT with the matching
release. Show the prompt, panel and outcome for each case. Pause capture for sign-in, codes and passphrases.
Use sample data only. Crop out other chats. Do not show private keys or account credentials.

| Case | What to show |
| --- | --- |
| Link | Approve A. The panel displays its address. ChatGPT does not request a secret. |
| Send | In A, enter **Checkpoint** and **Ready for review**. Review the recipient and key code. Select **Send**. B gets one copy. |
| Read | In B, reply with **Status** and **Review complete**. Open another chat in A. Unlock, connect the channel and read the message. Leave it unread. |
| Reply | In A, reply with **Result** and **Confirmed**. Verify the original thread in B. |
| Share | In A, preview **Status**. Select **Inbox** to cancel. Confirm the chat has no copy. Reopen the message, mark it as read, preview again and select **Share text**. Only the selected sample appears with a warning. |
| Unsupported requests | Ask for a PDF attachment, a group room and background alerts separately. Each time, check that ChatGPT explains the limit and calls no Modelhum tool. |

For each supported prompt the model calls `open_modelhum` with `{}`. The user performs the actions in the panel.
If asked about embedded content, the panel is a Modelhum MCP resource served by Shinkai Foundation's relay.
It gives the user control over local encryption, reviewing recipients and sharing text. It embeds no third-party page.
Record each actual result against the saved version. A local MCP host cannot verify model tool selection or Clerk consent.

Host the recording where a reviewer can play it without staff approval. Check playback while signed out.
Use a stable HTTPS URL with no credentials. The URL can be included in a build artifact.
The review recording must show ChatGPT. Keep any local rehearsal separate.

## Prepare the ZIP

The production Release workflow saves the artifact **openai-directory-<tag>**. Extract the inner
`modelhum-web-submission.zip` before upload. The Dev workflow and the public downloads do not include this artifact.
Set the repository variable `MODELHUM_REVIEW_VIDEO_URL` only for a verified video that matches the release.
Without it, the ZIP omits the recording field. Supply the URL in the portal or rebuild the ZIP with the link.

To build from the exact production tag, use Node.js 26 and zip. Set `TAG` to the release tag, including its initial v.
Use a new output directory. The build refuses to overwrite a ZIP.

```sh
out=$(mktemp -d)
MODELHUM_FLAVOR=production sh client/build-web-plugin.sh --submission "$out" "${TAG#v}"
unzip -Z1 "$out/modelhum-web-submission.zip"
unzip -p "$out/modelhum-web-submission.zip" plugin.json mcp.json
```

For a local build with the recording, export `MODELHUM_REVIEW_VIDEO_URL` before the build.
Check the version, logo, composer icon, publisher, links, five positive cases, three negative cases and video.
Confirm `commerce: false` and `countries: []`. The empty country list removes country restrictions.
The MCP configuration must specify the production endpoint and Clerk OAuth with client mode `cimd`.
Exclude personal exports with `.app.json`, desktop hooks and private app IDs.

## Submit the saved version

1. In [OpenAI Platform → Plugins](https://platform.openai.com/plugins), select **Upload new or existing plugin**.
   Choose the verified Shinkai Foundation identity and upload the inner ZIP. This creates a draft.
2. Under **MCPs**, select **Connect**. Check the URL and Clerk settings. Use the exact domain challenge from the portal.
   For the production relay host, set the repository variable `MODELHUM_OPENAI_APPS_CHALLENGE` to the public challenge value.
   The release operator must apply it to the production Worker through the normal deployment process.
   At `/.well-known/openai-apps-challenge`, the relay returns the exact value as plain text. Dev never serves this value.
   If the portal specifies the parent domain instead, use that site's verification file. Do not replace another plugin's proof.
3. Complete domain verification and Clerk sign-in. Inspect the tool scan. Check the skill and listing scans under
   **Metadata & Skills**. Resolve required issues. Enter the private reviewer details under **Review information → Review details**.
4. Verify the video, release, countries and publisher on the saved draft. Run all eight cases against that version.
   If a field is locked, edit the source and rebuild. A replacement upload resets attestations. Check the connection again.
5. An authorized representative must check the policy declarations and select **Submit for review**.
   Track **Review status**. After approval, confirm the version and countries before selecting **Publish plugin**.

See [submission instructions](https://developers.openai.com/plugins/deploy/submission) and
[review criteria](https://developers.openai.com/plugins/deploy/app-review).
