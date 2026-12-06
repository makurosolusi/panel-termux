import type { ProcessKind } from "../../shared/metrics.types";
import type { Auth } from "../auth/auth.service";
import { roleGuard } from "../auth/role.guard";
import { processSeries, responsePage } from "../monitor/monitor.history.metrics";
import { liveMetrics, processPage } from "../monitor/monitor.metrics";
import { intSetting, type MonitorService } from "../monitor/monitor.service";
import { DEFAULT_SLOW_MS } from "../panel/overview.device";
import { getSetting, type SettingsDeps } from "../settings.service";
import { ApiError, parsePaging } from "./http.error";
import { assertName, metricRange, panelOnError } from "./panel.routes";

const KINDS: readonly ProcessKind[] = ["site", "service"];

function processKind(raw: string): ProcessKind {
  if (!KINDS.includes(raw as ProcessKind)) throw new ApiError(400, "invalid_kind", 'kind must be "site" or "service"');
  return raw as ProcessKind;
}

/** admin detailed metrics under /panel/metrics (0.9.0); same role as GET /panel/metrics. Lists are paginated. */
export function createMetricsRoutes(auth: Auth, deps: SettingsDeps & { monitor: MonitorService }) {
  const { db, monitor } = deps;
  return roleGuard(auth, "/panel", "admin")
    .onError(panelOnError as never)
    .get("/metrics/live", async () => {
      const { device } = await monitor.snapshot();
      return liveMetrics(monitor.metrics.latest(), device.ok ? device.value : device.stale);
    })
    .get("/metrics/processes", ({ query }) => processPage(monitor.metrics.latest(), parsePaging(query)))
    .get("/metrics/processes/:kind/:name", ({ params, query }) =>
      processSeries(db, processKind(params.kind), assertName(params.name), metricRange(query.range), Date.now()),
    )
    .get("/metrics/response", ({ query }) => {
      const slowMs =
        getSetting(deps, "monitor.slow_ms") === "off" ? null : intSetting(deps, "monitor.slow_ms", DEFAULT_SLOW_MS);
      return responsePage(db, metricRange(query.range), Date.now(), slowMs, parsePaging(query));
    });
}
