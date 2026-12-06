import { ServerIcon } from "lucide-react";
import type { Page } from "@/shared/dev.types";
import type { ProcessUsage } from "@/shared/metrics.types";
import type { Service } from "@/shared/panel.types";
import { type DataColumn, DataTable } from "@/web/components/data-table";
import { EmptyState } from "@/web/components/empty-state";
import { PageHeader } from "@/web/components/page-header";
import { QueryView } from "@/web/components/query-view";
import { STATUS_META } from "@/web/components/status.vocab";
import { StatusBadge } from "@/web/components/status-badge";
import { tMetrics } from "@/web/i18n/en.metrics";
import { tPanel } from "@/web/i18n/en.panel";
import { formatDuration, formatMegabytes, formatPercent } from "@/web/shared/format";
import { useApiQuery } from "@/web/shared/use-api-query";
import { CodeText } from "./code.text";
import { PANEL_REFRESH_MS, panelUrl } from "./panel.api";
import { serviceKey } from "./panel.status-key";
import { RestartOverlay } from "./restart.overlay";
import { UnitActions } from "./unit.actions";
import { usePanelControl } from "./use-panel-control";

const t = tPanel.services;
const CODES = { ...tPanel.errorCodes, system_error: t.error };

const TONE_RANK = { danger: 0, warning: 1, info: 2, neutral: 3, accent: 3, success: 4 } as const;

/** Problems first (danger, warning, …), then by name. */
export const sortServices = (list: readonly Service[]): Service[] =>
  [...list].sort(
    (a, b) =>
      TONE_RANK[STATUS_META[serviceKey(a)].tone] - TONE_RANK[STATUS_META[serviceKey(b)].tone] ||
      a.name.localeCompare(b.name),
  );

/** Whole minutes only (content guide: no seconds): the row is polled, so a ticking "1 s" would freeze (QA #20). */
const minutes = (sec: number): string | null => (sec < 60 ? null : formatDuration(sec - (sec % 60)));

/** "up 3 h" / "down 33 h" / "just started" / "just stopped" (under a minute) / "–". */
export function serviceSince(s: Service): string {
  if (s.state === "run" && s.uptimeSec !== null) {
    const d = minutes(s.uptimeSec);
    return d ? t.upFor(d) : t.upJustNow;
  }
  if (s.state === "down" && s.downSec != null) {
    const d = minutes(s.downSec);
    return d ? t.downFor(d) : t.downJustNow;
  }
  return tPanel.dash;
}

/** Services per box are a dozen or so: one max-size page (100, the API cap) holds them all. */
const USAGE_PAGE_SIZE = 100;

/** A service row with its current processor/memory use (`usage` undefined = not measured or not available). */
type ServiceRow = Service & { usage?: ProcessUsage };

/** Joins current usage onto services by name (only `service` entries; sites share names with nothing here). */
export const withUsage = (list: readonly Service[], usage: readonly ProcessUsage[] | undefined): ServiceRow[] => {
  const byName = new Map((usage ?? []).filter((u) => u.kind === "service").map((u) => [u.name, u]));
  return list.map((s) => ({ ...s, usage: byName.get(s.name) }));
};

/** Empty usage cell: "–" in the table, skipped on the phone card's meta line. */
const NO_VALUE = "empty:before:text-muted-foreground empty:before:content-['–']";

/** Usage value; the phone card has no column headers, so it carries the label there (hidden in the table). */
const usageCell = (label: string, v: number | null | undefined, fmt: (v: number) => string) =>
  v == null ? null : (
    <>
      <span className="md:hidden">{label} </span>
      {fmt(v)}
    </>
  );

const columns: DataColumn<ServiceRow>[] = [
  {
    key: "name",
    header: t.cols.name,
    mobile: "title",
    cell: (s) => (
      <span className="inline-flex items-center gap-2">
        <span className="font-mono">{s.name}</span>
        {s.protected && (
          <span className="rounded border px-1 text-[0.6875rem] font-normal text-muted-foreground">
            {tPanel.coreBadge}
          </span>
        )}
      </span>
    ),
  },
  { key: "status", header: t.cols.status, mobile: "badge", cell: (s) => <StatusBadge state={serviceKey(s)} /> },
  { key: "since", header: t.cols.since, cell: serviceSince },
  {
    key: "cpu",
    header: tMetrics.services.cpu,
    align: "right",
    className: NO_VALUE,
    cell: (s) => usageCell(tMetrics.services.cpu, s.usage?.cpuPct, (v) => formatPercent(v)),
  },
  {
    key: "ram",
    header: tMetrics.services.ram,
    align: "right",
    className: NO_VALUE,
    cell: (s) => usageCell(tMetrics.services.ram, s.usage?.rssMb, formatMegabytes),
  },
  {
    key: "pid",
    header: t.cols.pid,
    align: "right",
    mobile: "hidden",
    cell: (s) => <span className="font-mono text-muted-foreground">{s.pid ?? tPanel.dash}</span>,
  },
];

/** /panel/services: runit services, problems first, with start/restart/stop by tier and the panel reconnect overlay. */
export function ServicesPage() {
  const query = useApiQuery<Service[]>(panelUrl("/services"), PANEL_REFRESH_MS);
  // Usage is extra: an older server or an unreadable /proc just leaves the two columns at "–".
  const usage = useApiQuery<Page<ProcessUsage>>(
    panelUrl("/metrics/processes", { page: 1, pageSize: USAGE_PAGE_SIZE }),
    PANEL_REFRESH_MS,
  );
  const control = usePanelControl("services", query.reload);
  return (
    <>
      <PageHeader
        title={t.title}
        description={t.description}
        meta={{
          updatedAt: query.updatedAt,
          onRefresh: query.reload,
          refreshing: query.loading,
          live: true,
          stale: !!query.error,
        }}
      />
      <QueryView
        query={query}
        codes={CODES}
        empty={<EmptyState icon={ServerIcon} title={t.emptyTitle} description={<CodeText text={t.emptyBody} />} />}
      >
        {(list) => (
          <DataTable
            label={t.label}
            columns={columns}
            rows={withUsage(sortServices(list), usage.data?.items)}
            rowKey={(s) => s.name}
            rowTone={(s) => {
              const tone = STATUS_META[serviceKey(s)].tone;
              return tone === "danger" || tone === "warning" ? tone : undefined;
            }}
            actions={(s) => (
              <UnitActions
                target={{ kind: "services", item: s }}
                control={control}
                logTo={`/panel/services/${encodeURIComponent(s.name)}/log`}
              />
            )}
          />
        )}
      </QueryView>
      {control.restart && (
        <RestartOverlay
          restart={control.restart}
          onDone={() => {
            control.endRestart();
            query.reload();
          }}
        />
      )}
    </>
  );
}
