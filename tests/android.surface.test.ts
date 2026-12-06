// Where the requirement shows up besides the API: problems, doctor, init, and the web helpers behind the banner.
import { beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createFakeHost, type FakeHost } from "@/cli/cli.host.fake";
import { setCliLocale } from "@/cli/cli.locale";
import { createCliOut } from "@/cli/cli.output";
import { doctorCommand, runDoctor } from "@/cli/doctor.command";
import { bootStep } from "@/cli/init.boot";
import { parseInitArgs } from "@/cli/init.command";
import type { InitContext, InitMode, ModeDecision } from "@/cli/init.types";
import type { MonitorSnapshot } from "@/server/monitor/monitor.contract";
import { computeProblems } from "@/server/panel/overview.problems";
import type { FakeAndroid } from "@/server/system/android.fake";
import type { ChildProcessState, ChildProcessStatus } from "@/shared/android.types";
import { tProblem } from "@/shared/problem.copy.en";
import type { Integration, IntegrationCheck } from "@/shared/site.types";
import { bannerVisible } from "@/web/android/child-process.state";
import { blockerText } from "@/web/deploy/deploy.state";
import { tSite } from "@/web/i18n/en.site";
import { checkText, setupNeeded } from "@/web/site/site.adopt";

function ctxOf(h: FakeHost, mode: InitMode): InitContext & { lines: string[] } {
  const lines: string[] = [];
  return {
    host: h,
    args: parseInitArgs({ yes: true }),
    mode,
    decision: { mode } as ModeDecision,
    out: createCliOut({ stdout: (t) => lines.push(t), stderr: (t) => lines.push(t) }),
    tty: false,
    canAsk: false,
    prompt: h.tty,
    state: { changed: [], manual: [] },
    confirmRisky: async () => true,
    guardSigint: (fn) => fn(),
    resumeCommand: () => "panel init",
    lines,
  };
}

const SETTING = "persist.sys.fflag.override.settings_enable_monitor_phantom_procs";
const tmp = mkdtempSync(join(tmpdir(), "panel-android-surface-"));
let n = 0;
beforeEach(() => setCliLocale({ locale: "en", source: "default" }));
function host(scenario: "ready" | "fresh" | "poco", off = false): FakeHost {
  const root = join(tmp, String(n++));
  mkdirSync(root, { recursive: true });
  const h = createFakeHost(scenario, { root });
  if (off) (h.system().android as FakeAndroid).props[SETTING] = "true";
  return h;
}

describe("monitor problem", () => {
  const at = Date.now();
  const empty = { ok: false, error: "x", at: null, stale: null };
  const snap = { services: empty, device: empty, apps: empty, ingress: empty, backup: empty, security: empty };
  const state = {
    domains: new Map(),
    appRestarts: new Map(),
    serviceRuns: new Map(),
    intentional: new Map(),
    internetDown: false,
  };
  const base = { intervalSec: 60, batteryWarnPercent: null, jobs: [], alertsFailing: null, adminSeenSinceBoot: false };
  const codes = (childProcess?: ChildProcessState) =>
    computeProblems(snap as unknown as MonitorSnapshot, state, { ...base, childProcess }, at).problems.filter(
      (p) => p.code === "child_process_restrictions",
    );

  test("required → one danger problem linking to the Setup card; everything else → none", () => {
    expect(codes("required").map((p) => [p.id, p.severity, p.href, p.kind])).toEqual([
      ["child_process_restrictions:android", "danger", "/panel/sites", "service"],
    ]);
    for (const s of ["ok", "confirmed", "unknown", "not_applicable", undefined] as const) expect(codes(s)).toEqual([]);
  });

  test("copy names the setting", () => {
    expect(tProblem.codes.child_process_restrictions.detail()).toContain("Disable child process restrictions");
  });
});

describe("doctor", () => {
  test("setting on: the row is ok and the exit code stays 0", async () => {
    const report = await runDoctor(host("ready"), createCliOut({ stdout: () => {}, stderr: () => {} }));
    const row = report.checks.find((c) => c.key === "child_process_restrictions");
    expect(row).toMatchObject({ group: "situs", state: "ok" });
  });

  test("setting off: an error row with the fix hint, report not ok, exit code 1", async () => {
    const h = host("ready", true);
    let stdout = "";
    const out = createCliOut({ stdout: (s) => (stdout += s), stderr: () => {} });
    const code = await doctorCommand({ values: { json: true }, positionals: [] }, { out, host: async () => h });
    const report = JSON.parse(stdout);
    const row = report.checks.find((c: { key: string }) => c.key === "child_process_restrictions");
    expect(row).toMatchObject({ state: "error", action: "ui", params: { sdk: 36 } });
    expect(row.label).toContain("Disable child process restrictions");
    expect(report.ok).toBe(false);
    expect(code).toBe(1);
  });

  test("getprop failing: a warning, never an error", async () => {
    const h = host("ready");
    (h.system().android as FakeAndroid).failing = true;
    const report = await runDoctor(h, createCliOut({ stdout: () => {}, stderr: () => {} }));
    expect(report.checks.find((c) => c.key === "child_process_restrictions")?.state).toBe("warning");
  });
});

describe("init", () => {
  test("setting off: boot step warns and leaves a manual step; setting on: nothing", async () => {
    const off = ctxOf(host("fresh", true), "fresh");
    const sOff = await bootStep.detect(off);
    expect(bootStep.plan(off, sOff).some((l) => l.kind === "warning" && l.text.includes("Disable child process"))).toBe(
      true,
    );
    await bootStep.apply(off, sOff);
    expect(off.state.manual.some((m) => m.includes("Disable child process"))).toBe(true);
    const on = ctxOf(host("fresh"), "fresh");
    const sOn = await bootStep.detect(on);
    expect(bootStep.plan(on, sOn).some((l) => l.text.includes("Disable child process"))).toBe(false);
  });
});

describe("web", () => {
  const status = (state: ChildProcessState): ChildProcessStatus => ({ state, sdk: 36, confirmable: false });
  const row = (state: IntegrationCheck["state"], params = {}): IntegrationCheck => ({
    key: "child_process_restrictions",
    state,
    params,
    detail: null,
  });
  const integration = (...checks: IntegrationCheck[]) =>
    ({ ready: true, checks, issues: [] }) as unknown as Integration;

  test("banner: only super admins, only while required, gone as soon as the check passes", () => {
    expect(bannerVisible("super_admin", status("required"))).toBe(true);
    for (const s of ["ok", "confirmed", "unknown", "not_applicable"] as const)
      expect(bannerVisible("super_admin", status(s))).toBe(false);
    expect(bannerVisible("super_admin", undefined)).toBe(false);
    expect(bannerVisible("admin", status("required"))).toBe(false);
    expect(bannerVisible("user", status("required"))).toBe(false);
  });

  test("deploy blocker text names the fix", () => {
    expect(blockerText({ deployBlocker: "child_process", managed: true })).toBe(
      tSite.errorCodes.child_process_restrictions_required,
    );
  });

  test("Setup card: the row keeps the card open until it is ok; copy per state", () => {
    expect(setupNeeded(integration(row("error")))).toBe(true);
    expect(setupNeeded(integration(row("warning")))).toBe(true);
    expect(setupNeeded(integration(row("ok")))).toBe(false);
    expect(checkText(row("error"))).toContain("Required");
    expect(checkText(row("ok", { confirmed: true }))).toContain("by hand");
    expect(checkText(row("ok"))).not.toContain("by hand");
  });
});
