# R&D 11 — Free backup targets for users without a credit card

Written by `wkr-rnd-backup-free`, 2026-11-29, branch `docs/plan-backup-free` (from `main` @ `f2482ca`, v0.6.2).
Sources: repo code (paths below), official vendor docs read on 2026-11-29 through ego-browser (§7, with each page's
"Last updated" date where it shows one), and the installed `better-auth` 1.7.28 source in `node_modules`. No POCO
access, no Google, Cloudflare, Backblaze or Telegram account calls. Plan: `PLAN/10-backup-free-targets.md`.

Owner insight (2026-11-29): people pick an Android phone over a VPS mostly to save money, and many have no credit
card. Today the only backup target is S3/R2: five fields (endpoint, bucket, region, access key, secret) plus making a
bucket. R2 needs a payment method, and the fields are too technical. Users already sign in with Google, each install
with its own OAuth client in the phone owner's own Google Cloud project. Telegram bot alerts already exist.

## 1. Summary

- **R2 needs a payment method, even for the free tier.** Cloudflare's R2 "Get started" page (updated 2026-11-12) says
  you need "a Cloudflare account with an R2 subscription" and must "complete the checkout flow". Users and community
  threads (2026) say that checkout asks for a card or PayPal; R2 has a free 10 GB-month tier, but it still goes
  through checkout. For the target user that is a dead end.
- **Backblaze B2: no card at sign-up.** The B2 sign-up page says "No credit card required" (read 2026-11-29). The
  official pricing page I read does not list the 10 GB free allowance; third-party summaries (2026) say "first 10 GB
  always free". It is still S3 with five fields and a bucket, so B2 is a docs-only answer, not the default.
- **Google Drive with the `drive.file` scope is the best default.** `drive.file` is listed under **Non-sensitive
  scopes** ("Recommended") in the Drive scope guide (updated 2026-09-03). The panel can only see the files it created.
  It works with every Drive REST resource, so it can create folders, upload with resumable uploads, list, delete and
  read the quota. No new account, no card, no fields: the user is already signed in with Google.
- **The biggest trap: "Testing" mode.** Google: an External app with publishing status **Testing** "is issued a
  refresh token expiring in 7 days, unless the only OAuth scopes requested are a subset of name, email address, and
  user profile" (OAuth 2.0 overview, updated 2026-11-19). Our docs (`docs/cli/google.md`) tell users to stay in
  Testing and add Test users. With Drive added, backups would stop every week. The user must press **Publish app**
  (In production). With only non-sensitive scopes, an app in production gets no "unverified app" screen and no
  100-user cap. Those apply only to unverified sensitive/restricted scopes (Google Cloud Help "Unverified apps",
  "Manage App Audience"). Brand verification is only needed to _show_ the app name/logo on the consent screen.
- **Incremental authorization works with the existing client.** Better Auth (installed 1.7.28) supports
  `linkSocial({ provider: "google", scopes: [drive.file] })` on the already linked Google account. It sends
  `include_granted_scopes=true`, and call-time `additionalParams` (`access_type=offline`, `prompt=consent`) are allowed.
  The server can get a fresh access token without a session through `auth.api.getAccessToken({ body: { accountId,
userId } })`, which refreshes as needed. No second redirect URI, nothing to copy.
- **One manual step stays: enabling the Drive API** in the user's Cloud project. Google's own quickstart links
  `https://console.cloud.google.com/flows/enableapi?apiid=drive.googleapis.com` (one click after picking the project).
  When the API is off, Google's 403 `accessNotConfigured` error text contains a project-specific enable link, and the
  panel can show that link as is (lab check L3 in the plan).
- **Drive quota is small and shared, and new accounts get even less.** 15 GB is shared across Gmail, Drive and Photos,
  and "Starting on March 9, 2026, new Google Accounts get 5 GB" (10 GB more after verifying a phone number). Going
  over quota stops Gmail from receiving mail. **A quota guard is required**, not optional.
- **Telegram works only for small backups.** `sendDocument` takes up to 50 MB, but `getFile` (bot download) is limited
  to **20 MB**. The panel itself could not restore anything above 20 MB unless it splits files into parts. Bots can only
  delete messages less than 48 hours old, so retention is impossible. A local Bot API server lifts the limits, but that
  is a separate server binary, not something to run on the phone. Bot chats are not end-to-end encrypted, so a
  Telegram backup must be encrypted by the panel.
- **Recommendation:** Google Drive (`drive.file`) as the default target, with one **Connect Google Drive** button and
  a guided **Publish app** + **Enable Drive API** checklist with prefilled links. S3/R2/B2 moves to "Advanced". Download
  to device stays as it is today (per-item download). Telegram is not built in the first release. It is an optional
  later add-on for small, encrypted copies (§5, Q6 of the plan).

## 2. Today (code)

| Part         | File                                    | Fact                                                                                                                     |
| ------------ | --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| Settings     | `src/server/settings.registry.ts`       | `backup.s3_endpoint`, `s3_bucket`, `s3_region` (`auto`), `s3_access_key_id`/`s3_secret_access_key` (secret), `prefix`, … |
| Config       | `src/server/backup/backup.config.ts`    | `REQUIRED` = 4 S3 keys; `s3 = null` → `not_configured`; `describeS3Error` masks keys                                     |
| Client       | `src/server/system/external.clients.ts` | `S3Like { write, stat, delete, file, presign }`; offline fake in fake mode                                               |
| Run          | `src/server/backup/backup.run.ts`       | items in PLAN/04 F2 order → `runItem` (space, produce, size cap, check, sha256, write, stat) → SHA256SUMS → manifest     |
| Retention    | `src/server/backup/backup.retention.ts` | `planPrune` on DB records only (never a bucket listing); `applyPrune` deletes by key, stops on `AccessDenied` (K21)      |
| Restore test | `src/server/backup/backup.restore.ts`   | download key → sha256 check → `restoreInto` a new database `<db>_r<stamp>`                                               |
| Download     | `backup.service.ts` `downloadUrl`       | S3 presigned GET, 15 min; `secrets` needs super_admin + fresh session                                                    |
| DB           | `src/server/db/schema/backup.schema.ts` | `backup_run.items` is JSON (`BackupItemRow[]`, `key` = object key); no target column                                     |
| Problems     | `src/server/panel/overview.problems.ts` | `backup_not_configured` (info, not alerted), `backup_failed`, `backup_partial`, `backup_stale`, … (alerted via Telegram) |
| Auth         | `src/server/auth/auth.service.ts`       | Better Auth, Google only, default scopes, no `accessType`, `encryptOAuthTokens` off; `account` table has token columns   |
| Telegram     | `src/server/alerts/telegram.client.ts`  | `sendMessage` + `getUpdates`, token redaction; bot token/chat id in `alerts.telegram_*` settings                         |
| Encryption   | `src/server/crypto.service.ts`          | AES-256-GCM with an HKDF key from the data secret, used for secret settings only                                         |

**The S3 path does not encrypt backups.** Items go up as plain `pg_dump`/tar/SQLite files. The bucket's privacy is the
only protection. The opt-in `secrets` item (data key, `.env`, tunnel credentials) is a plain tar too. That is why the
README warns "anyone who can read the bucket can take over the panel".

## 3. Findings

### 3.1 Cloudflare R2

- "You need a Cloudflare account with an R2 subscription. If you do not have one: … Complete the checkout flow to add
  an R2 subscription to your account. R2 is free to get started with included free monthly usage." [R2 start]
- Free tier: 10 GB-month storage per month, Standard class only. [R2 pricing]
- The official pages do not say "credit card" in words. The checkout step is a billing flow, and 2026 community threads
  ("If I want to use Cloudflare R2, I have to link a payment method … this is mandatory", 2026-02-03; "Cannot add any
  payment method or activate R2", 2026-07-23) and a 2025 Cloudflare status incident ("users adding R2 for the first
  time without a payment method") show that a payment method is required. [CF community] **Verdict:** card or PayPal
  needed. Not usable as the default for this audience.

### 3.2 Other S3-compatible free tiers

| Service       | Card needed at sign-up                       | Free allowance                                                    | Source / note                                    |
| ------------- | -------------------------------------------- | ----------------------------------------------------------------- | ------------------------------------------------ |
| Backblaze B2  | No ("No credit card required", sign-up page) | 10 GB per third-party summaries; not on the official pricing page | [B2 sign-up], [B2 pricing]; owner to confirm     |
| Storj         | No ("No credit card required")               | **30-day trial** only (25 GB), then paid                          | [Storj]; a trial, not a free tier → not suitable |
| Cloudflare R2 | Yes (checkout)                               | 10 GB-month                                                       | §3.1                                             |

All of them keep the five-field S3 form and need a bucket to be made, so the UX problem stays. B2 is worth one line in
the Advanced docs ("no card needed").

### 3.3 Google Drive API

**Scope classification.** Drive scope guide [Drive scopes], updated 2026-09-03:

- Non-sensitive (recommended): `drive.file` ("Create new Drive files, or modify existing files, that you open with an
  app or that the user shares with an app …"), `drive.appdata`, `drive.install`.
- Restricted: `drive`, `drive.readonly`, … ("If you store restricted scope data on servers … you must go through a
  security assessment.")
- "Non-sensitive: These scopes … only require basic OAuth App Verification." "The `drive.file` scope works with all
  Drive REST Resources."

`drive.appdata` (hidden app folder) is **not** a fit: it is "hidden from the user", and "deleted when a user uninstalls
your app". A user who lost the phone must be able to open the backups in the Drive app. [Drive appdata] So the panel
writes to a normal, visible folder with `drive.file`.

**Testing vs In production.** [OAuth overview] (updated 2026-11-19):

- "A Google Cloud Platform project with an OAuth consent screen configured for an external user type and a publishing
  status of 'Testing' is issued a refresh token expiring in 7 days, unless the only OAuth scopes requested are a subset
  of name, email address, and user profile." Sign-in alone is exempt. Sign-in + `drive.file` is not.
- Other ways a refresh token stops working: user revoked access; not used for six months; the 100-refresh-tokens-per-
  account-per-client limit (the oldest is dropped without warning); admin policy. The code must expect `invalid_grant`
  at any time.
- Unverified app screen and the 100-user cap only apply to apps that request **sensitive or restricted** scopes without
  verification. [Unverified apps], [Audience]
- Brand verification is needed only to display the app name and logo on the consent screen. [Brand], [Policy] Without
  it the consent screen still works. What it shows instead is a lab item (L2 in the plan).
- **Personal mode** (new user type): no verification, no warning screen, no 7-day expiry, but "only the Google Account
  that created the Personal mode application can sign in". It is a one-time choice when the project is created, and
  existing External projects cannot switch. [Get started], [No verification] That does not fit a panel with more
  than one admin, and existing installs cannot move to it. It is only worth a docs note for single-user installs.
- Publishing the app removes the Test users allowlist. The panel already allows any Google account to sign in with role
  `user`, which reaches `/profile` only (`access.service.ts`), so publishing does not open the admin area. Owners who
  used the Test users list as an extra gate need to know about this change (plan Q4).

**Incremental authorization.** [Web server flow] (updated 2026-11-19): `access_type=offline` gives a refresh token "the
first time"; `include_granted_scopes=true` makes the new token cover all scopes granted earlier. Better Auth
[BA Google]: `linkSocial({ provider: "google", scopes: ["…/drive.file"] })` "will trigger a new OAuth flow that requests
the additional scopes. After completion, your account will have the new scope in the database." Google only returns a
refresh token on first consent, so Better Auth recommends `accessType: "offline"` plus `prompt: "select_account consent"`.
[BA OAuth]: `additionalParams` on `linkSocial` are forwarded (only `state`, `client_id`, `redirect_uri`,
`response_type`, `code_challenge*`, `scope` are reserved), so we can pass `access_type=offline&prompt=consent` **only on
the Drive link call** and leave normal sign-in unchanged. `auth.api.getAccessToken` refreshes an expired token, and "a
trusted server call can also provide `userId` when it does not include session headers", which a scheduled run needs.

Installed source checks (`node_modules/better-auth` 1.7.28):

- `oauth2/link-account.mjs`: on every later sign-in the account row is updated with fresh tokens, but fields that are
  `undefined` are filtered out. A normal sign-in (no refresh token returned) keeps the stored Drive refresh token.
- `oauth2/utils.mjs`: `account.encryptOAuthTokens: true` encrypts tokens with the auth secret. Decrypt passes plain
  values through when they do not look encrypted, so turning it on is safe for existing rows.

Option compared: a separate OAuth flow owned by the panel (own `/api/dev/backup/drive/callback`). It would keep the
refresh token in an encrypted setting, separate from the user's sign-in account. The cost: the user must add a
**second redirect URI** in Google Cloud, which is exactly the copy-paste step we want to avoid. Rejected for the first
release (plan Q2).

**Granular consent.** Google may show the Drive permission as a checkbox the user can leave unticked. The panel has to
read the granted `scope` after the link and name the missing box when `drive.file` is absent (lab L1).

**Uploads.** [Uploads] (updated 2026-09-03):

- Simple and multipart uploads are for files of 5 MB or less. Resumable upload is for larger files "and when there's a
  high chance of network interruption, such as when creating a file from a mobile app".
- The session URI (`Location` header) "expires after one week". Chunks are multiples of 256 KiB, except the last one
  (Bing snippet of the same page, "HTTP – multiple requests" tab).
- Resume: an empty `PUT` with `Content-Range: bytes */<size>` → `308 Resume Incomplete` + `Range: bytes=0-N` (continue
  at N+1), `200/201` done, `404` session expired → start over. 5xx → resume; "for any 4xx errors (including 403) during
  a resumable upload, restart the upload".
- Max file size 5 TB, 750 GB uploaded per day. [Limits] (updated 2026-11-27). Not a concern here.

**Folders, listing, retention.** A folder is a file with MIME `application/vnd.google-apps.folder`; children are made
with `parents: [folderId]`. Listing uses `q: "'<id>' in parents and trashed = false"`. [Folders], [Search] Retention
keeps working from DB records (K3) and deletes by Drive file id. `files.delete` removes a file the app owns
permanently, without the trash (lab L6 confirms that the quota goes down).

**Quota.** `about.get?fields=storageQuota` returns `limit` (missing when unlimited), `usage`, `usageInDrive`,
`usageInDriveTrash`, in bytes. [About] Every account has "up to 15 GB … shared across Gmail, Google Drive, and Google
Photos". New accounts since 2026-03-09 get 5 GB (+10 GB after phone verification). Over quota: "Your ability to send
and receive email in Gmail can be impacted". [Google storage]

**Rate limits and cost.** Standard Tier is "enabled by default at no cost … Usage on this tier never produces charges";
quotas are 1,000,000 units/min per project and 325,000 per user. 403 `userRateLimitExceeded` / 429 → exponential
backoff. [Limits] A daily backup of ~10 files is far below that. Note from the same page: "MCP requirement enforcement
starts February 1, 2027. AI agents or similar access tools calling Google Workspace data must use Google Workspace MCP
servers." A backup job is not an AI agent, but this is a policy to watch (plan risk R6).

**What the user does in Google Cloud Console.** (1) Enable the Drive API: one link, `flows/enableapi?apiid=
drive.googleapis.com` [Quickstart], with the right project picked; (2) Audience → **Publish app**; (3) nothing else.
The redirect URI already exists. The `drive.file` scope does not have to be declared on the Data access page for a
non-sensitive scope (lab L2).

### 3.4 Telegram as a target

[Telegram Bot API] (recent changes 2026-11-22):

- `sendDocument`: "Bots can currently send files of any type of up to 50 MB in size."
- `getFile`: "For the moment, bots can download files of up to 20MB in size." The download link holds the bot token
  and is valid for at least 1 hour.
- Local Bot API server: upload up to 2000 MB, download without limit. That is a separate C++ server (`telegram-bot-api`)
  that needs its own `api_id`/`api_hash` and build. Not feasible on the phone for this audience.
- `deleteMessage`: "A message can only be deleted if it was sent less than 48 hours ago." Retention is not possible.
  Old backups stay in the chat until the user deletes them by hand. (Telegram has no storage quota for the user, so
  this costs nothing, but anyone who opens the chat sees them all.)
- Bots cannot read chat history. The panel has to keep `file_id`s in `panel.db`. If `panel.db` is gone (lost phone),
  restoring means downloading the files from the Telegram app by hand. User clients are not bound by the bot 20 MB
  download limit.

Implications: in-panel restore works only for parts ≤ 20 MB, so any file above that must be split into ≤ 19 MiB parts.
Multi-GB site folders would mean hundreds of messages. Privacy: bot chats are cloud chats (not end-to-end), and
anyone with access to the user's Telegram account or a group the bot is in can read them. **Telegram backups must be
encrypted.** Fit: small panels (panel.db, globals, small database dumps), as a second copy, not the main target.

### 3.5 Encryption at rest

| Option                                           | Pros                                             | Cons                                                                                                                                                                                             |
| ------------------------------------------------ | ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| None (today's S3 behavior)                       | Restore with plain `pg_restore`/`tar`, no key    | The storage provider and anyone with the Google/Telegram account can read dumps                                                                                                                  |
| AES-256-GCM with a key derived from the data key | No new secret; `crypto.service.ts` already there | `data/secret` is **not** in a backup (unless `include_secrets`). Phone lost + key not downloaded = **every backup is unreadable**. Also needs a `panel backup decrypt` CLI for new-phone restore |
| AES-256-GCM / age with a user passphrase         | Survives a lost phone if remembered              | One more thing to remember; a forgotten passphrase = data gone; `age` would be a new dependency (Node's crypto is enough)                                                                        |

For Drive, the files live in the same Google account the user signs in to the panel with, which is the same trust
boundary as the panel login. Adding encryption turns "lost phone" into "lost key" for a non-technical user, the
failure we most want to avoid. Recommendation: **no extra encryption for Drive in the first release** (same as S3
today, said plainly in the UI). The `secrets` item stays opt-in with the existing warning. **Encryption is mandatory
for Telegram**, which is one more reason to leave Telegram out of the first release (plan Q5/Q6).

## 4. Options compared

| Target                | Card    | User steps                                     | Size fit                         | Retention               | In-panel restore   | Verdict                            |
| --------------------- | ------- | ---------------------------------------------- | -------------------------------- | ----------------------- | ------------------ | ---------------------------------- |
| **A. Google Drive**   | No      | 1 button + enable API link + Publish app       | 15 GB (5 GB new) shared, guarded | Yes (delete by id)      | Yes                | **Default**                        |
| B. Telegram           | No      | Reuse alert bot; 1 toggle                      | 50 MB up / 20 MB down per file   | No (48 h delete window) | Only ≤ 20 MB parts | Later, optional, small + encrypted |
| C. Backblaze B2 (S3)  | No      | Account + bucket + key + 5 fields              | 10 GB free (per summaries)       | Yes                     | Yes                | Advanced (docs)                    |
| D. R2 / any S3        | R2: yes | Account + checkout + bucket + token + 5 fields | 10 GB-month free                 | Yes                     | Yes                | Advanced (existing)                |
| E. Download to device | No      | Press download per item                        | Phone storage                    | Manual                  | Manual             | Keep as is; not a target           |

## 5. Recommendation

1. **Drive is the default** for new installs and the first card on Settings → Backup: **Connect Google Drive**. It uses
   Better Auth `linkSocial` on the signed-in super admin's Google account with `drive.file`, `access_type=offline`,
   `prompt=consent`. Before the button, a two-step checklist with prefilled links: **Enable Google Drive API** and
   **Publish app** (Audience page).
2. **Turn on `account.encryptOAuthTokens`** so the refresh token in `panel.db` (which is itself backed up) is
   encrypted with the data secret.
3. **Quota guard:** read `about.get` before each run; skip an item that would push usage above 90% of `limit`, with a
   problem that names the numbers. Show "Drive: X of Y used" on the Backups page.
4. **Resumable uploads** for every Drive item (also small ones), 8 MiB chunks, resume after a dropped connection,
   bounded backoff.
5. **Targeted errors** for each known Google failure (API off → the link from the error; `invalid_grant` within ~7 days
   of connecting → "your Google app is still in Testing: Publish app"; later → "access was removed: Reconnect";
   Drive box unticked; quota full). Each one is a problem that Telegram alerts already deliver.
6. **S3/R2 moves under "Advanced"**, unchanged. Existing S3 installs keep working with no action.
7. **Telegram and encryption: not in the first release** (owner decision Q5/Q6).

## 6. Risks

| #   | Risk                                                                                      | Mitigation                                                                                         |
| --- | ----------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| R1  | User keeps the app in Testing → backups stop after 7 days                                 | Checklist step + targeted `invalid_grant` text + problem + Telegram alert                          |
| R2  | Drive full → Gmail stops receiving mail                                                   | Quota guard at 90%, quota shown, retention defaults                                                |
| R3  | Drive tokens tied to one super admin's account (account deleted/unlinked = backups stop)  | Show who connected; problem `backup_drive_disconnected`; block deleting that account's Google link |
| R4  | `drive.file` visibility on a new phone with a **different** Cloud project (per-app grant) | Runbook: reuse the same OAuth client, or download the folder from the Drive app (lab L9)           |
| R5  | Flaky mobile network during multi-GB uploads                                              | Resumable sessions (valid one week), resume from `Range`, bounded retries                          |
| R6  | Google policy changes (scope reclassification, Feb 2027 MCP rule for "AI agents")         | `drive.file` is Google's recommended scope; S3 stays as the fallback; re-check before each release |

## 7. Sources (read 2026-11-29)

- [R2 start] Cloudflare R2 Get started, last updated 2026-11-12. https://developers.cloudflare.com/r2/get-started/
- [R2 pricing] Cloudflare R2 Pricing, last updated 2026-10-30. https://developers.cloudflare.com/r2/pricing/
- [CF community] "If I want to use Cloudflare R2, I have to link a payment method …" (2026-02-03),
  https://community.cloudflare.com/t/if-i-want-to-use-cloudflare-r2-i-have-to-link-a-payment-method-i-suggest-not-doin/887578 ;
  "Cannot add any payment method or activate R2" (2026-07-23),
  https://community.cloudflare.com/t/cannot-add-any-payment-method-or-activate-r2-unexpected-payment-error/942292
  (search result snippets; community, not official)
- [B2 sign-up] https://www.backblaze.com/sign-up/cloud-storage ("No credit card required")
- [B2 pricing] https://www.backblaze.com/cloud-storage/pricing (no 10 GB figure on the page as read)
- [Storj] https://www.storj.io/pricing ("Free for 30 days", "No credit card required")
- [Drive scopes] Choose Google Drive API scopes, last updated 2026-09-03.
  https://developers.google.com/workspace/drive/api/guides/api-specific-auth
- [OAuth overview] Using OAuth 2.0 to Access Google APIs, last updated 2026-11-19 (Refresh token expiration).
  https://developers.google.com/identity/protocols/oauth2
- [Web server flow] OAuth 2.0 for Web Server Applications, last updated 2026-11-19 (access_type, incremental auth).
  https://developers.google.com/identity/protocols/oauth2/web-server
- [Unverified apps] https://support.google.com/cloud/answer/7454865
- [Audience] Manage App Audience. https://support.google.com/cloud/answer/15549945
- [Get started] Get started with the Google Auth Platform (Personal mode). https://support.google.com/cloud/answer/15544987
- [No verification] When is verification not needed. https://support.google.com/cloud/answer/13464323
- [Brand] Submit for brand verification, last updated 2026-11-10.
  https://developers.google.com/identity/protocols/oauth2/production-readiness/brand-verification
- [Policy] Comply with OAuth 2.0 policies, last updated 2026-11-10.
  https://developers.google.com/identity/verification/authentication-policy-compliance
- [Uploads] Upload file data, last updated 2026-09-03. https://developers.google.com/workspace/drive/api/guides/manage-uploads
- [Limits] Usage limits, last updated 2026-11-27. https://developers.google.com/workspace/drive/api/guides/limits
- [About] REST v3 `about`, last updated 2025-07-23. https://developers.google.com/workspace/drive/api/reference/rest/v3/about
- [Folders] https://developers.google.com/workspace/drive/api/guides/folder
- [Search] https://developers.google.com/workspace/drive/api/guides/search-files
- [Drive appdata] https://developers.google.com/workspace/drive/api/guides/appdata
- [Quickstart] Node.js quickstart, last updated 2026-10-12 (enable link
  `https://console.cloud.google.com/flows/enableapi?apiid=drive.googleapis.com`).
  https://developers.google.com/workspace/drive/api/quickstart/nodejs
- [Google storage] How your Google storage works. https://support.google.com/googleone/answer/9312312
- [BA Google] Better Auth Google provider ("Requesting Additional Google Scopes", "Always get refresh token").
  https://www.better-auth.com/docs/authentication/google
- [BA OAuth] Better Auth OAuth concepts (linkSocial, additionalParams, getAccessToken, refreshToken).
  https://www.better-auth.com/docs/concepts/oauth
- [Telegram Bot API] https://core.telegram.org/bots/api (sendDocument, getFile, deleteMessage, Using a Local Bot API
  Server; recent changes 2026-11-22)
