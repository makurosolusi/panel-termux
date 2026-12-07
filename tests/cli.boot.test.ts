// Boot outage (POCO 2026-12-04): the boot script logs each boot, starts runit and runs the watchdog, all time-limited;
// init rewrites an outdated script of ours; doctor reports a boot that left no log line.
import { afterAll, describe, expect, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir, uptime } from "node:os";
import { join } from "node:path";
import { BOOT_LOG_MAX_BYTES, bootLogPath, bootLogState } from "@/cli/boot.log";
import { type CliPaths, probePaths } from "@/cli/cli.host";
import { createFakeHost, type FakeHost } from "@/cli/cli.host.fake";
import { setCliLocale } from "@/cli/cli.locale";
import { createCliOut } from "@/cli/cli.output";
import { runDoctor } from "@/cli/doctor.command";
import { BOOT_SCRIPT, bootScript, classifyBootScript, watchdogFile } from "@/cli/init.boot";
import { parseInitArgs } from "@/cli/init.command";
import type { InitContext, ModeDecision } from "@/cli/init.types";
import { watchdogStep } from "@/cli/init.watchdog";

const tmp = mkdtempSync(join(tmpdir(), "panel-cli-boot-"));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));
let n = 0;
const dir = () => {
  const d = join(tmp, String(n++));
  mkdirSync(d, { recursive: true });
  return d;
};
const silent = createCliOut({ stdout: () => {}, stderr: () => {} });
const bootMs = () => Date.now() - uptime() * 1000;
const HOUR = 3_600_000;

// test-only: the 0.6.0–0.7.0 boot script, as shipped
const shipped06 = (p: CliPaths) => `#!${p.prefix}/bin/sh
# Written by panel init: when the phone boots, Termux is kept awake and runit starts every service.
${p.prefix}/bin/termux-wake-lock
export SVDIR="${p.svdir}" LOGDIR="${p.logdir}"
exec ${p.prefix}/bin/service-daemon start
`;

describe("boot script run (sh, stub tools)", () => {
  /** A PREFIX whose bin holds recording stubs for the Termux tools and the real date/mkdir/wc/mv. */
  function world(withWatchdog = true) {
    const root = dir();
    const paths: CliPaths = {
      home: join(root, "home"),
      prefix: join(root, "usr"),
      varDir: join(root, "usr/var"),
      tmpDir: join(root, "usr/tmp"),
      binDir: join(root, "usr/bin"),
      svdir: join(root, "usr/var/service"),
      logdir: join(root, "usr/var/log"),
      panelDir: join(root, "home/panel"),
    };
    const bin = join(paths.prefix, "bin");
    mkdirSync(bin, { recursive: true });
    mkdirSync(paths.panelDir, { recursive: true });
    const calls = join(root, "calls");
    const stub = (file: string, body: string) => {
      writeFileSync(file, `#!/bin/sh\n${body}\n`);
      chmodSync(file, 0o755);
    };
    stub(join(bin, "timeout"), `echo "timeout $1 $2 $3" >> "${calls}"; shift 3; exec "$@"`);
    stub(join(bin, "termux-wake-lock"), `echo wake-lock >> "${calls}"`);
    stub(join(bin, "service-daemon"), `echo "service-daemon $* SVDIR=$SVDIR" >> "${calls}"`);
    if (withWatchdog) stub(watchdogFile(paths), `echo watchdog >> "${calls}"`);
    for (const t of ["date", "mkdir", "wc", "mv"]) symlinkSync(Bun.which(t) as string, join(bin, t));
    const script = join(root, "boot.sh");
    writeFileSync(script, bootScript(paths));
    const run = () => Bun.spawnSync(["/bin/sh", script], { env: {} }).exitCode;
    const lines = () => (existsSync(calls) ? readFileSync(calls, "utf8").trim().split("\n") : []);
    return { paths, run, lines, log: bootLogPath(paths) };
  }

  test("one log line per boot, then wake lock, runit and the watchdog, each under timeout", () => {
    const w = world();
    const before = Math.floor(Date.now() / 1000);
    expect(w.run()).toBe(0);
    expect(w.run()).toBe(0);
    const log = readFileSync(w.log, "utf8").trim().split("\n");
    expect(log).toHaveLength(2);
    expect(Number(log[0]?.split(" ")[0])).toBeGreaterThanOrEqual(before);
    expect(log[0]).toContain(" boot: ");
    expect(w.lines().slice(0, 6)).toEqual([
      "timeout -k 2 10",
      "wake-lock",
      "timeout -k 2 30",
      `service-daemon start SVDIR=${w.paths.svdir}`,
      "timeout -k 2 60",
      "watchdog",
    ]);
  });

  test("no watchdog installed: runit still starts, exit 0", () => {
    const w = world(false);
    expect(w.run()).toBe(0);
    expect(w.lines()).toContain(`service-daemon start SVDIR=${w.paths.svdir}`);
    expect(w.lines()).not.toContain("watchdog");
  });

  test("the log is bounded: past the limit it moves to .1 before the new line", () => {
    const w = world();
    mkdirSync(w.paths.logdir, { recursive: true });
    writeFileSync(w.log, "x".repeat(BOOT_LOG_MAX_BYTES + 1));
    expect(w.run()).toBe(0);
    expect(readFileSync(`${w.log}.1`, "utf8")).toHaveLength(BOOT_LOG_MAX_BYTES + 1);
    expect(readFileSync(w.log, "utf8").trim().split("\n")).toHaveLength(1);
  });
});

describe("init rewrites an outdated boot script (watchdog step, every mode)", () => {
  function ctxOf(h: FakeHost): InitContext {
    return {
      host: h,
      args: parseInitArgs({ yes: true }),
      mode: "upgrade",
      decision: { mode: "upgrade" } as ModeDecision,
      out: silent,
      tty: false,
      canAsk: false,
      prompt: h.tty,
      state: { changed: [], manual: [] },
      confirmRisky: async () => true,
      guardSigint: (fn) => fn(),
      resumeCommand: () => "panel init",
    };
  }
  const place = (h: FakeHost, text: string) => {
    const file = join(probePaths(h.paths).bootDir, BOOT_SCRIPT);
    mkdirSync(probePaths(h.paths).bootDir, { recursive: true });
    writeFileSync(file, text);
    return file;
  };

  test("a shipped 0.6 script is replaced by the current one; plan says so", async () => {
    const h = createFakeHost("ready", { root: dir() });
    const file = place(h, shipped06(h.paths));
    expect(classifyBootScript(h.paths).kind).toBe("old");
    const ctx = ctxOf(h);
    const s = await watchdogStep.detect(ctx);
    expect(watchdogStep.plan(ctx, s).some((l) => l.text.startsWith("Updating the boot script"))).toBe(true);
    await watchdogStep.apply(ctx, s);
    expect(readFileSync(file, "utf8")).toBe(bootScript(h.paths));
    expect(ctx.state.changed).toContain(file);
    expect(classifyBootScript(h.paths).kind).toBe("current");
  });

  test("a hand-edited script is left alone", async () => {
    const h = createFakeHost("ready", { root: dir() });
    const custom = `${shipped06(h.paths)}echo mine\n`;
    const file = place(h, custom);
    expect(classifyBootScript(h.paths).kind).toBe("custom");
    const ctx = ctxOf(h);
    await watchdogStep.apply(ctx, await watchdogStep.detect(ctx));
    expect(readFileSync(file, "utf8")).toBe(custom);
  });
});

describe("doctor: did the last boot run the script", () => {
  function phone(log: string | null, scriptAgeMs = 2 * HOUR) {
    setCliLocale({ locale: "en", source: "default" });
    const h = createFakeHost("ready", { root: dir() });
    const file = join(probePaths(h.paths).bootDir, BOOT_SCRIPT);
    mkdirSync(probePaths(h.paths).bootDir, { recursive: true });
    writeFileSync(file, bootScript(h.paths));
    const at = new Date(bootMs() - scriptAgeMs);
    utimesSync(file, at, at);
    if (log !== null) {
      mkdirSync(h.paths.logdir, { recursive: true });
      writeFileSync(bootLogPath(h.paths), log);
    }
    return h;
  }
  const line = (ms: number) => `${Math.floor(ms / 1000)} 2026-12-04 06:33:00 boot: up 1 min\n`;

  test("no log at all, or only a line from an earlier boot → missed, with the causes in the hint", async () => {
    for (const h of [phone(null), phone(line(bootMs() - HOUR))]) {
      expect(bootLogState(h.paths, bootMs())).toBe("missed");
      const row = (await runDoctor(h, silent)).checks.find((c) => c.key === "termux_boot_ran");
      expect(row?.state).toBe("warning");
      expect(row?.hint).toContain("open the Termux:Boot app once");
      expect(row?.hint).toContain("Unrestricted");
    }
  });

  test("a line since this boot → ok", async () => {
    const h = phone(`${line(bootMs() - 3 * HOUR)}${line(bootMs() + 30_000)}`);
    expect(bootLogState(h.paths, bootMs())).toBe("ran");
    expect((await runDoctor(h, silent)).checks.find((c) => c.key === "termux_boot_ran")?.state).toBe("ok");
  });

  test("script written after this boot, or an older script without the log → no row", async () => {
    const fresh = phone(null, -60_000);
    expect(bootLogState(fresh.paths, bootMs())).toBeNull();
    expect((await runDoctor(fresh, silent)).checks.some((c) => c.key === "termux_boot_ran")).toBe(false);
    const old = phone(null);
    writeFileSync(join(probePaths(old.paths).bootDir, BOOT_SCRIPT), shipped06(old.paths));
    utimesSync(join(probePaths(old.paths).bootDir, BOOT_SCRIPT), new Date(0), new Date(0));
    expect(bootLogState(old.paths, bootMs())).toBeNull();
  });
});
