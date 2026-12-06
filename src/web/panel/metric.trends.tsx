import { useState } from "react";
import type { MetricPoint, MetricRange, MetricSeries } from "@/shared/monitor.types";
import { QueryView } from "@/web/components/query-view";
import { Section } from "@/web/components/section";
import { tHistory } from "@/web/i18n/en.history";
import { tMetrics } from "@/web/i18n/en.metrics";
import { formatMegabytes, formatNumber, formatPercent, formatTemperature } from "@/web/shared/format";
import { useApiQuery } from "@/web/shared/use-api-query";
import { ChartCard, HISTORY_REFRESH_MS, RangeToggle } from "./metric.chart";
import { panelUrl } from "./panel.api";
import { toSparkPoints } from "./sparkline";

const t = tHistory.trends;
const tm = tMetrics.trends;

type Field = Exclude<keyof MetricPoint, "at">;
type Trend = { field: Field; label: string; fmt: (v: number) => string; domain?: [number, number]; help?: string };

/** Charts in display order; battery and memory are always there, the others only when the server sends the field. */
export const TRENDS: readonly Trend[] = [
  { field: "batteryPct", label: t.battery, fmt: (v) => formatPercent(v), domain: [0, 100] },
  { field: "memAvailableMb", label: t.memory, fmt: formatMegabytes },
  { field: "batteryTempC", label: tm.temperature, fmt: formatTemperature },
  { field: "cpuFreqPct", label: tm.cpu, fmt: (v) => formatPercent(v), domain: [0, 100], help: tMetrics.vitals.cpuHelp },
  { field: "load1", label: tm.load, fmt: (v) => formatNumber(v, 1) },
  { field: "batteryCurrentMa", label: tm.power, fmt: (v) => formatNumber(v), help: tMetrics.vitals.powerHelp },
  { field: "tunnelReqPerMin", label: tm.tunnel, fmt: (v) => formatNumber(v, 1), help: tMetrics.vitals.tunnelHelp },
  { field: "tunnelErrPerMin", label: tm.tunnelErrors, fmt: (v) => formatNumber(v, 1) },
  { field: "pgSizeMb", label: tm.pgSize, fmt: formatMegabytes },
  { field: "pgConnections", label: tm.pgConnections, fmt: (v) => formatNumber(v) },
];

const ALWAYS: ReadonlySet<Field> = new Set(["batteryPct", "memAvailableMb"]);

/**
 * Trends this series can draw: the two base charts, plus each newer field that has a value in at least one point
 * (an older server omits the field; a phone that never reads it sends only nulls; both hide the chart).
 */
export const visibleTrends = (s: MetricSeries): Trend[] =>
  TRENDS.filter((tr) => ALWAYS.has(tr.field) || s.points.some((p) => p[tr.field] != null));

/** "Trends" block of the Overview (lazy chunk, own 5 min poll): every phone metric over 24 h / 7 d. */
export function MetricTrends() {
  const [range, setRange] = useState<MetricRange>("24h");
  const query = useApiQuery<MetricSeries>(panelUrl("/metrics", { range }), HISTORY_REFRESH_MS);
  return (
    <Section title={t.title} description={t.description} action={<RangeToggle range={range} onChange={setRange} />}>
      <QueryView
        query={query}
        isEmpty={(s) => s.points.length < 2}
        empty={<p className="rounded-lg border bg-card px-4 py-3 text-sm text-muted-foreground">{t.empty}</p>}
      >
        {(s) => (
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
            {visibleTrends(s).map((tr) => (
              <ChartCard
                key={tr.field}
                label={tr.label}
                range={s.range}
                points={toSparkPoints(s, tr.field)}
                bucketSec={s.bucketSec}
                fmt={tr.fmt}
                domain={tr.domain}
                help={tr.help}
              />
            ))}
          </div>
        )}
      </QueryView>
    </Section>
  );
}
