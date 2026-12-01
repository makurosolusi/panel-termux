import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { reconcileSites } from "@/server/sites/site.reconcile";
import { siteSecretsFor } from "@/server/sites/site.secrets";
import type { Integration, IntegrationCheck, SiteDetail } from "@/shared/site.types";
import { fakeElf, GLIBC_LINKER } from "./deploy.fixture";
import { siteHarness } from "./site.harness";

const h = siteHarness();
const { home, system, appsJson, read, call, json } = h;
const verify = async () => json<Integration>(await call("POST", "/integration/verify"));
const checkOf = (i: Integration, key: IntegrationCheck["key"]) => i.checks?.find((c) => c.key === key);
const entry = (name: string, x: object = {}) => ({ name, cwd: join(home, "sites", name), script: "./run", ...x });
const write = (...e: object[]) => writeFileSync(appsJson, JSON.stringify(e));
const hooks = (system as ReturnType<typeof import("@/server/system/system.fake").createFakeSystem>).appsHooks;

describe("integration checks", () => {
  test("GET never writes; apps.json missing → not ready; verify creates [] once and never overwrites it", async () => {
    rmSync(appsJson);
    const i = await json<Integration>(await call("GET", "/integration"));
    expect(existsSync(appsJson)).toBe(false);
    expect(i.ready).toBe(false);
    expect(checkOf(i, "apps_json")).toMatchObject({ state: "error", params: { reason: "missing" } });
    expect(i).toMatchObject({ appsJsonExists: false, cloudflareTokenSet: false });
    const v = await verify();
    expect(read(appsJson)).toBe("[]\n");
    expect(v.ready).toBe(true);
    expect(v.checks?.map((c) => [c.key, c.state])).toEqual([
      ["child_process_restrictions", "ok"],
      ["sites_dir", "ok"],
      ["apps_json", "ok"],
      ["apps_entries_runnable", "ok"],
      ["supervisor", "ok"],
      ["tunnel", "ok"],
      ["cloudflare_token", "warning"],
    ]);
    write(entry("x"));
    await verify();
    expect(read(appsJson)).toBe(JSON.stringify([entry("x")]));
  });

  test("an entry without its binary or program only warns", async () => {
    write(entry("blog"));
    const i = await verify();
    expect(i.ready).toBe(true);
    expect(checkOf(i, "apps_entries_runnable")).toMatchObject({ state: "warning", params: { count: 1 } });
  });

  test("apps.json is strict: an unknown key is named, its value and the env never shown, no fix rewrites it", async () => {
    write(entry("blog", { watch: "s3cr3t-watch", env: { TOKEN: "s3cr3t-env" } })); // test-only
    const i = await verify();
    expect(checkOf(i, "apps_json")).toMatchObject({
      state: "error",
      params: { reason: "invalid" },
      detail: 'apps.json entry 1: key "watch" is not allowed',
    });
    expect(i.ready).toBe(false);
    expect(i.fixes).toEqual([]);
    writeFileSync(appsJson, '[{"name":"blog","env":{"TOKEN":"s3cr3t-env"}');
    expect(JSON.stringify([i, await verify()])).not.toContain("s3cr3t");
    writeFileSync(appsJson, "[]\n");
  });

  test.each(["pm2_present", "no_runsvdir", "tools_missing"] as const)(
    "supervisor %s → error, not ready; GET is cached ≤ 30 s, verify refreshes",
    async (reason) => {
      const before = await verify();
      hooks.setSupervisor(reason);
      try {
        expect((await json<Integration>(await call("GET", "/integration"))).checkedAt).toBe(before.checkedAt);
        const i = await verify();
        expect(checkOf(i, "supervisor")).toMatchObject({ state: "error", params: { reason } });
        expect(i.ready).toBe(false);
      } finally {
        hooks.setSupervisor(null);
      }
      expect((await verify()).ready).toBe(true);
    },
  );

  test("adopted site: the entry's env keys (they override .env, E6b) are listed, values never", async () => {
    const dir = join(home, "sites", "makuro-solusi");
    const env = { PORT: "3005", API_TOKEN: "tok-value-123" }; // test-only
    write(entry("makuro-solusi", { script: join(home, "usr/bin/grun"), args: ["./app"], env }));
    writeFileSync(join(dir, "app"), fakeElf({ interp: GLIBC_LINKER }));
    writeFileSync(join(dir, ".env"), "PORT=3005\nAPI_TOKEN=dotenv-secret-456\n");
    await json(await call("POST", "/sites/adopt", { hostname: "solusi.contoh.test", app: "makuro-solusi" }), 201);
    const res = await call("GET", "/sites/makuro-solusi");
    const text = await res.clone().text();
    expect((await json<SiteDetail>(res)).entryEnvKeys).toEqual(["PORT", "API_TOKEN"]);
    expect(text).not.toContain("tok-value-123");
    expect(text).not.toContain("dotenv-secret-456");
    expect(siteSecretsFor(h.db, "makuro-solusi")).toEqual(["dotenv-secret-456"]);
    expect(siteSecretsFor(h.db, "nope")).toEqual([]);
  });
});

describe("boot reconcile (PLAN/11 §5)", () => {
  const ctx = () => ({ db: h.db, secret: "x", system });
  const make = (name: string) => {
    const dir = join(home, "sites", name);
    mkdirSync(dir, { recursive: true });
    for (const f of ["run", "app"]) writeFileSync(join(dir, f), "#!/bin/sh\n");
  };

  test("starts runnable entries without a service; one that fails does not stop the others; stopped sites stay", async () => {
    for (const n of ["baru", "lain"]) make(n);
    make("rusak");
    write(entry("rusak", { watch: true }), entry("baru"), entry("kosong"), entry("lain"), entry("demo-api"));
    expect(await reconcileSites(ctx())).toEqual(["baru", "lain"]);
    const by = Object.fromEntries((await system.apps.list()).map((a) => [a.name, a.status]));
    expect(by).toMatchObject({ baru: "online", lain: "online", "demo-api": "stopped" });
    expect(by.kosong).toBeUndefined();
    expect(await reconcileSites(ctx())).toEqual([]);
  });

  test("a service installed but never started (crash between install and start) is started; an owner Stop is not", async () => {
    make("demo-api");
    write(entry("demo-api"));
    const svdir = join(home, "usr/var/service");
    mkdirSync(join(svdir, "site-demo-api"), { recursive: true });
    expect(await reconcileSites(ctx())).toEqual([]); // stopped, no marker: the owner's Stop
    writeFileSync(join(svdir, "site-demo-api", "unstarted"), "");
    expect(await reconcileSites(ctx())).toEqual(["demo-api"]);
  });

  test("pm2 still there or no supervisor: nothing is started", async () => {
    make("tunda");
    write(entry("tunda"));
    for (const reason of ["pm2_present", "no_runsvdir", "tools_missing"] as const) {
      hooks.setSupervisor(reason);
      expect(await reconcileSites(ctx())).toEqual([]);
    }
    hooks.setSupervisor(null);
    expect(await reconcileSites(ctx())).toEqual(["tunda"]);
  });

  test("half-built service folders are removed, others are not", async () => {
    const svdir = join(home, "usr/var/service");
    for (const d of [".site-xy.new", "site-foreign"]) mkdirSync(join(svdir, d));
    await reconcileSites(ctx());
    expect([existsSync(join(svdir, ".site-xy.new")), existsSync(join(svdir, "site-foreign"))]).toEqual([false, true]);
    expect(readFileSync(appsJson, "utf8")).toContain("tunda");
  });
});
