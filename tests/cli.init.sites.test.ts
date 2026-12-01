import { afterEach, describe, expect, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { createTermuxHost, probePaths } from "@/cli/cli.host";
import type { FakeHostOptions } from "@/cli/cli.host.fake";
import { INIT_STEPS } from "@/cli/init.command";
import { PANEL_RUN_TEMPLATE, panelSvStep } from "@/cli/init.panel-sv";
import { SERVICE_LOG_RUN, svloggerPath } from "@/cli/init.runit";
import { sitesStep } from "@/cli/init.sites";
import {
  SCHEDULER_TIMEOUT_MS,
  WATCHDOG_JOB_ID,
  WATCHDOG_PERIOD_MS,
  WATCHDOG_TEMPLATE,
  watchdogPath,
  watchdogStep,
} from "@/cli/init.watchdog";
import { TermuxExecError } from "@/server/exec/termux.exec";
import { type Host, init, initSandbox } from "./cli.init.harness";

const { fresh, host } = initSandbox();
/** Files (not folders) under `d` with size, mode and mtime: any write shows up. */
function files(d: string): string[] {
  return readdirSync(d, { withFileTypes: true }).flatMap((e) => {
    const f = join(d, e.name);
    if (e.isDirectory()) return files(f);
    const s = lstatSync(f);
    return [`${f} ${s.size} ${s.mode} ${s.mtimeMs}`];
  });
}
const mode = (f: string) => statSync(f).mode & 0o777;
const sites = (h: Host) => join(h.paths.home, "sites");
const pm2 = (h: Host) => join(h.paths.svdir, "pm2");
function withPm2(h: Host, down: boolean): Host {
  h.system(); // the fake system seeds its sandbox first
  mkdirSync(pm2(h), { recursive: true });
  writeFileSync(join(pm2(h), "run"), "#!/bin/sh\n");
  if (down) writeFileSync(join(pm2(h), "down"), "");
  return h;
}

describe("sites step", () => {
  test("makes ~/sites and apps.json (600); an existing apps.json keeps its bytes", async () => {
    const h = host("fresh");
    const r = await init(h, { yes: true }, [sitesStep]);
    expect(r.code).toBe(0);
    expect(readFileSync(join(sites(h), "apps.json"), "utf8")).toBe("[]\n");
    expect(mode(join(sites(h), "apps.json"))).toBe(0o600);
    writeFileSync(join(sites(h), "apps.json"), '[{"name":"blog"}]\n');
    const before = files(h.paths.home);
    expect((await init(h, { yes: true }, [sitesStep])).stdout).toContain("Nothing needs to change.");
    expect(files(h.paths.home)).toEqual(before);
  });

  for (const [scenario, label] of [
    ["fresh", "fresh"],
    ["fresh-pg", "repair"],
    ["upgrade", "upgrade"],
  ] as const)
    test(`$SVDIR/pm2 without down blocks the ${label} run: exit 3, nothing written (also --dry-run)`, async () => {
      const h = withPm2(host(scenario), false);
      const before = files(h.paths.home);
      for (const flags of [{ yes: true }, { "dry-run": true }]) {
        const r = await init(h, flags, INIT_STEPS);
        expect(r.code).toBe(3);
        expect(r.stdout).toContain("This phone still runs its sites with pm2");
        expect(r.stdout).toContain("your sites keep running");
        expect(r.stdout).toContain("panel move-sites");
        expect(h.records.filter((x) => x.kind === "run")).toEqual([]);
        expect(files(h.paths.home)).toEqual(before);
      }
    });

  test("with pm2/down the same phone is not blocked", async () => {
    const h = withPm2(host("upgrade"), true);
    expect((await init(h, { "dry-run": true }, INIT_STEPS)).code).toBe(0);
  });
});

/** Fake host whose termux-job-scheduler answers `pending` (null = the tool is missing) and records its calls. */
function scheduler(h: Host, pending: string | null, code = 0, failSchedule = false, lists = true) {
  let ours = "";
  const calls: { args: string[]; timeoutMs: number | undefined }[] = [];
  const exec = h.exec;
  const wrapped: Host = {
    ...h,
    exec: async (tool, args = [], opts) => {
      if (tool !== "termux-job-scheduler") return exec(tool, args, opts);
      calls.push({ args: [...args], timeoutMs: opts?.timeoutMs });
      if (pending === null) throw new TermuxExecError("exec termux-job-scheduler timed out");
      if (args.includes("--period-ms") && !failSchedule && lists)
        ours = `Pending Job ${WATCHDOG_JOB_ID}: ${args[args.indexOf("--script") + 1]}    (periodic: 900000ms) (persisted) (battery not low)\n`;
      return {
        code: args[0] === "--pending" ? code : failSchedule && args.includes("--period-ms") ? 1 : 0,
        stdout: args[0] === "--pending" ? pending + ours : "",
        stderr: "",
      };
    },
  };
  return { h: wrapped, calls };
}

describe("watchdog step", () => {
  test("installs the script next to the binary and schedules it: pending listed first, constant id, 15 min, persisted", async () => {
    const { h, calls } = scheduler(host("ready"), "No jobs found\n");
    const r = await init(h, { yes: true }, [watchdogStep]);
    expect(r.code).toBe(0);
    const file = watchdogPath(h);
    expect(readFileSync(file, "utf8")).toBe(WATCHDOG_TEMPLATE);
    expect(mode(file)).toBe(0o755);
    expect(calls.map((c) => c.args)).toContainEqual([
      "--job-id",
      String(WATCHDOG_JOB_ID),
      "--script",
      file,
      "--period-ms",
      String(WATCHDOG_PERIOD_MS),
      "--battery-not-low",
      "false",
      "--persisted",
      "true",
    ]);
    expect(calls[0]?.args).toEqual(["--pending"]);
    expect(WATCHDOG_PERIOD_MS).toBe(15 * 60_000);
    for (const c of calls) expect(c.timeoutMs).toBe(SCHEDULER_TIMEOUT_MS);
  });

  test("already installed and scheduled: nothing to do, no schedule call", async () => {
    const base = host("ready");
    writeFileSync(watchdogPath(base), WATCHDOG_TEMPLATE, { mode: 0o755 });
    const { h, calls } = scheduler(
      base,
      `Pending Job ${WATCHDOG_JOB_ID} - ${watchdogPath(base)} (periodic: 900000ms) (persisted)\n`,
    );
    const r = await init(h, { yes: true }, [watchdogStep]);
    expect(r.stdout).toContain("Nothing needs to change.");
    expect(calls.every((c) => c.args[0] === "--pending")).toBe(true); // asked, never scheduled or cancelled
  });

  test("cancels a job whose script starts runsvdir (ensure-services), leaves others alone, then schedules", async () => {
    const base = host("ready");
    const starter = join(fresh(), "ensure-services.sh");
    const other = join(fresh(), "backup.sh");
    writeFileSync(starter, "#!/bin/sh\nexec service-daemon start\n");
    writeFileSync(other, "#!/bin/sh\necho hi\n");
    const { h, calls } = scheduler(base, `Pending Job 12 - ${starter}\nPending Job 13 - ${other}\n`);
    const r = await init(h, { yes: true }, [watchdogStep]);
    expect(r.code).toBe(0);
    const argv = calls.map((c) => c.args.join(" "));
    expect(argv).toContain("--cancel --job-id 12");
    expect(argv.some((a) => a.includes("--job-id 13"))).toBe(false);
    expect(argv.findIndex((a) => a.includes("--period-ms"))).toBeLessThan(
      argv.findIndex((a) => a.startsWith("--cancel")),
    );
  });

  test("an empty --pending is unknown: ours is scheduled again, nobody else's job is cancelled, a warning says so", async () => {
    const base = host("ready");
    writeFileSync(watchdogPath(base), WATCHDOG_TEMPLATE, { mode: 0o755 });
    const { h, calls } = scheduler(base, "");
    const r = await init(h, { yes: true }, [watchdogStep]);
    expect(r.code).toBe(0);
    expect(r.stdout).toContain("job list of Termux:API cannot be read");
    expect(calls.some((c) => c.args.includes("--period-ms"))).toBe(true);
    expect(calls.some((c) => c.args[0] === "--cancel")).toBe(false);
  });

  test("an empty list after scheduling is a warning (could not confirm), never a success", async () => {
    const { h } = scheduler(host("ready"), "", 0, false, false);
    const r = await init(h, { yes: true }, [watchdogStep]);
    expect(r.code).toBe(0);
    expect(r.stdout).toContain("Could not confirm that the watchdog job is scheduled");
    expect(r.stdout).not.toContain("Watchdog scheduled every 15 minutes");
  });

  // the line termux-job-scheduler printed on the phone for the first version of our job (fixture)
  const REAL = (file: string, constraints: string) =>
    `Pending Job ${WATCHDOG_JOB_ID}: ${file}    (periodic: 900000ms) (persisted)${constraints}\n`;
  const CONSTRAINTS = " (battery not low) (network: NetworkRequest [ NONE ])";

  test("a pending job of ours that still has a battery or network constraint is scheduled again without them", async () => {
    const base = host("ready");
    writeFileSync(watchdogPath(base), WATCHDOG_TEMPLATE, { mode: 0o755 });
    const { h, calls } = scheduler(base, REAL(watchdogPath(base), CONSTRAINTS));
    expect((await init(h, { yes: true }, [watchdogStep])).code).toBe(0);
    const set = calls.find((c) => c.args.includes("--period-ms"))?.args ?? [];
    expect(set.join(" ")).toContain("--battery-not-low false --persisted true");
  });

  test("the line the phone prints after our flags (network request NONE, persisted) needs nothing", async () => {
    const base = host("ready");
    writeFileSync(watchdogPath(base), WATCHDOG_TEMPLATE, { mode: 0o755 });
    const line = REAL(watchdogPath(base), " (network: NetworkRequest [ NONE id=0, capabilities=[] ])");
    const { h, calls } = scheduler(base, line);
    const r = await init(h, { yes: true }, [watchdogStep]);
    expect(r.stdout).toContain("Nothing needs to change.");
    expect(calls.every((c) => c.args[0] === "--pending")).toBe(true);
  });

  test("a job of ours that is not persisted is scheduled again", async () => {
    const base = host("ready");
    writeFileSync(watchdogPath(base), WATCHDOG_TEMPLATE, { mode: 0o755 });
    const { h, calls } = scheduler(
      base,
      `Pending Job ${WATCHDOG_JOB_ID}: ${watchdogPath(base)}    (periodic: 900000ms)\n`,
    );
    await init(h, { yes: true }, [watchdogStep]);
    expect(calls.some((c) => c.args.includes("--period-ms"))).toBe(true);
  });

  test("the same job without constraints is left alone", async () => {
    const base = host("ready");
    writeFileSync(watchdogPath(base), WATCHDOG_TEMPLATE, { mode: 0o755 });
    const { h, calls } = scheduler(base, REAL(watchdogPath(base), ""));
    const r = await init(h, { yes: true }, [watchdogStep]);
    expect(r.stdout).toContain("Nothing needs to change.");
    expect(calls.every((c) => c.args[0] === "--pending")).toBe(true);
  });

  test("if ours cannot be scheduled, theirs is kept", async () => {
    const base = host("ready");
    const starter = join(fresh(), "ensure-services.sh");
    writeFileSync(starter, "#!/bin/sh\nexec service-daemon start\n");
    const { h, calls } = scheduler(base, `Pending Job 12 - ${starter}\n`, 0, true);
    const r = await init(h, { yes: true }, [watchdogStep]);
    expect(r.code).toBe(0);
    expect(calls.some((c) => c.args[0] === "--cancel")).toBe(false);
  });

  for (const [name, pending, code] of [
    ["Termux:API missing or hanging", null, 0],
    ["the scheduler fails", "", 1],
  ] as const)
    test(`${name}: a warning, the script is still installed, exit 0`, async () => {
      const { h, calls } = scheduler(host("ready"), pending, code);
      const r = await init(h, { yes: true }, [watchdogStep]);
      expect(r.code).toBe(0);
      expect(r.stdout).toContain("Termux:API did not answer");
      expect(readFileSync(watchdogPath(h), "utf8")).toBe(WATCHDOG_TEMPLATE);
      expect(calls.some((c) => c.args.includes("--period-ms"))).toBe(false);
    });
});

describe("panel service on an existing install", () => {
  const opts: FakeHostOptions = {};
  function existing() {
    const h = host("ready", opts);
    const logger = svloggerPath(h);
    mkdirSync(join(logger, ".."), { recursive: true });
    writeFileSync(logger, "#!/bin/sh\nexec svlogd\n", { mode: 0o755 });
    const dir = join(h.paths.svdir, "panel");
    writeFileSync(join(dir, "run"), PANEL_RUN_TEMPLATE);
    mkdirSync(join(dir, "log"), { recursive: true });
    symlinkSync(logger, join(dir, "log", "run"));
    return { h, dir, logger, loggerBytes: readFileSync(logger) };
  }
  const cf = (h: Host, run: string) => {
    const dir = join(h.paths.svdir, "cloudflared");
    mkdirSync(join(dir, "log"), { recursive: true });
    writeFileSync(join(dir, "run"), run);
    symlinkSync(svloggerPath(h), join(dir, "log", "run"));
    return join(dir, "log", "run");
  };

  test("adds finish and swaps the svlogger link for our log/run, by rename (the package file is untouched)", async () => {
    const { h, dir, logger, loggerBytes } = existing();
    const r = await init(h, { yes: true }, [panelSvStep]);
    expect(r.code).toBe(0);
    expect(readFileSync(join(dir, "finish"), "utf8")).toContain("Back-off");
    expect(mode(join(dir, "finish"))).toBe(0o755);
    expect(lstatSync(join(dir, "log", "run")).isSymbolicLink()).toBe(false);
    expect(readFileSync(join(dir, "log", "run"), "utf8")).toBe(SERVICE_LOG_RUN);
    expect(readFileSync(logger).equals(loggerBytes)).toBe(true);
    expect((await init(h, { yes: true }, [panelSvStep])).stdout).toContain("Nothing needs to change.");
  });

  test("a cloudflared whose run is ours gets the same log/run; the package template and a custom run keep the link", async () => {
    const ours = existing();
    const link = cf(ours.h, "#!/bin/sh\n# panel init: tunnel panel\nexec cloudflared\n");
    await init(ours.h, { yes: true }, [panelSvStep]);
    expect(lstatSync(link).isSymbolicLink()).toBe(false);
    for (const run of ["exec cloudflared tunnel run --token-file x\n", "#!/bin/sh\nexec my-own-thing\n"]) {
      const o = existing();
      const l = cf(o.h, run);
      await init(o.h, { yes: true }, [panelSvStep]);
      expect(lstatSync(l).isSymbolicLink()).toBe(true);
    }
  });

  test("a hand-written panel run script is not touched at all (no finish, no log/run change)", async () => {
    const { h, dir } = existing();
    writeFileSync(join(dir, "run"), "#!/bin/sh\ncd ~/panel && exec ./panel\n");
    await init(h, { yes: true }, [panelSvStep]);
    expect(existsSync(join(dir, "finish"))).toBe(false);
    expect(lstatSync(join(dir, "log", "run")).isSymbolicLink()).toBe(true);
  });
});

describe("CliHost.exec runs sv from a readable folder", () => {
  const saved = { ...process.env };
  const cwd = process.cwd();
  afterEach(() => {
    process.chdir(cwd);
    for (const k of ["HOME", "PREFIX", "SVDIR", "LOGDIR"]) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  });

  test("sv and only sv gets the home folder as cwd, even when the CLI started in / (init and rollback do)", async () => {
    const root = fresh();
    const bin = join(root, "usr", "bin");
    mkdirSync(bin, { recursive: true });
    for (const tool of ["sv", "other"]) {
      writeFileSync(join(bin, tool), "#!/bin/sh\npwd\n");
      chmodSync(join(bin, tool), 0o755);
    }
    Object.assign(process.env, { HOME: join(root, "home"), PREFIX: join(root, "usr") });
    mkdirSync(join(root, "home"));
    process.chdir("/");
    const h = createTermuxHost();
    expect((await h.exec("sv", ["status", "x"])).stdout.trim()).toBe(realpathOf(join(root, "home")));
    expect((await h.exec("other")).stdout.trim()).toBe("/");
    expect((await h.exec("sv", [], { cwd: root })).stdout.trim()).toBe(realpathOf(root));
    expect(probePaths(h.paths).sv).toBe(join(root, "usr", "bin", "sv"));
    rmSync(root, { recursive: true, force: true });
  });
});

const realpathOf = (p: string) => Bun.spawnSync(["pwd", "-P"], { cwd: p }).stdout.toString().trim();
