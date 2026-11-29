// 0.6.3 runit orphans (POCO 2026-11-29): Android killed runsvdir and some runsv, `supervise/stat` stayed "run" and
// the service processes kept running without runsv. The adapter must not read that as running, doctor must say so
// with the safe fix, init must refuse to start runit, and the web shows the same problem copy.
import { afterAll, describe, expect, test } from "bun:test";
import { closeSync, constants, mkdirSync, mkdtempSync, openSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir, uptime } from "node:os";
import { join } from "node:path";
import { probePaths } from "@/cli/cli.host";
import { createFakeHost, FAKE_DAEMON_PID, type FakeHost } from "@/cli/cli.host.fake";
import { setCliLocale } from "@/cli/cli.locale";
import { createCliOut } from "@/cli/cli.output";
import { runDoctor } from "@/cli/doctor.command";
import { SERVICES, unsupervisedServices } from "@/cli/doctor.probe";
import { runInit } from "@/cli/init.command";
import { createRunitStep } from "@/cli/init.runit";
import { defineStep, INIT_STEP_IDS, type InitStep } from "@/cli/init.types";
import { openDb } from "@/server/db/client";
import { runMigrations } from "@/server/db/migrate";
import type { MonitorSnapshot, SnapshotSection } from "@/server/monitor/monitor.contract";
import { computeProblems } from "@/server/panel/overview.problems";
import { createPanelService } from "@/server/panel/panel.service";
import { ApiError } from "@/server/routes/http.error";
import { createTermuxRunit, parseSvStatus, runsvAlive } from "@/server/system/runit.termux";
import { createFakeSystem } from "@/server/system/system.fake";
import { type SuperviseState, SystemError } from "@/server/system/system.types";
import type { DoctorKey, DoctorReport } from "@/shared/doctor.types";
import type { Service } from "@/shared/panel.types";
import type { IntegrationCheck } from "@/shared/site.types";
import { controlPlan } from "@/web/panel/panel.control";
import { serviceKey } from "@/web/panel/panel.status-key";
import { checkText, isPm2Unsupervised } from "@/web/site/site.adopt";

const tmp = mkdtempSync(join(tmpdir(), "panel-orphans-"));
afterAll(() => {
  setCliLocale({ locale: "en", source: "default" });
  rmSync(tmp, { recursive: true, force: true });
});
let n = 0;
const DEAD_PID = 2_147_000_000; // test-only: no such process

const nowSec = () => Math.floor(Date.now() / 1000);
const bootMs = () => Date.now() - uptime() * 1000;

/** runsv's 20-byte `supervise/status` with the TAI64 label of `startSec` (unix seconds) in bytes 0-7. */
function statusBytes(startSec: number): Buffer {
  const b = Buffer.alloc(20);
  b.writeBigUInt64BE(BigInt(startSec) + 2n ** 62n + 10n, 0);
  return b;
}

/** A runsv `supervise/` folder as runsv leaves it: `ok` FIFO, `stat`, `pid`, `status` (start at `startSec`). */
function superviseDir(svdir: string, name: string, stat: string, pid: number, startSec: number | null = nowSec()) {
  const dir = join(svdir, name, "supervise");
  mkdirSync(dir, { recursive: true });
  Bun.spawnSync(["mkfifo", join(dir, "ok")]);
  writeFileSync(join(dir, "stat"), stat);
  writeFileSync(join(dir, "pid"), `${pid}\n`);
  if (startSec !== null) writeFileSync(join(dir, "status"), statusBytes(startSec));
  return dir;
}

/** A fake `/proc/<pid>/stat` whose starttime (field 22, ticks of 10 ms since boot) is `startMs`. */
function procStat(root: string, pid: number, startMs: number) {
  mkdirSync(join(root, String(pid)), { recursive: true });
  const ticks = Math.round((startMs - bootMs()) / 10);
  const fields = ["S", ...Array(18).fill("0"), String(ticks), "0", "0"];
  writeFileSync(join(root, String(pid), "stat"), `${pid} (sshd (x)) ${fields.join(" ")}\n`);
}

describe("runit adapter: stale stat + dead runsv", () => {
  const prefix = join(tmp, "prefix");
  const svdir = join(prefix, "var", "service");
  const runit = createTermuxRunit(prefix, join(tmp, "no-proc"));

  test("ok FIFO without a reader → unsupervised; pid kept only while that process lives", async () => {
    superviseDir(svdir, "sshd", "run\n", process.pid);
    superviseDir(svdir, "postgres", "run\n", DEAD_PID);
    expect(runsvAlive(join(svdir, "sshd", "supervise"))).toBe(false);
    expect(await runit.supervise("sshd")).toEqual({ state: "unsupervised", pid: process.pid });
    expect(await runit.supervise("postgres")).toEqual({ state: "unsupervised", pid: null });
  });

  test("stale supervise/pid reused by a live process: start recorded before this boot, or none → not an orphan", async () => {
    superviseDir(svdir, "old-boot", "run\n", process.pid, Math.floor(bootMs() / 1000) - 3600);
    superviseDir(svdir, "no-status", "run\n", process.pid, null);
    expect(await runit.supervise("old-boot")).toEqual({ state: "unsupervised", pid: null });
    expect(await runit.supervise("no-status")).toEqual({ state: "unsupervised", pid: null });
  });

  test("/proc start time: same as runsv's start → orphan; another process reusing the pid → not", async () => {
    const proc = join(tmp, "proc");
    const withProc = createTermuxRunit(prefix, proc);
    superviseDir(svdir, "same", "run\n", process.pid);
    procStat(proc, process.pid, Date.now());
    expect((await withProc.supervise("same"))?.pid).toBe(process.pid);
    procStat(proc, process.pid, Date.now() - 600_000); // started 10 min before runsv's recorded start
    expect((await withProc.supervise("same"))?.pid).toBeNull();
  });

  test("a runsv holding ok open → the stat file counts again", async () => {
    const dir = superviseDir(svdir, "panel", "run\n", process.pid);
    const reader = openSync(join(dir, "ok"), constants.O_RDONLY | constants.O_NONBLOCK); // what runsv does
    try {
      expect(runsvAlive(dir)).toBe(true);
      expect((await runit.supervise("panel"))?.state).toBe("run");
    } finally {
      closeSync(reader);
    }
  });

  test("no ok file → stat as before (null = cannot tell)", () => {
    const dir = join(svdir, "old", "supervise");
    mkdirSync(dir, { recursive: true });
    expect(runsvAlive(dir)).toBeNull();
  });

  test("sv status 'runsv not running' → unsupervised", () => {
    const [s] = parseSvStatus("fail: sshd: runsv not running\n");
    expect(s?.state).toBe("unsupervised");
    expect(parseSvStatus("warning: x: unable to open supervise/ok: file does not exist\n")[0]?.state).toBe("unknown");
  });
});

/** Fake host whose runit says `states` for these services (folders created), and whose runsvdir pid is dead. */
function orphanHost(states: Record<string, SuperviseState>, daemonAlive = false): FakeHost {
  const root = join(tmp, `h${n++}`);
  mkdirSync(root, { recursive: true });
  const h = createFakeHost("ready", { root, tty: false, answers: [] });
  for (const name of Object.keys(states)) mkdirSync(join(h.paths.svdir, name), { recursive: true });
  const base = h.system();
  const system = {
    ...base,
    runit: { ...base.runit, supervise: async (name: string) => states[name] ?? base.runit.supervise(name) },
  };
  return {
    ...h,
    system: () => system,
    proc: { ...h.proc, alive: (pid) => (pid === FAKE_DAEMON_PID ? daemonAlive : h.proc.alive(pid)) },
  };
}
/**
 * runit not running and nothing orphaned, through the real adapter: every service folder keeps a "run" stat, an ok
 * FIFO without reader and a pid a live process (this one) reuses, written in an earlier boot.
 */
function staleHost(oldPidfile: boolean): FakeHost {
  const h = orphanHost({});
  const earlier = Math.floor(bootMs() / 1000) - 3600;
  for (const name of [...SERVICES, "sshd"]) superviseDir(h.paths.svdir, name, "run\n", process.pid, earlier);
  if (oldPidfile) utimesSync(probePaths(h.paths).daemonPid, 0, 0);
  const real = createTermuxRunit(h.paths.prefix, join(tmp, "no-proc"));
  const base = h.system();
  return { ...h, system: () => ({ ...base, runit: { ...base.runit, supervise: real.supervise } }) };
}
const ORPHANS: Record<string, SuperviseState> = {
  sshd: { state: "unsupervised", pid: 4001 },
  postgres: { state: "unsupervised", pid: 4002 },
  "ssh-agent": { state: "unsupervised", pid: 4003 },
};
const silent = createCliOut({ stdout: () => {}, stderr: () => {} });
const get = (r: DoctorReport, key: DoctorKey) => r.checks.find((c) => c.key === key);

describe("doctor", () => {
  test("orphans: ❌ row names them and gives the safe fix; svc row is no longer green", async () => {
    setCliLocale({ locale: "en", source: "default" });
    const r = await runDoctor(orphanHost(ORPHANS), silent);
    const row = get(r, "services_unsupervised");
    expect(row?.state).toBe("error");
    expect(row?.label).toBe("Services run without runit (Android stopped their runsv): postgres, ssh-agent, sshd");
    expect(row?.hint).toStartWith("reboot the phone");
    expect(row?.hint).toContain("Disable child process restrictions");
    expect(row?.hint).toContain("start-services.sh");
    expect(row?.hint).not.toContain("reopen Termux");
    expect(get(r, "svc_postgres")?.state).toBe("error");
    expect(get(r, "svc_postgres")?.label).toBe("postgres runs without runit (no runsv)");
    expect(get(r, "service_daemon")?.hint ?? "").not.toContain("reopen Termux");
    expect(get(r, "android_settings")?.state).toBe("error");
    expect(get(r, "sshd_boot")).toBeUndefined();
    expect(r.ok).toBe(false);
  });

  test("Indonesian copy", async () => {
    setCliLocale({ locale: "id", source: "default" });
    const r = await runDoctor(orphanHost(ORPHANS), silent);
    expect(get(r, "services_unsupervised")?.hint).toStartWith("nyalakan ulang HP");
    setCliLocale({ locale: "en", source: "default" });
  });

  test("runsvdir dead while its runsv still supervise (only a SIGKILL does that) → ❌ child process restrictions", async () => {
    setCliLocale({ locale: "en", source: "default" });
    const r = await runDoctor(orphanHost({}), silent); // the fake runit still reports "run" for every service
    expect(get(r, "service_daemon")?.label).toBe("runit (service-daemon) was stopped by Android after it started");
    expect(get(r, "service_daemon")?.hint).toContain("Disable child process restrictions");
    expect(get(r, "android_settings")?.state).toBe("error");
    expect(get(r, "android_settings")?.label).toContain("Disable child process restrictions");
  });

  // Review MAJOR-1: supervise/ survives a reboot and `service-daemon stop`; runit simply not running must not read
  // as "Android stopped their runsv" (that would block init and loop users into reboots on healthy phones).
  test.each([
    ["old pidfile (reboot without Termux:Boot)", true],
    ["fresh pidfile (service-daemon stop)", false],
  ])("runit not running, stale stat + ok FIFO without reader, %s → generic rows, nothing blocked", async (_, old) => {
    setCliLocale({ locale: "en", source: "default" });
    const h = staleHost(old);
    const r = await runDoctor(h, silent);
    expect(get(r, "services_unsupervised")).toBeUndefined();
    expect(get(r, "service_daemon")?.label).toBe("runit (service-daemon) is not running");
    expect(get(r, "service_daemon")?.hint).toContain("reopen Termux");
    expect(get(r, "svc_panel")?.label).toBe("panel is not running");
    expect(get(r, "svc_panel")?.hint).toContain("reopen Termux");
    expect(get(r, "android_settings")?.state).toBe("info");
    const step = createRunitStep({ daemonMs: 60, svMs: 60, healthMs: 60, pollMs: 5 });
    const ctx = { host: h, resumeCommand: () => "panel init" } as never;
    expect(step.plan(ctx, await step.detect(ctx))).toEqual([
      { kind: "action", text: expect.stringContaining("runit") },
    ]);
  });

  test("a service folder that cannot be read is skipped, the others still count (review MINOR-4)", async () => {
    const h = orphanHost(ORPHANS);
    mkdirSync(join(h.paths.svdir, "locked"), { recursive: true });
    const base = h.system();
    const boom = async (name: string) => {
      if (name === "locked") throw new SystemError("read locked/supervise/stat: EACCES");
      return base.runit.supervise(name);
    };
    const host = { ...h, system: () => ({ ...base, runit: { ...base.runit, supervise: boom } }) };
    expect((await unsupervisedServices(host)).map((u) => u.name)).toEqual(["postgres", "ssh-agent", "sshd"]);
  });
});

describe("init", () => {
  const T = { daemonMs: 60, svMs: 60, healthMs: 60, pollMs: 5 };
  const noop = (id: (typeof INIT_STEP_IDS)[number]): InitStep =>
    defineStep({
      id,
      detect: async () => null,
      plan: () => [{ kind: "action", text: `do ${id}` }],
      apply: async () => {},
    });
  const steps = INIT_STEP_IDS.map((id) => (id === "runit" ? createRunitStep(T) : noop(id)));
  async function init(h: FakeHost, dryRun = false) {
    const sink: string[] = [];
    const out = createCliOut({ stdout: (t) => sink.push(t), stderr: (t) => sink.push(t) });
    const parsed = { values: { "dry-run": dryRun, "skip-verify": false, yes: true }, positionals: [] };
    return { code: await runInit(parsed as never, { out, host: async () => h }, { steps }), text: sink.join("") };
  }

  test("orphans: no service-daemon start, no step runs, exit 3 with the safe fix and the resume command", async () => {
    setCliLocale({ locale: "en", source: "default" });
    const h = orphanHost(ORPHANS);
    const r = await init(h);
    expect(r.code).toBe(3);
    expect(h.records.filter((x) => x.kind === "run")).toEqual([]);
    expect(h.records.some((x) => x.argv[0] === "sv")).toBe(false);
    expect(r.text).toContain("Services run without runit (Android stopped their runsv): postgres, ssh-agent, sshd");
    expect(r.text).toContain("Disable child process restrictions");
    expect(r.text).toContain("After the reboot run: ");
    expect(r.text).toContain("Stopped before any change");
    expect(r.text).not.toContain("Starting runit");
  });

  test("--dry-run with orphans exits 3 like the real run, so scripts see the block (review MINOR-3)", async () => {
    const h = orphanHost(ORPHANS);
    const r = await init(h, true);
    expect(r.code).toBe(3);
    expect(r.text).toContain("Services run without runit");
    expect(h.records.filter((x) => x.kind === "run")).toEqual([]);
    expect((await init(orphanHost({}, true), true)).code).toBe(0);
  });

  test("runsv gone but no orphan process: starting runit is safe and planned", async () => {
    const h = orphanHost({ sshd: { state: "unsupervised", pid: null } });
    const step = createRunitStep(T);
    const ctx = { host: h, resumeCommand: () => "panel init" } as never;
    expect(step.plan(ctx, await step.detect(ctx)).map((l) => l.kind)).toEqual(["action"]);
  });
});

describe("web", () => {
  const at = Date.now();
  const ok = <T>(value: T): SnapshotSection<T> => ({ ok: true, value, at });
  const svc = (name: string, o: Partial<Service>): Service =>
    ({ name, state: "run", pid: 1, uptimeSec: 9, wantUp: true, protected: false, ...o }) as Service;

  test("problem service_unsupervised (not service_down), orphan flag from the pid", () => {
    const snap = {
      services: ok([
        svc("sshd", { state: "unsupervised", pid: 7 }),
        svc("postgres", { state: "unsupervised", pid: null }),
      ]),
      device: { ok: false, error: "x", at: null, stale: null },
      apps: ok([]),
      ingress: ok([]),
      backup: { ok: false, error: "x", at: null, stale: null },
      security: { ok: false, error: "x", at: null, stale: null },
    } as unknown as MonitorSnapshot;
    const state = {
      domains: new Map(),
      appRestarts: new Map(),
      serviceRuns: new Map(),
      intentional: new Map(),
      internetDown: false,
    };
    const ctx = { intervalSec: 60, batteryWarnPercent: null, jobs: [], alertsFailing: null, adminSeenSinceBoot: false };
    const { problems } = computeProblems(snap, state, ctx, at);
    const mine = problems.filter((p) => p.kind === "service");
    expect(mine.map((p) => [p.id, p.severity, p.params.orphan])).toEqual([
      ["service_unsupervised:postgres", "danger", false],
      ["service_unsupervised:sshd", "danger", true],
    ]);
    expect(serviceKey({ state: "unsupervised", wantUp: false })).toBe("attention");
  });

  test("Services page offers no start/stop/restart for a service without runsv (review MINOR-1)", () => {
    const plan = controlPlan({ kind: "services", item: svc("sshd", { state: "unsupervised", pid: 7 }) });
    expect(plan.tiers).toEqual({ start: "hidden", restart: "hidden", stop: "hidden" });
  });

  test("server refuses every action on a service without runsv with 409 not_supervised", async () => {
    const db = openDb(tmp);
    runMigrations(db);
    const base = createFakeSystem({ home: join(tmp, "svc-home") });
    let controlled = 0;
    const runit = {
      ...base.runit,
      supervise: async (name: string) =>
        name === "crond" || name === "panel" ? { state: "unsupervised" as const, pid: 7 } : base.runit.supervise(name),
      control: async () => {
        controlled++;
        return null;
      },
    };
    const svcApi = createPanelService({
      db,
      secret: "0123456789abcdef".repeat(4), // test-only
      system: { ...base, runit },
      monitor: {} as never,
      jobs: { active: () => null, isLocked: () => false },
      backup: { busy: () => false },
    });
    const calls = [
      svcApi.controlService("u1", "crond", "start"),
      svcApi.controlService("u1", "crond", "stop"),
      svcApi.controlService("u1", "crond", "restart"),
      svcApi.controlService("u1", "panel", "restart"),
    ];
    for (const c of calls) {
      const e = await c.catch((x: unknown) => x);
      expect(e).toBeInstanceOf(ApiError);
      expect([(e as ApiError).status, (e as ApiError).code]).toEqual([409, "not_supervised"]);
    }
    expect(controlled).toBe(0);
  });

  test("Setup card: pm2 without runsv reads the problem copy and offers no start", () => {
    const c = { key: "pm2_runtime", state: "error", params: { reason: "unsupervised", orphan: true }, detail: null };
    expect(isPm2Unsupervised(c as IntegrationCheck)).toBe(true);
    expect(checkText(c as IntegrationCheck)).toStartWith("Service pm2 runs without runit. Android stopped");
    expect(isPm2Unsupervised({ ...c, params: { reason: "service_down" } } as IntegrationCheck)).toBe(false);
  });
});
