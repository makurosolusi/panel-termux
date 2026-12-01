// The generated site service scripts under real runit (runsvdir, runsv, sv, svlogd). Skipped unless RUNIT_BIN or
// runsvdir in PATH. On macOS /proc, flock and setsid are stand-ins (see runit.real.harness.ts): this proves the scripts'
// logic against real runit and real signals, not Android's /proc, util-linux or the phone killer. Each test has its
// own world and runs beside the others.
import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createRunitApps } from "@/server/system/apps.runit";
import { createTermuxRunit } from "@/server/system/runit.termux";
import { cleanPfs, type RealWorld, realWorld, runitBin, SKIP_MESSAGE, until } from "./runit.real.harness";
import { cleanShared } from "./service.scripts.harness";

const enabled = runitBin() !== null;
if (!enabled) console.warn(SKIP_MESSAGE);
afterAll(() => {
  cleanShared();
  cleanPfs();
});

/** One concurrent test in its own world; at the end the app was never running twice at any sample (one copy always). */
/** Per scenario: the whole suite runs beside the others, and a loaded machine stretches every wait. */
const LOAD_TIMEOUT_MS = 30_000;

function scenario(
  name: string,
  opts: Parameters<typeof realWorld>[0],
  appEnv: Record<string, string>,
  f: (w: RealWorld) => Promise<void>,
  timeoutMs = LOAD_TIMEOUT_MS,
) {
  test.concurrent.skipIf(!enabled)(
    name,
    async () => {
      const w = realWorld(opts);
      w.install(appEnv);
      try {
        await f(w);
        expect(w.maxCopies()).toBeLessThanOrEqual(1);
      } finally {
        await w.cleanup();
      }
    },
    timeoutMs,
  );
}
/** The app of runsv runs (it wrote its own pid) and is the only copy. */
const up = async (w: RealWorld) => {
  await until(
    () => w.appPid() > 0 && w.starts().includes(w.appPid()) && w.copies().length === 1,
    8000,
    "the app running",
  );
  return w.appPid();
};
/** The app runs under a new pid, not `old`, `old` is gone and one copy is left. */
const replaced = async (w: RealWorld, old: number) => {
  await until(
    () => w.appPid() > 0 && w.appPid() !== old && w.starts().includes(w.appPid()) && !w.alive(old),
    12000,
    "a new app, the old one gone",
  );
  await until(() => w.copies().length === 1, 3000, "exactly one copy");
};
const down = async (w: RealWorld) =>
  expect((await w.svRun("-w", "5", "d", "site-blog")).out).toContain("down: site-blog");

describe("real runit: generated scripts", () => {
  scenario(
    "start: the app is the supervised pid, recorded for reap, its output in the svlogd file",
    {},
    {},
    async (w) => {
      w.runsvdir();
      const pid = await up(w);
      expect(w.read("proc")).toMatch(new RegExp(`^${pid} \\d+\\n`));
      expect(w.starts()).toEqual([pid]);
      expect((await w.svRun("status", "site-blog")).out).toContain(`run: site-blog: (pid ${pid})`);
      await until(() => w.runLog().includes("app up"), 5000, "the app's output in the log");
    },
  );

  scenario("app killed: finish backs off, runsv starts a new run, the old pid is gone", {}, {}, async (w) => {
    w.runsvdir();
    const old = await up(w);
    w.signal(old, "SIGKILL");
    await replaced(w, old);
    expect(w.read("exits").trim()).toBe("1");
    expect(w.runLog()).toContain("restarting in 1s");
  });

  scenario("runsv killed: the new runsv's run reaps the orphan app and starts one copy", {}, {}, async (w) => {
    w.runsvdir();
    const old = await up(w);
    expect(w.runsv()).toHaveLength(1);
    await w.killRunsv();
    expect(w.alive(old)).toBe(true); // an orphan now
    await replaced(w, old);
    await until(() => w.runLog().includes(`killing orphan ${old}`), 3000, "reap's report");
  });

  scenario("runsvdir and every runsv killed, then runsvdir restarted: the orphan is reaped", {}, {}, async (w) => {
    const first = w.runsvdir();
    const old = await up(w);
    first.kill("SIGKILL"); // Bun's handle: only our runsvdir
    await first.exited;
    await w.killRunsv();
    expect(w.copies()).toEqual([old]);
    w.runsvdir();
    await replaced(w, old);
  });

  scenario(
    "a TERM-ignoring orphan gets KILL, and the replacement starts only after it is gone",
    {},
    { APP_IGNORE_TERM: "1" },
    async (w) => {
      w.runsvdir();
      const old = await up(w);
      await w.killRunsv();
      await replaced(w, old);
      await until(() => w.runLog().includes(`orphan ${old} ignored TERM, KILL`), 3000, "the KILL report");
    },
  );

  scenario(
    "overlapping runs: a second run reaps the first one's app, the service ends with one copy",
    {},
    {},
    async (w) => {
      w.runsvdir();
      const old = await up(w);
      // a rogue run beside runsv's: it takes the lock, reaps the app of the first and becomes the app itself
      const rogue = Bun.spawn([join(w.bin, "sh"), "./run"], { cwd: w.dir, stdout: "ignore", stderr: "ignore" });
      w.adopt(rogue.pid); // our own child; run execs into the app, same pid
      await until(() => !w.alive(old), 8000, "the first app reaped");
      await replaced(w, rogue.pid); // runsv's next run reaps the rogue, the supervised app ends up alone
    },
  );

  scenario("stop during the back-off wait: finish leaves at once, nothing restarts", { div: 1 }, {}, async (w) => {
    w.runsvdir();
    const old = await up(w);
    writeFileSync(join(w.dir, "backoff"), `${Math.floor(Date.now() / 1000)} 3\n`); // the next delay is 8 s
    w.signal(old, "SIGKILL");
    await until(() => w.runLog().includes("restarting in 8s"), 4000, "finish waiting");
    const t = Date.now();
    await down(w);
    expect(Date.now() - t).toBeLessThan(4000);
    await Bun.sleep(1500);
    expect(w.copies()).toEqual([]);
  });

  scenario("stop while run waits for the lock: no app starts after the lock frees", {}, {}, async (w) => {
    w.runsvdir();
    const old = await up(w);
    const holder = Bun.spawn(
      [
        "perl",
        "-e",
        "use Fcntl ':flock'; open(my $h, '>>', 'lock') or die; flock($h, LOCK_EX); $| = 1; print 'held'; select(undef,undef,undef,3);",
      ],
      { cwd: w.dir, stdout: "pipe", stderr: "ignore" },
    );
    w.adopt(holder.pid);
    await holder.stdout.getReader().read(); // it holds the lock now
    w.signal(old, "SIGKILL");
    await until(() => w.runLog().includes("restarting in"), 4000, "finish");
    await until(() => w.read("supervise", "stat").startsWith("run"), 4000, "run started, waiting for the lock");
    expect(w.copies()).toEqual([]);
    await down(w);
    await holder.exited;
    await Bun.sleep(1500);
    expect(w.copies()).toEqual([]);
    expect(w.read("supervise", "stat")).toMatch(/^down/);
  });

  scenario(
    "stop during reap: the run ends, service down, reap still finishes the orphan, no new app",
    { div: 1 },
    { APP_IGNORE_TERM: "1" },
    async (w) => {
      w.runsvdir();
      const old = await up(w);
      await w.killRunsv();
      await until(() => w.runLog().includes(`killing orphan ${old}`), 8000, "reap started");
      await down(w);
      await until(() => !w.alive(old), 8000, "reap's KILL of the orphan");
      await Bun.sleep(1000);
      expect(w.copies()).toEqual([]);
    },
  );
});

describe("real runit: apps adapter against real sv", () => {
  test.skipIf(!enabled)("load, restart, stop, start, remove", async () => {
    const w = realWorld();
    const saved = { ...process.env };
    try {
      w.exportEnv();
      w.runsvdir();
      mkdirSync(join(w.root, "sites"), { recursive: true });
      const appsJson = join(w.root, "sites", "apps.json");
      writeFileSync(
        appsJson,
        JSON.stringify([
          { name: "blog", cwd: w.site, script: w.app, args: [w.token], env: { APP_LOG: join(w.root, "app.log") } },
        ]),
      );
      const a = createRunitApps({
        runit: createTermuxRunit(w.prefix, w.proc),
        appsJson: () => appsJson,
        prefix: w.prefix,
        home: w.root,
        procRoot: w.proc,
        timing: { superviseMs: 9000, stateMs: 9000, pollMs: 25 },
      });
      const one = async (not?: number) => {
        await until(() => w.copies().length === 1 && w.copies()[0] !== not, 6000, "one copy, a new pid");
        return w.copies()[0] as number;
      };
      const loaded = await a.load("blog"); // waits for runsvdir's rescan (up to 5 s)
      expect(loaded?.status).toBe("online");
      const p1 = await one();
      expect(loaded?.pid).toBe(p1);
      expect((await a.control("blog", "restart"))?.status).toBe("online");
      const p2 = await one(p1);
      expect((await a.control("blog", "stop"))?.status).toBe("stopped");
      await until(() => w.copies().length === 0, 4000, "no copy after stop");
      expect(existsSync(join(w.dir, "down"))).toBe(true);
      expect((await a.control("blog", "start"))?.status).toBe("online");
      await one(p2);
      expect(await a.remove("blog")).toBe(true);
      expect(existsSync(w.dir)).toBe(false);
      await until(() => w.copies().length === 0, 4000, "no copy after remove");
      expect(w.maxCopies()).toBeLessThanOrEqual(1);
    } finally {
      for (const k of ["PFS_PROC", "PFS_SH", "PFS_SLEEP_DIV", "PREFIX"]) {
        if (saved[k] === undefined) delete process.env[k];
        else process.env[k] = saved[k];
      }
      await w.cleanup();
    }
  });
});
