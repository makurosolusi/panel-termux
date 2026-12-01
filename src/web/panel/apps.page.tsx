import { PackageIcon } from "lucide-react";
import { Link } from "react-router";
import type { App } from "@/shared/panel.types";
import { type DataColumn, DataTable } from "@/web/components/data-table";
import { EmptyState } from "@/web/components/empty-state";
import { PageHeader } from "@/web/components/page-header";
import { QueryView } from "@/web/components/query-view";
import { StatusBadge } from "@/web/components/status-badge";
import { tPanel } from "@/web/i18n/en.panel";
import { formatDuration, formatMegabytes, formatNumber } from "@/web/shared/format";
import { useApiQuery } from "@/web/shared/use-api-query";
import { CodeText } from "./code.text";
import { PANEL_REFRESH_MS, panelUrl } from "./panel.api";
import { appKey } from "./panel.status-key";
import { TOUCH_HIT } from "./panel.touch";
import { UnitActions } from "./unit.actions";
import { usePanelControl } from "./use-panel-control";

const t = tPanel.apps;
const dash = tPanel.dash;
/** Missing values render as null (the phone meta line skips them, QA #18); the table cell shows "–" via CSS instead. */
const EMPTY_DASH = "empty:before:text-muted-foreground empty:before:content-['–']";

/** Columns without CPU: Android never reports it (App.cpu is always null). */
export const appColumns: DataColumn<App>[] = [
  { key: "name", header: t.cols.name, mobile: "title", cell: (a) => <span className="font-mono">{a.name}</span> },
  { key: "status", header: t.cols.status, mobile: "badge", cell: (a) => <StatusBadge state={appKey(a)} /> },
  {
    key: "site",
    header: t.cols.site,
    className: EMPTY_DASH,
    cell: (a) =>
      a.site ? (
        <Link
          to={`/panel/sites/${encodeURIComponent(a.site)}`}
          className={`${TOUCH_HIT} z-10 underline-offset-4 hover:underline`}
        >
          {a.site}
        </Link>
      ) : null,
  },
  {
    key: "memory",
    header: t.cols.memory,
    align: "right",
    className: EMPTY_DASH,
    cell: (a) => (a.memoryMb === null ? null : formatMegabytes(a.memoryMb)),
  },
  {
    key: "uptime",
    header: t.cols.uptime,
    align: "right",
    className: EMPTY_DASH,
    cell: (a) => (a.uptimeSec === null ? null : formatDuration(a.uptimeSec)),
  },
  {
    key: "restarts",
    header: t.cols.restarts,
    align: "right",
    cell: (a) => t.restarts(formatNumber(a.restarts)),
  },
  {
    key: "port",
    header: t.cols.port,
    align: "right",
    mobile: "hidden",
    cell: (a) => <span className="font-mono text-muted-foreground">{a.port ?? dash}</span>,
  },
];

/** /panel/apps: the apps of the sites with start/restart/stop. */
export function AppsPage() {
  const query = useApiQuery<App[]>(panelUrl("/apps"), PANEL_REFRESH_MS);
  const control = usePanelControl("apps", query.reload);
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
        codes={tPanel.errorCodes}
        empty={<EmptyState icon={PackageIcon} title={t.emptyTitle} description={<CodeText text={t.emptyBody} />} />}
      >
        {(list) => <AppList list={list} control={control} />}
      </QueryView>
    </>
  );
}

function AppList({ list, control }: { list: App[]; control: ReturnType<typeof usePanelControl> }) {
  return (
    <DataTable
      label={t.label}
      columns={appColumns}
      rows={list}
      rowKey={(a) => a.name}
      empty={<EmptyState icon={PackageIcon} title={t.emptyTitle} description={<CodeText text={t.emptyBody} />} />}
      actions={(a) => (
        <UnitActions
          target={{ kind: "apps", item: a }}
          control={control}
          logTo={`/panel/apps/${encodeURIComponent(a.name)}/log`}
        />
      )}
    />
  );
}
