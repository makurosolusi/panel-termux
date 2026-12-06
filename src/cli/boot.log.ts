// The boot log: the Termux:Boot script init writes (init.boot.ts) appends one line per boot, `panel doctor` reads
// the last one to tell whether the last boot ran the script at all (POCO 2026-12-04: rebooted, runit did not start
// until the watchdog job, and nothing showed whether Termux:Boot had run the script).
import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { type CliPaths, probePaths } from "./cli.host";

/** File name init writes under ~/.termux/boot. */
export const BOOT_SCRIPT = "panel-termux";
/** Log file the boot script appends to (`$PREFIX/var/log` by default). */
export const bootLogPath = (p: CliPaths) => join(p.logdir, "panel-boot.log");
/** Past this size the boot script moves the log to `<log>.1` first, so it stays bounded (two files at most). */
export const BOOT_LOG_MAX_BYTES = 65_536;
/**
 * A line counts for this boot when its time is at most this far before the boot time doctor derives from uptime.
 * ponytail: a phone clock that is off by more than this at boot (before network time) reads as "missed".
 */
export const BOOT_CLOCK_SLACK_MS = 5 * 60_000;

/** What the last boot left: `ran` = a line since boot, `missed` = no line, null = cannot tell. */
export type BootLogState = "ran" | "missed" | null;

const readOrNull = (file: string): string | null => {
  try {
    return readFileSync(file, "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw new Error(`doctor: read ${file} failed: ${(e as Error).message}`, { cause: e });
  }
};

/**
 * Whether the boot at `bootMs` (epoch ms) left a log line. Null when our boot script is missing, writes no log
 * (an older script or someone else's), or was written after that boot (init just ran: no boot to judge yet).
 */
export function bootLogState(paths: CliPaths, bootMs: number): BootLogState {
  const script = join(probePaths(paths).bootDir, BOOT_SCRIPT);
  const log = bootLogPath(paths);
  const text = readOrNull(script);
  if (text === null || !text.includes(log) || statSync(script).mtimeMs > bootMs) return null;
  const last = (readOrNull(log) ?? "").trimEnd().split("\n").at(-1) ?? "";
  const epochSec = Number(last.split(" ")[0]);
  return Number.isFinite(epochSec) && last !== "" && epochSec * 1000 >= bootMs - BOOT_CLOCK_SLACK_MS ? "ran" : "missed";
}
