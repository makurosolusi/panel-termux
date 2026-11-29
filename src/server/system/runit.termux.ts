import { closeSync, constants, existsSync, openSync, readdirSync, rmSync } from "node:fs";
import { readFile } from "node:fs/promises";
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

/** Seconds since the start recorded in `supervise/status` bytes, or null when the file is short/implausible. */
export function uptimeFromStatus(status: Buffer, nowMs = Date.now()): number | null {
  if (status.length < STATUS_BYTES) return null;
  const startSec = Number(status.readBigUInt64BE(0) - TAI64_UNIX_EPOCH);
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

/** Real runit adapter: `sv` with SVDIR=$PREFIX/var/service, logs from $PREFIX/var/log/sv/<name>/current. */
export function createTermuxRunit(prefix = termuxPrefix()): RunitAdapter {
  const svdir = join(prefix, "var", "service");
  const env = { ...process.env, SVDIR: svdir };
  const exists = (name: string) => existsSync(join(svdir, name));

  async function sv(args: string[]): Promise<string> {
    const r = await runTermux("sv", args, { env, timeoutMs: SV_TIMEOUT_MS });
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
      return { state: "unsupervised", pid: pidOk && processAlive(n) ? n : null };
    // No stat file = runsv never supervised this directory, so nothing runs it.
    const state = stat === null ? "unknown" : parseSuperviseStat(stat);
    const out: SuperviseState = { state, pid: state === "run" && pidOk ? n : null };
    const up = state === "run" && bin ? uptimeFromStatus(bin) : null;
    if (up !== null) out.uptimeSec = up;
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
      return (await tailFile(join(prefix, "var", "log", "sv", name, "current"), lines)) ?? [];
    },
  };
}
