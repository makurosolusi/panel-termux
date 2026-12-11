// Google Drive target and whole-panel restore contract (PLAN/10). Dates are ISO-8601 strings.

/** The only Google scope the panel asks for (PLAN/10 N1): files this app created, nothing else. */
export const DRIVE_FILE_SCOPE = "https://www.googleapis.com/auth/drive.file";

/** Coded Google Drive failure (PLAN/10 §5); `drive_not_connected` = no grant stored. */
export type DriveErrorCode =
  | "drive_not_connected"
  | "drive_api_off"
  | "drive_scope_missing"
  | "drive_no_refresh_token"
  | "drive_testing_expired"
  | "drive_access_revoked"
  | "drive_quota_low"
  | "drive_rate_limited"
  | "drive_unreachable"
  | "drive_error";

/** Google storage of the connected account, in bytes. */
/** Drive space outlook: where backups level off, and whether to warn early. */
export type DriveForecast = {
  /** Expected bytes of backups once retention is full. */
  steadyBytes: number;
  /** Days until usage reaches the guard; null = it fits. */
  daysToGuard: number | null;
  warn: boolean;
};

export type DriveQuota = {
  /** null = unlimited (no quota guard). */
  limit: number | null;
  usage: number;
  /** Sizes of this panel's live (non-pruned) Drive items, from run records. */
  panelUsage: number;
  /** When `limit`/`usage` were read (cached up to 1 h). */
  at: string;
  forecast?: DriveForecast | null;
};

/** GET /api/dev/backup/drive and BackupStatus.drive. Never holds a token. */
export type DriveStatus = {
  connected: boolean;
  /** Google email of the account that holds the grant. */
  email: string | null;
  /** Panel user who connected it. */
  connectedBy: { id: string; name: string } | null;
  connectedAt: string | null;
  /** webViewLink of the host folder. */
  folderUrl: string | null;
  /** `Panel Termux backups/<host>` (display only). */
  folderPath: string;
  quota: DriveQuota | null;
  /** Last known problem (last run, test or connect); null = fine. */
  error: DriveErrorCode | null;
  /** Masked technical detail (HTTP status + Google reason). */
  errorDetail: string | null;
  /** Enable-API link: the one from Google's error when known, else the generic prefilled link. */
  enableApiUrl: string;
  /** OAuth Audience page (Publish app). */
  audienceUrl: string;
  /** Google account storage page. */
  storageUrl: string;
  /** "I did it" on checklist step 2 (Publish app). */
  publishedAck: boolean;
};

/** 200 response of POST /api/dev/backup/drive/test (also when the test failed). */
export type DriveTest = {
  ok: boolean;
  code: "ok" | DriveErrorCode;
  detail: string | null;
  ms: number;
  quota: DriveQuota | null;
};

/** Whether the secret settings inside a panel.db backup decrypt with this phone's data key. */
export type PanelRestoreKeyCheck = {
  /** true = every secret setting of the backup is readable with the current data key. */
  ok: boolean;
  /** Secret setting keys of the backup that will be unreadable after the restore. */
  unreadable: string[];
  /** The backup holds Google tokens encrypted with another key: Drive must be reconnected after the restore. */
  driveReconnect: boolean;
};

/** 202 body of POST /api/dev/backup/runs/:id/restore-panel; the panel restarts `restartInMs` later. */
export type PanelRestoreStarted = {
  runId: string;
  /** File name of the VACUUM INTO copy of the replaced database in data/snapshots. */
  snapshot: string;
  restartInMs: number;
  keyCheck: PanelRestoreKeyCheck;
};

/** Last finished whole-panel restore (BackupStatus.panelRestore). */
export type PanelRestoreDone = { at: string; runId: string; snapshot: string; keyCheck: PanelRestoreKeyCheck };
