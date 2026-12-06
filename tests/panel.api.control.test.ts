// /api/panel: control actions and logs (split from panel.api.test.ts for file size).
import { describe, expect, test } from "bun:test";
import { setSetting } from "@/server/settings.service";
import type { App, DeferredRestart, LogChunk, Service } from "@/shared/panel.types";
import {
  adminId,
  audits,
  call,
  db,
  gate,
  json,
  makeApi,
  panelApiHarness,
  restarts,
  SECRET,
  SITE_SECRET,
} from "./panel.api.harness";

panelApiHarness();

describe("control", () => {
  test("service start/stop are audited; the next read shows the new state", async () => {
    expect((await json<Service>(await call("POST", "/services/crond/stop"))).state).toBe("down");
    const s = await json<Service>(await call("POST", "/services/crond/start"));
    expect(s).toMatchObject({ name: "crond", state: "run", protected: false, lockout: false });
    expect((await json<Service[]>(await call("GET", "/services"))).find((x) => x.name === "crond")?.state).toBe("run");
    expect(audits("service.start").some((r) => r.target === "crond" && r.actorId === adminId)).toBe(true);
  });

  test("protected stop needs the typed name; audit records confirmTyped", async () => {
    expect(await json(await call("POST", "/services/sshd/stop"), 409)).toMatchObject({ error: "confirm_required" });
    expect((await call("POST", "/services/sshd/stop", { body: { confirm: "ssh" } })).status).toBe(409);
    const s = await json<Service>(await call("POST", "/services/sshd/stop", { body: { confirm: "sshd" } }));
    expect(s).toMatchObject({ state: "down", protected: true });
    expect(audits("service.stop").find((r) => r.target === "sshd")?.meta).toEqual({ confirmTyped: true });
    await call("POST", "/services/sshd/start");
  });

  test("panel and cloudflared can never be stopped (lockout), even outside protected_services", async () => {
    setSetting({ db, secret: SECRET }, "panel.protected_services", "sshd", adminId);
    for (const name of ["panel", "cloudflared"]) {
      const body = { confirm: name };
      expect(await json(await call("POST", `/services/${name}/stop`, { body }), 409)).toMatchObject({
        error: "lockout",
      });
    }
    setSetting({ db, secret: SECRET }, "panel.protected_services", null, adminId);
  });

  test("site job lock → 409 job_running; concurrent action → 409 busy", async () => {
    gate.jobLocked = true;
    expect(await json(await call("POST", "/services/crond/restart"), 409)).toMatchObject({ error: "job_running" });
    expect(await json(await call("POST", "/apps/adminneo/restart"), 409)).toMatchObject({ error: "job_running" });
    gate.jobLocked = false;
    const [a, b] = await Promise.all([call("POST", "/services/crond/restart"), call("POST", "/services/crond/stop")]);
    expect([a.status, b.status].sort()).toEqual([200, 409]);
    expect(await (a.status === 409 ? a : b).json()).toMatchObject({ error: "busy" });
    await call("POST", "/services/crond/start");
  });

  test("restart panel: 202 DeferredRestart, then restartSelf; refused while a job or backup runs", async () => {
    gate.jobActive = true;
    expect(await json(await call("POST", "/services/panel/restart"), 409)).toMatchObject({ error: "job_running" });
    gate.jobActive = false;
    gate.backupBusy = true;
    expect(await json(await call("POST", "/services/panel/restart"), 409)).toMatchObject({ error: "job_running" });
    gate.backupBusy = false;
    const before = restarts.length;
    const r = await json<DeferredRestart>(await call("POST", "/services/panel/restart"), 202);
    expect(r).toEqual({ deferred: true, service: "panel", bootId: "boot-1", oldPid: process.pid });
    expect(restarts.length).toBe(before); // the 202 goes out first
    await Bun.sleep(400);
    expect(restarts.length).toBe(before + 1);
    expect(audits("service.restart").some((x) => x.target === "panel")).toBe(true);
  });

  test("restart panel of a process runit does not supervise → 409 not_supervised", async () => {
    const res = await call("POST", "/services/panel/restart", { on: await makeApi() });
    expect(await json(res, 409)).toMatchObject({ error: "not_supervised" });
  });

  test("restart cloudflared: 202 with the old pid, then a new pid", async () => {
    const svc = async () =>
      (await json<Service[]>(await call("GET", "/services"))).find((s) => s.name === "cloudflared");
    const oldPid = (await svc())?.pid;
    const r = await json<DeferredRestart>(await call("POST", "/services/cloudflared/restart"), 202);
    expect(r).toMatchObject({ deferred: true, service: "cloudflared", oldPid });
    await Bun.sleep(700);
    const now = await svc();
    expect(now?.state === "run" && now.pid !== oldPid).toBe(true);
  });

  test("app actions are audited and carry site; unknown → 404; invalid name/action → 400", async () => {
    expect(await json<App>(await call("POST", "/apps/demo-api/start"))).toMatchObject({ status: "online", site: null });
    expect(await json<App>(await call("POST", "/apps/adminneo/restart"))).toMatchObject({ site: "neo" });
    expect(audits("app.restart").some((r) => r.target === "adminneo")).toBe(true);
    expect(await json(await call("POST", "/apps/nope/start"), 404)).toMatchObject({ error: "not_found" });
    for (const bad of ["Sshd", "-rf", ".hidden", "a%20b", "a;b"])
      expect(await json(await call("POST", `/services/${bad}/start`), 400)).toMatchObject({ error: "invalid_name" });
    expect(await json(await call("POST", "/services/crond/kill"), 400)).toMatchObject({ error: "invalid_action" });
  });
});

describe("logs", () => {
  test("LogChunk: default 500, clamp 2000, timestamps split, invalid params", async () => {
    const c = await json<LogChunk>(await call("GET", "/services/sshd/log"));
    expect(c.lines).toHaveLength(500);
    expect(c).toMatchObject({ reset: false, truncated: false, cursor: expect.any(String) });
    expect(c.lines[0]).toEqual({ at: null, text: "2026-01-01T00:00:00Z sshd: demo line 1" });
    expect((await json<LogChunk>(await call("GET", "/services/sshd/log?lines=9999"))).lines).toHaveLength(2000);
    for (const bad of ["0", "-1", "abc", "1.5"])
      expect(await json(await call("GET", `/services/sshd/log?lines=${bad}`), 400)).toMatchObject({
        error: "invalid_lines",
      });
    expect(await json(await call("GET", "/services/sshd/log?after=%%%"), 400)).toMatchObject({
      error: "invalid_cursor",
    });
    expect(await json(await call("GET", "/services/nope/log"), 404)).toMatchObject({ error: "not_found" });
  });

  test("follow with ?after= returns only new lines", async () => {
    const first = await json<LogChunk>(await call("GET", "/apps/adminneo/log?lines=5"));
    const next = await call("GET", `/apps/adminneo/log?after=${first.cursor}`);
    expect(await json(next)).toMatchObject({ lines: [], reset: false, cursor: first.cursor });
  });

  test("app log: the site's .env values redacted", async () => {
    const c = await json<LogChunk & { redacted: number }>(await call("GET", "/apps/adminneo/log?lines=3"));
    expect(c.lines).toHaveLength(3);
    expect(c.lines[0]?.text).toContain("***");
    expect(c.lines[0]?.text).not.toContain(SITE_SECRET);
    expect(c.redacted).toBeGreaterThan(0);
  });

  test("download: text/plain attachment, redacted, audited log.download", async () => {
    const res = await call("GET", "/apps/adminneo/log/download");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("text/plain; charset=utf-8");
    expect(res.headers.get("content-disposition")).toMatch(/^attachment; filename="adminneo-\d{8}-\d{4}\.log"$/);
    expect(await res.text()).not.toContain(SITE_SECRET);
    expect((await call("GET", "/services/sshd/log/download")).status).toBe(200);
    const targets = audits("log.download").map((r) => r.target);
    expect(targets).toEqual(expect.arrayContaining(["app:adminneo", "service:sshd"]));
    expect((await call("GET", "/services/nope/log/download")).status).toBe(404);
  });
});
