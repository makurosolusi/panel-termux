import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createFakeSystem } from "@/server/system/system.fake";
import { SiteRefusedError, SystemError } from "@/server/system/system.types";

const root = mkdtempSync(join(tmpdir(), "panel-apps-fake-test-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));
let n = 0;
const runit = () => createFakeSystem({ home: join(root, `h${n++}`) });
const entry = (name: string, x: object = {}) => ({ name, cwd: join(root, name), script: "./run", ...x });
const entries = (sys: { home: string }, ...e: object[]) =>
  writeFileSync(join(sys.home, "sites", "apps.json"), JSON.stringify(e));
const reason = (p: Promise<unknown>) =>
  p.then(
    () => "resolved",
    (e) => (e instanceof SiteRefusedError ? e.reason : String(e)),
  );

describe("runit apps fake", () => {
  test("no pm2 service, crash loop is launching, stopped demo app is stopped", async () => {
    const sys = runit();
    const list = await sys.apps.list();
    expect((await sys.runit.list()).some((s) => s.name === "pm2")).toBe(false);
    const by = (name: string) => list.find((a) => a.name === name);
    expect(by("kasir-lama")).toMatchObject({ status: "launching", restarts: 15, pid: null });
    expect(by("demo-api")?.status).toBe("stopped");
    expect(by("makuro-solusi")?.status).toBe("online");
  });

  test("stop persists across a boot, start removes down and resets exits", async () => {
    const sys = runit();
    const hooks = sys.appsHooks;
    expect((await sys.apps.control("makuro-solusi", "stop"))?.status).toBe("stopped");
    expect(hooks.isDown("makuro-solusi")).toBe(true);
    hooks.runtimeStarted();
    const after = await sys.apps.list();
    expect(after.find((a) => a.name === "makuro-solusi")?.status).toBe("stopped");
    expect(after.find((a) => a.name === "adminneo")?.status).toBe("online");
    const started = await sys.apps.control("makuro-solusi", "start");
    expect(started).toMatchObject({ status: "online", restarts: 0 });
    expect(hooks.isDown("makuro-solusi")).toBe(false);
    hooks.crash("makuro-solusi");
    expect(await sys.apps.control("makuro-solusi", "restart")).toMatchObject({ status: "online", restarts: 0 });
  });

  test("crash: launching with exits+1; unknown app is null; remove", async () => {
    const sys = runit();
    sys.appsHooks.crash("adminneo");
    expect((await sys.apps.list()).find((a) => a.name === "adminneo")).toMatchObject({
      status: "launching",
      restarts: 1,
    });
    expect(await sys.apps.control("nope", "start")).toBeNull();
    expect(await sys.apps.readLog("nope", 3)).toBeNull();
    expect(await sys.apps.remove("adminneo")).toBe(true);
    expect(await sys.apps.remove("adminneo")).toBe(false);
  });

  test("unsupervised: status unknown, controls and load refused with their own reason, log still readable", async () => {
    const sys = runit();
    sys.appsHooks.unsupervise("adminneo");
    const a = (await sys.apps.list()).find((x) => x.name === "adminneo");
    expect(a).toMatchObject({ status: "unknown", uptimeSec: null });
    for (const action of ["start", "stop", "restart"] as const)
      expect(await reason(sys.apps.control("adminneo", action))).toBe("unsupervised");
    entries(sys, entry("adminneo"));
    expect(await reason(sys.apps.load("adminneo"))).toBe("unsupervised");
    expect(await reason(sys.apps.remove("adminneo"))).toBe("unsupervised");
    expect((await sys.apps.readLog("adminneo", 2))?.length).toBe(2);
    sys.appsHooks.runtimeStarted();
    expect((await sys.apps.list()).find((x) => x.name === "adminneo")?.status).toBe("online");
  });

  test("load: null without an entry, starts a new or stopped site, keeps the process unless the entry changed", async () => {
    const sys = runit();
    expect(await sys.apps.load("nope")).toBeNull();
    entries(sys, entry("fresh"), entry("demo-api"));
    const first = await sys.apps.load("fresh");
    expect(first).toMatchObject({ name: "fresh", status: "online" });
    expect(await sys.apps.load("demo-api")).toMatchObject({ status: "online" });
    expect((await sys.apps.load("fresh"))?.pid).toBe(first?.pid as number);
    entries(sys, entry("fresh", { env: { PORT: "4567" } }));
    const changed = await sys.apps.load("fresh");
    expect(changed?.pid).toBeGreaterThan(first?.pid as number);
    expect(changed?.port).toBe(4567);
    expect((await sys.apps.load("fresh", true))?.pid).toBeGreaterThan(changed?.pid as number);
  });

  test("a bad entry makes only that site unknown and its load fails; a broken file fails load, not list or stop", async () => {
    const sys = runit();
    entries(sys, entry("adminneo", { watch: true }), entry("makuro-solusi"));
    const by = async (name: string) => (await sys.apps.list()).find((a) => a.name === name)?.status;
    expect([await by("adminneo"), await by("makuro-solusi")]).toEqual(["unknown", "online"]);
    await expect(sys.apps.load("adminneo")).rejects.toBeInstanceOf(SystemError);
    writeFileSync(join(sys.home, "sites", "apps.json"), "broken");
    await expect(sys.apps.load("makuro-solusi")).rejects.toBeInstanceOf(SystemError);
    expect(await by("makuro-solusi")).toBe("online");
    expect(await sys.apps.control("makuro-solusi", "stop")).toMatchObject({ status: "stopped" });
  });

  test("missing tools: start, restart and load refused with tools_missing; stop and remove work", async () => {
    const sys = runit();
    entries(sys, entry("adminneo"));
    const { apps, appsHooks } = sys;
    appsHooks.setSupervisor("tools_missing");
    expect([apps.refusal("adminneo"), apps.supervisor()]).toEqual(["tools_missing", "tools_missing"]);
    for (const p of [apps.control("adminneo", "start"), apps.control("adminneo", "restart")])
      expect(await reason(p)).toBe("tools_missing");
    expect(await reason(apps.load("adminneo"))).toBe("tools_missing");
    expect(await reason(apps.control("adminneo", "stop"))).toBe("resolved");
    expect(await apps.remove("adminneo")).toBe(true);
  });
});
