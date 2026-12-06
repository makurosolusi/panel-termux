// Parsers of the raw metric sources readable on Android/Termux: /proc/<pid>/stat + status, cpufreq files,
// cloudflared's Prometheus endpoint and our psql stats query. Pure functions (tests feed captured text).
import type { PostgresMetrics, TunnelMetrics } from "../../shared/metrics.types";
import { SystemError } from "./system.types";

const KHZ_PER_MHZ = 1000;
const KB_PER_MB = 1024;
/** Longest list of long-running queries returned. */
export const LONG_QUERY_LIMIT = 10;

/** One own process: parent, group, CPU ticks (utime + stime) and resident memory. */
export type ProcStat = { pid: number; ppid: number; pgrp: number; ticks: number; rssKb: number | null };

/** A cpufreq file (kHz) → MHz; null when empty or not a number. */
export function parseFreqMhz(text: string | null): number | null {
  const n = Number((text ?? "").trim());
  return text !== null && text.trim() !== "" && Number.isFinite(n) && n > 0 ? Math.round(n / KHZ_PER_MHZ) : null;
}

/**
 * /proc/<pid>/stat → pid, ppid, pgrp, utime + stime; null when malformed. `comm` may hold spaces and parentheses,
 * so the fields after it are split from the LAST `)`.
 */
export function parseProcStat(text: string): Omit<ProcStat, "rssKb"> | null {
  const close = text.lastIndexOf(")");
  if (close < 0) return null;
  const pid = Number(text.slice(0, text.indexOf("(")).trim());
  // rest[0] = field 3 (state); field n = rest[n - 3]
  const rest = text
    .slice(close + 2)
    .trim()
    .split(/\s+/);
  const [ppid, pgrp, utime, stime] = [rest[1], rest[2], rest[11], rest[12]].map(Number);
  if (![pid, ppid, pgrp, utime, stime].every((n) => Number.isInteger(n))) return null;
  return { pid, ppid: ppid as number, pgrp: pgrp as number, ticks: (utime as number) + (stime as number) };
}

/** VmRSS of /proc/<pid>/status in kB; null when absent (kernel threads, zombies). */
export function parseStatusRssKb(text: string): number | null {
  const m = text.match(/^VmRSS:\s+(\d+)\s+kB/m);
  return m ? Number(m[1]) : null;
}

/** kB → MB with one decimal. */
export const kbToMb = (kb: number): number => Math.round((kb / KB_PER_MB) * 10) / 10;

/** One Prometheus sample. */
export type PromSample = { name: string; labels: Record<string, string>; value: number };

/** Prometheus text exposition → samples (comments, blank lines and non-numeric values skipped). */
export function parsePrometheus(text: string): PromSample[] {
  const out: PromSample[] = [];
  for (const line of text.split("\n")) {
    const m = line.match(/^([a-zA-Z_:][a-zA-Z0-9_:]*)(\{([^}]*)\})?\s+(\S+)/);
    if (!m) continue;
    const value = Number(m[4]);
    if (!Number.isFinite(value)) continue;
    const labels: Record<string, string> = {};
    for (const l of (m[3] ?? "").matchAll(/([a-zA-Z_][a-zA-Z0-9_]*)="((?:[^"\\]|\\.)*)"/g))
      labels[l[1] as string] = l[2] as string;
    out.push({ name: m[1] as string, labels, value });
  }
  return out;
}

/** Tunnel counters without rates; throws when cloudflared exported no request counter (not its metrics page). */
export function tunnelCounters(samples: PromSample[]): Omit<TunnelMetrics, "reqPerMin" | "errPerMin"> {
  const sum = (name: string) => samples.filter((s) => s.name === name).reduce((a, s) => a + s.value, 0);
  if (!samples.some((s) => s.name === "cloudflared_tunnel_total_requests"))
    throw new SystemError("cloudflared metrics: cloudflared_tunnel_total_requests missing");
  const responses: Record<string, number> = {};
  for (const s of samples) {
    const code = s.labels.status_code;
    if (s.name === "cloudflared_tunnel_response_by_code" && code) responses[code] = (responses[code] ?? 0) + s.value;
  }
  return {
    totalRequests: sum("cloudflared_tunnel_total_requests"),
    requestErrors: sum("cloudflared_tunnel_request_errors"),
    haConnections: sum("cloudflared_tunnel_ha_connections"),
    responses,
  };
}

/**
 * psql query behind postgresStats: rows `kind\tname\tvalue` (db size, client connections, max_connections, and the
 * age of each active query older than `:min` seconds; only database + duration, never the query text).
 */
export const pgStatsSql = (minSec: number): string =>
  `SELECT 'db', datname, pg_database_size(datname) FROM pg_database WHERE NOT datistemplate
UNION ALL SELECT 'conn', '', count(*) FROM pg_stat_activity WHERE backend_type = 'client backend'
UNION ALL SELECT 'max', '', setting::bigint FROM pg_settings WHERE name = 'max_connections'
UNION ALL SELECT 'long', coalesce(datname, ''), extract(epoch FROM now() - query_start)::bigint FROM pg_stat_activity
 WHERE state = 'active' AND backend_type = 'client backend' AND pid <> pg_backend_pid()
 AND query_start < now() - interval '${Math.floor(minSec)} seconds'`;

/** Parses the `psql -At -F '\t'` output of pgStatsSql. */
export function parsePgStats(stdout: string, thresholdSec: number): PostgresMetrics {
  const m: PostgresMetrics = {
    totalBytes: 0,
    databases: [],
    connections: 0,
    maxConnections: 0,
    longRunning: [],
    longRunningThresholdSec: thresholdSec,
  };
  for (const line of stdout.split("\n")) {
    if (line.trim() === "") continue;
    const [kind, name = "", raw = ""] = line.split("\t");
    const v = Number(raw);
    if (raw === "" || !Number.isFinite(v)) throw new SystemError("psql stats: unexpected row format");
    if (kind === "db") {
      m.databases.push({ name, sizeBytes: v });
      m.totalBytes += v;
    } else if (kind === "conn") m.connections = v;
    else if (kind === "max") m.maxConnections = v;
    else if (kind === "long") m.longRunning.push({ database: name, durationSec: v });
    else throw new SystemError("psql stats: unexpected row kind");
  }
  m.databases.sort((a, b) => b.sizeBytes - a.sizeBytes);
  m.longRunning = m.longRunning.sort((a, b) => b.durationSec - a.durationSec).slice(0, LONG_QUERY_LIMIT);
  return m;
}
