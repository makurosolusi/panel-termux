import { useState } from "react";
import type { Page } from "@/shared/dev.types";
import type { ProcessSeries, ResponseTime } from "@/shared/metrics.types";
import type { MetricRange } from "@/shared/monitor.types";
import type { SiteDetail } from "@/shared/site.types";
import { InfoTip } from "@/web/components/info-tip";
import { QueryView } from "@/web/components/query-view";
import { StatusBadge } from "@/web/components/status-badge";
import { tMetrics } from "@/web/i18n/en.metrics";
import { ChartCard, HISTORY_REFRESH_MS, RangeToggle } from "@/web/panel/metric.chart";
import { panelUrl } from "@/web/panel/panel.api";
import { toSparkPoints } from "@/web/panel/sparkline";
import { formatMegabytes, formatNumber, formatPercent } from "@/web/shared/format";
import { useApiQuery } from "@/web/shared/use-api-query";

const t = tMetrics.site;
/** Hostnames per site are capped at a handful; one page of this size always holds them all. */
const RESPONSE_PAGE_SIZE = 100;

const ms = (n: number | null) => (n === null ? "–" : t.ms(formatNumber(Math.round(n))));

/** Response-time rows of the site's own hostnames, in the site's hostname order. */
export const siteResponses = (hostnames: readonly string[], all: readonly ResponseTime[]): ResponseTime[] =>
  hostnames.flatMap((h) => all.filter((r) => r.hostname === h));

function Responses({ site, range }: { site: SiteDetail; range: MetricRange }) {
  const query = useApiQuery<Page<ResponseTime>>(
    panelUrl("/metrics/response", { range, page: 1, pageSize: RESPONSE_PAGE_SIZE }),
    HISTORY_REFRESH_MS,
  );
  const empty = <p className="text-sm text-muted-foreground">{t.empty}</p>;
  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center gap-1">
        <h3 className="text-sm font-medium">{t.response}</h3>
        <InfoTip label={tMetrics.aboutThis(t.response)} text={t.responseHelp} />
      </div>
      {site.hostnames.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t.noHostnames}</p>
      ) : (
        <QueryView query={query} empty={empty} isEmpty={(p) => siteResponses(site.hostnames, p.items).length === 0}>
          {(p) => (
            <ul className="flex flex-col divide-y rounded-lg border bg-card">
              {siteResponses(site.hostnames, p.items).map((r) => (
                <li
                  key={r.hostname}
                  className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 px-4 py-2.5"
                >
                  <span className="min-w-0 truncate font-mono text-sm">{r.hostname}</span>
                  <span className="flex items-center gap-2 text-xs text-muted-foreground tabular-nums">
                    {t.responseValue(ms(r.p50Ms), ms(r.p95Ms))} · {t.samples(r.samples)}
                    {r.slow && <StatusBadge tone="warning" label={t.slow} />}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </QueryView>
      )}
    </div>
  );
}

/** "Usage" section of the site detail: processor and memory history of the site's app, and its response time. */
export function SiteUsage({ site }: { site: SiteDetail }) {
  const [range, setRange] = useState<MetricRange>("24h");
  const query = useApiQuery<ProcessSeries>(
    panelUrl(`/metrics/processes/site/${encodeURIComponent(site.name)}`, { range }),
    HISTORY_REFRESH_MS,
  );
  const empty = <p className="rounded-lg border bg-card px-4 py-3 text-sm text-muted-foreground">{t.empty}</p>;
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm text-muted-foreground">{t.description}</p>
        <RangeToggle range={range} onChange={setRange} />
      </div>
      <QueryView query={query} empty={empty} isEmpty={(s) => s.points.length < 2}>
        {(s) => (
          <div className="grid gap-3 sm:grid-cols-2">
            <ChartCard
              label={t.cpu}
              help={tMetrics.top.cpuHelp}
              range={s.range}
              points={toSparkPoints(s, "cpuPct")}
              bucketSec={s.bucketSec}
              fmt={(v) => formatPercent(v)}
            />
            <ChartCard
              label={t.ram}
              range={s.range}
              points={toSparkPoints(s, "rssMb")}
              bucketSec={s.bucketSec}
              fmt={formatMegabytes}
            />
          </div>
        )}
      </QueryView>
      <Responses site={site} range={range} />
    </div>
  );
}
