import { and, desc, eq } from "drizzle-orm";
import {
  DRIVE_FILE_SCOPE,
  type DriveForecast,
  type DriveStatus,
  type DriveTest,
} from "../../shared/backup.drive.types";
import { recordAudit } from "../audit.service";
import { account, user } from "../db/schema";
import { ApiError } from "../routes/http.error";
import { type SettingsDeps, setSetting } from "../settings.service";
import { DriveError } from "./backup.drive.client";
import { DRIVE_ENABLE_API_URL, GOOGLE_AUDIENCE_URL, GOOGLE_STORAGE_URL } from "./backup.drive.links";
import {
  clearDriveConnection,
  DRIVE_OWNER_DEMOTED,
  type DriveState,
  driveOwnerIsSuperAdmin,
  patchDriveState,
  readDriveState,
} from "./backup.drive.state";
import { DRIVE_ROOT_FOLDER } from "./backup.drive.target";
import { panelHost } from "./backup.run";
import { driveClientFor, type TargetDeps } from "./backup.targets";

// Connect / test / disconnect of the Drive target (PLAN/10 §3.2). The grant itself is made in the browser by Better
// Auth linkSocial; this side checks what Google gave, makes the folders and remembers which account to use.

/** What the connect flow needs. */
export type DriveConnectDeps = SettingsDeps & TargetDeps;

const hasDriveScope = (scope: string | null) => (scope ?? "").split(/[\s,]+/).includes(DRIVE_FILE_SCOPE);

/** Drive space seen by the backups: live bytes and the outlook for a given account quota (backup.stored.ts). */
export type DriveSpace = {
  panelBytes: number;
  forecast: (q: { limit: number | null; usage: number }) => DriveForecast | null;
};

/** DriveStatus from the stored state; `space.panelBytes` = sizes of live Drive items (from run records). */
export function driveStatus(deps: DriveConnectDeps, space: DriveSpace): DriveStatus {
  const s = readDriveState(deps.db);
  const by = s.userId ? deps.db.select({ name: user.name }).from(user).where(eq(user.id, s.userId)).get() : undefined;
  const demoted = Boolean(s.accountId) && !driveOwnerIsSuperAdmin(deps.db, s);
  return {
    connected: Boolean(s.accountId && s.folderId) && !demoted,
    email: s.email ?? null,
    connectedBy: s.userId && by ? { id: s.userId, name: by.name } : null,
    connectedAt: s.connectedAt ?? null,
    folderUrl: s.folderUrl ?? null,
    folderPath: `${DRIVE_ROOT_FOLDER}/${panelHost()}`,
    quota: s.quota ? { ...s.quota, panelUsage: space.panelBytes, forecast: space.forecast(s.quota) } : null,
    error: demoted ? "drive_access_revoked" : s.accountId ? (s.error?.code ?? null) : null,
    errorDetail: demoted ? DRIVE_OWNER_DEMOTED : s.accountId ? (s.error?.detail ?? null) : null,
    enableApiUrl: s.error?.enableUrl ?? DRIVE_ENABLE_API_URL,
    audienceUrl: GOOGLE_AUDIENCE_URL,
    storageUrl: GOOGLE_STORAGE_URL,
    publishedAck: s.publishedAck ?? false,
  };
}

const fail = (e: DriveError) =>
  new ApiError(400, e.code, e.message, e.enableUrl ? { enableApiUrl: e.enableUrl } : undefined);

/**
 * POST /api/dev/backup/drive/connect, after linkSocial came back: picks the user's Google account row that holds
 * drive.file, checks for a refresh token, reads about (API on? email, quota), finds or creates
 * "Panel Termux backups/<host>", stores the connection, sets `backup.target = gdrive` and audits. 400 <DriveErrorCode>.
 */
export async function connectDrive(deps: DriveConnectDeps, userId: string): Promise<DriveState> {
  const rows = deps.db
    .select({ id: account.id, scope: account.scope, refresh: account.refreshToken })
    .from(account)
    .where(and(eq(account.userId, userId), eq(account.providerId, "google")))
    .orderBy(desc(account.updatedAt))
    .all();
  const row = rows.find((r) => hasDriveScope(r.scope));
  if (!row) throw fail(new DriveError("drive_scope_missing", "the Google account has no drive.file grant"));
  if (!row.refresh) throw fail(new DriveError("drive_no_refresh_token", "Google returned no refresh token"));
  const client = driveClientFor(deps, row.id, userId);
  try {
    const about = await client.about();
    const root = await client.findOrCreateFolder(DRIVE_ROOT_FOLDER, null);
    const host = await client.findOrCreateFolder(panelHost(), root.id);
    const q = about.storageQuota;
    const at = new Date().toISOString();
    const state = patchDriveState(deps.db, {
      accountId: row.id,
      userId,
      email: about.user?.emailAddress ?? null,
      folderId: host.id,
      folderUrl: host.webViewLink ?? null,
      connectedAt: at,
      error: null,
      quota: q ? { limit: q.limit ? Number(q.limit) : null, usage: Number(q.usage ?? 0), at } : null,
    });
    setSetting(deps, "backup.target", "gdrive", userId);
    recordAudit(deps.db, { actorId: userId, action: "backup.drive_connect", target: host.id });
    return state;
  } catch (e) {
    if (e instanceof DriveError) throw fail(e);
    throw e;
  }
}

/** POST /api/dev/backup/drive/test: about + host folder lookup; never throws; clears or records the last error. */
export async function testDrive(deps: DriveConnectDeps, actorId: string, space: DriveSpace): Promise<DriveTest> {
  const t0 = Date.now();
  const s = readDriveState(deps.db);
  let out: DriveTest;
  if (!s.accountId || !s.userId || !s.folderId) {
    out = { ok: false, code: "drive_not_connected", detail: null, ms: 0, quota: null };
  } else if (!driveOwnerIsSuperAdmin(deps.db, s)) {
    out = { ok: false, code: "drive_access_revoked", detail: DRIVE_OWNER_DEMOTED, ms: 0, quota: null };
  } else {
    try {
      const client = driveClientFor(deps, s.accountId, s.userId);
      const about = await client.about();
      await client.findOrCreateFolder(panelHost(), (await client.findOrCreateFolder(DRIVE_ROOT_FOLDER, null)).id);
      const q = about.storageQuota;
      const quota = q ? { limit: q.limit ? Number(q.limit) : null, usage: Number(q.usage ?? 0) } : null;
      const at = new Date().toISOString();
      patchDriveState(deps.db, { error: null, quota: quota && { ...quota, at } });
      out = {
        ok: true,
        code: "ok",
        detail: null,
        ms: Date.now() - t0,
        quota: quota && { ...quota, panelUsage: space.panelBytes, forecast: space.forecast(quota), at },
      };
    } catch (e) {
      if (!(e instanceof DriveError)) throw e;
      patchDriveState(deps.db, {
        error: { code: e.code, detail: e.message, enableUrl: e.enableUrl, at: new Date().toISOString() },
      });
      out = { ok: false, code: e.code, detail: e.message, ms: Date.now() - t0, quota: null };
    }
  }
  recordAudit(deps.db, { actorId, action: "backup.drive_test", meta: { ok: out.ok, code: out.code } });
  return out;
}

/** POST /api/dev/backup/drive/disconnect: forgets the connection (the Google grant stays until the user removes it). */
export function disconnectDrive(deps: DriveConnectDeps, actorId: string): void {
  clearDriveConnection(deps.db);
  recordAudit(deps.db, { actorId, action: "backup.drive_disconnect" });
}
