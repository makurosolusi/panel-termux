import { isNull, sql } from "drizzle-orm";
import type { DriveForecast } from "../../shared/backup.drive.types";
import type { BackupLastGood } from "../../shared/backup.types";
import type { Db } from "../db/client";
import { backupRun } from "../db/schema";
import { DRIVE_QUOTA_GUARD } from "./backup.drive.target";
import { type BackupPaths, restoreHint } from "./backup.manifest";
import { orphanDatabases } from "./backup.retention";

// What the live backup records say is stored: the newest good copy of each item, and how much of Drive the
// backups use and will use (feeds BackupStatus.lastGood and DriveQuota.forecast).

/** Warn early when Drive is over this share of its limit... */
export const SPACE_WARN_USAGE = 0.7;
/** ...or will reach the quota guard within this many days. */
export const SPACE_WARN_DAYS = 30;

const DAY_MS = 86_400_000;
const RATE_WINDOW_DAYS = 7;

/** Drive bytes taken by backups, from the run records of the gdrive target. */
export type DriveUsage = {
  /** Live (ok, not pruned) bytes. */
  panelBytes: number;
  /** Bytes uploaded per day over the last 7 days (at least 1). */
  perDayBytes: number;
  /** Live bytes of runs older than the retention cutoff (orphans and keep-min-runs hold these past it). */
  olderBytes: number;
};

type Run = typeof backupRun.$inferSelect;
const bytesOf = (r: Run, live: boolean) =>
  r.items.reduce((n, i) => n + (i.ok && (!live || !i.pruned) ? (i.sizeBytes ?? 0) : 0), 0);

/** null when no run went to Drive (nothing to forecast from). */
export function driveUsage(runs: Run[], now: Date, retentionDays: number): DriveUsage | null {
  const drive = runs.filter((r) => r.target === "gdrive");
  if (!drive.length) return null;
  const since = now.getTime() - RATE_WINDOW_DAYS * DAY_MS;
  const recent = drive.filter((r) => r.startedAt.getTime() >= since);
  const first = Math.min(...recent.map((r) => r.startedAt.getTime()));
  const days = Math.min(RATE_WINDOW_DAYS, (now.getTime() - first) / DAY_MS);
  const cutoff = now.getTime() - retentionDays * DAY_MS;
  return {
    panelBytes: drive.reduce((n, r) => n + bytesOf(r, true), 0),
    perDayBytes: recent.length ? Math.max(1, recent.reduce((n, r) => n + bytesOf(r, false), 0) / Math.max(1, days)) : 1,
    olderBytes: drive.filter((r) => r.startedAt.getTime() < cutoff).reduce((n, r) => n + bytesOf(r, true), 0),
  };
}

/**
 * Where backups level off (`steadyBytes` = per day × retention + what older runs still hold) and when the quota guard
 * is reached if they grow past the headroom. Null when the account has no limit or there is no Drive history.
 */
export function driveForecast(
  usage: DriveUsage | null,
  quota: { limit: number | null; usage: number },
  retentionDays: number,
): DriveForecast | null {
  if (!usage || !quota.limit) return null;
  const steady = usage.perDayBytes * retentionDays + usage.olderBytes;
  const grow = Math.max(0, steady - usage.panelBytes);
  const headroom = DRIVE_QUOTA_GUARD * quota.limit - quota.usage;
  const daysToGuard = headroom <= 0 ? 0 : grow > headroom ? Math.ceil(headroom / usage.perDayBytes) : null;
  const warn = quota.usage > SPACE_WARN_USAGE * quota.limit || (daysToGuard !== null && daysToGuard < SPACE_WARN_DAYS);
  return { steadyBytes: Math.round(steady), daysToGuard, warn };
}

/**
 * Newest ok, non-pruned item per (kind, name), newest = insert order; checksums/manifest excluded. Databases that
 * the newest good run no longer lists are marked orphan, with the date they lose protection (`orphanDays`, null =
 * forever). `usage` comes from the same pass over the records.
 */
export function lastGoodAll(
  db: Db,
  paths: BackupPaths,
  opts: { now: Date; retentionDays: number; orphanDays: number | null },
): { items: BackupLastGood[]; usage: DriveUsage | null } {
  const runs = db.select().from(backupRun).where(isNull(backupRun.prunedAt)).orderBy(sql`rowid`).all();
  const orphans = orphanDatabases(runs) ?? new Set<string>();
  const out = new Map<string, BackupLastGood>();
  for (const r of [...runs].reverse())
    r.items.forEach((i, itemIndex) => {
      const id = `${i.kind}\0${i.name}`;
      if (!i.ok || i.pruned || i.kind === "checksums" || i.kind === "manifest" || out.has(id)) return;
      const good: BackupLastGood = {
        kind: i.kind,
        name: i.name,
        runId: r.id,
        itemIndex,
        at: r.startedAt.toISOString(),
        sizeBytes: i.sizeBytes,
        checked: i.checked ?? null,
        restoreHint: restoreHint(i, paths),
      };
      if (i.kind === "database" && orphans.has(i.name)) {
        good.orphan = true;
        good.orphanDeleteAt =
          opts.orphanDays === null ? null : new Date(r.startedAt.getTime() + opts.orphanDays * DAY_MS).toISOString();
      }
      out.set(id, good);
    });
  return { items: [...out.values()], usage: driveUsage(runs, opts.now, opts.retentionDays) };
}
