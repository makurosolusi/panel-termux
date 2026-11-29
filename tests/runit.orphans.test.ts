// 0.6.3 runit orphans (POCO 2026-11-29): Android killed runsvdir and some runsv, `supervise/stat` stayed "run" and
// the service processes kept running without runsv. The adapter must not read that as running, doctor must say so
// with the safe fix, init must refuse to start runit, and the web shows the same problem copy.
import { afterAll, describe, expect, test } from "bun:test";
import { closeSync, constants, mkdirSync, mkdtempSync, openSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { probePaths } from "@/cli/cli.host";
import { createFakeHost, FAKE_DAEMON_PID, type FakeHost } from "@/cli/cli.host.fake";
import { setCliLocale } from "@/cli/cli.locale";
import { createCliOut } from "@/cli/cli.output";
import { runDoctor } from "@/cli/doctor.command";
import { runInit } from "@/cli/init.command";
import { createRunitStep } from "@/cli/init.runit";
import { defineStep, INIT_STEP_IDS, type InitStep } from "@/cli/init.types";
import type { MonitorSnapshot, SnapshotSection } from "@/server/monitor/monitor.contract";
import { computeProblems } from "@/server/panel/overview.problems";
import { createTermuxRunit, parseSvStatus, runsvAlive } from "@/server/system/runit.termux";
import type { SuperviseState } from "@/server/system/system.types";
import type { DoctorKey, DoctorReport } from "@/shared/doctor.types";
import type { Service } from "@/shared/panel.types";
import type { IntegrationCheck } from "@/shared/site.types";
import { serviceKey } from "@/web/panel/panel.status-key";
import { checkText, isPm2Unsupervised } from "@/web/site/site.adopt";

const tmp = mkdtempSync(join(tmpdir(), "panel-orphans-"));
afterAll(() => {
  setCliLocale({ locale: "en", source: "default" });
  rmSync(tmp, { recursive: true, force: true });
});
let n = 0;
const DEAD_PID = 2_147_000_000; // test-only: no such process

/** A runsv `supervise/` folder as runsv leaves it: `ok` FIFO, `stat`, `pid`. */
function superviseDir(svdir: string, name: string, stat: string, pid: number) {
  const dir = join(svdir, name, "supervise");
  mkdirSync(dir, { recursive: true });
  Bun.spawnSync(["mkfifo", join(dir, "ok")]);
  writeFileSync(join(dir, "stat"), stat);
  writeFileSync(join(dir, "pid"), `${pid}\n`);
  return dir;
}

describe("runit adapter: stale stat + dead runsv", () => {
  const prefix = join(tmp, "prefix");
  const svdir = join(prefix, "var", "service");
  const runit = createTermuxRunit(prefix);

  test("ok FIFO without a reader → unsupervised; pid kept only while that process lives", async () => {
    superviseDir(svdir, "sshd", "run\n", process.pid);
    superviseDir(svdir, "postgres", "run\n", DEAD_PID);
    expect(runsvAlive(join(svdir, "sshd", "supervise"))).toBe(false);
    expect(await runit.supervise("sshd")).toEqual({ state: "unsupervised", pid: process.pid });
    expect(await runit.supervise("postgres")).toEqual({ state: "unsupervised", pid: null });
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

  test("runsvdir killed after this boot (fresh pidfile, dead pid) → ❌ naming child process restrictions", async () => {
    setCliLocale({ locale: "en", source: "default" });
    const r = await runDoctor(orphanHost({}), silent);
    expect(get(r, "service_daemon")?.label).toBe("runit (service-daemon) was stopped by Android after it started");
    expect(get(r, "service_daemon")?.hint).toContain("Disable child process restrictions");
    expect(get(r, "android_settings")?.state).toBe("error");
    expect(get(r, "android_settings")?.label).toContain("Disable child process restrictions");
  });

  test("pidfile older than the boot (a reboot without Termux:Boot) → generic line, Android row stays ℹ️", async () => {
    const h = orphanHost({});
    utimesSync(probePaths(h.paths).daemonPid, 0, 0);
    const r = await runDoctor(h, silent);
    expect(get(r, "service_daemon")?.label).toBe("runit (service-daemon) is not running");
    expect(get(r, "android_settings")?.state).toBe("info");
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
  async function init(h: FakeHost) {
    const sink: string[] = [];
    const out = createCliOut({ stdout: (t) => sink.push(t), stderr: (t) => sink.push(t) });
    const parsed = { values: { "dry-run": false, "skip-verify": false, yes: true }, positionals: [] };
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

  test("Setup card: pm2 without runsv reads the problem copy and offers no start", () => {
    const c = { key: "pm2_runtime", state: "error", params: { reason: "unsupervised", orphan: true }, detail: null };
    expect(isPm2Unsupervised(c as IntegrationCheck)).toBe(true);
    expect(checkText(c as IntegrationCheck)).toStartWith("Service pm2 runs without runit. Android stopped");
    expect(isPm2Unsupervised({ ...c, params: { reason: "service_down" } } as IntegrationCheck)).toBe(false);
  });
});
