// Sites as runit services `site-<name>` generated from apps.json (PLAN/11 §3, §4).
import { renameSync, rmSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import type { App } from "../../shared/panel.types";
import { resolveArgv, runTermux, termuxPrefix } from "../exec/termux.exec";
import { fsyncPath, readTextOrNull, writeAtomic, writeFileSynced } from "../sites/site.files";
import {
  asSystemError,
  createSiteState,
  isDirectory,
  isExecutable,
  isOurs,
  pm2Present,
  runsvdirAlive,
  SITE_PREFIX,
  type SiteStateOptions,
  UNSTARTED,
} from "./apps.runit.state";
import { tailFile } from "./file.tail";
import { runsvAlive } from "./runit.termux";
import { changedFiles, installServiceDir, updateServiceFiles } from "./service.dir";
import { LOCK_BUSY, LOCK_WAIT_SEC, serviceFiles } from "./service.script";
import { type AppsAdapter, SiteRefusedError, SystemError, toApp } from "./system.types";

export { cleanSiteLeftovers, pm2Present } from "./apps.runit.state";

/** Programs of util-linux the scripts and the adapter run. */
const TOOLS = ["flock", "setsid"];
const PRIVATE_DIR = 0o700;
const FILE_MODE = 0o600;
/** svlogd: rotate at 1 MB, keep 10 old files. */
const SVLOGD_CONFIG = "s1000000\nn10\n";
/** `sv -w`: seconds until force-stop turns to KILL. */
const SV_WAIT_SEC = 10;
const SV_TIMEOUT_MS = 20_000;
/** flock's wait plus reap's own 8 s and slack for a slow phone. */
const REAP_TIMEOUT_MS = LOCK_WAIT_SEC * 1000 + 25_000;

/** Waits: `superviseMs` for runsvdir's rescan (about 5 s), `stateMs` after sv (reap alone may take 8 s). */
export type AppsRunitTiming = { superviseMs: number; stateMs: number; pollMs: number };
const TIMING: AppsRunitTiming = { superviseMs: 15_000, stateMs: 15_000, pollMs: 200 };

/** Options of createRunitApps. */
export type AppsRunitOptions = Pick<SiteStateOptions, "runit" | "appsJson"> & {
  prefix?: string;
  /** runit var folder; absent = `<prefix>/var`. */
  varDir?: string;
  home?: string;
  procRoot?: string;
  timing?: AppsRunitTiming;
};

/** Real apps adapter on runit. `sv` runs only for changes and is judged by the state it reached. */
export function createRunitApps({
  runit,
  appsJson,
  prefix = termuxPrefix(),
  varDir,
  home = homedir(),
  procRoot = "/proc",
  timing = TIMING,
}: AppsRunitOptions): AppsAdapter {
  const state = createSiteState({ runit, appsJson, prefix, procRoot, varDir });
  const { svdir, dirOf, exists } = state;
  const serviceOf = (name: string) => SITE_PREFIX + name;
  const superviseOf = (name: string) => join(dirOf(name), "supervise");
  const goneDir = (name: string) => join(svdir, `.${serviceOf(name)}.removed`);
  const goneAlive = (name: string) => runsvAlive(join(goneDir(name), "supervise")) === true;

  /** Changes of one site run one after the other: a stop and a deploy of it must not interleave. */
  const queue = new Map<string, Promise<unknown>>();
  function change<T>(name: string, what: string, f: () => Promise<T>): Promise<T> {
    const run = () => asSystemError(`${what} ${serviceOf(name)}`, f);
    const next = (queue.get(name) ?? Promise.resolve()).then(run, run);
    queue.set(name, next);
    const done = () => {
      if (queue.get(name) === next) queue.delete(name);
    };
    next.then(done, done);
    return next;
  }

  async function until(check: () => boolean | Promise<boolean>, ms: number): Promise<boolean> {
    for (const end = Date.now() + ms; ; await Bun.sleep(timing.pollMs)) {
      if (await check()) return true;
      if (Date.now() >= end) return false;
    }
  }

  const sv = (...args: string[]) =>
    runTermux("sv", ["-w", String(SV_WAIT_SEC), ...args], {
      cwd: svdir, // sv opens ".", which Android may not let us read (e.g. "/")
      env: { ...process.env, SVDIR: svdir },
      timeoutMs: SV_TIMEOUT_MS,
    });

  /**
   * `sv` judged by the state, not its exit code: after rc 111 the wanted state may come a moment later (L7). Start =
   * runsv wants it up, whatever the app does then (a crash loop is `launching`, not a failed start).
   */
  async function svUntil(action: "start" | "force-stop", name: string): Promise<void> {
    const r = await sv(action, serviceOf(name));
    const reached = async () => {
      const s = await runit.supervise(serviceOf(name));
      return action === "start" ? s?.wantUp === true : s?.state === "down" && s.wantUp === false;
    };
    if (await until(reached, timing.stateMs)) return;
    requireSupervised(name); // runsv may have been killed meanwhile
    const s = await runit.supervise(serviceOf(name));
    throw new SystemError(
      `sv ${action} ${serviceOf(name)} exited ${r.code}, the service is ${s?.state ?? "gone"} (want up: ${s?.wantUp ?? "unknown"})`,
    );
  }

  function requireOurs(name: string): void {
    if (!isOurs(dirOf(name))) throw new SiteRefusedError("foreign_service", serviceOf(name));
  }
  function requireSupervised(name: string): void {
    if (runsvAlive(superviseOf(name)) !== true) throw new SiteRefusedError("unsupervised", serviceOf(name));
  }
  /** The scripts and reap need util-linux; without it a start would fail in the log only. */
  const hasTools = () => TOOLS.every((t) => isExecutable(join(prefix, "bin", t)));
  function requireTools(name: string): void {
    if (!hasTools()) throw new SiteRefusedError("tools_missing", serviceOf(name));
  }
  function requireNoPm2(name: string): void {
    if (pm2Present(svdir)) throw new SiteRefusedError("pm2_present", serviceOf(name));
  }

  function writeDown(name: string): void {
    writeFileSynced(join(dirOf(name), "down"), "", FILE_MODE);
    fsyncPath(dirOf(name));
  }

  /**
   * Ends what an earlier, dead runsv left running: runsv in `down` runs neither run nor finish, so nothing else would.
   * Under run's lock, so it waits for a run that is still between reap and exec.
   */
  async function reap(name: string): Promise<void> {
    const dir = dirOf(name);
    const cwd = state.cwdOf(name);
    // without the site folder reap still proves the app itself; our own folder stands in, no app works there
    const site = cwd !== null && isDirectory(cwd) ? cwd : dir;
    const lock = ["-w", String(LOCK_WAIT_SEC), "-E", String(LOCK_BUSY), join(dir, "lock")];
    const r = await runTermux("flock", [...lock, join(prefix, "bin", "sh"), "./reap", site], {
      cwd: dir,
      env: { ...process.env, PATH: join(prefix, "bin") },
      timeoutMs: REAP_TIMEOUT_MS,
    });
    if (r.code === LOCK_BUSY)
      throw new SystemError(`${serviceOf(name)}: its lock is still held after ${LOCK_WAIT_SEC} s, nothing was reaped`);
    if (r.code !== 0)
      throw new SystemError(`${serviceOf(name)}: a process of the site is still running (reap exited ${r.code})`);
  }

  /** Starts; `fresh` = with a new process. Stop + start, so finish sees a requested stop and no back-off is waited out. */
  async function start(name: string, fresh: boolean): Promise<void> {
    const dir = dirOf(name);
    requireNoPm2(name);
    const s = await runit.supervise(serviceOf(name));
    const running = s?.state === "run" && s.wantUp === true;
    if (fresh || !(running || s?.state === "down")) await svUntil("force-stop", name);
    writeAtomic(join(dir, "exits"), "0\n", { mode: FILE_MODE });
    rmSync(join(dir, "backoff"), { force: true });
    requireNoPm2(name);
    rmSync(join(dir, "down"), { force: true });
    rmSync(join(dir, UNSTARTED), { force: true }); // after `down`: a crash in between still shows it
    fsyncPath(dir);
    await svUntil("start", name);
  }

  /** Stops for good: `down` first, so a stopped site stays stopped whatever happens next (D3). */
  async function stop(name: string): Promise<void> {
    writeDown(name);
    await svUntil("force-stop", name);
    // a missing tool must not keep a site running, but unreaped is not reported as stopped (and never reaped unlocked)
    if (!hasTools())
      throw new SiteRefusedError(
        "tools_missing",
        serviceOf(name),
        "the service is down, but leftovers were not checked",
      );
    await reap(name);
  }

  async function load(name: string, fresh: boolean): Promise<App | null> {
    const e = state.entryOf(name);
    if (!e) return null;
    requireTools(name);
    requireNoPm2(name);
    const dir = dirOf(name);
    const present = exists(name);
    if (present) {
      requireOurs(name);
      if (runsvAlive(superviseOf(name)) === false) requireSupervised(name);
    }
    const logDir = state.logDirOf(name);
    const argv = resolveArgv(state.program(e), e.args, prefix); // Android has no /usr/bin/env for a script's shebang
    const files = serviceFiles(e, { prefix, home, svdir, logDir, argv, proc: procRoot });
    await mkdir(logDir, { recursive: true, mode: PRIVATE_DIR }); // svlogd does not create it
    if (readTextOrNull(join(logDir, "config")) !== SVLOGD_CONFIG)
      writeAtomic(join(logDir, "config"), SVLOGD_CONFIG, { mode: FILE_MODE });
    // `unstarted` stays until the first start: a crash between install and start leaves `down` for good, and only this
    // marker tells boot that nobody stopped the site on purpose
    if (!present)
      installServiceDir(svdir, serviceOf(name), [...files, { path: UNSTARTED, mode: FILE_MODE, data: "" }], {
        down: true,
        mode: PRIVATE_DIR,
      });
    await until(() => runsvAlive(superviseOf(name)) === true, timing.superviseMs);
    requireSupervised(name);
    if (changedFiles(dir, files).length > 0) {
      // stopped first: a crash in between never leaves the old process running beside the new files
      await svUntil("force-stop", name);
      updateServiceFiles(dir, files);
    }
    await start(name, fresh);
    return toApp(await state.procOf(name));
  }

  async function remove(name: string): Promise<boolean> {
    requireOurs(name);
    requireTools(name);
    const alive = runsvAlive(superviseOf(name));
    if (alive === false) requireSupervised(name); // an orphan may still serve: deleting would hide it
    const gone = goneDir(name);
    if (goneAlive(name)) {
      await sv("exit", gone); // of an earlier remove
      if (!(await until(() => !goneAlive(name), timing.stateMs)))
        throw new SystemError(`remove ${serviceOf(name)}: the runsv of an earlier remove is still running`);
    }
    if (alive) await stop(name);
    else {
      writeDown(name);
      await reap(name);
    }
    rmSync(gone, { recursive: true, force: true });
    renameSync(dirOf(name), gone);
    fsyncPath(svdir);
    if (goneAlive(name)) await sv("exit", gone);
    // a runsv that is still there keeps the dot folder until cleanSiteLeftovers
    if (await until(() => !goneAlive(name), timing.stateMs)) rmSync(gone, { recursive: true, force: true });
    return true;
  }

  return {
    procs: () => asSystemError("list sites", state.procs),
    list: () => asSystemError("list sites", async () => (await state.procs()).map(toApp)),
    /** Needs the service folder only: a site can be stopped whatever apps.json looks like. */
    control: (name, action) =>
      change(name, action, async () => {
        if (!exists(name)) return null;
        requireOurs(name);
        if (action !== "stop") {
          requireTools(name);
          requireNoPm2(name);
        }
        requireSupervised(name);
        if (action === "stop") await stop(name);
        else await start(name, action === "restart");
        return toApp(await state.procOf(name));
      }),
    readLog: (name, lines) =>
      asSystemError(`log of ${serviceOf(name)}`, async () =>
        exists(name) ? ((await tailFile(join(state.logDirOf(name), "current"), lines)) ?? []) : null,
      ),
    /** Writes or refreshes the service from apps.json, then starts it (a new process when the files changed or `fresh`). */
    load: (name, fresh = false) => change(name, "load", () => load(name, fresh)),
    /**
     * Stops and deletes the service. Renamed before `sv exit`: runsvdir would start a new runsv for a folder whose
     * runsv ended. The logs stay.
     */
    remove: (name) => change(name, "remove", async () => (exists(name) ? remove(name) : false)),
    refusal(name) {
      if (!hasTools()) return "tools_missing";
      if (exists(name) && !isOurs(dirOf(name))) return "foreign_service";
      if (runsvAlive(superviseOf(name)) === false) return "unsupervised";
      return pm2Present(svdir) ? "pm2_present" : null;
    },
    supervisor() {
      if (!hasTools()) return "tools_missing";
      if (pm2Present(svdir)) return "pm2_present";
      return runsvdirAlive(procRoot) ? null : "no_runsvdir";
    },
  };
}
