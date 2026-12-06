// Hung-site detection (PLAN/11 §4): the per-site counting rule, and the monitor wiring (probe, restart, audit).
import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDb } from "@/server/db/client";
import { runMigrations } from "@/server/db/migrate";
import { auditLog, site, siteHostname } from "@/server/db/schema";
import { createHungWatch, HUNG_RESTART_GAP_MS, type HungDeps } from "@/server/monitor/monitor.hung";
import { createMonitor } from "@/server/monitor/monitor.service";
import { createFakeSystem } from "@/server/system/system.fake";
import type { AppProc } from "@/server/system/system.types";
import type { BackupStatus } from "@/shared/backup.types";
import type { SecurityStatus } from "@/shared/security.types";

const root = mkdtempSync(join(tmpdir(), "panel-monitor-hung-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));
const T0 = Date.parse("2026-12-06T00:00:00Z"); // test-only fixed clock
const MIN = 60_000;
const INTERNAL = { cwd: null, execPath: null, args: [], startedAtMs: null };
const proc = (o: Partial<AppProc> = {}): AppProc => ({
  name: "blog",
  status: "online",
  pid: 100,
  memoryMb: 10,
  cpu: null,
  restarts: 0,
  uptimeSec: 100,
  port: 3001,
  ...INTERNAL,
  ...o,
});

function watch(o: Partial<HungDeps> = {}) {
  let t = T0;
  const restarts: string[] = [];
  let answer: number | null = 200;
  const w = createHungWatch({
    sites: () => [{ name: "blog", app: null, port: 3001, healthPath: "/health", hostname: "blog.t" }],
    probe: async () => answer,
    restart: async (app) => {
      restarts.push(app);
    },
    blocked: () => false,
    now: () => t,
    ...o,
  });
  return {
    restarts,
    /** One tick with this probe answer; returns the hung site names. */
    tick: async (status: number | null, p: AppProc = proc()) => {
      answer = status;
      t += MIN;
      return (await w.check([p])).map((h) => `${h.site}:${h.ticks}:${h.restarted}`);
    },
    advance: (ms: number) => {
      t += ms;
    },
  };
}

describe("hung rule", () => {
  test("answered before with this pid, then 3 silent ticks → hung and one restart", async () => {
    const w = watch();
    expect(await w.tick(200)).toEqual([]);
    expect(await w.tick(null)).toEqual([]);
    expect(await w.tick(null)).toEqual([]);
    expect(await w.tick(null)).toEqual(["blog:3:true"]);
    expect(w.restarts).toEqual(["blog"]);
  });

  test("never answered (since boot or since this pid) → silence does not count", async () => {
    const w = watch();
    for (let i = 0; i < 5; i++) expect(await w.tick(null)).toEqual([]);
    expect(await w.tick(200, proc({ pid: 100 }))).toEqual([]);
    expect(await w.tick(null, proc({ pid: 101 }))).toEqual([]);
    expect(await w.tick(null, proc({ pid: 101 }))).toEqual([]);
    expect(await w.tick(null, proc({ pid: 101 }))).toEqual([]);
    expect(w.restarts).toEqual([]);
  });

  test("a 5xx is an answer, not a hang", async () => {
    const w = watch();
    await w.tick(200);
    for (let i = 0; i < 4; i++) expect(await w.tick(503)).toEqual([]);
  });

  test("not online → the count starts over", async () => {
    const w = watch();
    await w.tick(200);
    await w.tick(null);
    await w.tick(null);
    expect(await w.tick(null, proc({ status: "launching" }))).toEqual([]);
    expect(await w.tick(null)).toEqual([]); // must answer again first
  });

  test("at most one restart per 30 min; still hung meanwhile; again after the gap", async () => {
    const w = watch();
    await w.tick(200);
    await w.tick(null);
    await w.tick(null);
    expect(await w.tick(null)).toEqual(["blog:3:true"]);
    expect(await w.tick(null)).toEqual(["blog:4:false"]);
    w.advance(HUNG_RESTART_GAP_MS);
    expect(await w.tick(null)).toEqual(["blog:5:true"]);
    expect(w.restarts).toEqual(["blog", "blog"]);
  });

  test("blocked (job running / intentional restart) → neither counted nor restarted", async () => {
    let blocked = false;
    const w = watch({ blocked: () => blocked });
    await w.tick(200);
    await w.tick(null);
    await w.tick(null);
    blocked = true;
    expect(await w.tick(null)).toEqual([]);
    expect(w.restarts).toEqual([]);
  });

  test("a site job that starts while the probe runs blocks the restart (re-checked after the probe)", async () => {
    let busy = false;
    const restarts: string[] = [];
    let calls = 0;
    const racing = createHungWatch({
      sites: () => [{ name: "blog", app: null, port: 3001, healthPath: "/health", hostname: "blog.t" }],
      probe: async () => {
        calls++;
        if (calls === 1) return 200;
        if (calls === 4) busy = true; // job starts during the 3rd silent probe
        return null;
      },
      restart: async (app) => void restarts.push(app),
      blocked: () => busy,
      now: () => T0,
    });
    for (let i = 0; i < 4; i++) await racing.check([proc()]);
    expect(restarts).toEqual([]);
  });

  test("a failed restart is reported as not restarted and not retried within the gap", async () => {
    let calls = 0;
    const w = watch({
      restart: async () => {
        calls++;
        throw new Error("sv timeout");
      },
    });
    await w.tick(200);
    await w.tick(null);
    await w.tick(null);
    expect(await w.tick(null)).toEqual(["blog:3:false"]);
    expect(await w.tick(null)).toEqual(["blog:4:false"]);
    expect(calls).toBe(1);
  });
});

describe("monitor wiring", () => {
  test("probe with path + Host, problem site_hung, one audited system restart through the apps adapter", async () => {
    const dir = join(root, "m");
    mkdirSync(dir);
    const db = openDb(dir);
    runMigrations(db);
    db.insert(site)
      .values({
        name: "blog",
        port: 3001,
        app: "blog-app",
        runtime: "native",
        managed: true,
        dir: "/x",
        healthPath: "/hz",
      })
      .run();
    db.insert(siteHostname)
      .values({ hostname: "blog.t", siteName: "blog", ingressManaged: true, dnsManaged: false })
      .run();
    const system = createFakeSystem({ home: mkdtempSync(join(root, "home-")) });
    const probes: string[] = [];
    let answer: number | null = 200;
    system.net.httpStatus = async (port, path, _ms, host) => {
      if (port === 3001) probes.push(`${port}${path} ${host}`);
      return port === 3001 ? answer : null;
    };
    const restarted: string[] = [];
    system.apps.procs = async () => [proc({ name: "blog-app" })];
    system.apps.control = async (name, action) => {
      restarted.push(`${name} ${action}`);
      return proc({ name });
    };
    let t = T0;
    const monitor = createMonitor({
      db,
      secret: "fedcba9876543210".repeat(4), // test-only
      system,
      backupStatus: () =>
        ({ configured: false, running: false, restoring: false, lastRun: null }) as unknown as BackupStatus,
      securityStatus: () =>
        ({
          dataKey: { state: "ok", unreadableSettings: [] },
          access: { https: false, lastSeenAt: null },
        }) as unknown as SecurityStatus,
      jobs: () => [],
      jobBusy: () => false,
      adminSeenSinceBoot: () => false,
      appBaseUrl: "https://panel.example.test",
      panelPort: 3000,
      bootNotice: { cleanShutdown: true, uptimeSec: 86_400 },
      now: () => t,
    });
    for (const a of [200, null, null, null]) {
      answer = a;
      t += MIN;
      await monitor.tick();
    }
    expect(probes[0]).toBe("3001/hz blog.t");
    expect(monitor.problems().problems.find((p) => p.code === "site_hung")?.target).toBe("blog");
    expect(restarted).toEqual(["blog-app restart"]);
    expect(db.select().from(auditLog).all()).toMatchObject([
      { actorId: null, actorKind: "system", action: "app.restart", target: "blog-app" },
    ]);
  });
});
