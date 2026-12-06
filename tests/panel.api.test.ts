// /api/panel: access control and monitoring reads; control and logs in panel.api.control.test.ts.
import { describe, expect, test } from "bun:test";
import type { DevAuditEntry, Page } from "@/shared/dev.types";
import type { AlertStatus, MetricSeries, PanelStatus, ProblemEvent } from "@/shared/monitor.types";
import type { App, DatabaseInfo, Domain, PanelOverview, Service } from "@/shared/panel.types";
import { call, json, makeApi, panelApiHarness, setSystem, system, userCookie } from "./panel.api.harness";

panelApiHarness();

describe("access control", () => {
  const endpoints = [
    ["GET", "/overview"],
    ["GET", "/status"],
    ["GET", "/metrics"],
    ["GET", "/problems/history"],
    ["GET", "/alerts/status"],
    ["GET", "/services"],
    ["POST", "/services/crond/start"],
    ["GET", "/services/sshd/log"],
    ["GET", "/services/sshd/log/download"],
    ["GET", "/apps"],
    ["POST", "/apps/adminneo/restart"],
    ["GET", "/apps/adminneo/log"],
    ["GET", "/apps/adminneo/log/download"],
    ["GET", "/domains"],
    ["POST", "/domains/db.contoh.test/check"],
    ["GET", "/databases"],
    ["GET", "/metrics/live"],
    ["GET", "/metrics/processes"],
    ["GET", "/metrics/processes/site/neo"],
    ["GET", "/metrics/response"],
  ];
  test.each(endpoints)("%s %s → 401 anon, 403 user", async (method, path) => {
    expect(await json(await call(method, path, { cookie: "" }), 401)).toEqual({ error: "unauthorized" });
    expect(await json(await call(method, path, { cookie: userCookie }), 403)).toEqual({ error: "forbidden" });
  });
});

describe("monitoring reads", () => {
  test("overview: problem-first data from the monitor, Android-like battery, public app fields only", async () => {
    const o = await json<PanelOverview>(await call("GET", "/overview"));
    expect(o.mode).toBe("fake");
    expect(o.device?.battery).toEqual({
      percent: 81,
      charging: false,
      status: "discharging",
      plugged: "unplugged",
      temperatureC: 31.5,
      health: "GOOD",
      currentMa: -420,
    });
    const ids = o.problems.map((p) => `${p.id}:${p.severity}`);
    expect(ids).toContain("child_process_restrictions:android:danger");
    expect(ids).toContain("backup_not_configured:backup:info");
    expect(ids.some((k) => k.startsWith("service_down:crond"))).toBe(false); // crond is intentionally down
    expect(o.problems.every((p) => p.kind !== "host")).toBe(true);
    expect(o.unavailable).toEqual([]);
    expect(o.sampledAt).toEqual(expect.any(String));
    expect(Date.parse(o.dataAt ?? "")).toBeLessThanOrEqual(Date.parse(o.generatedAt));
    expect(o.backup).toEqual({ configured: false, lastRunAt: null, lastStatus: null, nextRunAt: null });
    expect(o.sites).toEqual({ total: 1, deployed: 1 });
    expect(o.alerts).toEqual({ state: "not_configured", lastError: null });
    expect(o.recentActivity.length).toBeLessThanOrEqual(5);
    const neo = o.apps.find((a) => a.name === "adminneo") as App & Record<string, unknown>;
    expect(neo).toMatchObject({ site: "neo", cpu: null });
    for (const k of ["cwd", "execPath", "args", "startedAtMs"]) expect(neo[k]).toBeUndefined();
    expect(o.services.find((s) => s.name === "panel")).toMatchObject({ lockout: true, protected: true });
  });

  test("activity without auth./session.; status counts danger/warning; metrics; history; alert status", async () => {
    await call("POST", "/services/crond/start");
    const o = await json<PanelOverview>(await call("GET", "/overview"));
    const actions = o.recentActivity.map((e: DevAuditEntry) => e.action);
    expect(actions).toContain("service.start");
    expect(actions.every((a) => !a.startsWith("auth.") && !a.startsWith("session."))).toBe(true);
    const s = await json<PanelStatus>(await call("GET", "/status"));
    expect(s.danger).toBe(o.problems.filter((p) => p.severity === "danger").length);
    expect(s.warning).toBe(o.problems.filter((p) => p.severity === "warning").length);
    expect(s.sampledAt).toBe(o.sampledAt ?? null);
    expect((await json<MetricSeries>(await call("GET", "/metrics"))).range).toBe("24h");
    const week = await json<MetricSeries>(await call("GET", "/metrics?range=7d"));
    expect(week).toMatchObject({ range: "7d", bucketSec: 7200 });
    expect(week.points.length).toBeGreaterThan(0);
    expect(await json(await call("GET", "/metrics?range=1y"), 400)).toMatchObject({ error: "invalid_range" });
    const h = await json<Page<ProblemEvent>>(await call("GET", "/problems/history?pageSize=500"));
    expect(h.pageSize).toBe(100);
    expect(h.items.some((e) => e.code === "child_process_restrictions")).toBe(true);
    expect(h.items.every((e) => e.severity !== "info" && e.kind !== "host")).toBe(true);
    expect(await json(await call("GET", "/problems/history?page=0"), 400)).toMatchObject({
      error: "invalid_pagination",
    });
    expect(await json<AlertStatus>(await call("GET", "/alerts/status"))).toMatchObject({ state: "not_configured" });
  });

  test("domains: health from stored checks, target and recent strip; manual check validation + 429 extra", async () => {
    const d = await json<Domain[]>(await call("GET", "/domains"));
    const solusi = d.find((x) => x.hostname === "solusi.contoh.test");
    expect(solusi).toMatchObject({
      port: 3005,
      app: "makuro-solusi",
      target: "app",
      health: { status: 200, failures: 0 },
    });
    expect(solusi?.recent?.length).toBeGreaterThan(0);
    expect(d.find((x) => x.hostname === "old.contoh.test")).toMatchObject({
      target: "other",
      health: { status: 502, failures: 1 },
    });
    expect(await json(await call("POST", "/domains/bad_host!/check"), 400)).toMatchObject({
      error: "invalid_hostname",
    });
    expect(await json(await call("POST", "/domains/nope.example.test/check"), 404)).toMatchObject({
      error: "not_found",
    });
    expect(await json<Domain>(await call("POST", "/domains/db.contoh.test/check"))).toMatchObject({
      hostname: "db.contoh.test",
      health: { status: 200 },
    });
    const again = await json(await call("POST", "/domains/db.contoh.test/check"), 429);
    expect(again).toMatchObject({ error: "too_soon", retryAfterSec: expect.any(Number) });
  });

  test("databases carry site and last backup; postgres down → 503 postgres_down", async () => {
    const d = await json<DatabaseInfo[]>(await call("GET", "/databases"));
    expect(d.find((x) => x.name === "adminneo")).toMatchObject({ site: "neo", lastBackupAt: null });
    await call("POST", "/services/postgres/stop", { body: { confirm: "postgres" } });
    expect(await json(await call("GET", "/databases"), 503)).toMatchObject({ error: "postgres_down" });
    await call("POST", "/services/postgres/start");
  });

  test("site-* services are apps only: hidden in /services, 404 for control, log and download", async () => {
    const main = system;
    const on = await makeApi();
    const { list } = system.runit;
    const own = (await list())[0] as Awaited<ReturnType<typeof list>>[number];
    system.runit.list = async () => [...(await list()), { ...own, name: "site-adminneo" }];
    expect((await json<Service[]>(await call("GET", "/services", { on }))).map((s) => s.name)).toEqual(
      (await list()).map((s) => s.name),
    );
    system.runit.list = list;
    setSystem(main);
    for (const [method, path] of [
      ["POST", "/services/site-adminneo/restart"],
      ["GET", "/services/site-adminneo/log"],
      ["GET", "/services/site-adminneo/log/download"],
    ] as const)
      expect(await json(await call(method, path, { on }), 404)).toMatchObject({ error: "not_found" });
  });

  test.each(["pm2_present", "tools_missing"] as const)("a refused app change → 409 %s", async (reason) => {
    const { appsHooks } = system;
    appsHooks.setSupervisor(reason);
    try {
      expect(await json(await call("POST", "/apps/adminneo/restart"), 409)).toMatchObject({
        error: reason,
        service: "site-adminneo",
      });
    } finally {
      appsHooks.setSupervisor(null);
    }
  });

  test("a site without runsv → 409 unsupervised for every action", async () => {
    const { appsHooks } = system;
    appsHooks.unsupervise("makuro-solusi");
    try {
      for (const action of ["start", "stop", "restart"])
        expect(await json(await call("POST", `/apps/makuro-solusi/${action}`), 409)).toMatchObject({
          error: "unsupervised",
        });
    } finally {
      appsHooks.runtimeStarted();
    }
  });
});
