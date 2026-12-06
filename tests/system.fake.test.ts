import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createTelegramClient } from "@/server/alerts/telegram.client";
import { fetchKeyList } from "@/server/ssh/ssh.keys.fetch";
import { parseKeyList } from "@/server/ssh/ssh.keys.parse";
import { FAKE_S3_DIR } from "@/server/system/external.fake";
import { parseSiteEntries } from "@/server/system/service.script";
import { createFakeSystem, FAKE_DNS_ZONE, FAKE_SCENARIO_FILE, type FakeOptions } from "@/server/system/system.fake";
import { DnsRecordExistsError, DnsWrongZoneError } from "@/server/system/system.types";

const root = mkdtempSync(join(tmpdir(), "panel-fake-test-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));
let n = 0;
const fake = (opts: FakeOptions = {}) => createFakeSystem({ home: join(root, `h${n++}`), ...opts });

describe("default fake (Android-like data)", () => {
  test("apps: cpu null, cwd in sandbox, glibc app, app without binary, crash loop", async () => {
    const sys = fake();
    const procs = await sys.apps.procs();
    const by = (name: string) => procs.find((p) => p.name === name);
    expect(procs.every((p) => p.cpu === null)).toBe(true);
    expect(by("kasir-lama")).toMatchObject({ status: "launching", pid: null });
    const grun = by("makuro-solusi");
    expect(grun?.execPath?.endsWith("/bin/grun")).toBe(true);
    expect(grun?.cwd?.startsWith(sys.home)).toBe(true);
    expect(existsSync(join(grun?.cwd ?? "", "app"))).toBe(true);
    expect(existsSync(by("demo-api")?.execPath ?? "")).toBe(false);
    expect((await sys.apps.list()).find((a) => a.name === "makuro-solusi")).not.toHaveProperty("cwd");
  });

  test("device load is Android-like, a domain fails, postgres up", async () => {
    const sys = fake();
    expect((await sys.device.read()).load).toEqual([20.87, 20.73, 20.01]);
    expect((await sys.cloudflared.probe("old.contoh.test")).status).toBe(502);
    expect(await sys.postgres.serverVersion()).toBe("18.7");
  });

  test("supervise mirrors runit state; panelPid fakes supervise/pid", async () => {
    const sys = fake({ panelPid: process.pid });
    const panel = await sys.runit.supervise("panel");
    expect(panel).toMatchObject({ state: "run", pid: process.pid });
    expect(panel?.uptimeSec).toBeGreaterThanOrEqual(3 * 3600);
    expect(await sys.runit.supervise("crond")).toEqual({ state: "down", pid: null });
    expect(await sys.runit.supervise("nope")).toBeNull();
    expect((await sys.runit.list()).find((s) => s.name === "crond")?.downSec).toEqual(expect.any(Number));
  });
});

describe("demo-ready fake (W9)", () => {
  test("ports of online sites accept TCP and answer HTTP; stopping closes them", async () => {
    const sys = fake();
    expect(await sys.net.isListening(3006)).toBe(true); // adminneo online
    expect(await sys.net.httpStatus(3006, "/")).toBe(200);
    expect(await sys.net.isListening(3008)).toBe(false); // kasir-lama crash loops
    await sys.apps.control("adminneo", "stop");
    expect(await sys.net.isListening(3006)).toBe(false);
    await sys.apps.control("adminneo", "start");
    expect(await sys.net.isListening(3006)).toBe(true);
  });

  test("a managed site started from apps.json listens on its .env PORT (deploy health check passes)", async () => {
    const sys = fake();
    const sites = join(sys.home, "sites");
    const dir = join(sites, "kedai");
    mkdirSync(dir);
    writeFileSync(join(dir, ".env"), "TZ=Asia/Jakarta\nPORT=3012\n");
    writeFileSync(join(sites, "apps.json"), JSON.stringify([{ name: "kedai", cwd: dir, script: "./run" }]));
    expect(await sys.net.isListening(3012)).toBe(false);
    const a = await sys.apps.load("kedai");
    expect(a).toMatchObject({ name: "kedai", status: "online", port: null });
    expect(await sys.net.isListening(3012)).toBe(true);
    expect((await sys.apps.procs()).find((p) => p.name === "kedai")).not.toHaveProperty("listen");
  });

  test("runnable apps.json entries are online at start (runit boot); missing binaries are not", async () => {
    const home = join(root, `h${n++}`);
    const sites = join(home, "sites");
    for (const name of ["toko", "kosong"]) mkdirSync(join(sites, name), { recursive: true });
    writeFileSync(join(sites, "toko", "run"), "#!/bin/sh\n");
    writeFileSync(join(sites, "toko", ".env"), "PORT=3010\n");
    const entries = ["toko", "kosong"].map((name) => ({ name, cwd: join(sites, name), script: "./run" }));
    writeFileSync(join(sites, "apps.json"), JSON.stringify(entries));
    const sys = createFakeSystem({ home });
    const names = (await sys.apps.list()).map((a) => a.name);
    expect(names).toContain("toko");
    expect(names).not.toContain("kosong");
    expect(await sys.net.isListening(3010)).toBe(true);
  });

  test("scenario file overrides battery and databases; a broken one throws with the path", async () => {
    const home = join(root, `h${n++}`);
    mkdirSync(home);
    const databases = [{ name: "toko_kopi", owner: "toko_kopi", sizeBytes: 1 }];
    writeFileSync(join(home, FAKE_SCENARIO_FILE), JSON.stringify({ battery: { percent: 22 }, databases }));
    const sys = createFakeSystem({ home });
    expect((await sys.device.read()).battery).toMatchObject({ percent: 22, charging: false, status: "discharging" });
    expect(await sys.postgres.listDatabases()).toEqual(databases);
    writeFileSync(join(home, FAKE_SCENARIO_FILE), "{");
    expect(() => createFakeSystem({ home })).toThrow(FAKE_SCENARIO_FILE);
  });
});

describe("integration scenarios (PLAN/06 §8)", () => {
  const text = (home: string) => {
    const f = join(home, "sites", "apps.json");
    return existsSync(f) ? readFileSync(f, "utf8") : null;
  };

  test("ready and poco list the demo sites (mode 600), poco has a cert; broken_apps does not parse; no_sites_dir has none", () => {
    for (const integration of ["ready", "poco"] as const) {
      const { home } = fake({ integration });
      expect(parseSiteEntries(text(home)).map((e) => e.name)).toEqual([
        "adminneo",
        "demo-api",
        "kasir-lama",
        "makuro-solusi",
      ]);
      expect(statSync(join(home, "sites", "apps.json")).mode & 0o777).toBe(0o600);
      for (const tool of ["grun", "php"]) expect(existsSync(join(home, "usr", "bin", tool))).toBe(true);
      expect(existsSync(join(home, ".cloudflared", "cert.pem"))).toBe(integration === "poco");
    }
    expect(() => parseSiteEntries(text(fake({ integration: "broken_apps" }).home))).toThrow("not valid JSON");
    expect(existsSync(join(fake({ integration: "no_sites_dir" }).home, "sites"))).toBe(false);
  });

  test("the scenario file wins over the option; existing files are kept on the next start", () => {
    const home = join(root, `h${n++}`);
    mkdirSync(home);
    writeFileSync(join(home, FAKE_SCENARIO_FILE), JSON.stringify({ integration: "poco" }));
    createFakeSystem({ home, integration: "broken_apps" });
    expect(text(home)).toContain("makuro-solusi");
    writeFileSync(join(home, "sites", "apps.json"), "[]\n");
    createFakeSystem({ home });
    expect(text(home)).toBe("[]\n");
    writeFileSync(join(home, FAKE_SCENARIO_FILE), JSON.stringify({ integration: "nope" }));
    expect(() => createFakeSystem({ home })).toThrow(/unknown integration "nope"/);
  });

  test("control(start, removeDown) deletes the sandbox down file; plain start keeps it", async () => {
    const sys = fake();
    const dir = join(sys.home, "usr", "var", "service", "postgres");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "down"), "");
    await sys.runit.control("postgres", "stop");
    await sys.runit.control("postgres", "start");
    expect(existsSync(join(dir, "down"))).toBe(true);
    await sys.runit.control("postgres", "stop");
    expect((await sys.runit.control("postgres", "start", { removeDown: true }))?.state).toBe("run");
    expect(existsSync(join(dir, "down"))).toBe(false);
  });

  test("sites.dir: load reads the apps.json of the current setting", async () => {
    let dir: string | null = null;
    const sys = fake({ sitesDir: () => dir });
    expect(await sys.apps.load("lain")).toBeNull();
    dir = "~/other";
    mkdirSync(join(sys.home, "other"));
    writeFileSync(join(sys.home, "other", "apps.json"), JSON.stringify([{ name: "lain", cwd: root, script: "./run" }]));
    expect(await sys.apps.load("lain")).toMatchObject({ name: "lain", status: "online" });
  });
});

describe("fake cloudflared route dns", () => {
  test("hostname in the cert zone: created, then already configured; outside it → DnsWrongZoneError", async () => {
    const sys = fake();
    const host = `blog.${FAKE_DNS_ZONE}`;
    expect(await sys.cloudflared.routeDns("t1", host)).toEqual({ created: true });
    expect(await sys.cloudflared.routeDns("t1", host)).toEqual({ created: false });
    const err = await sys.cloudflared.routeDns("t1", "blog.lain.test").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(DnsWrongZoneError);
    expect((err as DnsWrongZoneError).fqdn).toBe(`blog.lain.test.${FAKE_DNS_ZONE}`);
  });

  test("record of another tunnel → DnsRecordExistsError; overwrite moves it, then it is ours", async () => {
    const sys = fake();
    const host = `panel.${FAKE_DNS_ZONE}`;
    await sys.cloudflared.routeDns("lama", host);
    const err = await sys.cloudflared.routeDns("baru", host).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(DnsRecordExistsError);
    expect(await sys.cloudflared.routeDns("baru", host, { overwrite: true })).toEqual({ created: true });
    expect(await sys.cloudflared.routeDns("baru", host)).toEqual({ created: false });
    expect(await sys.cloudflared.routeDns("lama", host).catch((e: unknown) => e)).toBeInstanceOf(DnsRecordExistsError);
  });
});

describe("offline clients (D-W9-4)", () => {
  const target = {
    endpoint: "https://s3.contoh.test/",
    bucket: "b",
    region: "auto",
    accessKeyId: "k",
    secretAccessKey: "s",
  };

  test("only the offline fake has them; tests' plain fake keeps real clients", () => {
    expect(fake().offline).toBeUndefined();
    expect(fake({ offline: true }).offline).toBeDefined();
  });

  test("fake S3: write → stat → file → presign → delete under the sandbox; keys cannot leave the bucket", async () => {
    const sys = fake({ offline: true });
    const s3 = sys.offline?.s3(target);
    if (!s3) throw new Error("offline s3 missing");
    expect(await s3.write("p/2026/x.dump", new TextEncoder().encode("PGDMP demo"))).toBe(10);
    expect(await s3.stat("p/2026/x.dump")).toEqual({ size: 10 });
    expect(existsSync(join(sys.home, FAKE_S3_DIR, "b", "p", "2026", "x.dump"))).toBe(true);
    expect(await s3.file("p/2026/x.dump").text()).toBe("PGDMP demo");
    expect(s3.presign("p/2026/x.dump", { expiresIn: 900, method: "GET" })).toBe(
      "https://s3.contoh.test/b/p/2026/x.dump?X-Amz-Expires=900&fake=1",
    );
    await s3.delete("p/2026/x.dump");
    await expect(s3.stat("p/2026/x.dump")).rejects.toMatchObject({ code: "NoSuchKey" });
    expect(() => s3.file("../../escape")).toThrow("leaves the bucket");
  });

  test("fake key-list fetch: any https URL answers a demo key list, no network; the add flow accepts it", async () => {
    const off = fake({ offline: true }).offline;
    if (!off) throw new Error("offline clients missing");
    const text = await fetchKeyList(off.keysFetch, "https://github.com/someone.keys");
    expect(parseKeyList(text).map((k) => k.type)).toEqual(["ssh-rsa"]);
  });

  test("fake Telegram answers sendMessage and getUpdates without a network call; fake DNS verifies", async () => {
    const off = fake({ offline: true }).offline;
    if (!off) throw new Error("offline clients missing");
    const tg = createTelegramClient({ token: "123:abc", fetch: off.telegramFetch }); // test-only token
    expect(await tg.sendMessage("100200300", "halo")).toBe("100200300");
    expect(await tg.listChats()).toEqual([{ id: "100200300", title: "Demo Panel", type: "private" }]);
    expect(await off.dns.verify()).toEqual({ ok: true, message: "fake DNS provider" });
    expect(await off.dns.ensureTunnelCname("a.contoh.test", "t1")).toMatchObject({ created: true });
  });
});

describe("fake postgres + archive", () => {
  test("dump → verify → restore into a new database → drop", async () => {
    const sys = fake();
    const file = join(sys.home, "solusi.dump");
    await sys.postgres.dump("solusi", file);
    await sys.postgres.verifyDump(file);
    expect(await sys.postgres.restoreInto(file, "restore_solusi", "solusi")).toEqual({ tableCount: 3 });
    expect((await sys.postgres.listDatabases()).map((d) => d.name)).toContain("restore_solusi");
    await sys.postgres.dropDatabase("restore_solusi");
    expect((await sys.postgres.listDatabases()).map((d) => d.name)).not.toContain("restore_solusi");
    writeFileSync(join(sys.home, "bad.dump"), "nope");
    await expect(sys.postgres.verifyDump(join(sys.home, "bad.dump"))).rejects.toThrow("not a dump");
    await sys.postgres.dumpGlobals(join(sys.home, "globals.sql"));
    expect(existsSync(join(sys.home, "globals.sql"))).toBe(true);
  });

  test("archive uses the host tar", async () => {
    const sys = fake();
    const file = join(sys.home, "sites.tgz");
    expect(await sys.archive.create(file, join(sys.home, "sites"), ["apps.json"])).toEqual({ warning: null });
    await sys.archive.list(file);
  });
});

describe("temp sandbox HOME", () => {
  test("a fake without `home` removes its temp dir when the process exits", () => {
    const script = `import { createFakeSystem } from "${join(import.meta.dir, "../src/server/system/system.fake")}"; console.log(createFakeSystem().home);`;
    const out = Bun.spawnSync(["bun", "-e", script], { cwd: join(import.meta.dir, "..") });
    const home = out.stdout.toString().trim();
    expect(home).toContain("panel-fake-home-");
    expect(existsSync(home)).toBe(false);
  });
});
