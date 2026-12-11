import type { DriveErrorCode } from "@/shared/backup.drive.types";
import { msg } from "@/shared/i18n";

/** Google Drive backup copy (PLAN/10 §3, §5; Indonesian overlay in `id.backup.drive`). Term: "Google Drive". */
export const tBackupDrive = msg("backup.drive", {
  card: {
    title: "Google Drive backup (recommended)",
    description: "Back up to your own Google Drive. Free, no credit card, no storage account to set up.",
    loading: "Checking Google Drive…",
    loadFailed: "Couldn't read the Google Drive status. Reload the page and try again.",
    superAdminOnly: "Only a Super Admin can connect Google Drive.",
    inUse: "In use",
    notInUse: "Not in use",
  },
  steps: {
    intro: "Do these two things once in Google Cloud. Each button opens the right page.",
    one: {
      title: "1. Turn on the Google Drive API",
      body: "Press the button, then press Enable on the Google page.",
      open: "Open Google Cloud",
      check: "Check",
      done: "The Google Drive API is on.",
      connectFirst: "Press Connect Google Drive below first. The panel checks this step for you right after.",
    },
    two: {
      title: "2. Publish your Google app",
      body: "Press Publish app and confirm. Your app only uses basic permissions, so Google doesn't review it. Without this, Google stops the backups after 7 days.",
      brandingTitle: "Google keeps Publish app switched off until Branding is complete. Fill it in first:",
      branding: {
        open: "Open Branding",
        appName: "App name",
        home: "App home page",
        privacy: "Privacy policy link",
        terms: "Terms of service link",
        domain: "Authorized domain",
        emails: "User support email and Developer contact email: your own email address.",
        copy: (field: string) => `Copy ${field}`,
      },
      open: "Open Google Cloud",
      ack: "I did it",
      acked: "Marked as done.",
      undo: "Undo",
    },
  },
  connect: {
    button: "Connect Google Drive",
    reconnect: "Reconnect",
    connecting: "Connecting…",
    working: "Finishing the connection…",
    connected: "Google Drive is connected.",
    connectedBanner: "Google Drive is connected. Backups now go to your Drive.",
    linkErrors: {
      email_does_not_match:
        "You picked a different Google account than the one you sign in to the panel with. Press Connect again and choose the same Google account. Tip: use an incognito window so Google doesn't pick another account for you.",
      access_denied: "Google access was not allowed. Press Connect again and allow it.",
      generic: "Google could not connect the account. Press Connect again.",
    },
    note: "Google asks you to allow Panel Termux to use only the files it creates in your Drive.",
    reauth: "For safety, sign in again first (session older than 15 minutes). Then press Connect again.",
    startFailed: "Couldn't open the Google page. Check the internet connection and try again.",
  },
  connected: {
    summary: (email: string, name: string, date: string) =>
      `Connected to the Google Drive of ${email} (by ${name}, ${date}).`,
    summaryNoName: (email: string, date: string) => `Connected to the Google Drive of ${email} (${date}).`,
    folder: "Backups go to the Drive folder",
    storage: (used: string, limit: string, panel: string) =>
      `Drive storage: ${used} of ${limit} used (Panel Termux: ${panel}).`,
    storageUnlimited: (used: string, panel: string) => `Drive storage: ${used} used (Panel Termux: ${panel}).`,
    forecastSteady: (size: string) => `Backups level off at ~${size}.`,
    forecastNow: "Drive is at 90% now.",
    forecastFull: (days: number) => `Drive reaches 90% in ~${days} ${days === 1 ? "day" : "days"}.`,
    test: "Test",
    testing: "Testing…",
    openFolder: "Open folder in Drive",
    disconnect: "Disconnect",
    disconnectTitle: "Disconnect Google Drive?",
    disconnectBody:
      "The panel stops backing up and forgets this connection. The files already in your Drive stay there. To also remove the permission, open your Google account → Security → Third-party access.",
    disconnectButton: "Disconnect",
    disconnected: "Google Drive disconnected.",
    testOk: (ms: number) => `Google Drive works (${ms} ms).`,
    detail: "Technical details",
  },
  errors: {
    drive_not_connected: "Google Drive isn't connected yet. Press Connect Google Drive.",
    drive_api_off:
      "The Google Drive API is off in your Google Cloud project. Turn it on, wait one minute, then press Test.",
    drive_scope_missing:
      "Google did not give Drive access. Press Connect again and tick the box 'See, edit, create and delete only the specific Google Drive files you use with this app'.",
    drive_no_refresh_token: "Google did not give long-term access. Press Connect again.",
    drive_testing_expired:
      "Google stopped the access after 7 days because your Google app is still in Testing. Publish it, then press Reconnect.",
    drive_access_revoked:
      "Google Drive access was removed (in your Google account settings, or the account was unlinked). Press Reconnect.",
    drive_quota_low:
      "Google Drive is almost full. Backups that would fill it are skipped so Gmail keeps working. Free up space in Drive or lower Keep backups (days).",
    drive_rate_limited: "Google Drive is busy. The next backup will try again.",
    drive_unreachable:
      "Could not reach Google Drive (no internet?). Uploaded parts are kept for a week; the next backup continues.",
    drive_error: "Google Drive refused the request. See the technical details below.",
  } satisfies Record<DriveErrorCode, string>,
  paused: "Scheduled backups are paused until this is fixed. Back up now still works once it is.",
  quotaLow: (used: string, limit: string) =>
    `Google Drive is almost full: ${used} of ${limit} used. Backups that would fill it are skipped so Gmail keeps working. Free up space in Drive or lower Keep backups (days).`,
  actions: {
    enableApi: "Open Google Cloud",
    audience: "Open Publish page",
    storage: "Open Drive storage",
    backupNow: "Back up now",
  },
  advanced: {
    title: "Advanced: S3-compatible storage (R2, Backblaze B2, …)",
    help: "Needs a storage account and a bucket. Cloudflare R2 asks for a payment method; Backblaze B2 does not.",
    useS3: "Use S3 for backups",
    useDrive: "Use Google Drive for backups",
    switched: "Backup destination changed.",
    inUse: "In use",
  },
  header: {
    drive: (email: string, used: string, limit: string) =>
      `Backups go to Google Drive (${email}) · ${used} of ${limit} used`,
    driveUnlimited: (email: string, used: string) => `Backups go to Google Drive (${email}) · ${used} used`,
    driveNoEmail: "Backups go to Google Drive.",
    s3: (bucket: string) => `Backups go to the S3 bucket ${bucket}`,
    s3NoBucket: "Backups go to S3 storage.",
    notConnected: "Google Drive isn't connected yet.",
    connectLink: "Open Google Drive setup",
  },
  item: {
    driveHint: (file: string, folder: string) => `Download ${file} from the Drive folder ${folder}, then run:`,
    quotaLow: "Skipped because Google Drive is almost full.",
  },
  panelRestore: {
    button: "Restore panel.db",
    title: "Restore the panel database from this backup?",
    body: (when: string) =>
      `The panel replaces its own database (users, settings, history) with the one from the backup of ${when}, then restarts by itself. A copy of the current database is saved on the phone first. Sites, apps, and databases are not touched.`,
    signedOut:
      "Everyone, including you, will usually be signed out: the backup's database has no current sign-in. Sign in with Google again afterwards.",
    otherDrive:
      "If a backup was written to someone else's Google Drive and Drive was reconnected since, downloading that backup from the panel fails. Download it from that Drive by hand.",
    keyWarning:
      "The backup must have been made with this phone's data key (the file `data/secret`). If it wasn't, the stored secrets in the backup can't be read afterwards and you would enter them again.",
    confirm: "Restore panel.db",
    started: "Restore started. The panel restarts in a moment.",
    keyMismatchTitle: "Different data key",
    keyMismatchBody: (list: string) =>
      `This backup was made with a different data key (data/secret). After the restore, these settings can't be read: ${list}. You can restore the old data key file first (Settings → Security → data key), or continue and enter those settings again (Administration → System health).`,
    driveReconnect: "Google Drive must be connected again after this restore.",
    continueAnyway: "Restore anyway",
    done: (when: string) =>
      `The panel database was restored (${when}). The previous one is kept as a copy on the phone.`,
    doneKeyWarning: (list: string) => `These settings can't be read and need to be entered again: ${list}.`,
    doneReconnect: "Reconnect Google Drive under Settings → Backup.",
    errors: {
      confirm_mismatch: "What you typed doesn't match the panel address. Type it again exactly.",
      forbidden: "Only a Super Admin can restore the panel database.",
      key_mismatch: "This backup was made with a different data key.",
      integrity_failed: "The backup file is damaged, so nothing was changed.",
      checksum_mismatch: "The backup file's content differs from when it was made. Don't use this backup.",
      download_failed: "The backup file couldn't be downloaded from storage.",
    },
  },
} as const);
