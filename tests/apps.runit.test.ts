// runit apps adapter (PLAN/11 §4, §9): status table and controls.
import { afterAll, afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { portFromArgs, portOf } from "@/server/system/app.port";
import { wantUpFromStatus } from "@/server/system/runit.termux";
import { SiteRefusedError, SystemError } from "@/server/system/system.types";
import {
  adapter,
  apps,
  dir,
  entry,
  failure,
  installed,
  killRunsv,
  log,
  PID,
  reaped,
  root,
  setup,
  site,
  snapshot,
  statusBytes,
  stubSv,
  supervise,
  svdir,
  TIMING,
  teardown,
} from "./apps.runit.harness";
import { cleanShared } from "./service.scripts.harness";

beforeEach(setup);
afterEach(teardown);
afterAll(cleanShared);

describe("status", () => {
  test.each([
    ["run", "u", "online", PID],
    ["run", "d", "online", PID],
    ["finish", "u", "launching", null],
    ["finish", "d", "launching", null],
    ["down", "u", "launching", null],
    ["down", "d", "stopped", null],
  ] as const)("%s, want %s: %s", async (state, want, status, pid) => {
    installed(state, want);
    expect(await adapter().list()).toMatchObject([{ name: "blog", status, pid }]);
  });

  test("runsv gone: unknown, not an error; never supervised: unknown; no folder: absent; foreign folder: unknown", async () => {
    expect(await adapter().list()).toEqual([]);
    installed();
    killRunsv();
    expect(await adapter().list()).toMatchObject([{ status: "unknown", pid: null, uptimeSec: null }]);
    rmSync(dir("supervise"), { recursive: true });
    expect(await adapter().list()).toMatchObject([{ status: "unknown" }]);
    supervise("run", "u");
    writeFileSync(dir("run"), "#!/bin/sh\nexec mine\n");
    expect(await adapter().list()).toMatchObject([{ status: "unknown", pid: null, restarts: 0 }]);
  });

  test("procs: memory, restarts, uptime, port, paths; no sv is spawned", async () => {
    installed();
    apps(entry({ script: "php", args: ["-S", "127.0.0.1:8080", "x y"], env: { TOKEN: "s3cr3t" } }));
    mkdirSync(join(root, "proc", String(PID)));
    writeFileSync(join(root, "proc", String(PID), "status"), "Name:\tphp\nVmRSS:\t   51200 kB\n");
    writeFileSync(dir("exits"), "7\n");
    const [p] = await adapter().procs();
    expect(p).toMatchObject({ memoryMb: 50, cpu: null, restarts: 7, port: 8080, module: false, cwd: site() });
    expect(p).toMatchObject({ execPath: join(root, "usr/bin/php"), args: ["-S", "127.0.0.1:8080", "x y"] });
    expect(p?.outLog).toBe(join(root, "usr/var/log/sv/site-blog/current"));
    expect(p?.uptimeSec).toBeGreaterThanOrEqual(100);
    expect(Math.abs(Date.now() - 100_000 - (p?.startedAtMs ?? 0))).toBeLessThan(5000);
    expect(JSON.stringify(await adapter().procs())).not.toContain("s3cr3t");
    expect(Object.keys((await adapter().list())[0] ?? {})).not.toContain("args");
    writeFileSync(dir("exits"), "x\n");
    expect((await adapter().list())[0]?.restarts).toBe(0);
    expect(log()).toEqual([]);
  });

  test("a bad entry makes that site unknown, the others and the list stay; no value is shown (M7)", async () => {
    installed();
    const other = join(svdir, "site-other");
    mkdirSync(other);
    writeFileSync(join(other, "run"), readFileSync(dir("run")));
    supervise("run", "u", other);
    for (const bad of [entry({ watch: "s3cr3t" }), entry({ env: { A: 1 } }), { name: "blog" }]) {
      apps(bad, entry({ name: "other" }), { name: "../x" }, 7);
      const list = await adapter().list();
      expect(list.map((a) => [a.name, a.status])).toEqual([
        ["blog", "unknown"],
        ["other", "online"],
      ]);
      expect((await failure(adapter().load("", "blog"))).message).not.toContain("s3cr3t");
    }
    apps(entry(), entry(), entry({ name: "other" }));
    expect((await adapter().list()).map((a) => a.status)).toEqual(["unknown", "online"]);
  });

  test("an unreadable file: the sites are listed from their folders with their real state", async () => {
    installed();
    for (const text of ["broken s3cr3t", "{}"]) {
      writeFileSync(join(root, "sites", "apps.json"), text);
      expect(await adapter().procs()).toMatchObject([{ name: "blog", status: "online", pid: PID, cwd: site() }]);
      const e = await failure(adapter().load("", "blog"));
      expect([e instanceof SystemError, Bun.inspect(e).includes("s3cr3t")]).toEqual([true, false]);
    }
  });

  test("a site whose files cannot be read is unknown, not an error (M7)", async () => {
    installed();
    mkdirSync(dir("exits"));
    expect(await adapter().list()).toMatchObject([{ name: "blog", status: "unknown" }]);
  });

  test("wantUp and ports", () => {
    const want = (c: string) => wantUpFromStatus(statusBytes(c));
    expect([want("u"), want("d"), want("x"), want("?")]).toEqual([true, false, false, undefined]);
    expect(wantUpFromStatus(Buffer.alloc(18))).toBeUndefined();
    expect([portOf("3000"), portOf(0), portOf(65536), portOf("x")]).toEqual([3000, null, null, null]);
    expect(portFromArgs(["--port=3000"])).toBe(3000);
    expect(portFromArgs(["-p", "80"])).toBe(80);
    expect(portFromArgs(["-S", "[::1]:8080"])).toBe(8080);
    expect(portFromArgs(["run", "--port"])).toBeNull();
  });
});

describe("control", () => {
  test("stop writes down before force-stop, so it survives a reboot; start removes it and resets exits/backoff", async () => {
    installed();
    expect(await adapter().control("blog", "stop")).toMatchObject({ status: "stopped" });
    expect(existsSync(dir("down"))).toBe(true);
    writeFileSync(dir("exits"), "5\n");
    writeFileSync(dir("backoff"), "1 5\n");
    expect(await adapter().control("blog", "start")).toMatchObject({ status: "online", restarts: 0 });
    expect([existsSync(dir("down")), existsSync(dir("backoff"))]).toEqual([false, false]);
    expect(log()).toEqual(["-w 10 force-stop site-blog down=y", "-w 10 start site-blog down=n"]);
  });

  test("restart = force-stop then start: a new process, no crash counted, no down file in between", async () => {
    installed();
    expect(await adapter().control("blog", "restart")).toMatchObject({ status: "online", pid: PID + 1 });
    expect(log()).toEqual(["-w 10 force-stop site-blog down=n", "-w 10 start site-blog down=n"]);
  });

  test("start keeps a running process and ends a back-off wait first", async () => {
    installed();
    await adapter().control("blog", "start");
    expect(log()).toEqual(["-w 10 start site-blog down=n"]);
    supervise("finish", "u");
    expect(await adapter().control("blog", "start")).toMatchObject({ status: "online" });
    expect(
      log()
        .slice(1)
        .map((l) => l.split(" ")[2]),
    ).toEqual(["force-stop", "start"]);
  });

  test("rc 111 with the state reached later is success", async () => {
    installed();
    stubSv({ rc: 111, delay: 0.3 });
    supervise("finish", "d");
    expect(await adapter().control("blog", "stop")).toMatchObject({ status: "stopped" });
    await Bun.sleep(400); // the stub's delayed copy of the stop is complete
    supervise("run", "u");
    expect(await adapter().control("blog", "restart")).toMatchObject({ status: "online" });
  });

  test("rc 0 without the state, or rc 111 that stays wrong, is an error naming both", async () => {
    for (const rc of [0, 111]) {
      installed();
      stubSv({ rc, works: false });
      const e = await failure(adapter({ ...TIMING, stateMs: 100 }).control("blog", "stop"));
      expect(e).toBeInstanceOf(SystemError);
      expect(e).not.toBeInstanceOf(SiteRefusedError);
      expect(e.message).toBe(`sv force-stop site-blog exited ${rc}, the service is run (want up: true)`);
    }
  });

  test.each(["start", "stop", "restart"] as const)("unsupervised: %s is refused, nothing changes", async (action) => {
    installed();
    killRunsv();
    const before = snapshot(svdir);
    const e = await failure(adapter().control("blog", action));
    expect([e instanceof SiteRefusedError, (e as SiteRefusedError).reason]).toEqual([true, "unsupervised"]);
    expect([snapshot(svdir), log()]).toEqual([before, []]);
  });

  test("stop needs only the folder: no entry, a broken entry or a broken file (M8)", async () => {
    for (const text of ["[]", JSON.stringify([entry({ watch: 1 })]), "broken"]) {
      installed();
      rmSync(dir("down"), { force: true });
      writeFileSync(join(root, "sites", "apps.json"), text);
      expect(await adapter().control("blog", "stop")).toMatchObject({ name: "blog", status: "stopped" });
      expect(existsSync(dir("down"))).toBe(true);
    }
  });

  test("stop reaps what a dead runsv left, with the site's cwd; a survivor is an error (H2)", async () => {
    installed("down", "d");
    expect(await adapter().control("blog", "stop")).toMatchObject({ status: "stopped" });
    expect(reaped()).toEqual([site()]);
    writeFileSync(dir("reap.rc"), "1\n");
    const e = await failure(adapter().control("blog", "stop"));
    expect(e).toBeInstanceOf(SystemError);
    expect(e.message).toContain("still running");
    rmSync(dir("reap.rc"));
    rmSync(site(), { recursive: true }); // the folder of a deleted site: the app itself can still be proven
    await adapter().control("blog", "stop");
    expect(reaped().at(-1)).toBe(dir());
  });

  test("stop waits for a run that holds the lock (H2)", async () => {
    installed("down", "d");
    const script = `exec 9> '${dir("lock")}'; '${root}/usr/bin/flock' -w 5 9; echo locked; sleep 0.5; echo run >> '${root}/reaped'`;
    const holder = Bun.spawn(["/bin/sh", "-c", script], { stdout: "pipe" });
    const r = holder.stdout.getReader();
    await r.read();
    await adapter().control("blog", "stop");
    expect(reaped()).toEqual(["run", site()]);
    await holder.exited;
  });

  test("start: runsv wants it up = started, whatever the app does; a crash loop is launching (M6)", async () => {
    for (const to of ["finish", "down"] as const) {
      installed("down", "d");
      stubSv({ to, rc: 1 });
      expect(await adapter().control("blog", "start")).toMatchObject({ status: "launching" });
    }
  });

  test("changes of one site run one after the other, of two sites side by side, also after a failure (M10)", async () => {
    installed();
    const other = join(svdir, "site-other");
    mkdirSync(other);
    for (const f of ["run", "reap", "cwd"]) writeFileSync(join(other, f), readFileSync(dir(f)));
    supervise("run", "u", other);
    stubSv({ delay: 0.3 });
    const a = adapter();
    const bad = failure(a.load("", "blog").then(() => Promise.reject(new Error("loaded"))));
    rmSync(site("run"));
    const all = [a.control("blog", "stop"), a.control("blog", "start"), a.remove("other")];
    const [stopped, started] = await Promise.all([all[0], all[1], bad]);
    expect([stopped, started]).toMatchObject([{ status: "stopped" }, { status: "online" }]);
    await all[2];
    const blog = log().filter((l) => l.includes("site-blog"));
    expect(blog.map((l) => l.split(" ")[2])).toEqual(["force-stop", "start"]);
    expect(log().findIndex((l) => l.includes("site-other"))).toBeLessThan(
      log().findIndex((l) => l.includes("start site-blog")),
    );
    expect(existsSync(dir("down"))).toBe(false);
  });

  test("any failure of a read or a change is a SystemError that names the site (M9)", async () => {
    installed();
    mkdirSync(dir("exits"));
    const started = await failure(adapter().control("blog", "start"));
    rmSync(dir("exits"), { recursive: true });
    mkdirSync(join(root, "usr/var/log/sv/site-blog/current"), { recursive: true });
    const read = await failure(adapter().readLog("blog", "out", 1));
    rmSync(join(root, "usr/bin/sv"));
    const stopped = await failure(adapter().control("blog", "stop"));
    for (const e of [started, read, stopped]) {
      expect(e).toBeInstanceOf(SystemError);
      expect(e.message).toContain("site-blog");
    }
    rmSync(svdir, { recursive: true });
    writeFileSync(join(root, "sites", "apps.json"), "broken");
    expect(await failure(adapter().list())).toBeInstanceOf(SystemError);
  });

  test("runsv killed while sv works: unsupervised, never success", async () => {
    installed();
    stubSv({ works: false, rc: 1 });
    const p = failure(adapter({ ...TIMING, stateMs: 200 }).control("blog", "stop"));
    await Bun.sleep(30);
    killRunsv();
    expect(await p).toMatchObject({ reason: "unsupervised" });
  });

  test("unknown apps and path-like names: null / false, nothing touched", async () => {
    installed();
    for (const name of ["nope", "..", "../panel", "blog/log", "Blog", "", "b"]) {
      const a = adapter();
      expect(await a.control(name, "stop")).toBeNull();
      expect(await a.readLog(name, "out", 5)).toBeNull();
      expect(await a.load("", name)).toBeNull();
      expect(await a.remove(name)).toBe(false);
    }
    expect(log()).toEqual([]);
  });

  test("readLog reads the one combined log", async () => {
    installed();
    expect(await adapter().readLog("blog", "out", 5)).toEqual([]);
    mkdirSync(join(root, "usr/var/log/sv/site-blog"), { recursive: true });
    writeFileSync(join(root, "usr/var/log/sv/site-blog/current"), "a\nb\nc\n");
    expect(await adapter().readLog("blog", "err", 2)).toEqual(["b", "c"]);
  });
});
