import { Database } from "bun:sqlite";
import {
  chmodSync,
  closeSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { symmetricDecrypt } from "better-auth/crypto";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/bun-sqlite";
import type { PanelRestoreDone, PanelRestoreKeyCheck, PanelRestoreStarted } from "../../shared/backup.drive.types";
import { hasRole } from "../../shared/roles";
import { recordAudit } from "../audit.service";
import { assertFresh } from "../auth/role.guard";
import type { Db } from "../db/client";
import * as schema from "../db/schema";
import { appMeta, backupRun, session } from "../db/schema";
import { log } from "../log.service";
import { ApiError } from "../routes/http.error";
import { unreadableSecretSettings } from "../settings.service";
import { type BackupConfig, minuteStamp } from "./backup.config";
import type { Downloader } from "./backup.download";
import { quickCheck, SPACE_MARGIN_BYTES, sha256File } from "./backup.items";
import { runTarget } from "./backup.restore";
import { panelHost, type RunDeps } from "./backup.run";
import { refOf } from "./backup.target";

// Whole-panel restore from a backup run (owner request 2026-12-06). Crash-safe two-phase swap:
// 1. request: download + verify into data/restore-pending/panel.db, VACUUM INTO a copy of the live DB, then write
//    pending.json (tmp + fsync + rename = the commit point) and restart the panel;
// 2. boot (before the DB is opened): applyPendingPanelRestore re-checks the staged sha256 and renames it over
//    panel.db. A crash before the marker leaves the live DB untouched (the staging is removed at boot); a crash after
//    it simply redoes or finishes the swap at the next boot.

const PENDING_DIR = "restore-pending";
const MARKER = "pending.json";
const STAGED = "panel.db";
/** Copies of the replaced DB. Not under snapshots/: `panel rollback` must not take them for version snapshots. */
export const PANEL_RESTORES_DIR = "panel-restores";
const DONE_KEY = "backup.panel_restore";
/** Delay before the restart, so the 202 reaches the browser first. */
export const PANEL_RESTORE_RESTART_MS = 1500;
const RESTORE_SPACE_FACTOR = 3;
/** A committed marker older than this is ignored at boot (security review P3): a stale restore never fires later. */
export const PANEL_RESTORE_MARKER_MAX_AGE_MS = 10 * 60_000;
/** Slack over the recorded item size when downloading (the size check proper is the sha256). */
const DOWNLOAD_SLACK_BYTES = 64 * 1024;

type Marker = PanelRestoreDone & { sha256: string; actorId: string };

const fsyncPath = (p: string) => {
  const fd = openSync(p, "r");
  try {
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
};

/** Which secret settings (and Google tokens) of the backup DB the current data key cannot read. */
export async function keyCheckOf(file: string, secret: string): Promise<PanelRestoreKeyCheck> {
  const client = new Database(file, { readonly: true });
  try {
    const unreadable = unreadableSecretSettings({ db: drizzle({ client, schema }) as unknown as Db, secret });
    const tokens = client
      .query("SELECT refresh_token AS t FROM account WHERE provider_id = 'google' AND refresh_token IS NOT NULL")
      .all() as { t: string }[];
    let driveReconnect = false;
    for (const { t } of tokens) {
      // Same "looks encrypted" test as Better Auth; plain pre-0.8.0 tokens stay readable with any key.
      if (!t.startsWith("$ba$") && !(t.length % 2 === 0 && /^[0-9a-f]+$/i.test(t))) continue;
      driveReconnect ||= await symmetricDecrypt({ key: secret, data: t }).then(
        () => false,
        () => true,
      );
    }
    return { ok: unreadable.length === 0 && !driveReconnect, unreadable, driveReconnect };
  } finally {
    client.close();
  }
}

/** Last finished whole-panel restore (BackupStatus.panelRestore). */
export function lastPanelRestore(db: Db): PanelRestoreDone | null {
  const v = db.select().from(appMeta).where(eq(appMeta.key, DONE_KEY)).get()?.value;
  return v ? (JSON.parse(v) as PanelRestoreDone) : null;
}

/** Request body of POST /api/dev/backup/runs/:id/restore-panel. */
export type PanelRestoreBody = { confirm?: unknown; acceptKeyMismatch?: unknown };

/** What the request phase needs besides RunDeps. */
export type PanelRestoreCtx = {
  config: () => BackupConfig;
  /** Runs the body while holding the backup lock; 409 busy when a run/restore holds it. */
  withLock: <T>(fn: () => Promise<T>) => Promise<T>;
  restartSelf: () => void;
};

/** Phase 1 (see top). super_admin + fresh session + typed host. Throws ApiError; leaves no staging behind on error. */
export async function startPanelRestore(
  deps: RunDeps,
  ctx: PanelRestoreCtx,
  who: Downloader,
  runId: string,
  body: PanelRestoreBody,
  now = new Date(),
): Promise<PanelRestoreStarted> {
  if (!hasRole(who.role, "super_admin"))
    throw new ApiError(403, "forbidden", "restoring the panel needs a super admin");
  assertFresh(who.session);
  const host = panelHost();
  if (body.confirm !== host) throw new ApiError(400, "confirm_mismatch", `type ${host} to confirm`);
  const run = deps.db.select().from(backupRun).where(eq(backupRun.id, runId)).get();
  const panel = run?.items.find((i) => i.kind === "panel" && i.ok && !i.pruned);
  if (!run || !panel) throw new ApiError(404, "not_found", `backup run ${runId} has no panel.db to restore`);
  if (!panel.sha256) throw new ApiError(422, "checksum_mismatch", "this panel.db has no recorded sha256 (pre-0.3.0)");
  const sums = run.items.find((i) => i.kind === "checksums" && i.ok && !i.pruned);
  const target = runTarget(deps, ctx.config(), run);
  const need = RESTORE_SPACE_FACTOR * (panel.sizeBytes ?? 0) + SPACE_MARGIN_BYTES;
  const free = deps.freeBytes(deps.dataDir);
  if (free < need) throw new ApiError(409, "insufficient_space", `free ${free} B, restore needs ${need} B`);

  return ctx.withLock(async () => {
    const dir = join(deps.dataDir, PENDING_DIR);
    rmSync(dir, { recursive: true, force: true });
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const staged = join(dir, STAGED);
    try {
      const get = (ref: typeof panel, dest: string) =>
        target.download(refOf(ref), dest, (ref.sizeBytes ?? 0) + DOWNLOAD_SLACK_BYTES).catch((e: unknown) => {
          throw new ApiError(422, "download_failed", target.describe(e));
        });
      await get(panel, staged);
      const sha = await sha256File(staged);
      if (sha !== panel.sha256) throw new ApiError(422, "checksum_mismatch", "panel.db differs from the run record");
      if (sums) {
        await get(sums, join(dir, "SHA256SUMS"));
        const name = panel.key.split("/").pop();
        const line = readFileSync(join(dir, "SHA256SUMS"), "utf8")
          .split("\n")
          .find((l) => l.endsWith(`  ${name}`));
        if (line?.split("  ")[0] !== sha)
          throw new ApiError(422, "checksum_mismatch", `SHA256SUMS does not list this panel.db (${name})`);
      }
      try {
        quickCheck(staged);
      } catch (e) {
        throw new ApiError(422, "integrity_failed", (e as Error).message);
      }
      const keyCheck = await keyCheckOf(staged, deps.secret);
      if (!keyCheck.ok && body.acceptKeyMismatch !== true)
        throw new ApiError(409, "key_mismatch", "this backup was made with a different data key", { keyCheck });

      const snapDir = join(deps.dataDir, PANEL_RESTORES_DIR);
      mkdirSync(snapDir, { recursive: true, mode: 0o700 });
      const snapshot = `panel.db.before-restore.${minuteStamp(now)}${String(now.getSeconds()).padStart(2, "0")}`;
      deps.db.$client.run("VACUUM INTO ?", [join(snapDir, snapshot)]);
      chmodSync(join(snapDir, snapshot), 0o600);

      const marker: Marker = { at: now.toISOString(), runId, snapshot, keyCheck, sha256: sha, actorId: who.id };
      fsyncPath(staged);
      writeFileSync(join(dir, `${MARKER}.tmp`), JSON.stringify(marker), { mode: 0o600 });
      fsyncPath(join(dir, `${MARKER}.tmp`));
      renameSync(join(dir, `${MARKER}.tmp`), join(dir, MARKER));
      fsyncPath(dir);
      recordAudit(deps.db, {
        actorId: who.id,
        action: "backup.panel_restore",
        target: runId,
        meta: { phase: "staged", snapshot },
      });
      log.warn(`[backup] panel.db restore from run ${runId} staged by ${who.id}; restarting`);
      setTimeout(ctx.restartSelf, PANEL_RESTORE_RESTART_MS);
      return { runId, snapshot, restartInMs: PANEL_RESTORE_RESTART_MS, keyCheck };
    } catch (e) {
      rmSync(dir, { recursive: true, force: true });
      throw e;
    }
  });
}

/**
 * Phase 2, at boot before openDb: swaps a committed staged panel.db in. Returns the marker (to record once the DB is
 * open), or null when nothing was pending. A staged file whose sha256 differs from the marker is never swapped in.
 */
export async function applyPendingPanelRestore(dataDir: string, now = Date.now()): Promise<Marker | null> {
  const dir = join(dataDir, PENDING_DIR);
  const markerPath = join(dir, MARKER);
  if (!existsSync(markerPath)) {
    if (existsSync(dir)) rmSync(dir, { recursive: true, force: true }); // staging without commit = aborted request
    return null;
  }
  const marker = JSON.parse(readFileSync(markerPath, "utf8")) as Marker;
  const age = now - Date.parse(marker.at);
  if (!(age >= 0 && age <= PANEL_RESTORE_MARKER_MAX_AGE_MS)) {
    log.warn(`[backup] restore of run ${marker.runId} staged at ${marker.at} is too old; ignored, live DB kept`);
    rmSync(dir, { recursive: true, force: true });
    return null;
  }
  const live = join(dataDir, "panel.db");
  const staged = join(dir, STAGED);
  if (existsSync(staged)) {
    if ((await sha256File(staged)) !== marker.sha256) {
      log.error(`[backup] staged panel.db of run ${marker.runId} is damaged; restore cancelled, live DB kept`);
      rmSync(dir, { recursive: true, force: true });
      return null;
    }
    // The WAL/SHM belong to the DB being replaced (its copy is in panel-restores/).
    rmSync(`${live}-wal`, { force: true });
    rmSync(`${live}-shm`, { force: true });
    renameSync(staged, live);
    fsyncPath(dataDir);
  } else if (!existsSync(live) || (await sha256File(live)) !== marker.sha256) {
    log.error(`[backup] restore marker of run ${marker.runId} without its staged file; live DB kept`);
    rmSync(dir, { recursive: true, force: true });
    return null;
  }
  rmSync(dir, { recursive: true, force: true });
  log.warn(
    `[backup] panel.db restored from backup run ${marker.runId} (old DB: ${PANEL_RESTORES_DIR}/${marker.snapshot})`,
  );
  return marker;
}

/**
 * After migrations: signs everyone out (the restored sessions are old copies, security review P2), remembers the
 * restore for the UI and audits it in the restored DB.
 */
export function recordPanelRestore(db: Db, m: Marker): void {
  db.delete(session).run();
  const done: PanelRestoreDone = { at: m.at, runId: m.runId, snapshot: m.snapshot, keyCheck: m.keyCheck };
  const value = JSON.stringify(done);
  db.insert(appMeta).values({ key: DONE_KEY, value }).onConflictDoUpdate({ target: appMeta.key, set: { value } }).run();
  // The actor may not exist in the restored DB (FK): system row, actor in meta.
  recordAudit(db, {
    actorId: null,
    action: "backup.panel_restore",
    target: m.runId,
    meta: { phase: "applied", by: m.actorId, snapshot: m.snapshot, unreadable: m.keyCheck.unreadable.length },
  });
}
