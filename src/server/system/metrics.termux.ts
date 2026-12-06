// Real metrics adapter. Measured on Android 16: cpufreq and own /proc/<pid> files are readable, /proc/stat is not
// (so CPU activity is a clock proxy). cloudflared serves Prometheus text on CLOUDFLARED_METRICS_ADDR (run script).
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { type ProcStat, parseFreqMhz, parseProcStat, parsePrometheus, parseStatusRssKb } from "./metrics.parse";
import { type MetricsAdapter, SystemError } from "./system.types";

/** Where our cloudflared run script binds its metrics server (`--metrics`); loopback only. */
export const CLOUDFLARED_METRICS_ADDR = "127.0.0.1:20241";
const METRICS_TIMEOUT_MS = 2_000;
const CPU_DIR = "/sys/devices/system/cpu";
const PROC_DIR = "/proc";

/** A file's text, or null when it cannot be read (a core offline, a process that just exited, another user's). */
const readOrNull = (path: string): Promise<string | null> => readFile(path, "utf8").catch(() => null);

/** Real adapter; `metricsUrl` overrides the cloudflared endpoint (tests). */
export function createTermuxMetrics(metricsUrl = `http://${CLOUDFLARED_METRICS_ADDR}/metrics`): MetricsAdapter {
  return {
    async cpuFreqs() {
      let names: string[];
      try {
        names = await readdir(CPU_DIR);
      } catch (e) {
        throw new SystemError(`read ${CPU_DIR}: ${(e as Error).message}`, { cause: e });
      }
      const cores = names.filter((n) => /^cpu\d+$/.test(n)).sort((a, b) => Number(a.slice(3)) - Number(b.slice(3)));
      const out = await Promise.all(
        cores.map(async (c) => {
          const dir = join(CPU_DIR, c, "cpufreq");
          const max =
            (await readOrNull(join(dir, "cpuinfo_max_freq"))) ?? (await readOrNull(join(dir, "scaling_max_freq")));
          return { curMhz: parseFreqMhz(await readOrNull(join(dir, "scaling_cur_freq"))), maxMhz: parseFreqMhz(max) };
        }),
      );
      if (!out.some((c) => c.curMhz !== null)) throw new SystemError("cpufreq: no readable core");
      return out;
    },

    async procs() {
      let names: string[];
      try {
        names = await readdir(PROC_DIR);
      } catch (e) {
        throw new SystemError(`read ${PROC_DIR}: ${(e as Error).message}`, { cause: e });
      }
      const rows = await Promise.all(
        names
          .filter((n) => /^\d+$/.test(n))
          .map(async (pid): Promise<ProcStat | null> => {
            const stat = await readOrNull(join(PROC_DIR, pid, "stat"));
            const parsed = stat === null ? null : parseProcStat(stat);
            if (!parsed) return null;
            const status = await readOrNull(join(PROC_DIR, pid, "status"));
            return { ...parsed, rssKb: status === null ? null : parseStatusRssKb(status) };
          }),
      );
      const own = rows.filter((r): r is ProcStat => r !== null);
      if (own.length === 0) throw new SystemError("/proc: no readable process");
      return own;
    },

    async tunnel() {
      let res: Response;
      try {
        res = await fetch(metricsUrl, { signal: AbortSignal.timeout(METRICS_TIMEOUT_MS) });
      } catch (e) {
        throw new SystemError(`cloudflared metrics unreachable: ${(e as Error).message}`, { cause: e });
      }
      if (!res.ok) throw new SystemError(`cloudflared metrics answered HTTP ${res.status}`);
      return parsePrometheus(await res.text());
    },
  };
}
