// Detailed metrics collector (0.9.0): once per sampler tick it reads the metrics adapter + Postgres stats, turns
// counters into rates (CPU ticks → %, tunnel counters → per minute) and keeps the latest reading for the API.
import type { Page } from "../../shared/dev.types";
import type {
  CpuCore,
  CpuMetrics,
  LiveMetrics,
  MetricsSection,
  PostgresMetrics,
  ProcessKind,
  ProcessUsage,
  TunnelMetrics,
} from "../../shared/metrics.types";
import type { DeviceInfo } from "../../shared/panel.types";
import { log } from "../log.service";
import type { Paging } from "../routes/http.error";
import { kbToMb, type ProcStat, tunnelCounters } from "../system/metrics.parse";
import type { MetricsAdapter, PostgresAdapter } from "../system/system.types";
import type { MonitorSnapshot } from "./monitor.contract";

/** USER_HZ: /proc stat times are in 1/100 s on every Android/arm64 kernel. */
export const CLK_TCK = 100;
/** A query active this long counts as long-running. */
export const LONG_QUERY_SEC = 30;
/** Rows in LiveMetrics.topProcesses. */
export const TOP_PROCESSES = 5;
const MS_PER_MIN = 60_000;
const MS_PER_SEC = 1000;

/** Root process of one site/service. */
export type ProcGroup = { kind: ProcessKind; name: string; pid: number };

/** One tick's detailed reading; null part = unreadable this tick. */
export type MetricsReading = {
  at: number;
  cores: CpuCore[] | null;
  processes: ProcessUsage[] | null;
  tunnel: TunnelMetrics | null;
  postgres: PostgresMetrics | null;
};

const r1 = (n: number) => Math.round(n * 10) / 10;

/** Raw clocks → cores with % of max (the CPU activity proxy). */
export function cpuCores(raw: { curMhz: number | null; maxMhz: number | null }[]): CpuCore[] {
  return raw.map((c, core) => ({
    core,
    ...c,
    pct: c.curMhz !== null && c.maxMhz ? Math.min(100, Math.round((c.curMhz / c.maxMhz) * 100)) : null,
  }));
}

/** Mean pct of the cores that have one. */
export function avgPct(cores: CpuCore[]): number | null {
  const pcts = cores.map((c) => c.pct).filter((p): p is number => p !== null);
  return pcts.length ? Math.round(pcts.reduce((a, b) => a + b, 0) / pcts.length) : null;
}

/** Per-minute rate of a counter; null without a previous value, a zero interval or a counter reset. */
export function ratePerMin(prev: number | undefined, cur: number, dtMs: number): number | null {
  if (prev === undefined || dtMs <= 0 || cur < prev) return null;
  return r1(((cur - prev) / dtMs) * MS_PER_MIN);
}

/** Sites (apps section, named by their site row; `app` null = named like the site) and services with a pid. */
export function procGroups(
  snap: Pick<MonitorSnapshot, "apps" | "services">,
  sites: readonly { name: string; app: string | null }[] = [],
): ProcGroup[] {
  const val = <T>(s: { ok: true; value: T } | { ok: false; stale: T | null }) => (s.ok ? s.value : s.stale) ?? [];
  const groups: ProcGroup[] = [];
  const siteOf = (app: string) => sites.find((s) => (s.app ?? s.name) === app)?.name ?? app;
  for (const a of val(snap.apps)) if (a.pid !== null) groups.push({ kind: "site", name: siteOf(a.name), pid: a.pid });
  for (const s of val(snap.services)) if (s.pid !== null) groups.push({ kind: "service", name: s.name, pid: s.pid });
  return groups;
}

/**
 * CPU% and RSS of each group: the root, its descendants (by ppid) and, when the root leads its process group, every
 * process in that group (daemonised children keep the pgrp). CPU% = Δ(utime + stime) / CLK_TCK / Δt; a pid absent
 * from `prev` started inside the interval, so all its ticks count. Without `prev` cpuPct is null.
 */
export function groupUsage(
  groups: ProcGroup[],
  procs: ProcStat[],
  prev: Map<number, number> | null,
  dtSec: number,
): ProcessUsage[] {
  const children = new Map<number, ProcStat[]>();
  for (const p of procs) children.set(p.ppid, [...(children.get(p.ppid) ?? []), p]);
  const byPid = new Map(procs.map((p) => [p.pid, p]));
  return groups.map(({ kind, name, pid }) => {
    const root = byPid.get(pid);
    const members = new Map<number, ProcStat>();
    const stack = root ? [root] : [];
    for (let p = stack.pop(); p; p = stack.pop()) {
      if (members.has(p.pid)) continue;
      members.set(p.pid, p);
      stack.push(...(children.get(p.pid) ?? []));
    }
    if (root && root.pgrp === root.pid) for (const p of procs) if (p.pgrp === root.pgrp) members.set(p.pid, p);
    const list = [...members.values()];
    const rss = list.map((p) => p.rssKb).filter((k): k is number => k !== null);
    const ticks = list.reduce((n, p) => n + Math.max(0, p.ticks - (prev?.get(p.pid) ?? 0)), 0);
    return {
      kind,
      name,
      pids: list.length,
      cpuPct: prev && dtSec > 0 && list.length ? r1((ticks / CLK_TCK / dtSec) * 100) : null,
      rssMb: rss.length ? kbToMb(rss.reduce((a, b) => a + b, 0)) : null,
    };
  });
}

/** Highest cpuPct first, then highest RSS, then name. */
export const byUsage = (a: ProcessUsage, b: ProcessUsage): number =>
  (b.cpuPct ?? -1) - (a.cpuPct ?? -1) || (b.rssMb ?? -1) - (a.rssMb ?? -1) || a.name.localeCompare(b.name);

type CollectorDeps = { metrics?: MetricsAdapter; postgres: PostgresAdapter; now?: () => number };

/** The collector of one monitor. */
export function createMetricsCollector({ metrics, postgres, now = Date.now }: CollectorDeps) {
  let latest: MetricsReading | null = null;
  let prevTicks: { at: number; ticks: Map<number, number> } | null = null;
  let prevTunnel: { at: number; total: number; errors: number } | null = null;

  /** Runs one read; a failure leaves that part null and is logged at debug (it repeats every tick). */
  async function part<T>(name: MetricsSection, read: (() => Promise<T>) | undefined): Promise<T | null> {
    if (!read) return null;
    try {
      return await read();
    } catch (e) {
      log.debug(`[monitor] metrics ${name} unavailable: ${(e as Error).message}`);
      return null;
    }
  }

  return {
    /** Sampler tick: reads every source (in parallel) for these groups and keeps the result. */
    async read(groups: ProcGroup[]): Promise<MetricsReading> {
      const [raw, procs, prom, pg] = await Promise.all([
        part("cpu", metrics && (() => metrics.cpuFreqs())),
        part("processes", metrics && (() => metrics.procs())),
        part("tunnel", metrics && (async () => tunnelCounters(await metrics.tunnel()))),
        part("postgres", () => postgres.stats(LONG_QUERY_SEC)),
      ]);
      const at = now();
      let processes: ProcessUsage[] | null = null;
      if (procs) {
        const dtSec = prevTicks ? (at - prevTicks.at) / MS_PER_SEC : 0;
        processes = groupUsage(groups, procs, prevTicks?.ticks ?? null, dtSec).sort(byUsage);
        prevTicks = { at, ticks: new Map(procs.map((p) => [p.pid, p.ticks])) };
      }
      let tunnel: TunnelMetrics | null = null;
      if (prom) {
        const dt = prevTunnel ? at - prevTunnel.at : 0;
        tunnel = {
          ...prom,
          reqPerMin: ratePerMin(prevTunnel?.total, prom.totalRequests, dt),
          errPerMin: ratePerMin(prevTunnel?.errors, prom.requestErrors, dt),
        };
        prevTunnel = { at, total: prom.totalRequests, errors: prom.requestErrors };
      }
      latest = { at, cores: raw && cpuCores(raw), processes, tunnel, postgres: pg };
      return latest;
    },

    /** Last reading (no I/O); null before the first tick. */
    latest: (): MetricsReading | null => latest,
  };
}

/** The collector type of one monitor. */
export type MetricsCollector = ReturnType<typeof createMetricsCollector>;

/** CPU view from the device section (load, uptime, cores) and the latest clocks. */
export function cpuMetrics(d: DeviceInfo, cores: CpuCore[], at: number): CpuMetrics {
  return {
    proxy: "frequency",
    cores,
    avgPct: avgPct(cores),
    load: d.load,
    cpuCount: d.cpuCores,
    uptimeSec: d.uptimeSec,
    bootAt: new Date(at - d.uptimeSec * MS_PER_SEC).toISOString(),
  };
}

/** GET /panel/metrics/live from the latest reading and device section. */
export function liveMetrics(r: MetricsReading | null, device: DeviceInfo | null): LiveMetrics {
  const cpu = r?.cores && device ? cpuMetrics(device, r.cores, r.at) : null;
  const parts: [MetricsSection, unknown][] = [
    ["battery", device?.battery ?? null],
    ["cpu", cpu],
    ["processes", r?.processes ?? null],
    ["tunnel", r?.tunnel ?? null],
    ["postgres", r?.postgres ?? null],
  ];
  return {
    sampledAt: r ? new Date(r.at).toISOString() : null,
    battery: device?.battery ?? null,
    cpu,
    topProcesses: (r?.processes ?? []).slice(0, TOP_PROCESSES),
    tunnel: r?.tunnel ?? null,
    postgres: r?.postgres ?? null,
    unavailable: r ? parts.filter(([, v]) => v === null).map(([k]) => k) : [],
  };
}

/** GET /panel/metrics/processes: the latest usage, busiest first. */
export function processPage(r: MetricsReading | null, paging: Paging): Page<ProcessUsage> {
  const all = r?.processes ?? [];
  return {
    items: all.slice(paging.offset, paging.offset + paging.pageSize),
    total: all.length,
    page: paging.page,
    pageSize: paging.pageSize,
  };
}
