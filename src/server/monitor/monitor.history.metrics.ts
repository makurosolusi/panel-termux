// History of the detailed metrics (0.9.0): per-site/service samples and probe response-time percentiles.
// Retention is pruneHistory's (monitor.history.ts); every read is bounded (≤ 100 buckets or one page).
import { and, asc, eq, gte, sql } from "drizzle-orm";
import type { Page } from "../../shared/dev.types";
import type { ProcessKind, ProcessSeries, ProcessUsage, ResponseTime } from "../../shared/metrics.types";
import type { MetricRange } from "../../shared/monitor.types";
import type { Db } from "../db/client";
import { processSample } from "../db/schema";
import type { Paging } from "../routes/http.error";
import { METRIC_BUCKET_SEC, RANGE_MS } from "./monitor.history";

/** Writes one tick's usage rows (call inside the tick transaction). */
export function insertProcesses(db: Db, at: number, usage: ProcessUsage[]): void {
  if (!usage.length) return;
  const rows = usage.map((u) => ({ kind: u.kind, name: u.name, at, cpuPct: u.cpuPct, rssMb: u.rssMb }));
  db.insert(processSample).values(rows).onConflictDoNothing().run();
}

/** Bucket averages of one site/service over the range ending at `now`, oldest first, ≤ 100 points. */
export function processSeries(db: Db, kind: ProcessKind, name: string, range: MetricRange, now: number): ProcessSeries {
  const bucketSec = METRIC_BUCKET_SEC[range];
  const bucketMs = bucketSec * 1000;
  const bucket = sql<number>`(${processSample.at} / ${bucketMs}) * ${bucketMs}`;
  const rows = db
    .select({
      at: bucket,
      cpuPct: sql<number | null>`avg(${processSample.cpuPct})`,
      rssMb: sql<number | null>`avg(${processSample.rssMb})`,
    })
    .from(processSample)
    .where(
      and(eq(processSample.kind, kind), eq(processSample.name, name), gte(processSample.at, now - RANGE_MS[range])),
    )
    .groupBy(bucket)
    .orderBy(asc(bucket))
    .all();
  const r1 = (v: number | null) => (v === null ? null : Math.round(v * 10) / 10);
  return {
    kind,
    name,
    range,
    bucketSec,
    points: rows.map((r) => ({ at: new Date(r.at).toISOString(), cpuPct: r1(r.cpuPct), rssMb: r1(r.rssMb) })),
  };
}

/**
 * p50/p95 of the answered probes per host over the range, slowest p95 first (one query; SQLite ranks the rows, no
 * per-host loop). The percentile row is floor(p × n) + 1 of the host's sorted ms, same as loadBaseline.
 */
export function responsePage(
  db: Db,
  range: MetricRange,
  now: number,
  slowMs: number | null,
  paging: Paging,
): Page<ResponseTime> {
  const since = now - RANGE_MS[range];
  const rows = db.$client
    .query(
      `WITH r AS (
         SELECT hostname, ms, row_number() OVER (PARTITION BY hostname ORDER BY ms) AS rn,
                count(*) OVER (PARTITION BY hostname) AS n
         FROM check_result WHERE at >= ?1 AND ms IS NOT NULL
       )
       SELECT hostname, n AS samples,
              max(CASE WHEN rn = min(n, CAST(0.5 * n AS INTEGER) + 1) THEN ms END) AS p50Ms,
              max(CASE WHEN rn = min(n, CAST(0.95 * n AS INTEGER) + 1) THEN ms END) AS p95Ms
       FROM r GROUP BY hostname ORDER BY p95Ms DESC, hostname LIMIT ?2 OFFSET ?3`,
    )
    .all(since, paging.pageSize, paging.offset) as Omit<ResponseTime, "slow">[];
  const total =
    (
      db.$client
        .query("SELECT count(DISTINCT hostname) AS n FROM check_result WHERE at >= ?1 AND ms IS NOT NULL")
        .get(since) as { n: number } | null
    )?.n ?? 0;
  return {
    items: rows.map((r) => ({ ...r, slow: slowMs !== null && r.p95Ms !== null && r.p95Ms >= slowMs })),
    total,
    page: paging.page,
    pageSize: paging.pageSize,
  };
}
