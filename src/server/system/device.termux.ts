import { statfsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { availableParallelism, homedir, loadavg, uptime } from "node:os";
import type { Battery, BatteryPlug, BatteryStatus } from "../../shared/panel.types";
import { runTermux } from "../exec/termux.exec";
import { log } from "../log.service";
import { type DeviceAdapter, SystemError } from "./system.types";

/** termux-battery-status can hang when Termux:API is missing; cap it. */
const BATTERY_TIMEOUT_MS = 5_000;
/** The call takes ~0.7 s on the phone and wakes Termux:API; battery changes slowly (PLAN/02 §3.5). */
const BATTERY_CACHE_MS = 120_000;
const KB_PER_MB = 1024;
/**
 * BatteryManager CURRENT_NOW is µA by spec, but some vendors report mA. Above this magnitude it is taken as µA.
 * ponytail: magnitude heuristic (no phone draws ≥ 10 A); a per-device calibration setting if one misreports.
 */
const MICROAMP_THRESHOLD = 10_000;
const UA_PER_MA = 1000;

/**
 * termux-battery-status current → mA, + charging, − draining; null when absent. Vendors disagree on the sign
 * (POCO reports + µA while DISCHARGING, 0.9.1), so only the magnitude is read from it: the direction comes from
 * status, and from plugged when the status is FULL/NOT_CHARGING/unknown (unplugged = draining).
 * ponytail: plugged + FULL/NOT_CHARGING keeps the reported sign, the only hint left there.
 */
export function batteryCurrentMa(v: unknown, status: BatteryStatus, plugged: BatteryPlug): number | null {
  if (typeof v !== "number" || !Number.isFinite(v)) return null;
  const ma = Math.round(Math.abs(v) >= MICROAMP_THRESHOLD ? Math.abs(v) / UA_PER_MA : Math.abs(v));
  if (status === "charging") return ma;
  if (status === "discharging" || plugged === "unplugged") return -ma;
  return v < 0 ? -ma : ma;
}

const STATUS: Record<string, BatteryStatus> = {
  CHARGING: "charging",
  DISCHARGING: "discharging",
  FULL: "full",
  NOT_CHARGING: "not_charging",
};
const PLUG: Record<string, BatteryPlug> = {
  PLUGGED_AC: "ac",
  PLUGGED_USB: "usb",
  PLUGGED_WIRELESS: "wireless",
  UNPLUGGED: "unplugged",
};

/**
 * Parses termux-battery-status JSON; null when the shape is unexpected. A missing temperature is null.
 */
export function parseBattery(stdout: string): Battery | null {
  let j: {
    percentage?: unknown;
    status?: unknown;
    temperature?: unknown;
    plugged?: unknown;
    health?: unknown;
    current?: unknown;
    current_average?: unknown;
  };
  try {
    j = JSON.parse(stdout);
  } catch (e) {
    log.warn(`[panel] termux-battery-status: invalid JSON (${(e as Error).name})`);
    return null;
  }
  if (typeof j?.percentage !== "number") return null;
  const status = STATUS[String(j.status)] ?? "unknown";
  const plugged = PLUG[String(j.plugged)] ?? "unknown";
  return {
    percent: j.percentage,
    charging: status === "charging" || status === "full",
    status,
    plugged,
    temperatureC: typeof j.temperature === "number" ? Math.round(j.temperature * 10) / 10 : null,
    health: typeof j.health === "string" && j.health !== "" ? j.health : null,
    // current_now over current_average: the average lags and on POCO even has another unit and sign
    currentMa: batteryCurrentMa(j.current ?? j.current_average, status, plugged),
  };
}

/** Parses /proc/meminfo into MB (MemTotal, MemAvailable). */
export function parseMeminfo(text: string): { totalMb: number; availableMb: number } {
  const kb = (key: string) => Number(text.match(new RegExp(`^${key}:\\s+(\\d+) kB`, "m"))?.[1] ?? Number.NaN);
  const total = kb("MemTotal");
  const avail = kb("MemAvailable");
  if (!Number.isFinite(total) || !Number.isFinite(avail)) throw new SystemError("/proc/meminfo: missing fields");
  return { totalMb: Math.round(total / KB_PER_MB), availableMb: Math.round(avail / KB_PER_MB) };
}

async function readBattery(): Promise<Battery | null> {
  try {
    const r = await runTermux("termux-battery-status", [], { timeoutMs: BATTERY_TIMEOUT_MS });
    if (r.code !== 0) {
      log.warn(`[panel] termux-battery-status exited ${r.code}`);
      return null;
    }
    return parseBattery(r.stdout);
  } catch (e) {
    log.warn(`[panel] battery unavailable: ${(e as Error).message}`);
    return null;
  }
}

/**
 * Real device adapter. /proc/uptime and /proc/stat are EACCES on Android, so uptime/load come from
 * os.uptime()/os.loadavg(); memory from /proc/meminfo; disk from statfs($HOME). `battery` false (Linux) = never asked.
 */
export function createTermuxDevice(diskPath = process.env.HOME || homedir(), battery = true): DeviceAdapter {
  let cached: { at: number; value: Promise<Battery | null> } | null = null;
  return {
    async read() {
      if (battery && (!cached || Date.now() - cached.at > BATTERY_CACHE_MS))
        cached = { at: Date.now(), value: readBattery() };
      let memText: string;
      try {
        memText = await readFile("/proc/meminfo", "utf8");
      } catch (e) {
        throw new SystemError(`read /proc/meminfo: ${(e as Error).message}`, { cause: e });
      }
      const fs = statfsSync(diskPath);
      const [l1 = 0, l5 = 0, l15 = 0] = loadavg();
      return {
        battery: cached ? await cached.value : null,
        cpuCores: availableParallelism(),
        memory: parseMeminfo(memText),
        disk: { freeBytes: fs.bavail * fs.bsize, totalBytes: fs.blocks * fs.bsize },
        load: [l1, l5, l15].map((n) => Math.round(n * 100) / 100) as [number, number, number],
        uptimeSec: Math.floor(uptime()),
      };
    },
  };
}
