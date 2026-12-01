// runit apps adapter (PLAN/11 §3.1, §9): pm2 guard, load, foreign folders, remove.
import { afterAll, afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { pm2Present } from "@/server/system/apps.runit";
import { SERVICE_HEADER } from "@/server/system/service.script";
import { SystemError } from "@/server/system/system.types";
import {
  adapter,
  apps,
  dir,
  entry,
  failure,
  fds,
  installed,
  killRunsv,
  log,
  reaped,
  root,
  runsvdir,
  setup,
  site,
  snapshot,
  stops,
  stubSv,
  supervise,
  svdir,
  TIMING,
  teardown,
} from "./apps.runit.harness";
import { cleanShared, exe } from "./service.scripts.harness";

beforeEach(setup);
afterEach(teardown);
afterAll(cleanShared);

describe("pm2 guard", () => {
  const pm2 = (down: boolean) => {
    mkdirSync(join(svdir, "pm2"));
    if (down) writeFileSync(join(svdir, "pm2", "down"), "");
  };

  test("pm2Present: only a folder without down", () => {
    expect(pm2Present(svdir)).toBe(false);
    writeFileSync(join(svdir, "pm2"), "");
    expect(pm2Present(svdir)).toBe(false);
    rmSync(join(svdir, "pm2"));
    pm2(false);
    expect(pm2Present(svdir)).toBe(true);
    writeFileSync(join(svdir, "pm2", "down"), "");
    expect(pm2Present(svdir)).toBe(false);
  });

  test("pm2 up: start, restart and load (installed or not) write nothing; stop and remove work", async () => {
    pm2(false);
    const bare = snapshot(root);
    expect(await failure(adapter().load("blog"))).toMatchObject({ reason: "pm2_present" });
    expect(snapshot(root)).toEqual(bare);
    installed("down", "d");
    const before = snapshot(root);
    const a = adapter();
    for (const f of [() => a.control("blog", "start"), () => a.control("blog", "restart"), () => a.load("blog")])
      expect(await failure(f())).toMatchObject({ reason: "pm2_present" });
    expect([snapshot(root), log()]).toEqual([before, []]);
    supervise("run", "u");
    expect(await a.control("blog", "stop")).toMatchObject({ status: "stopped" });
    killRunsv(); // ends with the rename below
    rmSync(dir("supervise"), { recursive: true });
    expect(await a.remove("blog")).toBe(true);
  });

  test("pm2 with down: everything works", async () => {
    pm2(true);
    installed("down", "d");
    expect(await adapter().control("blog", "start")).toMatchObject({ status: "online" });
  });

  test("pm2 appearing during a restart: the site is not started again", async () => {
    installed();
    stubSv({ after: `mkdir "${svdir}/pm2"` });
    expect(await failure(adapter().control("blog", "restart"))).toMatchObject({ reason: "pm2_present" });
    expect(log().length).toBe(1);
  });
});

describe("refusal and supervisor (asked before a job)", () => {
  test("null when nothing is in the way, also for a site without a service", () => {
    expect(adapter().refusal("blog")).toBeNull();
    installed();
    expect(adapter().refusal("blog")).toBeNull();
  });

  test("foreign folder, no runsv, pm2, missing tool; nothing is run or written", () => {
    mkdirSync(join(svdir, "pm2"));
    expect([adapter().refusal("blog"), adapter().supervisor()]).toEqual(["pm2_present", "pm2_present"]);
    installed();
    killRunsv();
    const before = snapshot(root);
    expect(adapter().refusal("blog")).toBe("unsupervised");
    rmSync(join(root, "usr/bin/flock"));
    expect([adapter().refusal("blog"), adapter().supervisor()]).toEqual(["tools_missing", "tools_missing"]);
    expect(log()).toEqual([]);
    expect(before.length).toBe(snapshot(root).length + 1);
  });

  test("a folder that is not ours", () => {
    installed("run", "u", "#!/bin/sh\nexec mine\n");
    expect(adapter().refusal("blog")).toBe("foreign_service");
  });

  test("supervisor: runsvdir by its comm in /proc; a /proc that cannot be read is no reason to stop", () => {
    expect(adapter().supervisor()).toBe("no_runsvdir");
    for (const [pid, comm] of [
      ["11", "runsv"],
      ["12", "runsvdir"],
    ] as const) {
      mkdirSync(join(root, "proc", pid));
      writeFileSync(join(root, "proc", pid, "comm"), `${comm}\n`);
    }
    expect(adapter().supervisor()).toBeNull();
    rmSync(join(root, "proc"), { recursive: true });
    expect(adapter().supervisor()).toBeNull();
  });
});

describe("load", () => {
  test("fresh = a new process even without a change", async () => {
    runsvdir();
    const a = adapter();
    await a.load("blog");
    const before = log().length;
    expect(await a.load("blog", true)).toMatchObject({ status: "online" });
    expect(
      log()
        .slice(before)
        .map((l) => l.split(" ")[2]),
    ).toEqual(["force-stop", "start"]);
  });

  test("installs with down, waits for runsv, then starts; private files; env only in run", async () => {
    runsvdir();
    apps(entry({ env: { TOKEN: "it's $(s3cr3t)" } }));
    expect(await adapter().load("blog")).toMatchObject({ name: "blog", status: "online", restarts: 0 });
    expect(readFileSync(join(root, "down-at-start"), "utf8")).toBe("true");
    expect(existsSync(dir("down"))).toBe(false);
    for (const f of ["run", "finish", "reap", "log/run"]) expect(lstatSync(dir(f)).mode & 0o777).toBe(0o700);
    expect(lstatSync(dir()).mode & 0o777).toBe(0o700);
    expect(readFileSync(dir("run"), "utf8")).toContain("export TOKEN='it'\\''s $(s3cr3t)'");
    for (const f of ["finish", "reap", "log/run"]) expect(readFileSync(dir(f), "utf8")).not.toContain("s3cr3t");
    const logDir = join(root, "usr/var/log/sv/site-blog");
    expect(readFileSync(join(logDir, "config"), "utf8")).toBe("s1000000\nn10\n");
    expect(lstatSync(logDir).mode & 0o777).toBe(0o700);
    expect(log()).toEqual(["-w 10 start site-blog down=n"]);
  });

  test("again without a change keeps the process; a changed entry rewrites run and restarts", async () => {
    runsvdir();
    const a = adapter();
    await a.load("blog");
    await a.load("blog");
    expect(log().map((l) => l.split(" ")[2])).toEqual(["start", "start"]);
    apps(entry({ env: { A: "1" } }));
    expect(await a.load("blog")).toMatchObject({ status: "online" });
    expect(log().map((l) => l.split(" ")[2])).toEqual(["start", "start", "force-stop", "start"]);
    expect(readFileSync(dir("run"), "utf8")).toContain("export A='1'");
  });

  test("a changed entry whose stop fails: the files stay, so the next load still sees the change", async () => {
    runsvdir();
    const a = adapter({ ...TIMING, stateMs: 200 });
    await a.load("blog");
    const old = readFileSync(dir("run"), "utf8");
    apps(entry({ env: { A: "1" } }));
    stubSv({ rc: 111, works: false });
    expect((await failure(a.load("blog"))).message).toContain("force-stop");
    expect(readFileSync(dir("run"), "utf8")).toBe(old);
    stubSv();
    await adapter().load("blog");
    expect(readFileSync(dir("run"), "utf8")).toContain("export A='1'");
  });

  test("an env shebang and a Termux tool are resolved to absolute programs", async () => {
    runsvdir();
    exe(site("run"), "#!/usr/bin/env -S php -d x=1\n");
    apps(entry({ args: ["a b"] }));
    await adapter().load("blog");
    const run = readFileSync(dir("run"), "utf8").trimEnd().split("\n").at(-1);
    const bin = join(root, "usr/bin");
    expect(run).toBe(`exec '${bin}/setsid' '${bin}/php' '-d' 'x=1' '${site("run")}' 'a b'`);
  });

  test("no runsv within the wait: unsupervised, and what was installed is complete and down", async () => {
    const e = await failure(adapter({ ...TIMING, superviseMs: 50 }).load("blog"));
    expect(e).toMatchObject({ reason: "unsupervised" });
    expect([existsSync(dir("down")), existsSync(dir("run")), log()]).toEqual([true, true, []]);
    expect(existsSync(dir("unstarted"))).toBe(true); // a crash here: down for good, but nobody stopped it on purpose
    runsvdir(); // the next load continues from there
    expect(await adapter().load("blog")).toMatchObject({ status: "online" });
    expect(existsSync(dir("unstarted"))).toBe(false); // gone with the first start
    expect(await adapter().control("blog", "stop")).toMatchObject({ status: "stopped" });
    expect(existsSync(dir("unstarted"))).toBe(false); // an owner Stop never brings it back
  });

  test("runsv of an existing service gone: refused before anything is written", async () => {
    installed();
    killRunsv();
    const before = snapshot(root);
    expect(await failure(adapter().load("blog"))).toMatchObject({ reason: "unsupervised" });
    expect(snapshot(root)).toEqual(before);
  });

  test("a missing program is a SystemError without the env; nothing is installed", async () => {
    rmSync(site("run"));
    apps(entry({ env: { TOKEN: "s3cr3t" } }));
    const e = await failure(adapter().load("blog"));
    expect(e).toBeInstanceOf(SystemError);
    expect(Bun.inspect(e)).not.toContain("s3cr3t");
    expect(readdirSync(svdir)).toEqual([]);
  });
});

describe("foreign site-* folders (D6)", () => {
  test.each(["script", "no run", "header elsewhere", "symlink"])("%s: refused and untouched", async (kind) => {
    const mine = join(root, "mine");
    const target = kind === "symlink" ? mine : dir();
    mkdirSync(target, { recursive: true });
    if (kind === "symlink") {
      writeFileSync(join(mine, "run"), `#!/x/sh\n${SERVICE_HEADER}\n`);
      symlinkSync(mine, dir());
    } else if (kind === "script") writeFileSync(dir("run"), "#!/bin/sh\nexec mine\n");
    else if (kind === "header elsewhere") writeFileSync(dir("run"), `#!/bin/sh\nexec mine\n${SERVICE_HEADER}\n`);
    supervise("run", "u");
    const before = snapshot(root);
    const a = adapter();
    const calls = [
      () => a.control("blog", "start"),
      () => a.control("blog", "stop"),
      () => a.control("blog", "restart"),
      () => a.load("blog"),
      () => a.remove("blog"),
    ];
    for (const f of calls) expect(await failure(f())).toMatchObject({ reason: "foreign_service" });
    expect([snapshot(root), log()]).toEqual([before, []]);
  });
});

describe("remove", () => {
  test("down, force-stop, rename away, sv exit, delete; the logs stay", async () => {
    installed();
    const seen: string[] = [];
    const t = setInterval(() => {
      const gone = join(svdir, ".site-blog.removed");
      if (!existsSync(gone)) return;
      seen.push("renamed");
      if (log().some((l) => l.startsWith("-w 10 exit") && l.includes(gone)) && fds.has("site-blog")) killRunsv();
    }, 5);
    stops.push(() => clearInterval(t));
    expect(await adapter().remove("blog")).toBe(true);
    expect(log().map((l) => l.split(" ").slice(2).join(" "))).toEqual([
      "force-stop site-blog down=y",
      `exit ${join(svdir, ".site-blog.removed")} down=n`,
    ]);
    expect([readdirSync(svdir), seen.length > 0]).toEqual([[], true]);
    expect(await adapter().remove("blog")).toBe(false);
  });

  test("a survivor of reap: error, the folder stays; then cwd comes from the folder, without apps.json (H2)", async () => {
    installed("down", "d");
    writeFileSync(join(root, "sites", "apps.json"), "broken");
    writeFileSync(dir("reap.rc"), "1\n");
    expect((await failure(adapter().remove("blog"))).message).toContain("still running");
    expect([existsSync(dir("run")), existsSync(dir("down"))]).toEqual([true, true]);
    rmSync(dir("reap.rc"));
    killRunsv();
    rmSync(dir("supervise"), { recursive: true });
    expect(await adapter().remove("blog")).toBe(true);
    expect(reaped()).toEqual([site(), site()]);
  });

  test("a .removed folder under a live runsv is never deleted: refused before anything, once it ended it goes (L3)", async () => {
    installed();
    const gone = join(svdir, ".site-blog.removed");
    mkdirSync(gone);
    supervise("down", "d", gone);
    const e = await failure(adapter({ ...TIMING, stateMs: 100 }).remove("blog"));
    expect(e.message).toContain("earlier remove");
    expect([existsSync(join(gone, "supervise")), existsSync(dir("down"))]).toEqual([true, false]);
    killRunsv(".site-blog.removed");
    killRunsv();
    rmSync(dir("supervise"), { recursive: true });
    expect(await adapter().remove("blog")).toBe(true);
    expect(readdirSync(svdir)).toEqual([]);
  });

  test("needs no readable apps.json; a runsv that does not end keeps only the dot folder", async () => {
    installed();
    writeFileSync(join(root, "sites", "apps.json"), "broken");
    expect(await adapter({ ...TIMING, stateMs: 150 }).remove("blog")).toBe(true);
    expect(readdirSync(svdir)).toEqual([".site-blog.removed"]);
  });

  test("runsv gone (an orphan may still serve) or a failed stop: refused, the folder stays", async () => {
    installed();
    killRunsv();
    const before = snapshot(svdir);
    expect(await failure(adapter().remove("blog"))).toMatchObject({ reason: "unsupervised" });
    expect(snapshot(svdir)).toEqual(before);
    installed();
    stubSv({ rc: 111, works: false });
    await failure(adapter({ ...TIMING, stateMs: 100 }).remove("blog"));
    expect(existsSync(dir("run"))).toBe(true);
  });

  test("a folder no runsv ever saw is deleted without sv; a leftover .removed is replaced", async () => {
    mkdirSync(dir(), { recursive: true });
    writeFileSync(dir("run"), `#!/x/sh\n${SERVICE_HEADER}\n`);
    writeFileSync(dir("reap"), "exit 0\n");
    mkdirSync(join(svdir, ".site-blog.removed", "old"), { recursive: true });
    chmodSync(svdir, 0o700);
    expect(await adapter().remove("blog")).toBe(true);
    expect([readdirSync(svdir), log()]).toEqual([[], []]);
  });
});
