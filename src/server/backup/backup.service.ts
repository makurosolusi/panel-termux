import { rmSync } from "node:fs";
import { join } from "node:path";
import { count, desc, eq, isNull, sql } from "drizzle-orm";
import pkg from "../../../package.json" with { type: "json" };
import type {
  BackupExcluded,
  BackupLastGood,
  BackupRun,
  BackupStatus,
  BackupTrigger,
  BackupVerifyInput,
} from "../../shared/backup.types";
import type { Page } from "../../shared/dev.types";
import { pruneAudit } from "../audit.service";
import type { Db } from "../db/client";
import { backupRun } from "../db/schema";
import { log } from "../log.service";
import { ApiError, type Paging } from "../routes/http.error";
import { getSetting } from "../settings.service";
import { type BackupConfig, isDue, localDay, nextRunAt, readBackupConfig } from "./backup.config";
import { type Downloader, itemDownload } from "./backup.download";
import { driveStatus, testDrive } from "./backup.drive.connect";
import { readDriveState } from "./backup.drive.state";
import { freeBytesIn } from "./backup.items";
import { type BackupPaths, restoreHint } from "./backup.manifest";
import { lastPanelRestore, type PanelRestoreBody, startPanelRestore } from "./backup.panel.restore";
import { createRestoreService, INTERRUPTED_ERROR } from "./backup.restore";
import { backupPaths, driveRunFolder, executeRun, panelHost, type RunDeps } from "./backup.run";
import { targetFor } from "./backup.targets";
import { verifyBackupTarget } from "./backup.verify";

/** What the backup service needs. `dataDir` holds panel.db and the temp folder; `freeBytes` defaults to statfs. */
export type BackupDeps = Omit<RunDeps, "freeBytes"> & { freeBytes?: RunDeps["freeBytes"]; restartSelf?: () => void };

const SCHEDULER_TICK_MS = 60_000;

const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e));
type RunRow = typeof backupRun.$inferSelect;

/** Runs that may still hold good items (fully pruned runs cannot), newest insert first. */
const liveRunsNewestFirst = (db: Db): RunRow[] =>
  db.select().from(backupRun).where(isNull(backupRun.prunedAt)).orderBy(desc(sql`rowid`)).all();

/** Drive problems that need the owner (PLAN/10 §5): the scheduler skips runs while one is recorded. */
const DRIVE_DANGER = new Set([
  "drive_api_off",
  "drive_scope_missing",
  "drive_no_refresh_token",
  "drive_testing_expired",
  "drive_access_revoked",
]);

/**
 * Newest ok, non-pruned item per (kind, name), newest = insert order; checksums/manifest excluded. Also sums the
 * sizes of live Drive items (DriveQuota.panelUsage), from the same pass over the records.
 */
function lastGoodAll(db: Db, paths: BackupPaths): { items: BackupLastGood[]; driveBytes: number } {
  const out = new Map<string, BackupLastGood>();
  let driveBytes = 0;
  for (const r of liveRunsNewestFirst(db))
    r.items.forEach((i, itemIndex) => {
      if (r.target === "gdrive" && i.ok && !i.pruned) driveBytes += i.sizeBytes ?? 0;
      const id = `${i.kind}\0${i.name}`;
      if (!i.ok || i.pruned || i.kind === "checksums" || i.kind === "manifest" || out.has(id)) return;
      out.set(id, {
        kind: i.kind,
        name: i.name,
        runId: r.id,
        itemIndex,
        at: r.startedAt.toISOString(),
        sizeBytes: i.sizeBytes,
        checked: i.checked ?? null,
        restoreHint: restoreHint(i, paths),
      });
    });
  return { items: [...out.values()], driveBytes };
}

let lastTick: Date | null = null;
/** Liveness of the daily tick for /dev/health (DECISIONS B5). */
export const backupScheduler = { lastTickAt: (): Date | null => lastTick };

function createBackupService(input: BackupDeps) {
  const deps: RunDeps = { ...input, freeBytes: input.freeBytes ?? freeBytesIn };
  const { db, dataDir } = deps;
  let running: Promise<void> | null = null;

  // Runs still "running" were cut off by a restart; their temp files are leftovers.
  db.update(backupRun)
    .set({ status: "failed", error: INTERRUPTED_ERROR, finishedAt: new Date() })
    .where(eq(backupRun.status, "running"))
    .run();
  rmSync(join(dataDir, "backup-tmp"), { recursive: true, force: true });

  const config = (): BackupConfig => readBackupConfig(deps);
  // status() runs on every monitor tick; lastGoodAll parses the items JSON of every unpruned run. Items change only
  // inside a run (upload + retention), so the result is kept until a run starts/ends or a row is added elsewhere.
  let lastGoodMemo: { key: number; value: ReturnType<typeof lastGoodAll> } | null = null;
  const lastGood = (): ReturnType<typeof lastGoodAll> => {
    if (running !== null) return lastGoodAll(db, backupPaths(deps)); // items are being written right now
    const key = db.select({ k: sql<number | null>`max(rowid)` }).from(backupRun).get()?.k ?? 0;
    if (lastGoodMemo?.key !== key) lastGoodMemo = { key, value: lastGoodAll(db, backupPaths(deps)) };
    return lastGoodMemo.value;
  };
  let panelRestoring = false;
  const restores = createRestoreService(deps, () => running !== null || panelRestoring, config);
  const busy = () => running !== null || restores.running() || panelRestoring;
  const withLock = async <T>(fn: () => Promise<T>): Promise<T> => {
    if (busy()) throw new ApiError(409, "busy", "a backup run or restore is in progress");
    panelRestoring = true;
    try {
      return await fn();
    } finally {
      panelRestoring = false;
    }
  };
  const restartSelf = input.restartSelf ?? (() => process.kill(process.pid, "SIGTERM"));

  const toRun = (r: RunRow): BackupRun => {
    const paths = backupPaths(deps);
    return {
      id: r.id,
      target: r.target,
      trigger: r.trigger,
      status: r.status,
      startedAt: r.startedAt.toISOString(),
      finishedAt: r.finishedAt ? r.finishedAt.toISOString() : null,
      items: r.items.map((i) => ({ ...i, pruned: i.pruned ?? false, restoreHint: restoreHint(i, paths) })),
      error: r.error,
      // No column for it: the boot sweep above is the only writer of INTERRUPTED_ERROR.
      errorCode: r.status === "failed" && r.error === INTERRUPTED_ERROR ? "interrupted" : null,
      includesSecrets: r.includesSecrets,
      panelVersion: r.panelVersion,
      prunedAt: r.prunedAt ? r.prunedAt.toISOString() : null,
    };
  };

  /** Starts a run in the background; 409 key_mismatch, 400 not_configured, 409 busy (run or restore). */
  function start(trigger: BackupTrigger, actorId: string | null): { runId: string } {
    const cfg = config();
    if (cfg.keyMismatch) throw new ApiError(409, "key_mismatch", "backup settings cannot be read with the data key");
    const id = crypto.randomUUID();
    const startedAt = new Date();
    const target = targetFor(deps, cfg, cfg.target, { id, folder: driveRunFolder(startedAt) });
    if (!target) throw new ApiError(400, "not_configured", `missing settings: ${cfg.missing.join(", ")}`);
    if (busy()) throw new ApiError(409, "busy", "a backup run or restore is in progress");
    db.insert(backupRun)
      .values({
        id,
        target: target.kind,
        trigger,
        status: "running",
        items: [],
        actorId,
        startedAt,
        includesSecrets: cfg.includeSecrets,
        panelVersion: pkg.version,
      })
      .run();
    lastGoodMemo = null;
    running = executeRun(deps, { id, startedAt, actorId }, cfg, target)
      .catch((e) => {
        log.error(`[backup] run ${id} crashed: ${target.describe(e)}`);
        db.update(backupRun)
          .set({ status: "failed", error: target.describe(e), finishedAt: new Date() })
          .where(eq(backupRun.id, id))
          .run();
      })
      .finally(() => {
        running = null;
        lastGoodMemo = null; // the run wrote items and may have pruned older ones
      });
    return { runId: id };
  }

  return {
    /** Unset required setting keys (empty = configured). */
    missing: () => config().missing,
    start,
    /** A run or a restore is in progress (02 refuses restarting `panel`, 03 refuses `database_drop`). */
    busy,
    /** Resolves when the current run and restore (if any) have finished. */
    idle: async () => {
      await (running ?? Promise.resolve());
      await restores.idle();
    },
    restores,
    /** S3 connection test, POST /api/dev/backup/verify. */
    verify: (actorId: string, draft?: BackupVerifyInput) => verifyBackupTarget(deps, actorId, draft),

    /** Never throws because of the data key: keyMismatch is reported instead (F7.4). */
    status(now = new Date()): BackupStatus {
      const cfg = config();
      const good = lastGood();
      const last = db.select().from(backupRun).orderBy(desc(sql`rowid`)).limit(1).get();
      const excluded: BackupExcluded[] = ["site_binaries", "cloudflared_cert"];
      if (!cfg.includeSecrets) excluded.push("secrets_off");
      return {
        configured: cfg.missing.length === 0,
        missing: cfg.missing,
        keyMismatch: cfg.keyMismatch,
        hourLocal: cfg.hour,
        nextRunAt:
          !cfg.missing.length && !cfg.keyMismatch && cfg.hour !== null ? nextRunAt(cfg.hour, now).toISOString() : null,
        retentionDays: cfg.retentionDays,
        keepMinRuns: cfg.keepMinRuns,
        maxItemMb: cfg.maxItemBytes / (1024 * 1024),
        includeSecrets: cfg.includeSecrets,
        running: running !== null,
        restoring: restores.running(),
        lastRun: last ? toRun(last) : null,
        lastGood: good.items,
        excluded,
        lastRestoreTest: restores.lastSucceeded(),
        target: cfg.target,
        drive: driveStatus(deps, good.driveBytes),
        s3Bucket: getSetting(deps, "backup.s3_bucket"),
        panelHost: panelHost(),
        panelRestore: lastPanelRestore(db),
      };
    },

    /** Drive card (GET /api/dev/backup/drive). */
    driveStatus: () => driveStatus(deps, lastGood().driveBytes),
    /** POST /api/dev/backup/drive/test. */
    testDrive: (actorId: string) => testDrive(deps, actorId, lastGood().driveBytes),

    list(paging: Paging): Page<BackupRun> {
      const rows = db
        .select()
        .from(backupRun)
        .orderBy(desc(sql`rowid`))
        .limit(paging.pageSize)
        .offset(paging.offset)
        .all();
      const total = db.select({ n: count() }).from(backupRun).get()?.n ?? 0;
      return { items: rows.map(toRun), total, page: paging.page, pageSize: paging.pageSize };
    },

    /** Whole-panel restore from a run's panel.db (backup.panel.restore.ts); restarts the panel. */
    restorePanel: (who: Downloader, runId: string, body: PanelRestoreBody) =>
      startPanelRestore(deps, { config, withLock, restartSelf }, who, runId, body),
    /** Item download: S3 presigned redirect or Drive stream (backup.download.ts). Audited. */
    download: (who: Downloader, id: string, rawIndex: string) => itemDownload(deps, config, who, id, rawIndex),

    /**
     * Daily tick: re-reads settings, starts the scheduled run, never overlaps a run, and prunes the audit
     * log when the local date changes (K13). Returns a stop function.
     */
    startScheduler(tickMs = SCHEDULER_TICK_MS, clock: () => Date = () => new Date()): () => void {
      let prev = clock();
      const timer = setInterval(() => {
        const now = clock();
        const since = prev;
        prev = now;
        lastTick = now;
        try {
          if (localDay(since) !== localDay(now)) pruneAudit(db, Number(getSetting(deps, "audit.retention_days")), now);
        } catch (e) {
          log.error(`[backup] audit retention failed: ${errMsg(e)}`);
        }
        try {
          const cfg = config();
          if (!isDue(cfg.hour, since, now)) return;
          // isDue fires once per local day, so this warns at most once a day (F2.1).
          if (cfg.keyMismatch)
            return log.warn("[backup] scheduled run skipped: backup settings unreadable with the data key");
          if (cfg.missing.length) return log.warn(`[backup] scheduled run skipped: missing ${cfg.missing.join(", ")}`);
          const driveErr = cfg.target === "gdrive" ? readDriveState(db).error?.code : undefined;
          if (driveErr && DRIVE_DANGER.has(driveErr))
            return log.warn(`[backup] scheduled run skipped: Google Drive needs attention (${driveErr})`);
          if (busy()) return log.warn("[backup] scheduled run skipped: a run or restore is in progress");
          start("schedule", null);
        } catch (e) {
          log.error(`[backup] scheduler tick failed: ${errMsg(e)}`);
        }
      }, tickMs);
      return () => clearInterval(timer);
    },
  };
}

/** Backup service API. */
export type BackupService = ReturnType<typeof createBackupService>;

const instances = new WeakMap<Db, BackupService>();

/**
 * The one backup service of a panel DB (routes and the boot scheduler share it, so the busy lock
 * really is process-wide). First call wins; later deps for the same DB are ignored.
 */
export function backupServiceFor(deps: BackupDeps): BackupService {
  let s = instances.get(deps.db);
  if (!s) {
    s = createBackupService(deps);
    instances.set(deps.db, s);
  }
  return s;
}
