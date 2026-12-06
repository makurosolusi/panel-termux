// Device rules (disk, battery, phone reboot) and the slow-domain rule, split out of overview.problems.ts (file health).
import type { Problem, ProblemSeverity } from "../../shared/monitor.types";
import type { DeviceInfo } from "../../shared/panel.types";
import type { MonitorState } from "../monitor/monitor.contract";
import type { ProblemContext } from "./overview.problems";
import { problem } from "./overview.rules";

const MIN = 60_000;

/** Free disk share below these → warning / danger. */
export const DISK_WARN_RATIO = 0.1;
export const DISK_DANGER_RATIO = 0.05;
/** Not charging and below this % → danger (warning: `monitor.battery_warn_percent`). */
export const BATTERY_DANGER_PERCENT = 15;
/** Battery temperature at or above these → warning / danger (defaults of `monitor.battery_hot_c` / `_danger_c`). */
export const BATTERY_HOT_C = 45;
export const BATTERY_DANGER_C = 50;
/** An open battery_hot level holds until the temperature drops this far below its threshold (no flapping). */
export const BATTERY_HYSTERESIS_C = 2;
/** Android battery health values that are a problem, with their severity. */
const BAD_HEALTH: Record<string, ProblemSeverity> = {
  OVERHEAT: "warning",
  COLD: "warning",
  UNSPECIFIED_FAILURE: "warning",
  DEAD: "danger",
  OVER_VOLTAGE: "danger",
};
/** Phone uptime below this → `phone_rebooted` info. */
export const PHONE_REBOOTED_WINDOW_MS = 30 * MIN;
/** Answered probes needed before a domain can be `domain_slow`. */
export const SLOW_MIN_PROBES = 5;
/** Default of `monitor.slow_ms`. */
export const DEFAULT_SLOW_MS = 3000;

/** battery_hot level of temperature `t`; while `prev` is open each threshold holds until BATTERY_HYSTERESIS_C below. */
export function batteryHeat(
  t: number,
  prev: ProblemSeverity | null | undefined,
  hotC: number,
  dangerC: number,
): ProblemSeverity | null {
  const h = prev ? BATTERY_HYSTERESIS_C : 0;
  if (t >= dangerC - (prev === "danger" ? h : 0)) return "danger";
  return t >= Math.min(hotC, dangerC) - h ? "warning" : null;
}

const median = (sorted: number[], p: number) => sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))] ?? 0;

/** Disk, battery (low, hot with hysteresis, bad health) and phone_rebooted problems of one device reading. */
export function deviceProblems(
  d: DeviceInfo,
  ctx: ProblemContext,
  state: MonitorState,
  now: number,
  out: Problem[],
): void {
  if (d.uptimeSec * 1000 < PHONE_REBOOTED_WINDOW_MS) {
    const bootAt = new Date(Math.floor((now - d.uptimeSec * 1000) / MIN) * MIN).toISOString();
    out.push(problem("phone_rebooted", "phone", "info", { bootAt, uptimeMin: Math.floor(d.uptimeSec / 60) }));
  }
  const { freeBytes, totalBytes } = d.disk;
  const free = totalBytes > 0 ? freeBytes / totalBytes : 1;
  if (free < DISK_WARN_RATIO) {
    const freePct = Math.round(free * 1000) / 10;
    out.push(problem("disk_low", "disk", free < DISK_DANGER_RATIO ? "danger" : "warning", { freePct, freeBytes }));
  }
  const b = d.battery;
  if (!b) return;
  // A9: unplugging is deliberate; only a low battery that is not charging is a problem.
  const charging = b.status ? b.status === "charging" || b.status === "full" : b.charging;
  const warn = ctx.batteryWarnPercent;
  const low = b.percent < BATTERY_DANGER_PERCENT ? "danger" : warn !== null && b.percent < warn ? "warning" : null;
  if (!charging && low)
    out.push(problem("battery_low", "battery", low, { percent: b.percent, plugged: b.plugged ?? "unknown" }));
  const t = b.temperatureC;
  const heat =
    t !== null && Number.isFinite(t)
      ? batteryHeat(t, state.batteryHeat, ctx.batteryHotC ?? BATTERY_HOT_C, ctx.batteryDangerC ?? BATTERY_DANGER_C)
      : null;
  if (heat) out.push(problem("battery_hot", "battery", heat, { temperatureC: t }));
  const health = b.health ? BAD_HEALTH[b.health] : undefined;
  if (health) out.push(problem("battery_health_bad", "battery", health, { health: b.health ?? null }));
}

/** domain_slow when the median of a domain's recent answered probes (`ms`) reaches `monitor.slow_ms`. */
export function slowProblem(hostname: string, recent: number[], ctx: ProblemContext, out: Problem[]): void {
  const ms = [...recent].sort((a, b) => a - b);
  const slowMs = ctx.slowMs === undefined ? DEFAULT_SLOW_MS : ctx.slowMs;
  if (slowMs === null || ms.length < SLOW_MIN_PROBES || median(ms, 0.5) < slowMs) return;
  out.push(
    problem("domain_slow", hostname, "warning", {
      p50Ms: median(ms, 0.5),
      p95Ms: median(ms, 0.95),
      thresholdMs: slowMs,
    }),
  );
}
