# PLAN 10 — Free backup targets: Google Drive by default (0.8.0)

Written by `wkr-rnd-backup-free`, 2026-11-29, branch `docs/plan-backup-free` (from `main` @ `f2482ca`, v0.6.2).
Research: `R&D/11-backup-free-targets.md` ("R&D §n" below). Binding inputs: owner insight 2026-11-29 (users choose a
phone to save money and often have no credit card; S3/R2 is too technical), `PLAN/04-data-safety-security.md` (K3
retention from records, K5 manifest, K7 space, K10 restore test, K21), `PLAN/02-monitoring.md` (problems → Telegram),
memory "Auto-fix in UI" (the panel fixes or guides in place, no manual commands), and the global rules (Rule 4
migrations, Rule 7 secrets, Rule 11 errors, Rule 15 no hardcoded values, Rule 24 English).

Status: **plan, not built.** Nothing in this document changes code. Open questions for the owner: §15.

## 0. Summary

Settings → Backup gets one main card: **Connect Google Drive**. The signed-in super admin presses it, Google asks
"Allow Panel Termux to see, edit, create and delete only the specific Google Drive files you use with this app",
and backups go to a visible folder **Panel Termux backups/<panel host>** in that person's Drive. There is no account
to make, no card, and nothing to copy. Two one-time steps in Google Cloud come first, each as one prefilled link with
a Check button: **Turn on the Google Drive API** and **Publish your Google app** (needed because Testing apps get
Drive tokens that expire after 7 days, R&D §3.3).

The run pipeline, manifest, SHA256SUMS, retention-from-records and restore test stay the same. Only the "where to write
/ read / delete" part gets a second implementation next to S3. S3/R2 moves under **Advanced** and keeps working
unchanged for existing installs. Telegram as a target and backup encryption are not in this release (Q5, Q6).

## 1. Goals and non-goals

Goals

- G1. A non-technical user with only a Google account sets up off-phone backups from the panel in under 3 minutes,
  without typing or pasting anything.
- G2. Each failure names the exact missing step and gives the link that fixes it (API off, app in Testing, Drive box
  not ticked, access removed, Drive full).
- G3. Backups survive flaky mobile networks: a dropped connection resumes the upload, it does not start over.
- G4. Backups never fill the user's Google storage to the point where Gmail stops (quota guard).
- G5. Existing S3/R2 installs behave exactly as before after the upgrade, with no action needed.
- G6. Restore test ("Restore to a new database") and restore-to-a-new-phone work from Drive.

Non-goals (this release)

- Telegram as a backup target (Q6), backup encryption (Q5), a "download the whole run as one file" button (Q9),
  Google Picker, `drive.appdata`, a separate panel-owned OAuth flow (Q2), multiple targets at once.

## 2. Decisions of this plan

| #   | Decision                                                                                                                                                                                                                   | Why (R&D)                                                         |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------- |
| N1  | Scope `https://www.googleapis.com/auth/drive.file` only.                                                                                                                                                                   | Non-sensitive, recommended, no verification (§3.3)                |
| N2  | Grant through Better Auth `linkSocial` on the current super admin's Google account with `additionalParams: { access_type: "offline", prompt: "consent" }`. Normal sign-in stays unchanged.                                 | No second redirect URI (§3.3)                                     |
| N3  | Access tokens on the server come from `auth.api.getAccessToken({ body: { accountId, userId } })` (refreshes when needed). The panel never stores its own copy of the token.                                                | One token store (§3.3)                                            |
| N4  | `account.encryptOAuthTokens: true` in `createAuth`. Existing plain rows keep working (Better Auth passes them through).                                                                                                    | `panel.db` itself is backed up (§3.3)                             |
| N5  | Files go to a normal visible folder `Panel Termux backups/<host of APP_BASE_URL>/<yyyy-mm-dd HHMMSS>/`, one subfolder per run, with the same file names as S3 (`<db>.dump`, `panel.db`, `SHA256SUMS`, `manifest.json`, …). | Restore from the Drive app on any phone (§3.3 appdata)            |
| N6  | Every Drive item uses a resumable upload (also small files), chunk 8 MiB (32 × 256 KiB), resume from `Range` after a drop.                                                                                                 | Flaky network (§3.3 Uploads)                                      |
| N7  | After upload, check the Drive file's `size` (and `sha256Checksum` when Drive returns it, lab L4) against the local file. Mismatch → delete the file, `upload_mismatch` (same as S3).                                       | Same contract as S3 `stat`                                        |
| N8  | Quota guard before each item: skip it with `quota_low` when `usage + itemSize > 90% of limit`. No `limit` (unlimited) → no guard.                                                                                          | Gmail stops over quota (§3.3 Quota)                               |
| N9  | Retention is unchanged (records only, K3). Delete uses the stored Drive file id; a run folder is deleted once every item in it is pruned.                                                                                  | K3                                                                |
| N10 | Item downloads (Backups page) stream through the panel (`GET …/download` proxies `files.get?alt=media`), with the same role rules as today (`secrets` = super_admin + fresh session). No presigned URL exists for Drive.   | Drive has no presign                                              |
| N11 | One active target at a time: `backup.target` = `gdrive` or `s3`. Each run records its target, so retention and downloads of older runs use the target they were written to, while that target is still configured.         | Switching must not delete from the wrong place                    |
| N12 | No backup encryption in 0.8.0. The UI says where the files are and who can read them. `secrets` stays opt-in with the existing warning, now naming Drive.                                                                  | §3.5: a lost key is worse than a readable Drive for this audience |

## 3. UX (English; Indonesian through `tr()`)

### 3.1 Settings → Backup (`/dev/settings#backup`)

Order on the page:

1. **Google Drive (recommended)** card.
2. Schedule and retention fields (unchanged: hour, days, minimum runs, max item size, include secrets).
3. **Advanced: S3-compatible storage (R2, Backblaze B2, …)**, collapsed by default, showing the five existing fields
   unchanged. Help text: "Needs a storage account and a bucket. Cloudflare R2 asks for a payment method; Backblaze B2
   does not." When `backup.target = s3` the section is expanded and marked "In use".

Drive card states:

| State           | What the card shows                                                                                                                                                                                                                                                                                                                        |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Not connected   | "Back up to your own Google Drive. Free, no card, no bucket." Checklist: **1. Turn on the Google Drive API** [Open Google Cloud] [Check]; **2. Publish your Google app** [Open Google Cloud] [I did it]; then the **Connect Google Drive** button (enabled after step 1 passes; step 2 is a confirmation the panel cannot read, see §3.3). |
| Connected       | "Connected to Google Drive of `<email>` (connected by `<name>` on `<date>`)." "Drive storage: 3.1 GB of 15 GB used (Panel Termux: 1.2 GB)." Buttons **Test**, **Open folder in Drive** (`webViewLink` of the root folder), **Back up now**, **Disconnect**.                                                                                |
| Needs attention | The red line from §5 with one action button (Reconnect / Open Google Cloud / Free up space).                                                                                                                                                                                                                                               |

The **Connect** button is shown only to super admins. A connected Drive always belongs to one person; another super
admin can **Reconnect** to move backups to their own Drive (a new root folder; old runs stay where they were, N11).

### 3.2 Connect flow

1. The UI calls `authClient.linkSocial({ provider: "google", scopes: [DRIVE_FILE_SCOPE], callbackURL:
"/dev/settings?drive=connected#backup", additionalParams: { access_type: "offline", prompt: "consent" } })`.
2. Google shows account choice + consent. Back on the panel, the page calls `POST /api/dev/backup/drive/connect`.
3. The server finds the user's Google account row (`account.providerId = "google"`, `userId = me`). It checks that
   `scope` contains `drive.file` and that a refresh token exists, then calls `about.get` (API on? quota) and creates or
   finds the root folder (`name = 'Panel Termux backups' and mimeType = folder and trashed = false`, then the host
   subfolder). It saves `backup.gdrive_account_id`, `backup.gdrive_folder_id`, `backup.gdrive_connected_at`, sets
   `backup.target = gdrive`, and audits `backup.drive_connect`.
4. Failures go back to the card with the exact message from §5 (no stack, no token).

If the super admin linked a different Google account in step 1, that account is now also a sign-in method for the
same panel user (Better Auth behavior). The card names the email so it is clear whose Drive holds the backups.

### 3.3 Prefilled links (Rule 15: constants in `backup.drive.links.ts`)

| Step              | Link                                                                                                                                                                                                                                                                                                 | Check                                                                                                                                                                      |
| ----------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Turn on Drive API | `https://console.cloud.google.com/flows/enableapi?apiid=drive.googleapis.com`, plus `&project=<project number>` from the `GOOGLE_CLIENT_ID` prefix if lab L3 shows the console accepts a number there. After a failed call, the exact URL from Google's `accessNotConfigured` error is used instead. | Before connect: none possible without a token, so the button only opens the link. After connect: `about.get`.                                                              |
| Publish app       | `https://console.cloud.google.com/auth/audience` (+ `?project=` as above). Text: "Press **Publish app** and confirm. Your app uses only basic permissions, so Google does not review it."                                                                                                            | The panel cannot read the publishing status. "I did it" stores `backup.gdrive_published_ack` only to hide the step; §5 catches the 7-day expiry if it was not really done. |

`docs/cli/google.md` (and the `id` copy) change too: step 2 becomes "Publish the app (Audience → Publish app)". The
Test users step is kept as "optional while trying the panel", with a note that Drive backups stop after 7 days in
Testing. `panel init` prints the same note when it asks for the Google client (one line, no new prompt).

### 3.4 Backups page (`/panel/backups`)

- Header line: "Backups go to Google Drive (`<email>`) · 3.1 GB of 15 GB used" or "… to S3 bucket `<bucket>`".
- Item download: Drive items use the proxied download (N10); S3 items keep the presigned URL.
- Restore hints: unchanged commands. The per-item hint for Drive says "Download `<file>` from the Drive folder
  **Panel Termux backups/<host>/<run>**, then run: …".
- Overview / problems: `backup_not_configured` on a new install links to the Drive card (`/dev/settings#backup`).

## 4. Data model, settings, migration

### 4.1 Settings (`settings.registry.ts`, all non-secret; tokens stay in Better Auth's `account` table)

| Key                           | Default  | Validate                  | Meaning                                                             |
| ----------------------------- | -------- | ------------------------- | ------------------------------------------------------------------- |
| `backup.target`               | `gdrive` | `oneOf("gdrive", "s3")`   | Active target. Migration sets `s3` on installs that already use S3. |
| `backup.gdrive_account_id`    | –        | Better Auth id shape      | `account.id` that holds the Drive grant                             |
| `backup.gdrive_folder_id`     | –        | Drive id `[A-Za-z0-9_-]+` | Host folder under "Panel Termux backups"                            |
| `backup.gdrive_connected_at`  | –        | ISO date                  | Drives the "still in Testing?" hint (§5)                            |
| `backup.gdrive_published_ack` | `off`    | `onOff`                   | Hides checklist step 2                                              |

`backup.prefix` stays S3-only (the Drive layout is fixed, N5). `readBackupConfig` returns `target` plus either
`s3: S3Config | null` or `gdrive: { accountId, userId, folderId } | null`. `missing` names the Drive keys for the Drive
target, so `status().configured` and `backup_not_configured` keep their meaning.

### 4.2 Run records

- `backup_run.target text NOT NULL DEFAULT 's3'` (new column). Each run is written to exactly one target (N11).
- `BackupItemRow.remoteId?: string | null` (JSON field, no migration): the Drive file id. `key` keeps the logical path
  `Panel Termux backups/<host>/<run>/<file>` for display and hints. A run-level `remoteFolderId` goes into the same
  JSON on the `manifest` item, which avoids a second column.

### 4.3 Migration `0010_backup_target.sql` (Rule 4; next free number when built)

```sql
-- Backup target per run (PLAN/10 N11). Every run before 0.8.0 went to S3, so the default backfills them.
-- SQLite has no ADD COLUMN IF NOT EXISTS: the drizzle journal is the guard (same as 0009).
ALTER TABLE `backup_run` ADD `target` text DEFAULT 's3' NOT NULL;
--> statement-breakpoint
-- Installs that already had S3 configured keep it as the active target; new installs default to Google Drive.
-- OR IGNORE keeps a value the owner already set.
INSERT OR IGNORE INTO `setting` (`key`, `value`)
SELECT 'backup.target', 's3'
WHERE EXISTS (SELECT 1 FROM `setting` WHERE `key` = 'backup.s3_bucket');
```

Make it with `bun run db:generate` (journal + snapshot) and add the hand-written `INSERT`, like 0009. The panel applies
migrations at boot (`src/server/db/migrate.ts`): start it locally on copies of a 0.6.x `panel.db` with and without S3
settings and check both cases before going further.

## 5. Failure handling and messages

All Drive calls go through one client (`backup.drive.client.ts`) that maps Google responses to a `DriveError` code
and never puts a token in a message (Rule 7, same redaction idea as `telegram.client.ts`).

| Code                     | Detected by                                                                         | Message (card + problem)                                                                                                                                                        | Action button        | Severity |
| ------------------------ | ----------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------- | -------- |
| `drive_api_off`          | 403 `accessNotConfigured` / `SERVICE_DISABLED`                                      | "The Google Drive API is off in your Google Cloud project. Turn it on, wait one minute, then press Test."                                                                       | Open link from error | danger   |
| `drive_scope_missing`    | `account.scope` lacks `drive.file` after link                                       | "Google did not give Drive access. Press Connect again and tick the box 'See, edit, create and delete only the specific Google Drive files you use with this app'."             | Connect              | danger   |
| `drive_no_refresh_token` | link returned no refresh token                                                      | "Google did not give long-term access. Press Connect again." (`prompt=consent` should prevent this)                                                                             | Connect              | danger   |
| `drive_testing_expired`  | `invalid_grant` on refresh **and** `now - gdrive_connected_at` between 6 and 8 days | "Google stopped the access after 7 days because your Google app is still in **Testing**. Publish it, then press Reconnect."                                                     | Open Audience page   | danger   |
| `drive_access_revoked`   | `invalid_grant` otherwise, or the account row is gone                               | "Google Drive access was removed (in your Google account settings, or the account was unlinked). Press Reconnect."                                                              | Reconnect            | danger   |
| `drive_quota_low`        | N8 guard, or 403 `storageQuotaExceeded`                                             | "Google Drive is almost full: 13.6 of 15 GB used. The backup of `<item>` (1.2 GB) was skipped so Gmail keeps working. Free up space in Drive or lower **Keep backups (days)**." | Open Drive storage   | warning  |
| `drive_rate_limited`     | 403 `userRateLimitExceeded` / 429 after retries                                     | "Google Drive is busy. The next backup will try again." (item failed, run partial)                                                                                              | –                    | warning  |
| `drive_unreachable`      | network errors after the retry budget                                               | "Could not reach Google Drive (no internet?). Uploaded parts are kept for a week; the next run continues."                                                                      | Back up now          | warning  |

The danger codes become one new problem `backup_target_error` (kind `backup`, params `{ code }`, link
`/dev/settings#backup`). The alert engine already sends warning/danger problems to Telegram, so a revoked or expired
token reaches the owner's phone the same day without new alert code. The scheduler logs and skips a run when the target
has a danger error (like `keyMismatch` today, at most once a day).

### 5.1 Flaky network (N6)

- Per item: start a resumable session (`POST …/upload/drive/v3/files?uploadType=resumable`, metadata `name`, `parents`,
  `appProperties: { panelRunId, kind, name }`). Keep the session URI in memory and in the run row (`items[i].session`)
  until the item is done, so a panel restart in the middle can resume within a week.
- Send 8 MiB chunks with `Content-Range`. On a connection error or 5xx: wait 2, 4, 8, 16, 32 s (cap 60 s, at most 8
  tries per chunk, `ponytail:` comment naming the budget), ask the status (`Content-Range: bytes */<size>`), and go on
  from the returned `Range`. 404 or other 4xx on the session → one new session from the start, then fail the item.
- The item temp file stays until the item is done or fails (today it is removed in `finally`, which stays true).
- One run at a time, same lock as today. No parallel uploads (phone bandwidth and battery).

## 6. Code plan (files; owners decided at build time)

| File                                                                                                                                        | Change                                                                                                                                                                                                                   |
| ------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `src/server/backup/backup.target.ts` (new)                                                                                                  | `BackupTarget` type: `put(name, file) → { remoteId, size }`, `remove(ref)`, `open(ref) → ReadableStream`, `quota() → {limit, usage} \| null`, `describe(e)`. Two implementations: S3 (wraps today's `S3Like`) and Drive. |
| `src/server/backup/backup.drive.client.ts` (new)                                                                                            | fetch-based Drive v3 calls: `about`, `findOrCreateFolder`, resumable upload, `get`, `delete`, `media`; error mapping (§5). No new dependency.                                                                            |
| `src/server/backup/backup.drive.links.ts` (new)                                                                                             | Link constants and builders (§3.3).                                                                                                                                                                                      |
| `src/server/backup/backup.drive.connect.ts` (new)                                                                                           | `connect`, `disconnect`, `test` used by routes.                                                                                                                                                                          |
| `backup.config.ts`, `backup.items.ts`, `backup.run.ts`, `backup.retention.ts`, `backup.restore.ts`, `backup.service.ts`, `backup.verify.ts` | Take a `BackupTarget` instead of `S3Like`+`S3Config`; record `target`/`remoteId`; quota guard in `runItem`; download proxy for Drive.                                                                                    |
| `src/server/auth/auth.service.ts`                                                                                                           | `account: { encryptOAuthTokens: true }`; a service-level `driveAccessToken(accountId, userId)` wrapper around `auth.api.getAccessToken`.                                                                                 |
| `src/server/system/external.clients.ts`                                                                                                     | `OfflineClients.drive` fake for fake mode (dev and Playwright).                                                                                                                                                          |
| `src/server/settings.registry.ts`, `drizzle/0010_backup_target.sql`, `src/server/db/schema/backup.schema.ts`                                | §4.                                                                                                                                                                                                                      |
| `src/server/panel/overview.problems.ts`, `overview.rules.ts`, `src/shared/monitor.types.ts`                                                 | `backup_target_error`, `quota_low` item warning.                                                                                                                                                                         |
| `src/web/dev/settings.*`, `src/web/backup/*`, `src/web/i18n/{en,id}.backup.ts`, `en/id.settings.ts`                                         | Drive card, Advanced section, header line, messages.                                                                                                                                                                     |
| `README.md` (Backup and restore, Settings table, Restore to a new phone), `docs/cli/google.md` (+ `id`), `CHANGELOG.md`                     | Rule 16; written once at the end.                                                                                                                                                                                        |

File sizes: `backup.service.ts` is 272 lines (limit 300). The download proxy goes into `backup.download.ts` (new), not
into the service.

## 7. Restore

- **Restore test** ("Restore to a new database"): `target.open(item.remoteId)` streams to the temp file, then the
  same sha256 check and `restoreInto`. Runs written to S3 restore from S3 while S3 is still configured; otherwise
  `400 target_not_configured` with "This backup is in S3; fill in the Advanced S3 settings to restore it".
- **New phone** (README runbook): a Drive variant of step 2. In the Drive app (or drive.google.com on any device), open
  **Panel Termux backups/<host>/<newest run>**, download the folder (the web download makes a zip), copy it to the phone
  (`termux-setup-storage`, `~/storage/downloads`), then run the existing steps from `sha256sum -c` on. No rclone
  needed for Drive.
- Panel-side "restore from Drive on a new phone" (list old runs with `drive.file`) works only if the new panel uses
  the **same Google Cloud project** (R&D R4, lab L9). The runbook says to reuse the same OAuth client values when
  possible. Building that in-panel listing is out of scope.

## 8. Retention and quota

- Retention rules are unchanged (days, minimum runs, last good item kept). With Drive's small quota, the Settings
  page shows an estimate under the retention fields: "About 2.4 GB for 14 days of backups (last run: 170 MB)". When the
  estimate is above 50% of the free space, it shows a warning (no blocking).
- `quota()` is read once per run (before the first item) and cached for `status()` for at most 1 hour
  (`DRIVE_QUOTA_TTL_MS`), so the monitor tick does not call Google every minute.
- `AccessDenied` on S3 still stops retention for that run (K21). Drive never refuses deletes of files the app owns. A
  404 on delete (user removed the file by hand) counts as deleted.

## 9. Security checklist (Rule 7)

- The refresh/access tokens live only in Better Auth's `account` row, encrypted (N4). They never go into settings,
  logs, audit meta, problem params, API responses or child process arguments.
- Every Drive error message is built from the HTTP status + Google `reason`, never from headers. A test asserts no
  `ya29.` / `1//` token shapes in logs.
- Download proxy: same role checks as today; `Content-Disposition: attachment`; streams, no full file in memory.
- The connecting user must be super_admin with a fresh session (`assertFresh`, like secrets downloads).
- `drive.file` cannot read any other file in the user's Drive; the panel never asks for `drive` or `drive.readonly`.

## 10. Tests (`bun test`, existing runner)

- `tests/backup.drivemock.ts` (new, next to `backup.s3mock.ts`): `Bun.serve` fake of the Drive endpoints used
  (resumable init/chunks/status, files list/get/delete/media, about) with switches: drop the connection after N bytes,
  503 once, 404 session, 403 `accessNotConfigured` (with an enable URL in the message), 403 `storageQuotaExceeded`,
  429, `invalid_grant` from a fake token endpoint.
- `tests/backup.drive.client.test.ts`: chunk sizes are multiples of 256 KiB; resume continues at `Range + 1` (byte-exact
  file in the fake); 404 → one restart; error codes map as in §5; no token in any error text.
- `tests/backup.drive.run.test.ts`: a full run to the fake Drive gives the same items, SHA256SUMS and manifest as
  the S3 run test; `remoteId` stored; quota guard skips a large item with `quota_low`; partial status.
- `tests/backup.retention.test.ts` (extend): Drive deletes by id; 404 counts as deleted; runs of the other target are
  left alone.
- `tests/backup.restore.test.ts` (extend): restore test from Drive; S3 run while target is Drive → `target_not_configured`.
- `tests/backup.drive.connect.test.ts`: scope missing, no refresh token, API off, success creates folders once
  (second connect reuses them).
- `tests/overview.problems.test.ts` (extend): `backup_target_error` codes; `invalid_grant` on day 7 after connecting
  gives the Testing text, on day 30 the revoked text.
- Migration test: 0.6.x DB with S3 settings → `backup.target = s3`, runs `target = s3`; without → no row, default `gdrive`.
- Auth: `encryptOAuthTokens` on, a plain pre-existing token row still signs in (Better Auth pass-through).
- Web: `src/web/dev/settings.test.tsx` (extend) for the card states and the collapsed Advanced section.

## 11. Lab on POCO (experimental phone, owner 2026-11-27: safe to test/wipe)

Needs a throwaway Google account and a Cloud project made by the owner (Q8).

| #   | Check                                                                                                                                                                                           |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| L1  | Connect on an app in **Testing**: consent screen text, granular checkbox shown? untick → `drive_scope_missing`. Note the date; on day 8 the scheduled run must raise `drive_testing_expired`.   |
| L2  | Publish the app (only openid/email/profile + `drive.file`): no "unverified app" screen? What the consent screen shows without brand verification. Is declaring the scope on Data access needed? |
| L3  | Drive API off: the exact 403 text and link; does the console accept `project=<number>` in `flows/enableapi` and `auth/audience`?                                                                |
| L4  | 500 MB dump upload; turn on airplane mode for 30 s mid-upload; upload resumes and the Drive file sha256 (`sha256Checksum` field, if present) matches.                                           |
| L5  | Quota line matches Google One's storage page; a fake small `limit` (test switch) triggers `quota_low`.                                                                                          |
| L6  | Retention deletes files and the run folder; quota goes down (no trash).                                                                                                                         |
| L7  | Revoke at myaccount.google.com → Security → third-party access → next run raises `drive_access_revoked` and the Telegram alert arrives.                                                         |
| L8  | Restore test from Drive into `<db>_r<stamp>`; drop it.                                                                                                                                          |
| L9  | New panel with the **same** OAuth client sees old files; with a **different** Cloud project it does not (confirms R&D R4).                                                                      |
| L10 | CPU/battery during a 500 MB upload (sampler), compared with the S3 run.                                                                                                                         |

## 12. Rollout

- Version **0.8.0** (0.7.0 is the tunnel API token release, PLAN/09). Minor bump: new default target, new setting,
  migration.
- Waves: W1 `BackupTarget` refactor with S3 only (no behavior change, all current tests green) → W2 Drive client +
  fake + tests → W3 connect flow, settings, migration, problems → W4 UI + i18n → W5 docs (README, google.md, CHANGELOG)
  → lab L1–L10 → release.
- CHANGELOG (user view): Added "Back up to Google Drive with one button (free, no card)"; Changed "S3/R2 settings moved
  to Advanced; existing S3 backups keep working"; Changed "Google sign-in guide: publish the Google app".
- Rollback: 0.8.0 → 0.7.x leaves the `target` column and settings unused (older code ignores them), S3 installs keep
  working. Drive-only installs have no backups after a rollback; the release notes say so.

## 13. Risks

See R&D §6 (R1–R6). Extra for the build: Better Auth upgrades may change `linkSocial`/`getAccessToken` (pin the minor,
and keep the connect test in CI); the per-run Drive folder count grows with retention (14–20 folders, fine).

## 14. Telegram and encryption (deferred, for the record)

If the owner wants Telegram later (Q6): reuse the alert bot and chat; send only items ≤ 19 MiB as encrypted parts
(AES-256-GCM, key from a recovery code the user downloads once); no retention (48-hour delete limit), so the chat
keeps every copy; in-panel restore through `getFile` per part. Encryption needs a `panel backup decrypt` CLI for the
new-phone path. Both are their own plan.

## 15. Open questions for the owner (with recommendations)

| #   | Question                                                                                                                          | Recommendation                                                                                                                        |
| --- | --------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| Q1  | Google Drive as the default target for new installs, S3/R2 under Advanced?                                                        | **Yes.** It is the only option without a card, bucket or fields.                                                                      |
| Q2  | Grant through Better Auth `linkSocial` (no new redirect URI) or a panel-owned OAuth flow (second redirect URI)?                   | **linkSocial.** No copy step. Revisit only if tying the grant to one admin's account causes trouble in the lab.                       |
| Q3  | Turn on Better Auth `encryptOAuthTokens`?                                                                                         | **Yes.** `panel.db` is in every backup; existing rows keep working.                                                                   |
| Q4  | Change the Google guide to "Publish app" for everyone (this drops the Test users gate; sign-in is already open with role `user`)? | **Yes**, with the Test users list kept as an optional step while trying the panel. Drive does not work long-term in Testing.          |
| Q5  | Encrypt Drive backups?                                                                                                            | **No for 0.8.0** (N12). A lost key is the worse failure for this audience; revisit with a recovery-code design if users ask.          |
| Q6  | Telegram as a backup target?                                                                                                      | **Not in 0.8.0.** 20 MB download limit, no retention, needs encryption (§14). Telegram keeps doing alerts, including backup failures. |
| Q7  | Quota guard threshold?                                                                                                            | **90%** of the Google limit, per item.                                                                                                |
| Q8  | Lab account: will the owner make a throwaway Google account + Cloud project for L1–L10 (like the Cloudflare tokens in F9)?        | **Yes**, and put the client id/secret on POCO as files, not in chat.                                                                  |
| Q9  | A "Download the latest backup as one file" button for users without any cloud account?                                            | **Later**, as a small separate item; per-item download already exists.                                                                |
| Q10 | Release as 0.8.0 after the tunnel token 0.7.0?                                                                                    | **Yes.** Keeps 0.7.0 small; this plan touches backup, auth and settings.                                                              |
| Q11 | Mention Backblaze B2 ("no card") in the Advanced help text and README?                                                            | **Yes, one line**, after the owner confirms the 10 GB free figure on their B2 account page.                                           |
