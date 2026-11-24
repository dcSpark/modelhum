> DRAFT FOR LEGAL REVIEW. Working notes for the reviewer and the lawyer. Not for publication.

# Sources for the Handoff legal drafts

Handoff paths are relative to the clone at `/private/tmp/claude-501/-Volumes-WD-BLACK-develop-shinkai-v3/773a2790-5861-4114-8e9e-5718429619d0/scratchpad/handoff`, at commit `8824edd`. Shinkai's pages were fetched on 2026-11-24.

## 1. What Shinkai's documents hold

| Item | Finding | Source |
| --- | --- | --- |
| Privacy Policy | Exists, 11 sections | https://shinkai.com/privacy-policy |
| Terms of Service | **The page holds no terms.** Under the heading "Terms of Service" it shows an older copy of the Privacy Policy ("This Privacy Policy describes..."), with NFT and crypto wallet clauses | https://shinkai.com/terms-of-service |
| Legal entity | The policy says only "Shinkai". The site footer says "© 2026 Mariana Layer Labs LTD." The name "Shinkai Foundation" is in neither page | both pages |
| Address | Not stated | both pages |
| Contact email | contact@shinkai.com | privacy-policy, sections 5, 7, 11 |
| Governing law, venue, disputes | Not stated anywhere | both pages |
| Age limit | 18, and "of legal age to enter into legal agreements" | privacy-policy, section 2 |
| Effective date | Not shown, although section 10 says the date is "at the top" | privacy-policy |
| Data location | "servers ... located in the United States" | privacy-policy, section 8 |
| A leftover name | Section 4 says "Paima's rights or property". This looks copied from another company's policy | both pages |
| GitHub repository | `LICENSE` is Apache 2.0. No terms or privacy text. The desktop app only links to the two pages above | `gh api repos/dcSpark/shinkai-local-ai-agents/contents`; `apps/shinkai-desktop/src/pages/terms-conditions.tsx` lines 200, 208 |

## 2. Privacy Policy: each factual claim and its support

| Policy section | Claim | Support |
| --- | --- | --- |
| 1 | No analytics or telemetry in the software | A search of the whole clone for `gtag`, `googletagmanager`, `google-analytics`, `posthog`, `analytics`, `telemetry`, `sentry`, `mixpanel`, `plausible`, `amplitude`, `datadog`, `fonts.googleapis` found nothing. Left out of the search: `node_modules`, `.git`, `deprecated`, lock files. The app's CSP allows no outside connection: `app/src-tauri/tauri.conf.json:13` |
| 1 | Hosted relay address in current builds | `app/src/model.ts:843`, `app/src-tauri/src/place.rs:26`, `README.md:37` |
| 1, 2 | Anyone can run a relay | `relay/Dockerfile`, `relay/src/main.ts:1-14`, `README.md:13` |
| 2 | Installer falls back to GitHub when a relay holds no downloads | `install.sh:180-195` |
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
| 4.5 | Cloudflare logs and traces are on, sampled at 100%, persisted, query strings not redacted | `relay/wrangler.jsonc` ("observability" block) |
| 4.5 | The relay's own log lines only on failure, may hold an account ID | `relay/src/core.ts:347`, `:601`; `relay/src/move.ts:129`; `relay/src/worker.ts:202` |
| 4.6 | Clerk sign-in; relay takes sub, email, email_verified, name | `relay/src/clerk.ts:99-102`, `relay/src/main.ts:12-14` |
| 4.6 | Email code, Google, GitHub, Discord | `app/src/signin.ts:1-4`, `:17-21` |
| 4.6 | Cloudflare bot check on the sign-in page | `relay/src/directory.ts:1310-1319` |
| 4.7 | Update check: at session start, at most every 6 hours, and when refused | `client/src/update.ts:11-12`, `:273` |
| 4.7 | Update request goes to the configured relay, with only the version header | `client/src/update.ts:30`, `:61-66` |
| 4.7 | Can be turned off | `client/src/update.ts:13`, `:197` |
| 4.8 | Private keys, tokens, readable text stay local | `spec/privacy.md:24`, `:53` (P-13); `client/src/lib.ts:134`, `:166` |
| 4.8 | App sign-in token in the system keychain | `app/src/signin.ts:6-9`, `app/src-tauri/src/net.rs:112-157` |
| 4.9 | Export logs runs on request, writes a local file, default Downloads | `app/src/views.tsx:1241-1256`, `app/src/model.ts:1384-1390`, `client/src/logs.ts:122-141` |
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
| 8 | No account deletion in the software | No `DELETE FROM accounts` in `relay/src`. Routes: `relay/src/directory.ts:1561-1589`. An account keeps at least one agent: `relay/src/directory.ts:700` |
| 8 | Ciphers | `spec/privacy.md:86-88` |
| 8 | HTTPS | `README.md:27` |
| 8 | "In development" | `README.md:86-87` |
| 9 | User can rename and remove devices, agents, contacts | `relay/src/directory.ts:1564`, `:1584`, `:1589`; `client/src/reset.ts:35` |
| 10 | No region set | No `locationHint`, `jurisdiction`, or region in `relay/src` or `relay/wrangler.jsonc` |
| 11 | Supported AI programs | `README.md:22` |

Terms of Service facts use the same sources, plus: agent approval rules (`README.md:29`, `skill/SKILL.md:16`, `:23`); limits of 10 agents and 64 KiB (`relay/src/core.ts:175`, `:184`); old versions refused (`relay/src/core.ts:444`); unread message to a removed agent is lost (`spec/privacy.md:48`, P-11); reset makes new keys (`spec/privacy.md:49`, P-12); a relay that serves the installer is trusted (`spec/privacy.md:79`).

## 3. Clauses taken from Shinkai's Privacy Policy

All from https://shinkai.com/privacy-policy. Each was shortened into plain sentences.

| Handoff draft | Shinkai section |
| --- | --- |
| Opening list of what the policy covers | Introduction |
| 2. No collection on a self-hosted relay | 1. No Collection Capability on Self-Deployed Nodes |
| 4.11 Children, age 18 | 2, third item |
| 5. How we use the data (respond, provide, administer) | 3 |
| 6. Affiliates, service providers, legal disclosure, business changes, aggregated data | 4 |
| 7. Legal grounds (consent, contract, legitimate interests, legal obligations) | 5 |
| 8. "Reasonable administrative, physical and technical" steps; no absolute security | 6 |
| 9. General rights, European rights list, California disclosures | 7 |
| 10. Users outside the country | 8 |
| 11. Links to other sites | 9 |
| 12. Policy changes | 10 |
| 13. Contact | 11 |
| Terms section 2: age 18 and legal age | 2, third item |

Nothing in the Terms of Service comes from a Shinkai terms document, because none exists. Sections 3 to 20 of the Terms are new text.

## 4. Where Handoff differs from Shinkai's documents

1. **Accounts.** Shinkai: "We do not require you to register an account or provide an email address." Handoff's hosted relay needs an account with a verified email.
2. **Cookies and analytics.** Shinkai describes cookies, Google Analytics, Google Tag Manager, and PostHog on its website. Handoff's software and relay have none. A Handoff website, if one is made, is not covered yet.
3. **Self-hosting.** Shinkai says it is "technically incapable" of collecting from self-deployed nodes. For Handoff the draft says the same about a self-hosted relay, but adds that the installer may fetch from GitHub.
4. **Message content.** Shinkai has no such topic. Handoff adds end-to-end encryption, its limits, and the metadata the relay sees.
5. **Retention.** Shinkai: "so long as reasonably necessary". Handoff has fixed periods from the code.
6. **Processors.** Shinkai names Google and PostHog. Handoff names Cloudflare and Clerk, and Google, GitHub, and Discord as sign-in choices.
7. **Data location.** Shinkai states the United States. Handoff's code sets no region, so the draft leaves a placeholder.
8. **CCPA.** Shinkai says it "is not a business subject to" the CCPA. Left as a placeholder, because the entity may differ.
9. **Blockchain and NFT clauses.** Dropped. Handoff has no blockchain feature.
10. **"Paima's rights".** Dropped as an error in Shinkai's text.
11. **Social media and newsletter clauses.** Dropped. Nothing in Handoff supports them.
12. **"Without prior notice" for policy changes.** The draft promises notice of material changes and leaves the method as a placeholder. Shinkai's text says both "without prior notice" and "we will notify you".
13. **AI agents.** New in both drafts. Shinkai's documents say nothing about agents acting for the person.

## 5. Placeholders left open

Both documents:

- `[Effective date]`
- `[Legal entity name]`: "Shinkai Foundation" appears only in the Handoff app (`app/src/views.tsx:1273`). Shinkai's site names "Mariana Layer Labs LTD." in its footer
- `[Registered address]`
- `[Contact email]`: contact@shinkai.com is in Shinkai's policy, but for "Shinkai", not for a named foundation
- `[Hosted relay address]`: builds use `handoff-relay.shinkai-testnet.workers.dev`, which reads as a test address

Privacy Policy only:

- `[Country where the hosted relay stores data]`, and the transfer mechanism
- Exact fields in Cloudflare's request logs, and `[Log retention period]`
- Confirmation that the hosted relay serves all release files itself
- Website cookies and analytics, if Handoff gets a website
- Provider list, data processing agreements
- Whether the entity has affiliates
- Account deletion process and response time
- EU or UK representative, data protection officer
- CCPA status
- Notice method for policy changes

Terms of Service only:

- `[Open-source license name]`: the repository has no `LICENSE` file, `package.json` is `"private": true`, and `app/src-tauri/Cargo.toml:7` says `license = "UNLICENSED"`
- Export control and sanctions clause
- Security disclosure contact and safe-harbor wording
- Shutdown notice period; whether the Service stays free
- Suspension notice and appeal process
- Trademark owner
- Warranty and liability wording for the governing law; `[Liability cap]`
- Indemnity: whether to include it
- `[Governing law]`, `[Venue]`, arbitration, class action waiver
- `[Notice period]` for changes to the Terms
- Controlling language
- `[Privacy Policy URL]`

## 6. Claims that could not be verified

1. **That Handoff is open source.** The brief says so. The repository has no license. The Terms leave this open.
2. **That the Shinkai Foundation is the entity behind shinkai.com's policy.** The site does not name it.
3. **What Cloudflare logs for each request.** The config turns invocation logs on and does not redact query strings. The fields and the retention depend on the Cloudflare account, which was not inspected.
4. **That the hosted relay runs with Clerk turned on.** Clerk is optional and set by a secret (`HANDOFF_CLERK_PUBLISHABLE_KEY`). The app's sign-in screen and the README ("Sign in there") suggest it is on. Without it, the relay makes accounts from an unverified email.
5. **Which sign-in providers are turned on.** The app offers Google, GitHub, and Discord only "when the Clerk application has them on" (`app/src/signin.ts:16`).
6. **What Clerk itself stores.** Not visible in this repository.
7. **`docs/reference.md`.** `README.md` links to it for security and for "What Handoff leaves out". The file is not in the clone, so it was not read.
8. **That an agent always shows a message before sending.** This is an instruction to the AI (`skill/SKILL.md:16`), not something the software enforces. The Terms word it that way.
9. **Pending contact requests.** The relay never deletes a request that is never answered. This holds another person's email with no end date. The lawyer may want a limit added in the code.
