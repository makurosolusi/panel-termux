import { and, eq, isNull, ne, sql } from "drizzle-orm";
import { recordAudit } from "../audit.service";
import type { Db } from "../db/client";
import { type BackupItemRow, backupRun } from "../db/schema";
import { log } from "../log.service";
import type { BackupTarget, RemoteRef } from "./backup.target";

const MS_PER_DAY = 86_400_000;

/** A run as retention sees it, in insert (rowid) order. */
export type PruneRun = {
  id: string;
  status: string;
  startedAt: Date;
  /** Run error text; null = the database listing worked (see orphanDatabases). */
  error: string | null;
  items: (Pick<BackupItemRow, "kind" | "name" | "key" | "ok" | "pruned" | "remoteId" | "folderId" | "accountId"> & {
    sizeBytes?: number | null;
  })[];
};
/** Retention knobs (settings `backup.retention_days`, `keep_min_runs`, `include_secrets`, `orphan_days`). */
export type PruneOptions = {
  retentionDays: number;
  keepMinRuns: number;
  includeSecrets: boolean;
  /** Days the last copy of a deleted source is kept after its run; null = forever. */
  orphanDays: number | null;
};
/** One object to delete (`remoteId`/`folderId` on Drive runs; `sizeBytes` is the freed-space hint). */
export type PruneCandidate = RemoteRef & { runId: string; itemIndex: number };

const isIndex = (kind: string) => kind === "checksums" || kind === "manifest";

/**
 * Pure retention plan from backup_run records only, never a bucket listing (PLAN/04 K3, F3). `runs` must
 * be in insert order. Protected: the newest `keepMinRuns` succeeded runs and the newest good item per
 * (kind, name), except `secrets` items while include_secrets is off (those all go, regardless of age) and the
 * newest copy of an orphan database (source deleted) once its run is older than `orphanDays`.
 * checksums/manifest of a run go only once everything else of that run is pruned or going.
 */
export function planPrune(runs: PruneRun[], opts: PruneOptions, now: Date): PruneCandidate[] {
  const live = runs.filter((r) => r.status !== "running");
  const protectedRuns = new Set(
    live
      .filter((r) => r.status === "succeeded")
      .slice(-opts.keepMinRuns)
      .map((r) => r.id),
  );
  const orphans = opts.orphanDays === null ? null : orphanDatabases(live);
  const orphanCutoff = opts.orphanDays === null ? 0 : now.getTime() - opts.orphanDays * MS_PER_DAY;
  const protectedItems = new Set<string>();
  const seen = new Set<string>();
  for (const r of [...live].reverse())
    r.items.forEach((i, idx) => {
      const id = `${i.kind}\0${i.name}`;
      if (!i.ok || i.pruned || isIndex(i.kind) || seen.has(id)) return;
      seen.add(id);
      if (i.kind === "secrets" && !opts.includeSecrets) return;
      if (i.kind === "database" && orphans?.has(i.name) && r.startedAt.getTime() < orphanCutoff) return;
      protectedItems.add(`${r.id}#${idx}`);
    });

  const cutoff = now.getTime() - opts.retentionDays * MS_PER_DAY;
  const out: PruneCandidate[] = [];
  for (const r of live) {
    const old = r.startedAt.getTime() < cutoff && !protectedRuns.has(r.id);
    const picked = r.items.map((i, idx) => {
      if (!i.ok || i.pruned || isIndex(i.kind)) return false;
      if (i.kind === "secrets" && !opts.includeSecrets) return true;
      return old && !protectedItems.has(`${r.id}#${idx}`);
    });
    const restGone = r.items.every((i, idx) => isIndex(i.kind) || !i.ok || i.pruned || picked[idx]);
    r.items.forEach((i, idx) => {
      const index = old && restGone && isIndex(i.kind) && i.ok && !i.pruned;
      if (picked[idx] || index) {
        const drive = i.remoteId
          ? { remoteId: i.remoteId, folderId: i.folderId ?? null, accountId: i.accountId ?? null }
          : {};
        out.push({ runId: r.id, itemIndex: idx, key: i.key, sizeBytes: i.sizeBytes, ...drive });
      }
    });
  }
  return out;
}

/** Counts of one prune pass (audit `backup.prune`). */
export type PruneResult = { deleted: number; failed: number; denied: number; freedBytes: number };

/**
 * Deletes the planned objects and marks them pruned. The first AccessDenied stops the pass (token without
 * delete right, K21) and flags the current run's manifest `retention_denied`. A run whose every good item
 * is pruned gets `pruned_at`, and its Drive run folder is deleted (PLAN/10 N9).
 */
export async function applyPrune(
  db: Db,
  target: BackupTarget,
  plan: PruneCandidate[],
  currentRunId: string,
): Promise<PruneResult> {
  const res: PruneResult = { deleted: 0, failed: 0, denied: 0, freedBytes: 0 };
  const done = new Map<string, number[]>();
  for (const c of plan) {
    try {
      await target.remove(c);
      res.deleted++;
      res.freedBytes += c.sizeBytes ?? 0;
      done.set(c.runId, [...(done.get(c.runId) ?? []), c.itemIndex]);
    } catch (e) {
      if (target.isDenied(e)) {
        res.denied++;
        break;
      }
      res.failed++;
      log.warn(`[backup] prune ${c.key} failed: ${target.describe(e)}`);
    }
  }
  for (const [runId, idxs] of done) {
    const row = db.select().from(backupRun).where(eq(backupRun.id, runId)).get();
    if (!row) continue;
    const items = row.items.map((i, idx) => (idxs.includes(idx) ? { ...i, pruned: true } : i));
    const allGone = items.every((i) => !i.ok || i.pruned);
    db.update(backupRun)
      .set({ items, prunedAt: allGone ? new Date() : row.prunedAt })
      .where(eq(backupRun.id, runId))
      .run();
    const folderId = items.find((i) => i.folderId)?.folderId;
    if (allGone && folderId)
      await target
        .removeFolder(folderId)
        .catch((e) => log.warn(`[backup] prune folder of run ${runId} failed: ${target.describe(e)}`));
  }
  if (res.denied) {
    const row = db.select().from(backupRun).where(eq(backupRun.id, currentRunId)).get();
    if (row) {
      const items = row.items.map((i) => (i.kind === "manifest" ? { ...i, warning: "retention_denied" as const } : i));
      db.update(backupRun).set({ items }).where(eq(backupRun.id, currentRunId)).run();
    }
  }
  if (res.deleted || res.failed || res.denied)
    recordAudit(db, { actorId: null, action: "backup.prune", target: currentRunId, meta: { ...res } });
  return res;
}

/**
 * Plans and applies retention for `target` over all live (not running, not fully pruned) runs. The current run
 * is excluded because it is still `running`. `freedBytes` sums the sizes of the deleted items.
 */
export async function pruneTarget(
  db: Db,
  target: BackupTarget,
  opts: PruneOptions,
  currentRunId: string,
): Promise<PruneResult> {
  const runs = db
    .select()
    .from(backupRun)
    .where(and(isNull(backupRun.prunedAt), ne(backupRun.status, "running"), eq(backupRun.target, target.kind)))
    .orderBy(sql`rowid`)
    .all();
  return applyPrune(db, target, planPrune(runs, opts, new Date()), currentRunId);
}

/**
 * Database names that older live runs backed up but the reference run no longer lists (source deleted).
 * Reference = newest succeeded/partial run with `error === null` (its database listing worked); a failed item
 * still counts as present. Null when there is no reference, so a failed listing never orphans everything.
 */
export function orphanDatabases(
  runs: { status: string; error: string | null; items: Pick<PruneRun["items"][number], "kind" | "name">[] }[],
): Set<string> | null {
  const names = (r: { items: { kind: string; name: string }[] }) =>
    r.items.filter((i) => i.kind === "database").map((i) => i.name);
  const ref = runs.findLastIndex((r) => (r.status === "succeeded" || r.status === "partial") && r.error === null);
  if (ref < 0) return null;
  const present = new Set(names(runs[ref] as (typeof runs)[number]));
  const out = new Set<string>();
  for (const r of runs.slice(0, ref))
    if (r.status !== "running") for (const n of names(r)) if (!present.has(n)) out.add(n);
  return out;
}
