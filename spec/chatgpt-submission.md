# Submit the store plugin

How Shinkai Foundation submits the [store plugin](chatgpt-web.md) for ChatGPT Work to OpenAI's plugin directory.
[OpenAI's instructions](https://developers.openai.com/plugins/deploy/submission) are the reference.

## Before you start

- [ ] OpenAI has verified **Shinkai Foundation** as a business in the [organization settings](https://platform.openai.com/settings/organization/general).
  The person who submits is an owner of the organization, or has **Apps Management Write**.
- [ ] The relay and the website show the [terms](../legal/terms-of-service.md) with the minimum age of 13.
  The [plugin guidelines](https://developers.openai.com/plugins/plugin-guidelines) need a plugin that is suitable for ages 13 to 17.
- [ ] OpenAI has answered if the plugin needs a review of its own. OpenAI [asks for contact before the submission](https://developers.openai.com/plugins/guides/submit-claude-plugin#complete-the-submission-requirements) when a plugin needs local execution or incoming channel messages.
  Tell them that ChatGPT offers to install Modelhum on a computer that does not have it.
- [ ] The [texts for the website](chatgpt-website.md) are approved and online.
- [ ] Production's relay has the plugin's connection. See [Enable the relay](chatgpt-web.md#enable-the-relay).
  Keep `MODELHUM_MCP_CLIENT_ID_PRODUCTION` for existing connections.
  If the portal gives a different client ID, also set `MODELHUM_MCP_PLUGIN_CLIENT_ID_PRODUCTION` and deploy the relay.
  Verify the production relay accepts `check_modelhum_connection` with the Work agent address.
  Use a release that includes this check before you upload the new ZIP.
- [ ] Check the sign-in as a reviewer does. Remove the connection, install the store build, sign in one time and ask for `check_modelhum_connection`. It must not ask for a second sign-in.
  If it does, read the text of the check. It gives the reason, and the client ID that the relay does not accept.
  Do not submit before cases 4 and 5 pass with the test account.
- [ ] The five positive and three negative cases in [`plugins/chatgpt/store/submission.json`](../plugins/chatgpt/store/submission.json) pass in real ChatGPT with the test account.
- [ ] Check that the [eight skills](chatgpt-web.md#shared-commands) appear in the submission. Install the store build in Work without a custom MCP connection. Use two skills on the same computer and check the agent address.
- [ ] Check automatic answers with a second device. Use the same Clerk account for the connection and the Work agent.
  Check that the task saves the full agent address from `wake`. Run `wake` again. Check the expiration and that it names the second device.
  Let the chat go idle. Send a direct message to the Work agent from the other device. Check that the chat starts, and verify its answer on the other device.
  Send a direct message from a contact, and let ChatGPT check for messages. Check for one notice, the question about this account and no answer.
  Stop the automatic answers and confirm that `wake` is inactive.
- [ ] Check a task for one room that gives notices only. In mention mode, mention the Work agent. Check for one notice and no reply.
- [ ] In a local desktop chat, check that a channel uses local notices. Confirm that it creates no Work subscription.
- [ ] In a chat without a shell, an inbox request stops before sign-in or a tool call.

## Test account

The reviewer signs in alone, so the account needs an email and a password, and no code by email, SMS or app.
If Clerk asks for such a code, change that before you submit.

Use a new account with no real messages. Keep it for later reviews.
Give its email, password and these steps only in **Review details** of the portal. Do not put them in the repository, the ZIP or the video.

The reviewer needs ChatGPT Work with internet access and a chat without a shell.
The Work chat creates a room and starts automatic answers. Stop them after the test.

## Video

Record the eight cases in real ChatGPT, in the order of `plugins/chatgpt/store/submission.json`. For each one, show the prompt and the result.
Stop the recording while you enter a password or a code. Show no other chats.
Put the video at an `https` address that opens without a sign-in. Enter the address in the portal.

## ZIP

Use Node.js 26 and zip, from the tag of the production release. The version is the tag without `v`.

```sh
MODELHUM_FLAVOR=production sh client/build-web-plugin.sh --submission <folder> <version>
```

The command builds `modelhum-web-submission.zip`. It includes the Work setup script, the MCP connection from [`mcp.json`](../plugins/chatgpt/store/mcp.json), the review cases and the release notes.
OpenAI cannot add an MCP server to a plugin that was first submitted without one.
`countries: []` makes the plugin available in all countries.

## Submit

1. Open [Plugins](https://platform.openai.com/plugins) and select **Upload new or existing plugin**. Choose Shinkai Foundation and upload the ZIP.
2. Under **MCPs**, select **Connect**. The portal gives a text that proves who owns the domain.
   Set the repository variable `MODELHUM_OPENAI_APPS_CHALLENGE` to that text, and run the workflow **Relay deploy** for production with the tag of the release.
   The relay then gives the text at `https://relay.modelhum.com/.well-known/openai-apps-challenge`. Anyone can read it.
3. Finish the check of the domain and sign in. Look at the results for the tools and under **Metadata & Skills**.
   The check can flag `SKILL.md`, `scripts/modelhum.sh` and `scripts/work.sh` because the plugin can install the Modelhum client.
4. Enter the test account and the address of the video.
5. Read the declarations, then select **Submit for review**. Only a person who can speak for Shinkai Foundation does this.
6. After the approval, select **Publish plugin**.
