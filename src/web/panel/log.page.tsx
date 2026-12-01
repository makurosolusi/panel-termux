import { useState } from "react";
import { useParams } from "react-router";
import { ErrorState } from "@/web/components/error-state";
import { LogViewer } from "@/web/components/log-viewer";
import { PageHeader } from "@/web/components/page-header";
import { tPanel } from "@/web/i18n/en.panel";
import { apiErrorMessage } from "@/web/shared/api.client";
import { useLogFollow } from "@/web/shared/use-log-follow";
import { type ControlKind, panelUrl } from "./panel.api";

const t = tPanel.log;

/** Follow + download URLs of a unit's log (apps have one combined log). */
export function logUrls(kind: ControlKind, name: string): { follow: string; download: string } {
  const base = `/${kind}/${encodeURIComponent(name)}/log`;
  return { follow: panelUrl(base), download: panelUrl(`${base}/download`) };
}

/** /panel/services/:name/log and /panel/apps/:name/log: followed tail of a unit's log (redacted server-side). */
export function LogPage({ kind }: { kind: ControlKind }) {
  const name = useParams().name ?? "";
  const [live, setLive] = useState(true);
  const urls = logUrls(kind, name);
  const log = useLogFollow(urls.follow, { enabled: live });
  const title = t.title(name);

  return (
    <>
      <PageHeader title={title} back={{ to: `/panel/${kind}`, label: kind === "apps" ? t.backApps : t.backServices }} />
      <LogViewer
        label={title}
        lines={log.lines}
        loading={log.loading}
        empty={t.empty}
        live={{ on: live, onChange: setLive }}
        downloadHref={urls.download}
        capped={log.capped}
        notice={
          <p className="text-xs text-muted-foreground">
            {t.note}
            {log.truncated && <span className="text-warning"> {t.truncated}</span>}
          </p>
        }
        error={
          log.error && (
            <ErrorState
              compact
              title={t.failed}
              description={apiErrorMessage(log.error, tPanel.errorCodes)}
              onRetry={log.reload}
              retrying={log.loading}
            />
          )
        }
      />
    </>
  );
}
