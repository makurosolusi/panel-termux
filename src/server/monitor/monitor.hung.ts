// Hung-site detection (PLAN/11 §4): one local HTTP probe per deployed site per sampler tick (its health path, its
// first hostname as Host). A site whose app answered before with its current pid and then gives no answer on
// HUNG_TICKS ticks in a row while online is hung: problem `site_hung` and one restart, at most once per
// HUNG_RESTART_GAP_MS per site, never while it is blocked (a site job runs, or the app was just restarted on purpose).
// Any HTTP status is an answer, a 5xx too: that is domain_http_error's business, not a hang. State lives in memory
// and starts empty at boot (a pid must answer once first).
import { recordAudit } from "../audit.service";
import type { Db } from "../db/client";
import { site, siteHostname } from "../db/schema";
import { log } from "../log.service";
import { INTENTIONAL_RESTART_GRACE_MS } from "../panel/overview.problems";
import type { AppProc, SystemAdapters } from "../system/system.types";
import type { MonitorState } from "./monitor.contract";

/** Silent ticks in a row before a site counts as hung. */
export const HUNG_TICKS = 3;
/** Timeout of one local probe. */
export const HUNG_PROBE_TIMEOUT_MS = 5_000;
/** At most one automatic restart per site in this window. */
export const HUNG_RESTART_GAP_MS = 30 * 60_000;

/** A site row as the probe needs it (`app` null = app named like the site). */
export type HungSiteRow = {
  name: string;
  app: string | null;
  port: number;
  healthPath: string;
  hostname: string | null;
};

/** A hung site of this tick; `restarted` = this tick restarted it. */
export type HungSite = { site: string; app: string; ticks: number; restarted: boolean };

export type HungDeps = {
  sites: () => HungSiteRow[];
  /** HTTP status of 127.0.0.1:<port><path> with `host` as Host; null = no answer. */
  probe: (port: number, path: string, host: string | null) => Promise<number | null>;
  /** Restarts the app (audited by the caller); throws when it could not. */
  restart: (app: string, site: string) => Promise<void>;
  /** No counting and no restart now (site job running, intentional restart grace). */
  blocked: (app: string) => boolean;
  now: () => number;
};

type Track = { pid: number; answered: boolean; silent: number };

/** Builds the watcher; call `check` once per tick with that tick's app processes. */
export function createHungWatch(deps: HungDeps) {
  const tracks = new Map<string, Track>();
  const lastRestart = new Map<string, number>();

  async function one(s: HungSiteRow, apps: readonly AppProc[]): Promise<HungSite | null> {
    const app = s.app ?? s.name;
    const proc = apps.find((a) => a.name === app);
    if (proc?.status !== "online" || proc.pid === null || deps.blocked(app)) {
      tracks.delete(s.name);
      return null;
    }
    let t = tracks.get(s.name);
    if (t?.pid !== proc.pid) {
      t = { pid: proc.pid, answered: false, silent: 0 };
      tracks.set(s.name, t);
    }
    const status = await deps.probe(proc.port ?? s.port, s.healthPath, s.hostname).catch((e: unknown) => {
      log.warn(`[monitor] hung probe ${s.name} failed: ${(e as Error).message}`);
      return null;
    });
    if (status !== null) {
      t.answered = true;
      t.silent = 0;
      return null;
    }
    if (!t.answered || ++t.silent < HUNG_TICKS) return null;
    // The probe awaited: a site job or an intentional restart may have started since the check above.
    if (deps.blocked(app)) {
      tracks.delete(s.name);
      return null;
    }
    const now = deps.now();
    if (now - (lastRestart.get(s.name) ?? -Infinity) < HUNG_RESTART_GAP_MS)
      return { site: s.name, app, ticks: t.silent, restarted: false };
    lastRestart.set(s.name, now); // also when the restart fails: once per window is the promise
    try {
      await deps.restart(app, s.name);
      return { site: s.name, app, ticks: t.silent, restarted: true };
    } catch (e) {
      log.error(`[monitor] restart of hung site ${s.name} (app ${app}) failed: ${(e as Error).message}`);
      return { site: s.name, app, ticks: t.silent, restarted: false };
    }
  }

  return {
    /** Probes every site once; returns the hung ones, by site name. */
    async check(apps: readonly AppProc[]): Promise<HungSite[]> {
      const rows = deps.sites();
      const names = new Set(rows.map((r) => r.name));
      for (const k of tracks.keys()) if (!names.has(k)) tracks.delete(k);
      const found = await Promise.all(rows.map((s) => one(s, apps)));
      return found.filter((h): h is HungSite => h !== null).sort((a, b) => a.site.localeCompare(b.site));
    },
  };
}

/** The monitor's watcher: sites from the DB, probes and restarts through the adapters, audited as the panel. */
export function createSiteHungWatch(deps: {
  db: Db;
  system: SystemAdapters;
  state: MonitorState;
  jobBusy?: () => boolean;
  now: () => number;
}) {
  const { db, system, state, now } = deps;
  return createHungWatch({
    // Two queries per tick, not one per site (Rule 13); the first hostname by name is the probe's Host.
    sites: () => {
      const hosts = db.select().from(siteHostname).orderBy(siteHostname.hostname).all();
      return db
        .select({ name: site.name, app: site.app, port: site.port, healthPath: site.healthPath })
        .from(site)
        .all()
        .map((s) => ({ ...s, hostname: hosts.find((h) => h.siteName === s.name)?.hostname ?? null }));
    },
    probe: (port, path, host) => system.net.httpStatus(port, path, HUNG_PROBE_TIMEOUT_MS, host ?? undefined),
    blocked: (app) => (deps.jobBusy?.() ?? false) || (state.intentional.get(`app:${app}`) ?? 0) > now(),
    async restart(app, siteName) {
      if (!(await system.apps.control(app, "restart"))) throw new Error(`unknown app ${app}`);
      state.intentional.set(`app:${app}`, now() + INTENTIONAL_RESTART_GRACE_MS);
      recordAudit(db, {
        actorId: null,
        action: "app.restart",
        target: app,
        meta: { reason: "site_hung", site: siteName },
      });
      log.warn(`[monitor] site ${siteName} hung: app ${app} restarted`);
    },
    now,
  });
}
