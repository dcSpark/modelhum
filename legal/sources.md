# Sources for the Handoff legal documents

This file is a maintenance aid. The Handoff app does not show it. It maps each fact in the Privacy Policy and the Terms of Service to the code, so that a change in the code can be matched to the sentence it affects.

Paths are relative to the Handoff repository, at commit `14c8eb2`. When a cited line changes, read the sentence it supports again.

## 1. Privacy Policy: each fact and its support

| Policy section | Claim | Support |
| --- | --- | --- |
| 1 | No analytics or telemetry in the software | A search of the whole clone for `gtag`, `googletagmanager`, `google-analytics`, `posthog`, `analytics`, `telemetry`, `sentry`, `mixpanel`, `plausible`, `amplitude`, `datadog`, `fonts.googleapis` found nothing. Left out of the search: `node_modules`, `.git`, `deprecated`, lock files. The app's CSP allows no outside connection: `app/src-tauri/tauri.conf.json:13` |
| 1 | The hosted relay is the relay that the software connects to by default | `app/src/model.ts:843`, `app/src-tauri/src/place.rs:26`, `README.md:37` |
| 1, 2 | Anyone can run a relay | `relay/Dockerfile`, `relay/src/main.ts:1-14`, `README.md:13` |
| 2, 4.7 | Installer falls back to GitHub when a relay holds no downloads | `install.sh:180-195` |
| 4.7 | The hosted relay is set up to serve release files | `relay/wrangler.jsonc` (R2 bucket `handoff-downloads`), `relay/src/worker.ts:309-310` |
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
| 4.9 | May hold the user name in a folder path | `client/src/logs.ts:99` (`HANDOFF_HOME`) |
| 5 | Daily limits | `relay/src/core.ts:197-198`, `relay/src/mailbox.ts:541`, `relay/src/directory.ts:1212` |
| 6 | What contacts see: email, name, agents with device and name, keys | `relay/src/core.ts:555-576`, `spec/privacy.md:25` (P-2) |
| 6 | A contact request shows the sender's email and name | `relay/src/directory.ts:380` |
| 6 | Cloudflare hosts the relay, its database, and release files | `relay/wrangler.jsonc` (Durable Objects with SQLite, R2 bucket `handoff-downloads`), `relay/src/worker.ts` |
| 8 | Messages deleted after 30 days, checked hourly | `relay/src/core.ts:200`, `:606`; `relay/src/mailbox.ts:305`, `:865`; `relay/wrangler.jsonc` cron; `spec/privacy.md:70` |
| 8 | Answered contact requests deleted after 30 days; pending ones are not deleted | `relay/src/directory.ts:341` |
| 8 | Invites deleted when they run out; an invite can have no end | `relay/src/directory.ts:342`, `:779` |
| 8 | Join requests at most 24 hours | `relay/src/core.ts:188`, `relay/src/directory.ts:343`, `:869` |
| 8 | Deleting in the app does not delete the relay's copy | `spec/privacy.md:54` (P-16) |
| 8 | No account deletion in the software. A person writes to contact@shinkai.com, and we delete within 30 days | No `DELETE FROM accounts` in `relay/src`. Routes: `relay/src/directory.ts:1561-1589`. An account keeps at least one agent: `relay/src/directory.ts:700` |
| 8 | Ciphers | `spec/privacy.md:86-88` |
| 8 | HTTPS | `README.md:27` |
| 8 | "In development" | `README.md:86-87` |
| 9 | User can rename and remove devices, agents, contacts | `relay/src/directory.ts:1564`, `:1584`, `:1589`; `client/src/reset.ts:35` |
| 10 | The relay runs on Cloudflare's global network, with no region set | No `locationHint`, `jurisdiction`, or region in `relay/src` or `relay/wrangler.jsonc` |
| 11 | Supported AI programs | `README.md:22` |

## 2. Terms of Service facts

Terms of Service facts use the same sources, plus: agent approval rules (`README.md:29`, `skill/SKILL.md:16`, `:23`); limits of 10 agents and 64 KiB (`relay/src/core.ts:175`, `:184`); old versions refused (`relay/src/core.ts:444`); unread message to a removed agent is lost (`spec/privacy.md:48`, P-11); reset makes new keys (`spec/privacy.md:49`, P-12); a relay that serves the installer is trusted (`spec/privacy.md:79`).

## 3. Statements that rest on a decision, not on the code

The code cannot confirm these. Shinkai Foundation decided them. Change them only when the decision changes.

| Statement | Where | Note |
| --- | --- | --- |
| The documents are from Shinkai Foundation, organized under the laws of the Cayman Islands. No street address | Both, opening and contact sections | The app names "Shinkai Foundation" at `app/src/views.tsx:1276` |
| Contact address contact@shinkai.com | Both | The address in Shinkai's privacy policy, https://shinkai.com/privacy-policy |
| "Last updated: November 24, 2026" | Both, under the title | Change the date with every edit to a document |
| The software is the open-source community edition. Its open-source license governs it. No license is named | Terms 1, 3, 4, 13, 14, 15, 19. Policy 1 | The repository has no license file yet, and `app/src-tauri/Cargo.toml:7` says `license = "UNLICENSED"`. Add the license file before the documents are published, and leave the license unnamed in the documents |
| The hosted relay is "the relay that the Handoff software connects to by default". No address is named | Terms 1. Policy 1 | The default is set at `app/src/model.ts:843` and `app/src-tauri/src/place.rs:26` |
| Liability cap: the greater of what the person paid in the 12 months before the claim, and US$100 | Terms 15 | The code has no payment feature, which supports "We do not charge for the Service today" in Terms 11 |
| Cayman Islands law and courts. 30 days to settle after writing to contact@shinkai.com. No arbitration, no class-action waiver | Terms 17 | |
| Account deletion by email from the account's address, within 30 days | Terms 12. Policy 8 | A manual process. The relay has no route for it |
| Data may be processed in many countries. We use the safeguards that applicable law requires. No mechanism is named | Policy 10 | |
| Shinkai Foundation is not a "business" under the CCPA | Policy 9 | Adapted from Shinkai's privacy policy, section 7 |
| People in Europe write to contact@shinkai.com. No representative is named | Policy 9 | |
| A new version is posted in the app with a new date. Notice of a material change in the app or by email before it takes effect | Terms 18. Policy 12 | The app builds the documents in from `legal/` (`app/src/legal-view.tsx:2-3`), so a new version reaches people with an app release |
| Sign-in through Clerk, with Google, GitHub, and Discord "where offered" | Terms 5. Policy 4.6 | Clerk is turned on by a secret on the hosted relay, and the providers in the Clerk application (`app/src/signin.ts:16`). Neither is visible in the code |

## 4. Text adapted from Shinkai's privacy policy

All from https://shinkai.com/privacy-policy, shortened into plain sentences. The Terms of Service are new text. Shinkai has no terms to copy: https://shinkai.com/terms-of-service shows its privacy policy under that title.

| Handoff Privacy Policy | Shinkai section |
| --- | --- |
| Opening list of what the policy covers | Introduction |
| 2. No collection on a self-hosted relay | 1 |
| 4.11 Children, age 18. Also Terms section 2 | 2, third item |
| 5. How we use the data | 3 |
| 6. Affiliates, service providers, legal disclosure, business changes, aggregated data | 4 |
| 7. Legal grounds | 5 |
| 8. "Reasonable administrative, physical and technical" steps; no absolute security | 6 |
| 9. General rights, European rights list, California disclosures | 7 |
| 10. Where your data is processed | 8 |
| 11. Links to other sites | 9 |
| 12. Changes to this policy | 10 |
| 13. Contact | 11 |
