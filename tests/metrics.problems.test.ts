// 0.9.0 rules: battery_hot thresholds + hysteresis, battery_health_bad, phone_rebooted, domain_slow (+ probe ring).
import { describe, expect, test } from "bun:test";
import type { MonitorState } from "@/server/monitor/monitor.contract";
import { recordProbe, SLOW_WINDOW } from "@/server/monitor/monitor.state";
import { batteryHeat, deviceProblems, slowProblem } from "@/server/panel/overview.device";
import type { ProblemContext } from "@/server/panel/overview.problems";
import type { Problem } from "@/shared/monitor.types";
import type { Battery, DeviceInfo } from "@/shared/panel.types";

const NOW = Date.parse("2026-12-06T12:00:00Z"); // test-only fixed clock
const GB = 1024 ** 3;
const ctx: ProblemContext = {
  intervalSec: 60,
  batteryWarnPercent: 25,
  jobs: [],
  alertsFailing: null,
  adminSeenSinceBoot: false,
};
const state = (o: Partial<MonitorState> = {}): MonitorState => ({
  domains: new Map(),
  appRestarts: new Map(),
  serviceRuns: new Map(),
  intentional: new Map(),
  internetDown: false,
  ...o,
});
const device = (battery: Partial<Battery>, uptimeSec = 99_999): DeviceInfo => ({
  battery: { percent: 80, charging: true, status: "charging", temperatureC: 30, health: "GOOD", ...battery },
  cpuCores: 8,
  memory: { totalMb: 8000, availableMb: 4000 },
  disk: { freeBytes: 50 * GB, totalBytes: 100 * GB },
  load: [1, 1, 1],
  uptimeSec,
});
const run = (d: DeviceInfo, c: ProblemContext = ctx, s = state()) => {
  const out: Problem[] = [];
  deviceProblems(d, c, s, NOW, out);
  return out.map((p) => `${p.code}:${p.severity}`);
};

describe("battery_hot", () => {
  test("thresholds rise and fall with 2 °C hysteresis", () => {
    expect(batteryHeat(44.9, null, 45, 50)).toBeNull();
    expect(batteryHeat(45, null, 45, 50)).toBe("warning");
    expect(batteryHeat(43.5, "warning", 45, 50)).toBe("warning");
    expect(batteryHeat(42.9, "warning", 45, 50)).toBeNull();
    expect(batteryHeat(50, "warning", 45, 50)).toBe("danger");
    expect(batteryHeat(48.5, "danger", 45, 50)).toBe("danger");
    expect(batteryHeat(47.9, "danger", 45, 50)).toBe("warning");
    expect(batteryHeat(46, null, 55, 46)).toBe("danger"); // danger below warning acts as both
  });

  test("settings thresholds and the last tick's level (state.batteryHeat) are used", () => {
    expect(run(device({ temperatureC: 41 }), { ...ctx, batteryHotC: 40, batteryDangerC: 42 })).toEqual([
      "battery_hot:warning",
    ]);
    expect(run(device({ temperatureC: 44 }))).toEqual([]);
    expect(run(device({ temperatureC: 44 }), ctx, state({ batteryHeat: "warning" }))).toEqual(["battery_hot:warning"]);
    expect(run(device({ temperatureC: null }), ctx, state({ batteryHeat: "danger" }))).toEqual([]);
  });
});

describe("battery health and reboot", () => {
  test("bad health: warning, danger for DEAD/OVER_VOLTAGE; GOOD/UNKNOWN fine", () => {
    expect(run(device({ health: "OVERHEAT" }))).toEqual(["battery_health_bad:warning"]);
    expect(run(device({ health: "DEAD" }))).toEqual(["battery_health_bad:danger"]);
    expect(run(device({ health: "UNKNOWN" }))).toEqual([]);
    expect(run(device({ health: null }))).toEqual([]);
  });

  test("phone_rebooted is info while uptime < 30 min, with a stable minute bootAt", () => {
    const out: Problem[] = [];
    deviceProblems(device({}, 600), ctx, state(), NOW + 25_000, out);
    expect(out[0]).toMatchObject({
      code: "phone_rebooted",
      kind: "device",
      severity: "info",
      params: { uptimeMin: 10, bootAt: "2026-12-06T11:50:00.000Z" },
    });
    expect(run(device({}, 1800))).toEqual([]);
  });
});

describe("domain_slow", () => {
  const slow = (ms: number[], c: ProblemContext = ctx) => {
    const out: Problem[] = [];
    slowProblem("a.test", ms, c, out);
    return out;
  };

  test("median of ≥ 5 recent answers at or over monitor.slow_ms (default 3000); off disables", () => {
    expect(slow([3000, 3100, 3200, 100])).toEqual([]); // too few
    expect(slow([100, 3000, 3100, 3200, 9000])[0]).toMatchObject({
      code: "domain_slow",
      severity: "warning",
      params: { p50Ms: 3100, p95Ms: 9000, thresholdMs: 3000 },
    });
    expect(slow([100, 100, 100, 3200, 9000])).toEqual([]);
    expect(slow([500, 600, 700, 800, 900], { ...ctx, slowMs: 500 })).toHaveLength(1);
    expect(slow([5000, 5000, 5000, 5000, 5000], { ...ctx, slowMs: null })).toEqual([]);
  });

  test("recordProbe keeps the last SLOW_WINDOW answered times; failures don't enter the ring", () => {
    const s = state();
    for (let i = 0; i < SLOW_WINDOW + 3; i++)
      recordProbe(s, "a.test", { status: 200, ms: i, checkedAt: "", local: null });
    recordProbe(s, "a.test", { status: 502, ms: 99, checkedAt: "", local: null });
    recordProbe(s, "a.test", { status: null, ms: null, checkedAt: "", local: null });
    const d = s.domains.get("a.test");
    expect(d?.failures).toBe(2);
    expect(d?.ms).toEqual(Array.from({ length: SLOW_WINDOW }, (_, i) => i + 3));
  });
});
