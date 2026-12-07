import { closeSync, constants, existsSync, openSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { uptime } from "node:os";
import { join } from "node:path";
import type { ControlAction, ServiceState } from "../../shared/panel.types";
import { runTermux, termuxPrefix } from "../exec/termux.exec";
import { tailFile } from "./file.tail";
import { type RunitAdapter, type RunitService, type SuperviseState, SystemError } from "./system.types";

const STATUS_LINE = /^(run|down|finish|fail|warning): ([^:]+): (.*)$/;
const PID_UPTIME = /^\(pid (\d+)\) (\d+)s/;
const DOWN_SECS = /^(\d+)s/;
/** Service directory names under SVDIR (no path separators, no dot entries). */
const SERVICE_NAME_RE = /^(?!\.{1,2}$)[\w.@-]+$/;
/** sv waits up to 7 s for the state change by default; leave headroom. */
const SV_TIMEOUT_MS = 15_000;

/**
 * Parses `sv status` output (one line per service, e.g. `run: sshd: (pid 12) 34s; run: log: ...`).
 * Only the main service part (before `;`) counts; `fail: x: runsv not running` is "unsupervised", other
 * `fail:`/`warning:` lines become state "unknown".
 */
export function parseSvStatus(stdout: string): RunitService[] {
  const out: RunitService[] = [];
  for (const raw of stdout.split("\n")) {
    const m = raw.split(";")[0]?.trim().match(STATUS_LINE);
    if (!m) continue;
    const [, kind, path, rest] = m as unknown as [string, string, string, string];
    const name = path.split("/").pop() ?? path;
    if (kind === "fail" || kind === "warning") {
      const state = rest.trim() === "runsv not running" ? "unsupervised" : "unknown";
      out.push({ name, state, pid: null, uptimeSec: null, downSec: null, wantUp: false });
      continue;
    }
    const state = kind as ServiceState;
    const pu = rest.match(PID_UPTIME);
    const down = state === "down" ? rest.match(DOWN_SECS) : null;
    const running = state === "run" || state === "finish";
    const wantUp = rest.includes("want up") ? true : rest.includes("want down") ? false : running;
    out.push({
      name,
      state,
      pid: pu ? Number(pu[1]) : null,
      uptimeSec: state === "run" && pu ? Number(pu[2]) : null,
      downSec: down ? Number(down[1]) : null,
      wantUp,
    });
  }
  return out;
}

/** Parses runsv `supervise/stat` ("run", "down", "finish", optionally followed by ", want up" etc.). */
export function parseSuperviseStat(text: string): ServiceState {
  const word = text.trim().split(",")[0];
  return word === "run" || word === "down" || word === "finish" ? word : "unknown";
}

/** runsv `supervise/status` is 20 bytes; bytes 0-7 = TAI64 seconds of the last start (runit runsv.c update_status). */
const STATUS_BYTES = 20;
/** TAI64 label of unix time 0: 2^62 + 10 (libtai tai_unix, the 10 s TAI-UTC offset runit assumes). */
const TAI64_UNIX_EPOCH = 2n ** 62n + 10n;

/** Unix seconds of the last start recorded in `supervise/status`, or null when the file is short. */
export function startFromStatus(status: Buffer): number | null {
  if (status.length < STATUS_BYTES) return null;
  const startSec = Number(status.readBigUInt64BE(0) - TAI64_UNIX_EPOCH);
  return Number.isSafeInteger(startSec) ? startSec : null;
}

const WANT_BYTE = 17;

/** runsv's target state from `supervise/status` byte 17 ("u" up, "d" down, "x" exit); undefined when unreadable. */
export function wantUpFromStatus(status: Buffer): boolean | undefined {
  if (status.length < STATUS_BYTES) return undefined;
  const want = String.fromCharCode(status[WANT_BYTE] ?? 0);
  return want === "u" ? true : want === "d" || want === "x" ? false : undefined;
}

/** Seconds since the start recorded in `supervise/status` bytes, or null when the file is short/implausible. */
export function uptimeFromStatus(status: Buffer, nowMs = Date.now()): number | null {
  const startSec = startFromStatus(status);
  if (startSec === null) return null;
  const up = Math.floor(nowMs / 1000) - startSec;
  return Number.isSafeInteger(up) && up >= 0 ? up : null;
}

/**
 * Whether a runsv serves `<supervise>/ok`, checked the way `sv` does: runsv holds the FIFO open for reading, so a
 * write-only non-blocking open fails with ENXIO once runsv is gone (its `stat` file still says "run" then: POCO
 * 2026-11-29, Android's phantom process killer). null = no `ok` file (no runsv ever ran there; fakes write `stat` only).
 */
export function runsvAlive(superviseDir: string): boolean | null {
  const ok = join(superviseDir, "ok");
  let fd: number;
  try {
    fd = openSync(ok, constants.O_WRONLY | constants.O_NONBLOCK);
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (code === "ENXIO") return false;
    if (code === "ENOENT") return null;
    throw new SystemError(`open ${ok}: ${(e as Error).message}`, { cause: e });
  }
  closeSync(fd);
  return true;
}

/** A process of this user with that pid exists. */
function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false; // ESRCH (gone) or EPERM (another user's): either way no service of ours runs as this pid
  }
}

/** USER_HZ: unit of /proc/<pid>/stat starttime on Linux/Android (fixed at 100 for userspace). */
const CLOCK_TICKS_PER_SEC = 100;
/**
 * Slack between runsv's recorded start, the boot time derived from uptime and the kernel's process start.
 * ponytail: a wall clock that jumps more than this after the service started (late NTP) hides an orphan.
 */
const START_SLACK_MS = 10_000;

/** Start of `pid` in epoch ms from /proc/<pid>/stat (field 22, ticks since boot); null when /proc is unreadable. */
function procStartMs(procRoot: string, pid: number, bootMs: number): number | null {
  let text: string;
  try {
    text = readFileSync(join(procRoot, String(pid), "stat"), "utf8");
  } catch {
    return null; // no /proc (macOS) or not readable here: the status-time check alone decides
  }
  // comm (field 2) may hold spaces and parens: the fields after the last ")" start at field 3
  const ticks = Number(text.slice(text.lastIndexOf(")") + 2).split(" ")[19]);
  return Number.isFinite(ticks) ? bootMs + (ticks * 1000) / CLOCK_TICKS_PER_SEC : null;
}

/**
 * Whether `pid` from a runsv-less `supervise/pid` is still that service (an orphan) and not a stale pidfile whose pid
 * another process reuses: the start runsv recorded in `supervise/status` lies in this boot and, where /proc is
 * readable, the process started at that same time.
 */
function orphanPid(pid: number, status: Buffer | null, procRoot: string): boolean {
  const startSec = status ? startFromStatus(status) : null;
  if (startSec === null || !processAlive(pid)) return false;
  const bootMs = Date.now() - uptime() * 1000;
  const startMs = startSec * 1000;
  if (startMs < bootMs - START_SLACK_MS) return false; // recorded in an earlier boot
  const proc = procStartMs(procRoot, pid, bootMs);
  return proc === null || Math.abs(proc - startMs) <= START_SLACK_MS;
}

async function readOptional(path: string): Promise<string | null>;
async function readOptional(path: string, binary: true): Promise<Buffer | null>;
async function readOptional(path: string, binary?: true): Promise<string | Buffer | null> {
  try {
    return binary ? await readFile(path) : await readFile(path, "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw new SystemError(`read ${path}: ${(e as Error).message}`, { cause: e });
  }
}

/**
 * Real runit adapter: `sv` with SVDIR=<varDir>/service, logs from <varDir>/log/sv/<name>/current (varDir defaults to $PREFIX/var); process
 * start times come from `procRoot` (tests pass a fake one).
 */
export function createTermuxRunit(
  prefix = termuxPrefix(),
  procRoot = "/proc",
  varDir = join(prefix, "var"),
): RunitAdapter {
  const svdir = join(varDir, "service");
  const env = { ...process.env, SVDIR: svdir };
  const exists = (name: string) => existsSync(join(svdir, name));

  async function sv(args: string[]): Promise<string> {
    // cwd: sv opens ".", which Android may not let us read (e.g. "/")
    const r = await runTermux("sv", args, { cwd: svdir, env, timeoutMs: SV_TIMEOUT_MS });
    // `sv status` exits non-zero when any service fails; its stdout is still meaningful.
    if (r.code !== 0 && args[0] !== "status") {
      throw new SystemError(`sv ${args.join(" ")} exited ${r.code}: ${(r.stdout + r.stderr).trim().slice(0, 300)}`);
    }
    return r.stdout;
  }

  async function supervise(name: string): Promise<SuperviseState | null> {
    if (!SERVICE_NAME_RE.test(name) || !exists(name)) return null;
    const dir = join(svdir, name, "supervise");
    const [stat, pid, bin] = await Promise.all([
      readOptional(join(dir, "stat")),
      readOptional(join(dir, "pid")),
      readOptional(join(dir, "status"), true),
    ]);
    const n = Number(pid?.trim());
    const pidOk = Number.isInteger(n) && n > 0;
    // `stat` outlives runsv, so it only counts while a runsv still holds `ok` open.
    if (stat !== null && runsvAlive(dir) === false)
      return { state: "unsupervised", pid: pidOk && orphanPid(n, bin, procRoot) ? n : null };
    // No stat file = runsv never supervised this directory, so nothing runs it.
    const state = stat === null ? "unknown" : parseSuperviseStat(stat);
    const out: SuperviseState = { state, pid: state === "run" && pidOk ? n : null };
    const up = state === "run" && bin ? uptimeFromStatus(bin) : null;
    if (up !== null) out.uptimeSec = up;
    const want = bin && state !== "unknown" ? wantUpFromStatus(bin) : undefined;
    if (want !== undefined) out.wantUp = want;
    return out;
  }

  async function status(names: string[]): Promise<RunitService[]> {
    if (names.length === 0) return [];
    const list = parseSvStatus(await sv(["status", ...names]));
    // `sv` cannot tell an orphan (process alive, runsv gone); supervise/pid can.
    for (const s of list) if (s.state === "unsupervised") s.pid = (await supervise(s.name))?.pid ?? null;
    return list;
  }

  return {
    async list() {
      let names: string[];
      try {
        names = readdirSync(svdir, { withFileTypes: true })
          .filter((d) => d.isDirectory() || d.isSymbolicLink())
          .map((d) => d.name)
          .sort();
      } catch (e) {
        throw new SystemError(`list runit services in ${svdir}: ${(e as Error).message}`, { cause: e });
      }
      return status(names);
    },
    supervise,
    async control(name: string, action: ControlAction, opts = {}) {
      if (!exists(name)) return null;
      // A `down` file keeps the service down at boot; removing it alone does not start it (POCO), so sv runs after.
      if (action === "start" && opts.removeDown) {
        try {
          rmSync(join(svdir, name, "down"), { force: true });
        } catch (e) {
          throw new SystemError(`remove ${join(svdir, name, "down")}: ${(e as Error).message}`, { cause: e });
        }
      }
      await sv([action, name]);
      return (await status([name]))[0] ?? null;
    },
    async readLog(name: string, lines: number) {
      if (!exists(name)) return null;
      return (await tailFile(join(varDir, "log", "sv", name, "current"), lines)) ?? [];
    },
  };
}
