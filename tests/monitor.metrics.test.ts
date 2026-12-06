// Detailed metrics collector: CPU% from tick deltas over process trees, tunnel rates, live view, history rows.
import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDb } from "@/server/db/client";
import { runMigrations } from "@/server/db/migrate";
import { insertCheck, metricSeries, pruneHistory, tickSample } from "@/server/monitor/monitor.history";
import { insertProcesses, processSeries, responsePage } from "@/server/monitor/monitor.history.metrics";
import {
  cpuCores,
  createMetricsCollector,
  groupUsage,
  liveMetrics,
  processPage,
  ratePerMin,
} from "@/server/monitor/monitor.metrics";
import { createFakeMetrics } from "@/server/system/metrics.fake";
import { createFakePostgres } from "@/server/system/postgres.fake";
import type { MetricsAdapter } from "@/server/system/system.types";
import type { DeviceInfo } from "@/shared/panel.types";

const NOW = Date.parse("2026-12-06T12:00:00Z"); // test-only fixed clock
const P = (pid: number, ppid: number, ticks: number, pgrp = pid, rssKb: number | null = 1024) => ({
  pid,
  ppid,
  pgrp,
  ticks,
  rssKb,
});

describe("rates", () => {
  test("cores pct of max; per-minute rates null without previous value or after a reset", () => {
    expect(
      cpuCores([
        { curMhz: 1000, maxMhz: 2000 },
        { curMhz: 900, maxMhz: null },
      ]),
    ).toEqual([
      { core: 0, curMhz: 1000, maxMhz: 2000, pct: 50 },
      { core: 1, curMhz: 900, maxMhz: null, pct: null },
    ]);
    expect(ratePerMin(100, 160, 30_000)).toBe(120);
    expect(ratePerMin(undefined, 160, 30_000)).toBeNull();
    expect(ratePerMin(200, 10, 30_000)).toBeNull();
  });

  test("group usage: descendants and same-pgrp daemons count, new pids count fully, other groups do not", () => {
    const prev = new Map([
      [10, 1000],
      [11, 500],
      [20, 0],
    ]);
    const procs = [
      P(10, 1, 1600), // site root, +600
      P(11, 10, 600), // child, +100
      P(12, 11, 50), // grandchild, new: +50
      P(13, 1, 250, 10), // daemonised but same group, new: +250
      P(20, 1, 100), // other service, +100
    ];
    const [site, svc, gone] = groupUsage(
      [
        { kind: "site", name: "blog", pid: 10 },
        { kind: "service", name: "sshd", pid: 20 },
        { kind: "service", name: "gone", pid: 99 },
      ],
      procs,
      prev,
      10,
    );
    expect(site).toEqual({ kind: "site", name: "blog", pids: 4, cpuPct: 100, rssMb: 4 }); // 1000 ticks / 100 / 10 s
    expect(svc).toMatchObject({ pids: 1, cpuPct: 10 });
    expect(gone).toEqual({ kind: "service", name: "gone", pids: 0, cpuPct: null, rssMb: null });
    expect(groupUsage([{ kind: "site", name: "blog", pid: 10 }], procs, null, 0)[0]?.cpuPct).toBeNull();
  });

  test("collector: second tick has CPU% and tunnel rates; failing parts are null, not thrown", async () => {
    let t = NOW;
    const now = () => t;
    const metrics = createFakeMetrics(async () => [101], now);
    const c = createMetricsCollector({ metrics, postgres: createFakePostgres(), now });
    const first = await c.read([{ kind: "service", name: "sshd", pid: 101 }]);
    expect(first.processes?.[0]?.cpuPct).toBeNull();
    expect(first.tunnel?.reqPerMin).toBeNull();
    t += 60_000;
    const second = await c.read([{ kind: "service", name: "sshd", pid: 101 }]);
    // fake share for pid 101 = ((101 % 7) + 1) / 20 = 0.2 of a core, child a fifth of that → 24 %
    expect(second.processes?.[0]).toMatchObject({ pids: 2, cpuPct: 24 });
    expect(second.tunnel?.reqPerMin).toBe(120);
    const broken: MetricsAdapter = {
      cpuFreqs: async () => Promise.reject(new Error("EACCES")),
      procs: async () => Promise.reject(new Error("EACCES")),
      tunnel: async () => Promise.reject(new Error("ECONNREFUSED")),
    };
    const b = await createMetricsCollector({ metrics: broken, postgres: createFakePostgres(), now }).read([]);
    expect(b).toMatchObject({ cores: null, processes: null, tunnel: null });
    expect(b.postgres?.connections).toBe(6);
    const none = await createMetricsCollector({ postgres: createFakePostgres(), now }).read([]);
    expect(liveMetrics(none, null).unavailable).toEqual(["battery", "cpu", "processes", "tunnel"]);
    expect(liveMetrics(null, null)).toMatchObject({ sampledAt: null, unavailable: [] });
    expect(processPage(second, { page: 2, pageSize: 1, offset: 1 })).toEqual({
      items: [],
      total: 1,
      page: 2,
      pageSize: 1,
    });
  });
});

describe("history", () => {
  const root = mkdtempSync(join(tmpdir(), "panel-metrics-"));
  afterAll(() => rmSync(root, { recursive: true, force: true }));
  const db = openDb(root);
  runMigrations(db);

  test("tick sample columns, process series, response percentiles, 7-day prune", async () => {
    const t = NOW;
    const metrics = createFakeMetrics(
      async () => [101],
      () => t,
    );
    const m = await createMetricsCollector({ metrics, postgres: createFakePostgres(), now: () => t }).read([
      { kind: "site", name: "blog", pid: 101 },
    ]);
    const d = { battery: { percent: 50, charging: false, temperatureC: 30, currentMa: -300 } } as DeviceInfo;
    const row = tickSample(
      {
        ...d,
        memory: { totalMb: 1, availableMb: 1 },
        disk: { freeBytes: 0, totalBytes: 1 },
        load: [1, 2, 3],
        cpuCores: 8,
        uptimeSec: 1,
      },
      [],
      t,
      m,
    );
    expect(row).toMatchObject({ batteryCurrentMa: -300, pgConnections: 6, pgSizeMb: 31 });
    expect(row.cpuFreqPct).toBeGreaterThan(0);
    insertProcesses(db, t - 8 * 86_400_000, m.processes ?? []); // older than retention
    insertProcesses(db, t, m.processes ?? []);
    expect(processSeries(db, "site", "blog", "24h", t).points).toHaveLength(1);
    for (const [i, ms] of [100, 200, 300, 400, 5000].entries())
      insertCheck(db, { hostname: "a.test", at: t - i * 1000, status: 200, ms, localStatus: null });
    insertCheck(db, { hostname: "b.test", at: t, status: null, ms: null, localStatus: null });
    const r = responsePage(db, "24h", t, 3000, { page: 1, pageSize: 20, offset: 0 });
    expect(r).toMatchObject({
      total: 1,
      items: [{ hostname: "a.test", samples: 5, p50Ms: 300, p95Ms: 5000, slow: true }],
    });
    pruneHistory(db, t);
    expect(processSeries(db, "site", "blog", "7d", t).points).toHaveLength(1);
    expect(metricSeries(db, "24h", t).points).toEqual([]);
  });
});

describe("fake scenario: sections switched off", () => {
  test("unavailable in .panel-fake.json makes each section unreadable", async () => {
    const { writeFileSync } = await import("node:fs");
    const { createFakeSystem, FAKE_SCENARIO_FILE } = await import("@/server/system/system.fake");
    const home = mkdtempSync(join(tmpdir(), "panel-fake-off-"));
    try {
      writeFileSync(
        join(home, FAKE_SCENARIO_FILE),
        JSON.stringify({ unavailable: ["battery", "cpu", "processes", "tunnel", "postgres"] }),
      );
      const sys = createFakeSystem({ home });
      const collector = createMetricsCollector({ metrics: sys.metrics, postgres: sys.postgres });
      const reading = await collector.read([]);
      const device = await sys.device.read();
      expect(device.battery).toBeNull();
      expect(liveMetrics(reading, device).unavailable).toEqual(["battery", "cpu", "processes", "tunnel", "postgres"]);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  test("without the switch every section reads", async () => {
    const sys = createFakeMetrics(async () => [1000]);
    expect((await sys.cpuFreqs()).length).toBeGreaterThan(0);
    const off = createFakeMetrics(async () => [1000], Date.now, new Set(["tunnel"] as const));
    await expect(off.tunnel()).rejects.toThrow("tunnel");
  });
});
