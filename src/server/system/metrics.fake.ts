// Fake metrics adapter: deterministic readings that grow with time so CPU% and tunnel rates come out non-zero.
import type { MetricsSection } from "../../shared/metrics.types";
import type { PromSample } from "./metrics.parse";
import { type MetricsAdapter, SystemError } from "./system.types";

const TICKS_PER_SEC = 100;
const MS_PER_SEC = 1000;
/** Fake child pid = parent pid + this (one helper process per site/service). */
const CHILD_PID_OFFSET = 50_000;
const BASE_RSS_KB = 40_000;
/** Big/little cluster clocks of the demo phone (MHz). */
const FAKE_CORES = [
  ...Array.from({ length: 6 }, (_, i) => ({ curMhz: 1200 + i * 100, maxMhz: 2000 })),
  { curMhz: 2400, maxMhz: 2800 },
  { curMhz: 1100, maxMhz: 3000 },
];

/**
 * Fake adapter over the pids the fake runit/apps report (`pids`); `now` is injectable for tests. A section in
 * `unavailable` (cpu, processes, tunnel) fails like a phone that cannot read it (demo of the "not available" states).
 */
export function createFakeMetrics(
  pids: () => Promise<number[]>,
  now: () => number = Date.now,
  unavailable: ReadonlySet<MetricsSection> = new Set<MetricsSection>(),
): MetricsAdapter {
  const t0 = now();
  const elapsedSec = () => (now() - t0) / MS_PER_SEC;
  const guard = (s: MetricsSection) => {
    if (unavailable.has(s)) throw new SystemError(`fake metrics: ${s} switched off by the fake scenario`);
  };
  return {
    async cpuFreqs() {
      guard("cpu");
      return FAKE_CORES.map((c) => ({ ...c }));
    },
    async procs() {
      guard("processes");
      const out = [];
      for (const pid of await pids()) {
        // share of one core: 5–35 % for the main process, a fifth of it for its helper child
        const share = ((pid % 7) + 1) / 20;
        const ticks = (s: number) => Math.floor(elapsedSec() * TICKS_PER_SEC * s) + pid;
        out.push({ pid, ppid: 1, pgrp: pid, ticks: ticks(share), rssKb: BASE_RSS_KB + (pid % 10) * 5_000 });
        out.push({ pid: pid + CHILD_PID_OFFSET, ppid: pid, pgrp: pid, ticks: ticks(share / 5), rssKb: 8_000 });
      }
      return out;
    },
    async tunnel(): Promise<PromSample[]> {
      guard("tunnel");
      const total = Math.floor(1_000 + elapsedSec() * 2);
      const s = (name: string, value: number, labels: Record<string, string> = {}) => ({ name, labels, value });
      return [
        s("cloudflared_tunnel_total_requests", total),
        s("cloudflared_tunnel_request_errors", Math.floor(total / 50)),
        s("cloudflared_tunnel_ha_connections", 4),
        s("cloudflared_tunnel_response_by_code", total - Math.floor(total / 20), { status_code: "200" }),
        s("cloudflared_tunnel_response_by_code", Math.floor(total / 20), { status_code: "404" }),
      ];
    },
  };
}
