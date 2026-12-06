import { describe, expect, test } from "bun:test";
import type { ProcessUsage, ResponseTime, TunnelMetrics } from "@/shared/metrics.types";
import type { MetricSeries } from "@/shared/monitor.types";
import type { Service } from "@/shared/panel.types";
import { connectionsTone } from "@/web/panel/databases.server";
import { hasEnoughPoints, nearestIndex, stepIndex } from "@/web/panel/metric.chart";
import { visibleTrends } from "@/web/panel/metric.trends";
import { withUsage } from "@/web/panel/services.page";
import { toSparkPoints } from "@/web/panel/sparkline";
import { consumerHref, cpuTone, healthView, powerText, tunnelView } from "@/web/panel/vitals";
import { siteResponses } from "@/web/site/site.usage";

const pts = [
  { t: 0, v: 1 },
  { t: 10, v: null },
  { t: 20, v: 3 },
  { t: 100, v: 4 },
];

describe("chart inspection", () => {
  test("nearestIndex picks the closest sample with a value, clamped to the range", () => {
    expect(nearestIndex(pts, 0)).toBe(0);
    expect(nearestIndex(pts, 0.11)).toBe(2); // t=11: index 1 is null, 20 beats 0
    expect(nearestIndex(pts, 0.7)).toBe(3);
    expect(nearestIndex(pts, -1)).toBe(0);
    expect(nearestIndex(pts, 5)).toBe(3);
    expect(nearestIndex([], 0.5)).toBeNull();
    expect(nearestIndex([{ t: 0, v: null }], 0.5)).toBeNull();
  });

  test("stepIndex skips gaps and stays put at the ends", () => {
    expect(stepIndex(pts, 0, 1)).toBe(2);
    expect(stepIndex(pts, 2, -1)).toBe(0);
    expect(stepIndex(pts, 3, 1)).toBe(3);
    expect(stepIndex(pts, 0, -1)).toBe(0);
  });
});

describe("trends", () => {
  const at = (m: number) => new Date(Date.UTC(2026, 11, 6, 0, m)).toISOString();
  const base = { batteryPct: 50, memAvailableMb: 1000, diskFreeMb: null, load5: null };

  test("older server (no new fields): only battery and memory", () => {
    const s = { range: "24h", bucketSec: 900, points: [{ at: at(0), ...base }] } as MetricSeries;
    expect(visibleTrends(s).map((t) => t.field)).toEqual(["batteryPct", "memAvailableMb"]);
    expect(toSparkPoints(s, "batteryTempC")).toEqual([{ t: Date.parse(at(0)), v: null }]);
  });

  test("a new field shows once any point has a value; all-null stays hidden", () => {
    const s = {
      range: "24h",
      bucketSec: 900,
      points: [
        { at: at(0), ...base, batteryTempC: null, cpuFreqPct: null },
        { at: at(15), ...base, batteryTempC: 36.5, cpuFreqPct: null },
      ],
    } as MetricSeries;
    expect(visibleTrends(s).map((t) => t.field)).toEqual(["batteryPct", "memAvailableMb", "batteryTempC"]);
  });
});

describe("live vitals", () => {
  test("cpu tone by clock share", () => {
    expect(cpuTone(null)).toBeUndefined();
    expect(cpuTone(20)).toBe("success");
    expect(cpuTone(70)).toBe("warning");
    expect(cpuTone(95)).toBe("danger");
  });

  test("battery current reads as in/out, null when not reported", () => {
    expect(powerText(850.4)).toBe("+850 mA in");
    expect(powerText(-420)).toBe("420 mA out");
    expect(powerText(null)).toBeNull();
    expect(powerText(undefined)).toBeNull();
  });

  test("battery health in plain words with a tone", () => {
    expect(healthView("GOOD")).toEqual({ text: "Good", tone: "success" });
    expect(healthView("OVERHEAT")).toEqual({ text: "Overheating", tone: "warning" });
    expect(healthView("DEAD")).toEqual({ text: "Worn out", tone: "danger" });
    expect(healthView("UNKNOWN")).toBeNull();
    expect(healthView(null)).toBeNull();
  });

  test("tunnel: no connection is danger, errors warn, first read waits", () => {
    const tn: TunnelMetrics = {
      totalRequests: 10,
      requestErrors: 0,
      haConnections: 4,
      responses: {},
      reqPerMin: 12.5,
      errPerMin: 0,
    };
    expect(tunnelView(tn)).toEqual({ value: "12.5", unit: "requests per minute", tone: undefined });
    expect(tunnelView({ ...tn, errPerMin: 2 }).tone).toBe("warning");
    expect(tunnelView({ ...tn, reqPerMin: null, errPerMin: null })).toEqual({
      value: "Shows after the next check",
      tone: undefined,
    });
    expect(tunnelView({ ...tn, haConnections: 0 })).toEqual({ value: "No connection to Cloudflare", tone: "danger" });
  });

  test("consumers link to the site's usage section or the services page", () => {
    expect(consumerHref({ kind: "site", name: "my shop" })).toBe("/panel/sites/my%20shop#usage");
    expect(consumerHref({ kind: "service", name: "postgres" })).toBe("/panel/services");
  });
});

describe("per-unit usage", () => {
  const use = (kind: ProcessUsage["kind"], name: string, cpuPct: number): ProcessUsage => ({
    kind,
    name,
    pids: 1,
    cpuPct,
    rssMb: 10,
  });

  test("services get only service usage, by name", () => {
    const svc = (name: string) =>
      ({ name, state: "run", pid: 1, uptimeSec: 60, wantUp: true, protected: false }) as Service;
    const rows = withUsage([svc("postgres"), svc("blog")], [use("site", "blog", 50), use("service", "postgres", 3)]);
    expect(rows[0]?.usage?.cpuPct).toBe(3);
    expect(rows[1]?.usage).toBeUndefined();
    expect(withUsage([svc("a")], undefined)[0]?.usage).toBeUndefined();
  });

  test("site responses keep the site's hostname order and drop others", () => {
    const r = (hostname: string): ResponseTime => ({ hostname, p50Ms: 100, p95Ms: 300, samples: 5, slow: false });
    expect(siteResponses(["b.test", "a.test"], [r("a.test"), r("x.test"), r("b.test")]).map((x) => x.hostname)).toEqual(
      ["b.test", "a.test"],
    );
  });

  test("postgres connections warn near the limit", () => {
    expect(connectionsTone({ connections: 10, maxConnections: 100 })).toBeUndefined();
    expect(connectionsTone({ connections: 80, maxConnections: 100 })).toBe("warning");
    expect(connectionsTone({ connections: 96, maxConnections: 100 })).toBe("danger");
    expect(connectionsTone({ connections: 5, maxConnections: 0 })).toBeUndefined();
  });
});

describe("chart data threshold", () => {
  test("needs 3 samples with a value at distinct times", () => {
    expect(hasEnoughPoints(pts)).toBe(true);
    expect(hasEnoughPoints(pts.slice(0, 3))).toBe(false); // one of the three is null
    expect(
      hasEnoughPoints([
        { t: 5, v: 70 },
        { t: 5, v: 70 },
        { t: 6, v: 70 },
      ]),
    ).toBe(false);
  });
});
