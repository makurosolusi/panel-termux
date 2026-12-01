import { existsSync, mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import type { App, ControlAction } from "../../shared/panel.types";
import { readTextOrNull, writeAtomic } from "../sites/site.files";
import { portFromArgs, portOf } from "./app.port";
import { parseSiteEntries, readSiteEntries, type SiteEntry, type SiteEntryResult } from "./service.script";
import {
  type AppProc,
  type AppsAdapter,
  SiteRefusedError,
  type SiteRefusedReason,
  SystemError,
  toApp,
} from "./system.types";

/**
 * One site as its runit service `site-<name>` (PLAN/11 §4): `down` = the panel stopped it (persists across reboots),
 * `supervised` = its runsv lives, `running` = the app process lives (also as an orphan when runsv is gone).
 */
type RunitApp = Omit<AppProc, "uptimeSec" | "status"> & {
  since: number;
  /** The port the app's process would accept TCP on while it runs. */
  listen: number | null;
  down: boolean;
  supervised: boolean;
  running: boolean;
  /** The entry its service was generated from. */
  config: string;
};

const MS_PER_SEC = 1000;
const PRIVATE_MODE = 0o600;
/** What the list shows of a site whose apps.json entry is invalid. */
const UNREADABLE = { status: "unknown", pid: null, memoryMb: null, restarts: 0, uptimeSec: null, port: null } as const;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const logLines = (name: string, n: number) =>
  Array.from(
    { length: n },
    (_, i) => `2026-01-01T00:00:${String(i % 60).padStart(2, "0")}Z ${name}: demo line ${i + 1}`,
  );

/** Port a started entry listens on: its `env.PORT`, else its args, else `PORT=` in `<cwd>/.env`. */
const listenPort = (e: SiteEntry) =>
  portOf(e.env.PORT) ??
  portFromArgs(e.args) ??
  portOf(readTextOrNull(join(e.cwd, ".env"))?.match(/^PORT=(\d+)\s*$/m)?.[1]);

/** What the service of entry `e` shows. */
const entryFields = (e: SiteEntry) => ({
  name: e.name,
  port: portOf(e.env.PORT) ?? portFromArgs(e.args),
  cwd: e.cwd,
  execPath: resolve(e.cwd, e.script),
  args: e.args,
  listen: listenPort(e),
  config: JSON.stringify(e),
});

/** A stopped service of entry `e`. */
const entryApp = (e: SiteEntry): RunitApp => ({
  ...entryFields(e),
  pid: null,
  memoryMb: null,
  cpu: null,
  restarts: 0,
  startedAtMs: null,
  since: Date.now(),
  down: false,
  supervised: true,
  running: false,
});

/**
 * The demo phone's own apps.json entries: php, a site without its binary, one that crash loops, glibc via grun. Hand
 * written (full paths), so each can be adopted.
 */
export function demoEntries(home: string): (Omit<SiteEntry, "env" | "args"> & Partial<SiteEntry>)[] {
  const bin = join(home, "usr", "bin");
  const site = (name: string) => join(home, "sites", name);
  return [
    { name: "adminneo", cwd: site("adminneo"), script: join(bin, "php"), args: ["-S", "127.0.0.1:3006", "index.php"] },
    { name: "demo-api", cwd: site("demo-api"), script: "./run", env: { PORT: "3007" } },
    { name: "kasir-lama", cwd: site("kasir-lama"), script: "./run", env: { PORT: "3008" } },
    {
      name: "makuro-solusi",
      cwd: site("makuro-solusi"),
      script: join(bin, "grun"),
      args: ["./app"],
      env: { PORT: "3005" },
    },
  ];
}
const DEMO_STATE: Record<string, Partial<RunitApp>> = {
  adminneo: { pid: 2001, memoryMb: 61.2, running: true },
  "demo-api": { restarts: 4, down: true },
  "kasir-lama": { restarts: 15 },
  "makuro-solusi": { pid: 2002, memoryMb: 88.5, restarts: 2, running: true },
};

/**
 * The services of a fake phone: the demo ones (`withFolders` false = their site folders are not created), the rest from
 * apps.json when their program exists.
 */
function seed(home: string, appsJson: string, withFolders: boolean): RunitApp[] {
  const demo = parseSiteEntries(JSON.stringify(demoEntries(home)));
  if (withFolders) {
    for (const e of demo.filter((x) => x.name !== "kasir-lama")) mkdirSync(e.cwd, { recursive: true });
    for (const f of ["makuro-solusi/app", "adminneo/index.php"]) {
      const path = join(home, "sites", f);
      if (!existsSync(path)) writeAtomic(path, "fake site file\n");
    }
  }
  const listed = readable(appsJson);
  const own = listed.filter((e) => !DEMO_STATE[e.name] && existsSync(resolve(e.cwd, e.script)));
  const now = Date.now();
  return [
    ...demo.map((d) => ({
      ...entryApp(listed.find((e) => e.name === d.name) ?? d),
      ...DEMO_STATE[d.name],
      startedAtMs: DEMO_STATE[d.name]?.running ? now : null,
    })),
    ...own.map((e, i) => ({ ...entryApp(e), pid: 2100 + i, memoryMb: 54.3, running: true, startedAtMs: now })),
  ];
}

/** Valid entries; none when the file cannot be read: that says nothing about the running services. */
function readable(appsJson: string): SiteEntry[] {
  return (results(appsJson) ?? []).flatMap((r) => ("entry" in r ? [r.entry] : []));
}
function results(appsJson: string): SiteEntryResult[] | null {
  try {
    return readSiteEntries(readTextOrNull(appsJson));
  } catch (e) {
    if (e instanceof SystemError) return null;
    throw e;
  }
}

/** Writes the demo entries as apps.json when there is none (a fake phone whose sites run already). */
export function writeDemoApps(home: string): void {
  const file = join(home, "sites", "apps.json");
  if (!existsSync(file)) writeAtomic(file, `${JSON.stringify(demoEntries(home), null, 2)}\n`, { mode: PRIVATE_MODE });
}

/** Test hooks of the fake beside the adapter. */
export type FakeRunitApps = {
  apps: AppsAdapter;
  listens: (port: number) => boolean;
  /** Boot: every supervisor is back, apps without `down` get a new process, stopped ones stay stopped. */
  runtimeStarted: () => void;
  /** The app process exits on its own: runsv restarts it (`launching`, exits +1) until it is started. */
  crash: (name: string) => void;
  /** Android SIGKILLs the site's runsv: status unknown, controls refused, the app process may live on. */
  unsupervise: (name: string) => void;
  /** `<site>/down` exists. */
  isDown: (name: string) => boolean;
  /** What the phone lacks (or too much: pm2); null = nothing. */
  setSupervisor: (reason: ReturnType<AppsAdapter["supervisor"]>) => void;
};

/** In-memory runit-backed apps adapter over the apps.json of `appsJson()`. */
export function createFakeRunitApps(opts: {
  home: string;
  delayMs: number;
  nextPid: () => number;
  appsJson?: () => string;
  seedSiteDirs?: boolean;
}): FakeRunitApps {
  const { home, delayMs, nextPid, appsJson = () => join(home, "sites", "apps.json") } = opts;
  const apps = seed(home, appsJson(), opts.seedSiteDirs ?? true);
  let missing: ReturnType<AppsAdapter["supervisor"]> = null;
  const find = (name: string) => apps.find((x) => x.name === name);
  const status = (a: RunitApp): App["status"] =>
    !a.supervised ? "unknown" : a.running ? "online" : a.down ? "stopped" : "launching";
  const proc = (r: RunitApp): AppProc => {
    const { since, listen: _l, down: _d, supervised, running, config: _c, ...a } = r;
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
  const requireStartable = (name: string) => {
    if (missing === "pm2_present" || missing === "tools_missing") throw refuse(name, missing);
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
      // as the real adapter: a service without an entry is not listed, an unreadable file hides nothing
      const all = results(appsJson());
      const bad = new Set(all?.flatMap((r) => ("error" in r ? [r.name] : [])));
      return apps
        .filter((a) => !all || all.some((r) => r.name === a.name))
        .map(proc)
        .map((p) => (bad.has(p.name) ? { ...p, ...UNREADABLE } : p));
    },
    async control(name, action: ControlAction) {
      const a = find(name);
      if (!a) return null;
      if (action !== "stop") requireStartable(name);
      requireSupervised(a);
      await sleep(delayMs);
      if (action === "stop") Object.assign(a, { down: true, running: false });
      else {
        a.down = false;
        if (action === "restart" || !a.running) run(a);
      }
      return view(a);
    },
    async readLog(name, n) {
      return find(name) ? logLines(name, n) : null;
    },
    async remove(name) {
      const a = find(name);
      if (!a) return false;
      requireSupervised(a);
      apps.splice(apps.indexOf(a), 1);
      return true;
    },
    async load(name, fresh = false) {
      await sleep(delayMs);
      const r = readSiteEntries(readTextOrNull(appsJson())).find((x) => x.name === name);
      if (!r) return null;
      if ("error" in r) throw r.error;
      requireStartable(name);
      const existing = find(name);
      if (existing) requireSupervised(existing);
      if (!existing && missing === "no_runsvdir") throw refuse(name, "unsupervised");
      const a = existing ?? entryApp(r.entry);
      if (!existing) apps.push(a);
      const changed = a.config !== JSON.stringify(r.entry);
      // the port may also come from .env, which a new process reads again
      if (changed || fresh || !a.running) Object.assign(a, entryFields(r.entry));
      a.down = false;
      if (changed || fresh || !a.running) run(a);
      return view(a);
    },
    refusal(name) {
      if (missing === "tools_missing") return missing;
      if (find(name)?.supervised === false) return "unsupervised";
      return missing === "pm2_present" ? missing : null;
    },
    supervisor: () => missing,
  };

  return {
    apps: adapter,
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
    setSupervisor(reason) {
      missing = reason;
    },
  };
}
