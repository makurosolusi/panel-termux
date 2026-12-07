// Read side of the runit apps adapter (PLAN/11 §4): where a site's files live and what its service looks like.
import { accessSync, constants, lstatSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import type { AppStatus } from "../../shared/panel.types";
import { log } from "../log.service";
import { readTextOrNull } from "../sites/site.files";
import { portFromArgs, portOf } from "./app.port";
import { runsvAlive } from "./runit.termux";
import { readSiteEntries, SERVICE_HEADER, SITE_NAME_RE, type SiteEntry, type SiteEntryResult } from "./service.script";
import { type AppProc, type RunitAdapter, SystemError } from "./system.types";

export const SITE_PREFIX = "site-";
/** File in a new service folder until its first start (see load). */
export const UNSTARTED = "unstarted";
const LEFTOVER_RE = /^\.site-[a-z][a-z0-9-]{1,30}\.(new|removed)$/;
const KB_PER_MB = 1024;
const MS_PER_SEC = 1000;

/** Options of the runit apps adapter; `appsJson` is asked each time because the sites folder is a setting. */
export type SiteStateOptions = {
  runit: Pick<RunitAdapter, "supervise">;
  appsJson: () => string;
  prefix: string;
  procRoot: string;
  /** runit var folder (service, log); absent = `<prefix>/var`. */
  varDir?: string;
};

export const statOrNull = (path: string) => lstatSync(path, { throwIfNoEntry: false }) ?? null;

/** Whether `path` is, or links to, a folder that is there (a dangling or looping link is not). */
export function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false; // ENOENT, ENOTDIR, ELOOP, EACCES: reap could not enter it either
  }
}

/** Whether `path` is a file this user may execute. */
export function isExecutable(path: string): boolean {
  try {
    accessSync(path, constants.X_OK);
    return true;
  } catch {
    return false; // missing, dangling or not executable
  }
}

/** A service folder the panel generated: a real folder (no symlink) whose `run` carries our header line. */
export function isOurs(dir: string): boolean {
  if (!statOrNull(dir)?.isDirectory() || !statOrNull(join(dir, "run"))?.isFile()) return false;
  return readFileSync(join(dir, "run"), "utf8").split("\n", 2)[1] === SERVICE_HEADER;
}

/** isOurs for a listing: a folder that cannot be read is kept (and shown as unknown), the others are unaffected. */
function maybeOurs(dir: string): boolean {
  try {
    return isOurs(dir);
  } catch {
    return true; // reading it again for its status reports the error
  }
}

/** Guard: pm2 may still start its apps ($SVDIR/pm2 without `down`), so no site may start. */
export const pm2Present = (svdir: string): boolean =>
  statSync(join(svdir, "pm2"), { throwIfNoEntry: false })?.isDirectory() === true &&
  statOrNull(join(svdir, "pm2", "down")) === null;

/**
 * Whether a runsvdir process of this user runs (it gives a new service its runsv). Without a readable /proc the answer
 * is unknown and counts as yes: installing a service then reports it.
 */
export function runsvdirAlive(procRoot: string): boolean {
  let pids: string[];
  try {
    pids = readdirSync(procRoot).filter((n) => /^\d+$/.test(n));
  } catch {
    return true;
  }
  return pids.some((pid) => {
    try {
      return readFileSync(join(procRoot, pid, "comm"), "utf8").trim() === "runsvdir";
    } catch {
      return false; // ended meanwhile
    }
  });
}

/** Removes half-built and half-removed `.site-*` folders (boot); one with a live runsv waits for the next boot. */
export function cleanSiteLeftovers(svdir: string): void {
  for (const name of readdirSync(svdir)) {
    const dir = join(svdir, name);
    if (LEFTOVER_RE.test(name) && statOrNull(dir)?.isDirectory() && runsvAlive(join(dir, "supervise")) !== true)
      rmSync(dir, { recursive: true, force: true });
  }
}

/** Paths and status of the sites. Status reads files only, it spawns nothing. */
export function createSiteState({ runit, appsJson, prefix, procRoot, varDir = join(prefix, "var") }: SiteStateOptions) {
  const svdir = join(varDir, "service");
  const dirOf = (name: string) => join(svdir, SITE_PREFIX + name);
  const logDirOf = (name: string) => join(varDir, "log", "sv", SITE_PREFIX + name);
  const exists = (name: string) => SITE_NAME_RE.test(name) && statOrNull(dirOf(name)) !== null;
  const cwdOf = (name: string) => readTextOrNull(join(dirOf(name), "cwd"));

  const warned = new Set<string>();
  /** Once per text: the monitor reads every few seconds. */
  function warn(text: string): void {
    if (warned.has(text)) return;
    warned.add(text);
    log.warn(text);
  }

  function memoryMb(pid: number): number | null {
    const kb = readTextOrNull(join(procRoot, String(pid), "status"))?.match(/^VmRSS:\s*(\d+) kB$/m)?.[1];
    return kb ? Math.round((Number(kb) / KB_PER_MB) * 10) / 10 : null;
  }

  /** The program of an entry: a path or a file in its cwd, else a Termux tool. */
  function program(e: SiteEntry): string {
    const path = resolve(e.cwd, e.script);
    return e.script.includes("/") || statOrNull(path) ? path : join(prefix, "bin", e.script);
  }

  /** All entries of apps.json by item; null when the file itself cannot be read (the services keep running). */
  function results(): SiteEntryResult[] | null {
    try {
      return readSiteEntries(readTextOrNull(appsJson()));
    } catch (e) {
      warn(`[apps] ${(e as Error).message}; sites are listed from their service folders`);
      return null;
    }
  }

  function unknown(name: string): AppProc {
    return {
      name,
      status: "unknown",
      pid: null,
      memoryMb: null,
      cpu: null, // Android hides other processes' CPU times
      restarts: 0,
      uptimeSec: null,
      port: null,
      cwd: null,
      execPath: null,
      args: [],
      startedAtMs: null,
    };
  }

  /** The service of `name` as it is now, with what its entry adds. `unknown` when it is not ours or has no runsv. */
  async function readService(name: string, e: SiteEntry | null): Promise<AppProc> {
    const config = e
      ? { port: portOf(e.env.PORT) ?? portFromArgs(e.args), cwd: e.cwd, execPath: program(e), args: e.args }
      : {};
    const base = { ...unknown(name), ...config };
    if (!isOurs(dirOf(name))) return base;
    const s = await runit.supervise(SITE_PREFIX + name);
    let status: AppStatus = "unknown";
    if (s?.state === "run") status = "online";
    else if (s?.state === "finish" || (s?.state === "down" && s.wantUp)) status = "launching";
    else if (s?.state === "down") status = "stopped";
    const pid = s?.pid ?? null;
    const exits = Number(readTextOrNull(join(dirOf(name), "exits"))?.trim() ?? 0);
    const uptimeSec = s?.uptimeSec ?? null;
    return {
      ...base,
      cwd: base.cwd ?? cwdOf(name),
      status,
      pid,
      memoryMb: status === "online" && pid !== null ? memoryMb(pid) : null,
      restarts: Number.isSafeInteger(exits) && exits > 0 ? exits : 0,
      uptimeSec,
      startedAtMs: uptimeSec === null ? null : (Math.floor(Date.now() / MS_PER_SEC) - uptimeSec) * MS_PER_SEC,
    };
  }

  return {
    svdir,
    dirOf,
    logDirOf,
    exists,
    cwdOf,
    program,
    /** The entry of `name` for a change that needs it: null when absent; a broken entry or file throws. */
    entryOf(name: string): SiteEntry | null {
      const r = readSiteEntries(readTextOrNull(appsJson())).find((x) => x.name === name);
      if (r && "error" in r) throw r.error;
      return r?.entry ?? null;
    },
    /** One site from its folder; its entry only adds details, so a broken apps.json does not matter. */
    async procOf(name: string): Promise<AppProc> {
      const r = results()?.find((x) => x.name === name);
      return readService(name, r && "entry" in r ? r.entry : null);
    },
    /** Every site with an entry and a folder. A site that cannot be read is `unknown`; the others are unaffected. */
    async procs(): Promise<AppProc[]> {
      const all = results();
      const entry = new Map<string, SiteEntryResult | null>(
        all
          ? all.flatMap((r) => (r.name !== null ? [[r.name, r] as const] : []))
          : readdirSync(svdir)
              .filter((d) => d.startsWith(SITE_PREFIX) && maybeOurs(join(svdir, d)))
              .map((d) => [d.slice(SITE_PREFIX.length), null] as const),
      );
      const names = [...entry.keys()].filter(exists);
      return Promise.all(
        names.map(async (name) => {
          const r = entry.get(name) ?? null;
          try {
            if (r && "error" in r) throw r.error;
            return await readService(name, r && "entry" in r ? r.entry : null);
          } catch (e) {
            warn(`[apps] ${SITE_PREFIX}${name} cannot be read: ${(e as Error).message}`);
            return unknown(name);
          }
        }),
      );
    },
  };
}

/** Runs `f`; anything it throws becomes a SystemError naming the operation and the site. */
export async function asSystemError<T>(what: string, f: () => Promise<T>): Promise<T> {
  try {
    return await f();
  } catch (e) {
    if (e instanceof SystemError) throw e;
    throw new SystemError(`${what}: ${(e as Error).message}`, { cause: e });
  }
}
