import { dirname, join } from "node:path";
import type { App, ControlAction } from "../../shared/panel.types";
import { readTextOrNull } from "../sites/site.files";
import { entryApp, type FakeApp, logLines, seedApps } from "./pm2.fake";
import { toApp } from "./pm2.termux";
import { readSiteEntries, type SiteEntry, type SiteEntryResult } from "./service.script";
import { type AppProc, type AppsAdapter, SiteRefusedError, type SiteRefusedReason, SystemError } from "./system.types";

/**
 * One site as its runit service `site-<name>` (PLAN/11 §4): `down` = the panel stopped it (persists across reboots),
 * `supervised` = its runsv lives, `running` = the app process lives (also as an orphan when runsv is gone).
 */
type RunitApp = FakeApp & {
  down: boolean;
  supervised: boolean;
  running: boolean;
  /** The entry its service was generated from; undefined = seeded without one. */
  config?: string;
};

const MS_PER_SEC = 1000;
/** What the list shows of a site whose apps.json entry is invalid. */
const UNREADABLE = { status: "unknown", pid: null, memoryMb: null, restarts: 0, uptimeSec: null, port: null } as const;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Test hooks of the runit fake beside the adapter. */
export type FakeRunitApps = {
  apps: AppsAdapter;
  appCount: () => number;
  listens: (port: number) => boolean;
  /** Boot: every supervisor is back, apps without `down` get a new process, stopped ones stay stopped. */
  runtimeStarted: () => void;
  /** The app process exits on its own: runsv restarts it (`launching`, exits +1) until `recover`. */
  crash: (name: string) => void;
  /** Android SIGKILLs the site's runsv: status unknown, controls refused, the app process may live on. */
  unsupervise: (name: string) => void;
  /** `<site>/down` exists. */
  isDown: (name: string) => boolean;
};

/**
 * In-memory runit-backed apps adapter. `pm2Guard` returns true while runit `pm2` is up without `down`: no site may
 * start then (PLAN/11 D-guard). No supervisor service to follow: it never throws `service_down` or `no_daemon`.
 */
export function createFakeRunitApps(opts: {
  home: string;
  delayMs: number;
  nextPid: () => number;
  seedSiteDirs?: boolean;
  pm2Guard?: () => boolean;
}): FakeRunitApps {
  const { home, delayMs, nextPid } = opts;
  const apps: RunitApp[] = seedApps(home, opts.seedSiteDirs ?? true)
    .filter((a) => !a.module)
    .map((a) => ({
      ...a,
      running: a.status === "online",
      // Seeded `stopped` = stopped from the panel; seeded `errored` = crash loop (runit has no errored state).
      down: a.status === "stopped",
      supervised: true,
    }));
  const entries = (sitesDir: string): SiteEntryResult[] => readSiteEntries(readTextOrNull(join(sitesDir, "apps.json")));
  /** As the real adapter reads it: an unreadable file says nothing about the running services. */
  const listed = (): SiteEntryResult[] => {
    try {
      return entries(join(home, "sites"));
    } catch (e) {
      if (e instanceof SystemError) return [];
      throw e;
    }
  };
  for (const r of listed()) {
    const a = apps.find((x) => x.name === r.name);
    if (a && "entry" in r) a.config = JSON.stringify(r.entry);
  }
  const find = (name: string) => apps.find((x) => x.name === name);
  const status = (a: RunitApp): App["status"] =>
    !a.supervised ? "unknown" : a.running ? "online" : a.down ? "stopped" : "launching";
  const proc = (r: RunitApp): AppProc => {
    const { since, listen, down: _d, supervised, running, config: _c, ...a } = r;
    return {
      ...a,
      status: status(r),
      pid: running ? a.pid : null,
      memoryMb: running ? a.memoryMb : null,
      uptimeSec: running && supervised ? Math.floor((Date.now() - since) / MS_PER_SEC) : null,
    };
  };
  const view = (a: RunitApp): App => toApp(proc(a));
  const refuse = (name: string, reason: SiteRefusedReason) => new SiteRefusedError(reason, `site-${name}`);
  const requireSupervised = (a: RunitApp) => {
    if (!a.supervised) throw refuse(a.name, "unsupervised");
  };
  const requireNoPm2 = (name: string) => {
    if (opts.pm2Guard?.()) throw refuse(name, "pm2_present");
  };
  const run = (a: RunitApp) => {
    const now = Date.now();
    Object.assign(a, { running: true, pid: nextPid(), since: now, startedAtMs: now, memoryMb: 50, restarts: 0 });
  };

  const adapter: AppsAdapter = {
    async list() {
      return (await adapter.procs()).map(toApp);
    },
    async procs() {
      const bad = new Set(listed().flatMap((r) => ("error" in r ? [r.name] : [])));
      return apps.map(proc).map((p) => (bad.has(p.name) ? { ...p, ...UNREADABLE } : p));
    },
    async control(name, action: ControlAction) {
      const a = find(name);
      if (!a) return null;
      if (action !== "stop") requireNoPm2(name);
      requireSupervised(a);
      await sleep(delayMs);
      if (action === "stop") Object.assign(a, { down: true, running: false });
      else {
        a.down = false;
        if (action === "restart" || !a.running) run(a);
      }
      return view(a);
    },
    async readLog(name, _stream, n) {
      return find(name) ? logLines(name, n) : null;
    },
    async remove(name) {
      const a = find(name);
      if (!a) return false;
      requireSupervised(a);
      apps.splice(apps.indexOf(a), 1);
      return true;
    },
    async load(ecosystem, name) {
      await sleep(delayMs);
      const sitesDir = dirname(ecosystem);
      const r = entries(sitesDir).find((x) => x.name === name);
      if (!r) return null;
      if ("error" in r) throw r.error;
      requireNoPm2(name);
      const existing = find(name);
      if (existing) requireSupervised(existing);
      const config = JSON.stringify(r.entry satisfies SiteEntry);
      const a: RunitApp = existing ?? { ...entryApp(r.entry, sitesDir), down: false, supervised: true, running: false };
      if (!existing) apps.push(a);
      const changed = existing !== undefined && a.config !== config;
      if (changed) Object.assign(a, entryApp(r.entry, sitesDir), { restarts: a.restarts });
      Object.assign(a, { config, down: false });
      if (changed || !a.running) run(a);
      return view(a);
    },
  };

  return {
    apps: adapter,
    appCount: () => apps.length,
    listens: (port) => apps.some((a) => a.running && a.listen === port),
    runtimeStarted() {
      for (const a of apps) {
        a.supervised = true;
        a.running = false;
        if (!a.down) run(a);
      }
    },
    crash(name) {
      const a = find(name);
      if (a) Object.assign(a, { running: false, pid: null, restarts: a.restarts + 1 });
    },
    unsupervise(name) {
      const a = find(name);
      if (a) a.supervised = false;
    },
    isDown: (name) => find(name)?.down ?? false,
  };
}
