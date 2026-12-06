// Detailed phone metrics (GET /api/panel/metrics/*): CPU clock proxy, per-site/service usage, tunnel, Postgres,
// response times. Bucketed history of the core numbers is MetricPoint in monitor.types.ts.
import type { MetricRange } from "./monitor.types";
import type { Battery } from "./panel.types";

/** Part of LiveMetrics the phone could not read (its field is null; never a fake 0). */
export type MetricsSection = "battery" | "cpu" | "processes" | "tunnel" | "postgres";

/** One core's clock; `pct` = current / max × 100. */
export type CpuCore = { core: number; curMhz: number | null; maxMhz: number | null; pct: number | null };

/** CPU view. Android denies /proc/stat, so activity is a PROXY: current clock as % of max clock, not utilisation. */
export type CpuMetrics = {
  proxy: "frequency";
  cores: CpuCore[];
  /** Mean of the cores' pct; null when no core has a max clock. */
  avgPct: number | null;
  /** 1/5/15-minute load average. */
  load: [number, number, number];
  cpuCount: number;
  uptimeSec: number;
  /** ISO time the phone booted (now − uptime). */
  bootAt: string;
};

/** What a usage row is about: a site's app or a runit service. */
export type ProcessKind = "site" | "service";

/** CPU and memory of one site/service: its main process plus every descendant. */
export type ProcessUsage = {
  kind: ProcessKind;
  name: string;
  /** Processes counted (main + children). */
  pids: number;
  /** % of one core over the last sample interval (can exceed 100 on several cores); null on the first read. */
  cpuPct: number | null;
  rssMb: number | null;
};

/** cloudflared's own counters (its --metrics endpoint); rates are null until two reads. */
export type TunnelMetrics = {
  totalRequests: number;
  requestErrors: number;
  haConnections: number;
  /** HTTP status code → count; {} when cloudflared does not export it. */
  responses: Record<string, number>;
  reqPerMin: number | null;
  errPerMin: number | null;
};

/** One database's size. */
export type PgDatabase = { name: string; sizeBytes: number };

/** Postgres server numbers. Long-running queries carry only database and duration (never query text). */
export type PostgresMetrics = {
  totalBytes: number;
  /** Largest first. */
  databases: PgDatabase[];
  connections: number;
  maxConnections: number;
  /** Active queries running ≥ longRunningThresholdSec, longest first, at most 10. */
  longRunning: { database: string; durationSec: number }[];
  longRunningThresholdSec: number;
};

/** GET /api/panel/metrics/live: latest readings (fixed size; lists capped). */
export type LiveMetrics = {
  sampledAt: string | null;
  battery: Battery | null;
  cpu: CpuMetrics | null;
  /** Top 5 by cpuPct, then rss. */
  topProcesses: ProcessUsage[];
  tunnel: TunnelMetrics | null;
  postgres: PostgresMetrics | null;
  unavailable: MetricsSection[];
};

/** One bucket of GET /api/panel/metrics/processes/:kind/:name. */
export type ProcessPoint = { at: string; cpuPct: number | null; rssMb: number | null };
/** Bucket averages of one site/service, oldest first, at most 100 points. */
export type ProcessSeries = {
  kind: ProcessKind;
  name: string;
  range: MetricRange;
  bucketSec: number;
  points: ProcessPoint[];
};

/** Item of GET /api/panel/metrics/response (Page): response times of the domain health probes over the range. */
export type ResponseTime = {
  hostname: string;
  p50Ms: number | null;
  p95Ms: number | null;
  samples: number;
  /** p95 ≥ setting `monitor.slow_ms`. */
  slow: boolean;
};
