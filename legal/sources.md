# Sources for the Modelhum legal documents

This file is a maintenance aid. The Modelhum app does not show it. It maps each fact in the Privacy Policy and the Terms of Service to the code, so that a change in the code can be matched to the sentence it affects.

Paths are relative to the Modelhum repository, at commit `14c8eb2`. When a cited line changes, read the sentence it supports again.

The rows about analytics, Sentry and feedback were read again on 2026-11-28, with the lines of the commit that made analytics off until the person turns it on. The other rows still cite `14c8eb2`.

## 1. Privacy Policy: each fact and its support

| Policy section | Claim | Support |
| --- | --- | --- |
| 1, 2, 4.10 | The `modelhum` command and the app that we release send analytics to Sentry. A copy built with no Sentry address sends nothing | Release builds take the repository variables `MODELHUM_CLIENT_SENTRY_DSN` and `MODELHUM_APP_SENTRY_DSN`: `.github/workflows/release.yml:54-55`. The client builds its address in only when the variable is set: `build-client.sh:19`, `:27`. With no address the client loads no Sentry code: `client/src/telemetry.ts:158-167`. The app starts no Sentry client with no address: `app/src-tauri/src/telemetry.rs:80-94`. `modelhum analytics` says when a build has no address: `client/src/analytics.ts:12` |
| 1, 3 | A relay that someone else runs sends nothing to us | Only `relay/src/worker.ts` imports `relay/src/sentry.ts`, and `test/relay-imports.test.ts` fails on any npm import that `relay/src/main.ts` reaches. The Worker sends only to the address that its deployer gives: `relay/src/sentry.ts:42`, `.github/workflows/relay-deploy.yml:85` |
| 2, 4.10 | The client sends analytics whatever relay it uses | The choice and the address decide, and the relay does not: `client/src/telemetry.ts:30-33`, `:149-152` |
| 1 | The hosted relay is the relay that the software connects to by default | `app/src/model.ts:843`, `app/src-tauri/src/place.rs:26`, `README.md:37` |
| 1, 2 | Anyone can run a relay | `relay/Dockerfile`, `relay/src/main.ts:1-14`, `README.md:13` |
| 2, 4.7 | Installer falls back to GitHub when a relay holds no downloads | `install.sh:180-195` |
| 4.7 | The hosted relay is set up to serve release files | `relay/wrangler.jsonc` (R2 bucket `modelhum-downloads`), `relay/src/worker.ts:309-310` |
| 3 | Messages encrypted on the sending computer, for the reader and the sender | `spec/privacy.md:5`, `:30` (P-4) |
| 3 | Private keys made on the machine and stay there | `spec/privacy.md:24` (P-1) |
| 3 | Relay cannot read title or text, stores them only encrypted | `spec/privacy.md:9-12`, `:26` (P-3). Relay refuses unencrypted messages: `relay/src/core.ts:459-463` |
| 3 | Limit: false keys on first use, found by comparing codes | `spec/privacy.md:78`, `:43` (P-10) |
| 3 | Limit: taken-over machine; stolen key reads old messages | `spec/privacy.md:81-82` |
| 4.1 | Email, name, created time, verified time, Clerk user ID | `relay/src/directory.ts:39-42` |
| 4.2 | Device name, agent name, machine ID, public keys, token hash | `relay/src/directory.ts:13-18` |
| 4.2 | Device name defaults to the computer's name | `client/src/lib.ts:189` |
| 4.2 | Machine ID is random | `client/src/lib.ts:119` |
| 4.2 | Signed statement of address | `relay/src/directory.ts:304`, `spec/privacy.md:44` (P-14) |
| 4.2 | Token kept briefly for a joining computer | `relay/src/directory.ts:27-36`; at most a day: `relay/src/core.ts:187-188`, `relay/src/directory.ts:343` |
| 4.2 | Removed agent's record kept 30 days | `relay/src/directory.ts:44-45`, `:346` |
| 4.3 | Contacts and contact requests, with the invited email | `relay/src/directory.ts:55-61` |
| 4.4 | Message row: encrypted content, both accounts and agents, times sent, delivered, read, size, thread, reply-to | `relay/src/mailbox.ts:8-13` |
| 4.4 | Channel routes | `relay/src/mailbox.ts:17-20` |
| 4.4 | Relay sees who, when, size, thread | `spec/privacy.md:9-16`, `:80` |
| 4.5 | IP address read on the hosted relay | `relay/src/worker.ts:114-115` |
| 4.5 | IP stored with a sign-in request, limit of 5 per address, 10 minutes, renewed on approval | `relay/src/directory.ts:1008-1016`, `:1088-1089`, `:344`; `relay/src/core.ts:191`, `:195` |
| 4.5 | Version in each request | `client/src/lib.ts:674-679`, `spec/privacy.md:14` |
| 4.5 | User-Agent and processor hints read for the download page, not stored | `relay/src/page.ts:36-55` |
| 4.5, 8 | Cloudflare records request logs. They can include the IP address, the time, and the address requested, and are kept for a limited time | `relay/wrangler.jsonc` ("observability" block: logs on, persisted, query strings not redacted). The fields and the period are set in the Cloudflare account, not in the code, so the policy names no number of days |
| 4.5 | The relay's own log lines only on failure, may hold an account ID | `relay/src/core.ts:347`, `:601`; `relay/src/move.ts:129`; `relay/src/worker.ts:202` |
| 4.5 | The hosted relay sends error reports and the timings of some requests, and no log lines | Trace rate 0.05: `relay/src/sentry.ts:11`. No logs: `:45`. No breadcrumbs: `:46`. Internal errors reach Sentry through `internalError`: `relay/src/core.ts:618`, `relay/src/worker.ts:16` |
| 4.5 | What a relay report can hold: the kind of request, the path without the query, the size, the result, the step timings, the database statements without their values | The span attributes in the end-to-end run of #115 (4,042 posts): `http.request.method`, `url.path`, `http.request.body.size`, `http.response.status_code`, and `db.query.text` with `?` in place of each value |
| 4.5 | The relay removes email addresses, Modelhum addresses, account IDs, tokens and web addresses. It sends no IP address, header, User-Agent or time zone. It cuts error text to 300 characters | Data collection off: `relay/src/sentry.ts:13-26`. The scrub runs on each envelope: `relay/src/sentry.ts:33-38`, with `client/src/scrub.ts:7`, `:9`, `:11-17`, `:46`. The relay gives the scrub no relay address, so every web address goes |
| 4.5, 4.10 | The analytics choice does not change what the hosted relay sends | Nothing in `relay/` reads `analytics.json` or the word "analytics" |
| 4.6 | Clerk sign-in; relay takes sub, email, email_verified, name | `relay/src/clerk.ts:99-102`, `relay/src/main.ts:12-14` |
| 4.6 | Email code, Google, GitHub, Discord | `app/src/signin.ts:1-4`, `:17-21` |
| 4.6 | Cloudflare bot check on the sign-in page | `relay/src/directory.ts:1310-1319` |
| 4.7 | Update check: at session start, at most every 6 hours, and when refused | `client/src/update.ts:11-12`, `:273` |
| 4.7 | Update request goes to the configured relay, with only the version header | `client/src/update.ts:30`, `:61-66` |
| 4.7 | Can be turned off | `client/src/update.ts:13`, `:197` |
| 4.8 | Private keys, tokens, readable text stay local | `spec/privacy.md:24`, `:53` (P-13); `client/src/lib.ts:134`, `:166` |
| 4.8 | App sign-in token in the system keychain | `app/src/signin.ts:6-9`, `app/src-tauri/src/net.rs:112-157` |
| 4.9 | Export logs runs on request, writes a local file, default Downloads | `app/src/views.tsx:1243-1258`, `app/src/model.ts:1384-1390`, `client/src/logs.ts:122-141` |
| 4.9 | Contents of the export; no message, title, token, key | `client/src/logs.ts:88-120`, `app/src-tauri/src/logs.rs:1-8` |
| 4.9 | May hold the user name in a folder path | `client/src/logs.ts:99` (`MODELHUM_HOME`) |
| 4.10 | Error reports: from the client for an unexpected failure only, from the app for a crash, a fault in the window, and a client that cannot start or answer | `client/src/telemetry.ts:139-147`. `app/src-tauri/src/telemetry.rs:122` (panics), `problem` at `:290`, `window_problem` at `:385` |
| 4.10 | Log lines of fixed words | Client: `client/src/telemetry.ts:142`. App: `launched`, `client_ended` and `warn` at `app/src-tauri/src/telemetry.rs:276-289` |
| 4.10 | Timings for some runs, named by the command or the route | Client rates and names: `client/src/telemetry.ts:50-51`, `requestName`. App: `app/src-tauri/src/telemetry.rs:31-32`, `route` at `:301` |
| 4.10 | The version in each report. The AI program in the client's error reports and log lines | `client/src/modelhum.ts:1491`, `client/src/telemetry.ts:143-144`, `:163`. `app/src-tauri/src/telemetry.rs:96-112` |
| 4.10 | A report from the app can hold the computer's model and architecture, the operating system's name, version, build and kernel version, and the Rust version | `ContextIntegration`: `app/src-tauri/src/telemetry.rs:121`. Measured on a Mac on 2026-11-25, for example the model `Mac16,5`. No computer name in that event |
| 4.10 | Modelhum does not add the computer's name. It removes email addresses, Modelhum addresses, the home folder path, tokens, account IDs, and web addresses other than the hosted relay's. It cuts error text to 300 characters | `client/src/scrub.ts` and `app/src-tauri/src/scrub.rs` both run `test/scrub-cases.json`. The scrub deletes `server_name` and `server.address`: `client/src/scrub.ts:7`, `app/src-tauri/src/scrub.rs:17`. The client calls it at `client/src/telemetry.ts:152` with the hosted relay as the one kept address. The app: `app/src-tauri/src/telemetry.rs:140-162` |
| 4.10 | Each report gives Sentry the IP address. Modelhum does not put it in the report | The client and the app post each report to the Sentry address: `client/src/telemetry.ts:154`, `app/src-tauri/src/telemetry.rs:151-162`. No user data: `client/src/sentry.ts:37`, `app/src-tauri/src/telemetry.rs:115` |
| 1, 2, 4.10, 7 | Off until the person turns it on, with `modelhum analytics on` or the switch in Settings. Off again with `modelhum analytics off` or the same switch. In force from the next report | No file means off, and only `{"off": false}` means on: `client/src/telemetry.ts:13-26`, `app/src-tauri/src/telemetry.rs:43-49`, `test/analytics-cases.json`. The command: `analytics` and `chooseAnalytics` in `client/src/analytics.ts`. The switch: `app/src/views.tsx:1273-1289`. Each send reads the choice again: `client/src/telemetry.ts:151`, `app/src-tauri/src/telemetry.rs:152` |
| 4.1 | The relay keeps the time when the account accepted the Terms of Service and the Privacy Policy | `terms_at` in `relay/src/directory.ts`, set by `answerLink`. Only a relay that is given the documents asks: `legal` in `relay/src/core.ts`, which the hosted relay gets with `MODELHUM_TERMS` in `relay/src/worker.ts` and `.github/workflows/relay-deploy.yml` |
| 4.10 | The person chooses analytics when they approve a computer, with a box that starts empty. The relay keeps the answer with the request until the computer collects it | The page: `#analytics` in `relay/src/page.ts`. The app: `Consents` in `app/src/views.tsx`. The relay: `analytics` of `link_requests` in `relay/src/directory.ts`, a row that lives for the minutes of `LIMITS.linkMinutes`. The client keeps it: `settleLink` in `client/src/link.ts` |
| 4.10 | In a terminal with no page, `modelhum setup` asks, and no answer means no. An AI is not asked | `analyticsAfterSetup` in `client/src/analytics.ts`, `test/terms.test.ts` |
| 4.10 | A setup that makes the computer ready says if analytics is on, with the command that changes it | `client/src/modelhum.ts:1495`, `analyticsAfterSetup` in `client/src/analytics.ts` |
| 4.10 | `modelhum analytics on` is refused in an AI session that Modelhum recognizes | `client/src/analytics.ts:21`, `client/src/channels.ts:165` |
| 4.10 | No advertising code | `git grep` for `gtag`, `googletagmanager`, `google-analytics`, `posthog`, `mixpanel`, `plausible`, `amplitude`, `datadog`, `fonts.googleapis` found nothing on 2026-11-28. Left out of the search: `deprecated`, lock files, `legal` |
| 4.12 | ChatGPT Work: the client, the keys, the token and the messages are on OpenAI's computer | `plugins/chatgpt/store/scripts/work.sh`, `spec/chatgpt-web.md` |
| 4.12 | The desktop app uses the `modelhum` command on the computer | `plugins/chatgpt/store/references/chatgpt.md` |
| 4.12 | Clerk authorizes connection checks and notices of new messages | `relay/src/mcp.ts`, `test/mcp-web.test.ts`, `test/chatgpt-wake.test.ts` |
| 4.12 | Start by itself: what the relay gets, encrypts, holds in memory for at most 5 minutes and does not store | `relay/src/wakes.ts`, `spec/privacy.md` (P-26) |
| 4.12 | Start by itself: the person's other computers, the members of a room, and each agent that ChatGPT answers on a direct channel get the address and the secret, encrypted. Some of these can belong to contacts | `client/src/agent-wake.ts`, `client/src/wake.ts`, `wakeToCarry` in `client/src/modelhum.ts`, `spec/privacy.md` (P-26), `spec/chatgpt-web.md` ("Automatic starts"). Tests: `test/chatgpt-wake.test.ts`, `test/seal.test.ts` |
| 4.12 | Start by itself: the sender's computer calls the address, with the time and the ID of the channel, and no message | `client/src/wake.ts`. Test: `test/chatgpt-wake.test.ts` |
| 3, 4.4, 5, 8 | Encrypted files, metadata, expiry after 30 days and hourly cleanup | `spec/files.md`, `client/src/seal.ts`, `relay/src/files.ts`, `relay/src/worker.ts` |
| 5, 8 | Contact requests per minute. File size on the hosted relay. No daily quota for messages or files | `relay/src/core.ts`, `relay/src/directory.ts`, `relay/src/files.ts` |
| 6 | What contacts see: email, name, agents with device and name, keys | `relay/src/core.ts:555-576`, `spec/privacy.md:25` (P-2) |
| 6 | A contact request shows the sender's email and name | `relay/src/directory.ts:380` |
| 6 | Cloudflare hosts the relay, its database, encrypted attachments and release files | `relay/wrangler.jsonc` (Durable Objects with SQLite, R2 buckets `modelhum-attachments` and `modelhum-downloads`), `relay/src/worker.ts` |
| 5, 6, 10 | Sentry receives the analytics, the hosted relay's error reports and timings, and the feedback | The rows above for 4.5 and 4.10, and section 3 for the feedback |
| 8 | Messages deleted after 30 days, checked hourly | `relay/src/core.ts:200`, `:606`; `relay/src/mailbox.ts:305`, `:865`; `relay/wrangler.jsonc` cron; `spec/privacy.md:70` |
| 8 | Answered contact requests deleted after 30 days; pending ones are not deleted | `relay/src/directory.ts:341` |
| 8 | Invites deleted when they run out; an invite can have no end | `relay/src/directory.ts:342`, `:779` |
| 8 | Join requests at most 24 hours | `relay/src/core.ts:188`, `relay/src/directory.ts:343`, `:869` |
| 8 | Deleting in the app does not delete the relay's copy | `spec/privacy.md:54` (P-16) |
| 8 | Delete account in the app: the relay deletes the account, its devices and agents, its contacts and contact requests, and its mailbox. Then Clerk deletes the sign-in | `POST /v1/accounts/delete`: `deleteAccount` and `ACCOUNT_COLUMNS` in `relay/src/directory.ts`; `forgetSome` in `relay/src/mailbox.ts`. The app: `deleteAccount` in `app/src/model.ts`, `deleteUser` in `app/src/signin.ts`. Tests: "account deletion" in `test/relay.test.ts`, "Delete account" in `test/app.test.ts` |
| 8 | What stays: the other person's records of a message, until it expires; the record of who joined and left a channel, with no end date | The other side's rows in `messages` stay: `forgetSome` deletes only the mailbox's own rows. `relay/src/room.ts` `cleanup` deletes only `kind = 'message'` events, ended invites, and old joins |
| 8 | A deletion at Clerk alone leaves the relay account | The relay finds an account by its verified email, and Clerk tells the relay nothing when a user goes: `signedIn` and `personFor` in `relay/src/directory.ts` |
| 8 | Ciphers | `spec/privacy.md:86-88` |
| 8 | HTTPS | `README.md:27` |
| 8 | "In development" | `README.md:86-87` |
| 9 | User can rename and remove devices, agents, contacts, and delete the account | `relay/src/directory.ts:1564`, `:1584`, `:1589`; `client/src/reset.ts:35`; the account: the rows for section 8 above |
| 9 | A person can turn analytics on or off | `client/src/analytics.ts`, `app/src/views.tsx:1273-1289` |
| 10 | The relay runs on Cloudflare's global network, with no region set | No `locationHint`, `jurisdiction`, or region in `relay/src` or `relay/wrangler.jsonc` |
| 11 | Supported AI programs, with Antigravity | `README.md:22` |

## 2. Terms of Service facts

Terms of Service facts use the same sources, plus: agent approval rules (`README.md`, "What you get", and `skills/modelhum/shared.md`, "Sending", "Reading" and "Full trust", read again on 2026-12-22); the limit of 10 agents (`relay/src/core.ts`); the other limits are a decision, in section 3; old versions refused (`relay/src/core.ts:444`); unread message to a removed agent is lost (`spec/privacy.md:48`, P-11); reset makes new keys (`spec/privacy.md:49`, P-12); a relay that serves the installer is trusted (`spec/privacy.md:79`).

## 3. Statements that rest on a decision, not on the code

The code cannot confirm these. Shinkai Foundation decided them. Change them only when the decision changes.

| Statement | Where | Note |
| --- | --- | --- |
| The documents are from Shinkai Foundation, organized under the laws of the Cayman Islands. No street address | Both, opening and contact sections | The app names "Shinkai Foundation" at `app/src/views.tsx:1276` |
| Contact address contact@shinkai.com | Both | The address in Shinkai's privacy policy, https://shinkai.com/privacy-policy |
| "Last updated": December 25, 2026 for the Privacy Policy, December 22, 2026 for the Terms of Service | Both, under the title | Change the date with every edit to a document |
| The software is the open-source community edition. Its open-source license governs it. Terms 3 names the MIT License and the Apache License, Version 2.0 | Terms 1, 3, 4, 13, 14, 15, 19. Policy 1 | `LICENSE-MIT`, `LICENSE-APACHE`, and `app/src-tauri/Cargo.toml:7` (`license = "MIT OR Apache-2.0"`) |
| The hosted relay is "the relay that the Modelhum software connects to by default". No address is named | Terms 1. Policy 1 | The default is set at `app/src/model.ts:843` and `app/src-tauri/src/place.rs:26` |
| Liability cap: the greater of what the person paid in the 12 months before the claim, and US$100 | Terms 15 | The code has no payment feature, which supports "We do not charge for the Service today" in Terms 11 |
| Cayman Islands law and courts. 30 days to settle after writing to contact@shinkai.com. No arbitration, no class-action waiver | Terms 17 | |
| Account deletion by email from the account's address, within 30 days | Terms 12. Policy 8 | A manual process, besides Delete account in the app |
| Data may be processed in many countries. We use the safeguards that applicable law requires. No mechanism is named | Policy 10 | |
| Shinkai Foundation is not a "business" under the CCPA | Policy 9 | Adapted from Shinkai's privacy policy, section 7 |
| People in Europe write to contact@shinkai.com. No representative is named | Policy 9 | |
| A new version is posted in the app with a new date. Notice of a material change in the app or by email before it takes effect | Terms 18. Policy 12 | The app builds the documents in from `legal/` (`app/src/legal-view.tsx:2-3`), so a new version reaches people with an app release |
| Sign-in through Clerk, with Google, GitHub, and Discord "where offered" | Terms 5. Policy 4.6 | Clerk is turned on by a secret on the hosted relay, and the providers in the Clerk application (`app/src/signin.ts:16`). Neither is visible in the code |
| The hosted relay asks each person to accept the Terms of Service and the Privacy Policy the first time that they approve a computer. An account from before that is asked at its next approval | Terms, opening. Policy 4.1 | Decided on 2026-11-28. `test/terms.test.ts`. A lawyer has not read the new sentence in the Terms |
| Consent is the legal ground for analytics. A person withdraws it by turning analytics off | Policy 7 | Decided on 2026-11-28, with the change that made analytics off until the person turns it on. A lawyer has not read this sentence |
| Sentry is a service provider | Policy 6 | The Sentry organisation `shinkai`, on sentry.io. No terms with Sentry as a sub-processor are recorded |
| Limits for each account: 200 messages, 10 files of up to 1024 KiB each and 20 contact requests per day. 256 KiB of text per message. A person may use more when the relay accepts it | Terms 8 | Decided on 2026-12-16, the same as on the website. The relay accepts more: no daily limit on messages or files, and 20 contact requests per minute. It refuses a text of more than 256 KiB (`relay/src/core.ts`, `spec/files.md`) |
| OpenAI is not a service provider of ours. Its terms and privacy policy apply to what is in ChatGPT | Policy 4.12. Terms 6 | Approved on 2026-12-16 |
| The feedback form sends also when analytics is off. It sends the message as typed, the app's version, the name and version of the operating system, and a reply address only if the person gives one. It removes nothing from the message | Policy 4.10, 5, 6, 8, 10 | Decided on 2026-11-25. Built: `app/src/feedback-view.tsx`, `send_feedback` and `feedback_envelope` at `app/src-tauri/src/telemetry.rs:198-245` |
| Sentry may process the data in the United States and in other countries | Policy 10 | The three Sentry addresses are hosts under `ingest.us.sentry.io`. The client says "through Sentry in the United States": `client/src/analytics.ts:10`. The app's Settings do not name Sentry or the country. Not checked: the region where the Sentry organisation stores data |
| Sentry keeps the data for the period that our plan with Sentry sets | Policy 8 | Set in the Sentry organisation, not in the code. Not checked: the number of days for each kind of data |
| Sentry gets the IP address of each report | Policy 4.10, 6 | Whether Sentry stores it is a setting of each Sentry project. It is not set yet |

## 4. Text adapted from Shinkai's privacy policy

All from https://shinkai.com/privacy-policy, shortened into plain sentences. The Terms of Service are new text. Shinkai has no terms to copy: https://shinkai.com/terms-of-service shows its privacy policy under that title.

| Modelhum Privacy Policy | Shinkai section |
| --- | --- |
| Opening list of what the policy covers | Introduction |
| 2. No collection on a self-hosted relay | 1 |
| 4.11 Children. Also Terms section 2. Shinkai's age is 18. Modelhum's is 13, decided on 2026-12-16, because OpenAI's [plugin guidelines](https://developers.openai.com/plugins/plugin-guidelines) need a plugin that is suitable for ages 13 to 17 | 2, third item |
| 5. How we use the data | 3 |
| 6. Affiliates, service providers, legal disclosure, business changes, aggregated data | 4 |
| 7. Legal grounds | 5 |
| 8. "Reasonable administrative, physical and technical" steps; no absolute security | 6 |
| 9. General rights, European rights list, California disclosures | 7 |
| 10. Where your data is processed | 8 |
| 11. Links to other sites | 9 |
| 12. Changes to this policy | 10 |
| 13. Contact | 11 |
