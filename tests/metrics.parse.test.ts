// Parsers of the raw metric sources + the termux adapter's cloudflared endpoint read.
import { afterAll, describe, expect, test } from "bun:test";
import { batteryCurrentMa } from "@/server/system/device.termux";
import {
  kbToMb,
  parseFreqMhz,
  parsePgStats,
  parseProcStat,
  parsePrometheus,
  parseStatusRssKb,
  pgStatsSql,
  tunnelCounters,
} from "@/server/system/metrics.parse";
import { createTermuxMetrics } from "@/server/system/metrics.termux";
import { SystemError } from "@/server/system/system.types";

// test-only captured shapes (Android 16 / cloudflared 2025.x)
const STAT =
  "4242 (node (worker) x) S 4200 4200 4200 0 -1 4194560 1234 0 0 0 150 50 0 0 20 0 11 0 98765 1073741824 12000 18446744073709551615";
const PROM = `# HELP cloudflared_tunnel_total_requests Amount of requests proxied through all the tunnels
# TYPE cloudflared_tunnel_total_requests counter
cloudflared_tunnel_total_requests 1500
cloudflared_tunnel_request_errors 12
cloudflared_tunnel_ha_connections 4
cloudflared_tunnel_response_by_code{status_code="200"} 1400
cloudflared_tunnel_response_by_code{status_code="502"} 88
cloudflared_tunnel_response_by_code{status_code="404"} 12
go_gc_duration_seconds{quantile="0.5"} NaN
`;

describe("proc and cpufreq", () => {
  test("stat: comm with spaces and parentheses, utime + stime", () => {
    expect(parseProcStat(STAT)).toEqual({ pid: 4242, ppid: 4200, pgrp: 4200, ticks: 200 });
    expect(parseProcStat("garbage")).toBeNull();
    expect(parseProcStat("1 (x) S a b")).toBeNull();
  });

  test("status VmRSS, kB → MB, cpufreq kHz → MHz", () => {
    expect(parseStatusRssKb("Name:\tnode\nVmRSS:\t   51200 kB\n")).toBe(51200);
    expect(parseStatusRssKb("Name:\tkthreadd\n")).toBeNull();
    expect(kbToMb(51200)).toBe(50);
    expect(parseFreqMhz("2016000\n")).toBe(2016);
    expect(parseFreqMhz("")).toBeNull();
    expect(parseFreqMhz(null)).toBeNull();
  });

  test("battery current: µA (spec) and mA (some vendors)", () => {
    expect(batteryCurrentMa(-312000, "discharging", "unplugged")).toBe(-312);
    expect(batteryCurrentMa(850, "charging", "ac")).toBe(850);
    expect(batteryCurrentMa("x", "charging", "ac")).toBeNull();
  });
});

describe("cloudflared metrics", () => {
  test("prometheus text → samples (labels, comments and NaN skipped) → tunnel counters", () => {
    const s = parsePrometheus(PROM);
    expect(s).toHaveLength(6);
    expect(s[3]).toEqual({ name: "cloudflared_tunnel_response_by_code", labels: { status_code: "200" }, value: 1400 });
    expect(tunnelCounters(s)).toEqual({
      totalRequests: 1500,
      requestErrors: 12,
      haConnections: 4,
      responses: { "200": 1400, "502": 88, "404": 12 },
    });
    expect(() => tunnelCounters(parsePrometheus("up 1\n"))).toThrow(SystemError);
  });

  const server = Bun.serve({
    port: 0,
    fetch: (req) =>
      new URL(req.url).pathname === "/metrics" ? new Response(PROM) : new Response("no", { status: 404 }),
  });
  afterAll(() => server.stop(true));

  test("termux adapter reads the endpoint; HTTP error / unreachable → SystemError", async () => {
    const base = `http://127.0.0.1:${server.port}`;
    expect(await createTermuxMetrics(`${base}/metrics`).tunnel()).toHaveLength(6);
    expect(createTermuxMetrics(`${base}/nope`).tunnel()).rejects.toThrow("HTTP 404");
    expect(createTermuxMetrics("http://127.0.0.1:1/metrics").tunnel()).rejects.toThrow("unreachable");
  });
});

describe("postgres stats", () => {
  test("rows → sizes largest first, connections, long-running (longest first, capped, no text)", () => {
    const rows = [
      "db\tpostgres\t8000000",
      "db\tsolusi\t24500000",
      "conn\t\t7",
      "max\t\t100",
      ...Array.from({ length: 12 }, (_, i) => `long\tsolusi\t${40 + i}`),
    ].join("\n");
    const m = parsePgStats(`${rows}\n`, 30);
    expect(m.totalBytes).toBe(32_500_000);
    expect(m.databases.map((d) => d.name)).toEqual(["solusi", "postgres"]);
    expect(m).toMatchObject({ connections: 7, maxConnections: 100, longRunningThresholdSec: 30 });
    expect(m.longRunning).toHaveLength(10);
    expect(m.longRunning[0]).toEqual({ database: "solusi", durationSec: 51 });
    expect(() => parsePgStats("db\tx\tbig\n", 30)).toThrow(SystemError);
    expect(() => parsePgStats("other\tx\t1\n", 30)).toThrow(SystemError);
  });

  test("the query never selects query text and uses a whole-second interval", () => {
    const sql = pgStatsSql(30.7);
    expect(sql).not.toMatch(/\bquery\b(?!_start)/);
    expect(sql).toContain("interval '30 seconds'");
  });
});
