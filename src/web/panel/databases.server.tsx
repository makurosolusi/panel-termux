import type { LiveMetrics, PostgresMetrics } from "@/shared/metrics.types";
import { InfoTip } from "@/web/components/info-tip";
import { type StatusTone, TONE_TEXT } from "@/web/components/status.tone";
import { tMetrics } from "@/web/i18n/en.metrics";
import { formatBytes, formatDuration, formatNumber } from "@/web/shared/format";

const t = tMetrics.databases;

/** Share of max connections in use at/above which the count turns warning / danger. */
export const PG_CONN_WARN = 0.8;
export const PG_CONN_DANGER = 0.95;

/** Tone of the connection count against the server's limit. */
export const connectionsTone = (
  pg: Pick<PostgresMetrics, "connections" | "maxConnections">,
): StatusTone | undefined => {
  if (pg.maxConnections <= 0) return undefined;
  const share = pg.connections / pg.maxConnections;
  return share >= PG_CONN_DANGER ? "danger" : share >= PG_CONN_WARN ? "warning" : undefined;
};

function Cell({ label, help, value, tone }: { label: string; help?: string; value: string; tone?: StatusTone }) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5 rounded-lg border bg-card px-4 py-2.5 shadow-xs">
      <span className="flex min-h-6 items-center justify-between gap-1 text-xs font-medium text-muted-foreground">
        {label}
        {help && <InfoTip label={tMetrics.aboutThis(label)} text={help} />}
      </span>
      <span className={`text-lg font-semibold tabular-nums ${tone ? TONE_TEXT[tone] : ""}`}>{value}</span>
    </div>
  );
}

/** Database server summary above the list: total size, connections of the limit, long-running queries (no text). */
export function DatabaseServer({ live }: { live: LiveMetrics | undefined }) {
  if (!live) return null;
  const pg = live.unavailable.includes("postgres") ? null : live.postgres;
  if (!pg) return <p className="text-sm text-muted-foreground">{tMetrics.notAvailable}</p>;
  const long = pg.longRunning;
  return (
    <section className="flex flex-col gap-2" aria-label={t.title}>
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
        <Cell label={t.total} value={formatBytes(pg.totalBytes)} />
        <Cell
          label={t.connections}
          help={t.connectionsHelp}
          value={t.connectionsOf(formatNumber(pg.connections), formatNumber(pg.maxConnections))}
          tone={connectionsTone(pg)}
        />
        <Cell
          label={t.long}
          help={t.longHelp(formatDuration(pg.longRunningThresholdSec))}
          value={long.length === 0 ? t.longNone : formatNumber(long.length)}
          tone={long.length > 0 ? "warning" : undefined}
        />
      </div>
      {long.length > 0 && (
        <ul className="flex flex-col gap-1 text-xs text-warning tabular-nums">
          {long.map((q, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: rows carry no id (no query text by design) and are display-only
            <li key={i}>{t.longRow(q.database, formatDuration(q.durationSec))}</li>
          ))}
        </ul>
      )}
    </section>
  );
}
