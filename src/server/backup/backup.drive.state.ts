import { eq } from "drizzle-orm";
import type { DriveErrorCode } from "../../shared/backup.drive.types";
import { hasRole } from "../../shared/roles";
import type { Db } from "../db/client";
import { appMeta, user } from "../db/schema";

// Google Drive connection state (PLAN/10 §4.1, deviation D1): one JSON row in app_meta, written only by the Drive
// connect/disconnect/ack endpoints and by runs (last error, quota cache). Never holds a token: tokens stay in Better
// Auth's `account` row.

const KEY = "backup.gdrive";

/** Stored Drive connection; every field optional so an empty row means "not connected". */
export type DriveState = {
  /** Better Auth `account.id` that holds the grant, and its user. */
  accountId?: string;
  userId?: string;
  email?: string | null;
  /** Host folder "Panel Termux backups/<host>" and its webViewLink. */
  folderId?: string;
  folderUrl?: string | null;
  connectedAt?: string;
  publishedAck?: boolean;
  /** Last Drive problem; cleared by a successful run, test or connect. */
  error?: { code: DriveErrorCode; detail: string | null; enableUrl: string | null; at: string } | null;
  /** Last read storage quota (PLAN/10 §8 cache). */
  quota?: { limit: number | null; usage: number; at: string } | null;
};

/** Current state; a broken row reads as empty (logged by nobody: it can only come from a hand edit). */
export function readDriveState(db: Db): DriveState {
  const v = db.select().from(appMeta).where(eq(appMeta.key, KEY)).get()?.value;
  if (!v) return {};
  try {
    return JSON.parse(v) as DriveState;
  } catch {
    return {}; // JSON.parse throws only on a hand-edited row; treating it as "not connected" asks for Connect again.
  }
}

/** Merges `patch` into the state (undefined fields are kept, null clears). */
export function patchDriveState(db: Db, patch: Partial<DriveState>): DriveState {
  const next = { ...readDriveState(db), ...patch };
  const value = JSON.stringify(next);
  db.insert(appMeta).values({ key: KEY, value }).onConflictDoUpdate({ target: appMeta.key, set: { value } }).run();
  return next;
}

/** Forgets the connection but keeps the "published" ack (the Google app stays published). */
export function clearDriveConnection(db: Db): void {
  const { publishedAck } = readDriveState(db);
  const value = JSON.stringify(publishedAck ? { publishedAck } : {});
  db.insert(appMeta).values({ key: KEY, value }).onConflictDoUpdate({ target: appMeta.key, set: { value } }).run();
}

/** Account, user and folder of a usable connection, or null. */
export const driveConnection = (s: DriveState) =>
  s.accountId && s.userId && s.folderId ? { accountId: s.accountId, userId: s.userId, folderId: s.folderId } : null;

/**
 * The user who connected Drive is still a super admin (security review P1): a demoted user (SUPER_ADMIN_EMAILS sync)
 * or one from a restored old panel.db must not keep receiving backups in their own Drive.
 */
export function driveOwnerIsSuperAdmin(db: Db, s: DriveState): boolean {
  if (!s.userId) return false;
  const role = db.select({ role: user.role }).from(user).where(eq(user.id, s.userId)).get()?.role;
  return role !== undefined && hasRole(role, "super_admin");
}

/** Detail shown when the stored connection belongs to someone who is no longer a super admin. */
export const DRIVE_OWNER_DEMOTED = "drive_access_revoked: connected by a user who is no longer a super admin";
