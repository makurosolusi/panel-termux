// /api/panel/metrics/*: detailed metrics over the fake system after one monitor tick (role rules: panel.api.test.ts).
import { describe, expect, test } from "bun:test";
import type { Page } from "@/shared/dev.types";
import type { LiveMetrics, ProcessSeries, ProcessUsage, ResponseTime } from "@/shared/metrics.types";
import type { MetricSeries } from "@/shared/monitor.types";
import { call, json, panelApiHarness } from "./panel.api.harness";

panelApiHarness();

describe("metrics endpoints", () => {
  test("live: battery with current, CPU clock proxy, tunnel counters, Postgres; nothing unavailable", async () => {
    const m = await json<LiveMetrics>(await call("GET", "/metrics/live"));
    expect(m.unavailable).toEqual([]);
    expect(m.sampledAt).not.toBeNull();
    expect(m.battery).toMatchObject({ currentMa: -420, health: "GOOD" });
    expect(m.cpu).toMatchObject({ proxy: "frequency", cpuCount: 8, load: [20.87, 20.73, 20.01] });
    expect(m.cpu?.cores).toHaveLength(8);
    expect(m.cpu?.cores[0]).toEqual({ core: 0, curMhz: 1200, maxMhz: 2000, pct: 60 });
    expect(Date.parse(m.cpu?.bootAt ?? "")).toBeLessThan(Date.now() - 86_000_000);
    expect(m.tunnel).toMatchObject({ haConnections: 4, reqPerMin: null });
    expect(m.tunnel?.responses["404"]).toBeGreaterThan(0);
    expect(m.postgres).toMatchObject({ connections: 6, maxConnections: 100, longRunning: [] });
    expect(m.postgres?.databases[0]?.name).toBe("solusi"); // largest first
    expect(m.topProcesses.length).toBeLessThanOrEqual(5);
  });

  test("processes: paginated, sites by site name with children counted; first read has no CPU% yet", async () => {
    const p = await json<Page<ProcessUsage>>(await call("GET", "/metrics/processes?pageSize=2"));
    expect(p.items).toHaveLength(2);
    expect(p.total).toBeGreaterThan(2);
    const all = await json<Page<ProcessUsage>>(await call("GET", "/metrics/processes?pageSize=100"));
    const neo = all.items.find((u) => u.kind === "site" && u.name === "neo");
    expect(neo).toMatchObject({ pids: 2, cpuPct: null });
    expect(neo?.rssMb).toBeGreaterThan(40);
    expect(await json(await call("GET", "/metrics/processes?page=0"), 400)).toMatchObject({
      error: "invalid_pagination",
    });
  });

  test("process series from the stored tick; kind/name/range validated", async () => {
    const s = await json<ProcessSeries>(await call("GET", "/metrics/processes/site/neo?range=7d"));
    expect(s).toMatchObject({ kind: "site", name: "neo", range: "7d", bucketSec: 7200 });
    expect(s.points).toHaveLength(1);
    expect(s.points[0]?.rssMb).toBeGreaterThan(40);
    expect(await json(await call("GET", "/metrics/processes/pod/neo"), 400)).toMatchObject({ error: "invalid_kind" });
    expect(await json(await call("GET", "/metrics/processes/site/NE%20O"), 400)).toMatchObject({
      error: "invalid_name",
    });
    expect(await json(await call("GET", "/metrics/processes/site/neo?range=1y"), 400)).toMatchObject({
      error: "invalid_range",
    });
  });

  test("response times per host from the probes, paginated; slow flag against monitor.slow_ms", async () => {
    const r = await json<Page<ResponseTime>>(await call("GET", "/metrics/response"));
    expect(r.total).toBeGreaterThan(0);
    expect(r.items[0]).toMatchObject({ samples: 1, slow: false });
    expect(r.items[0]?.p50Ms).toBe(r.items[0]?.p95Ms ?? -1);
  });

  test("metric series carries the new columns", async () => {
    const s = await json<MetricSeries>(await call("GET", "/metrics?range=24h"));
    expect(s.points.at(-1)).toMatchObject({ batteryCurrentMa: -420, batteryTempC: 31.5, pgConnections: 6 });
    expect(s.points.at(-1)?.cpuFreqPct).toBeGreaterThan(0);
  });
});
