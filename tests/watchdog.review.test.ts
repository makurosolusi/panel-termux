// Findings B1-B9 of the independent review of deploy/watchdog/panel-watchdog (2026-12-01).
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { incident, SCRIPT, type World, world } from "./watchdog.harness.test";

setDefaultTimeout(30_000);
let w: World;
beforeEach(() => {
  w = world("review");
});
afterEach(() => w.cleanup());

const state = (f: string) => join(w.logdir, "panel-watchdog", f);
function refused(why: string) {
  expect(w.run().code).toBe(1);
  expect(w.acts()).toEqual([]);
  expect(w.log()).toHaveLength(1);
  expect(w.log()[0]).toContain(why);
}
function idle(why?: string) {
  expect(w.run().code).toBe(0);
  expect(w.acts()).toEqual([]);
  expect(w.log()).toHaveLength(why ? 1 : 0);
  if (why) expect(w.log()[0]).toContain(why);
}
const started = (...acts: string[]) => {
  expect(w.run().code).toBe(0);
  expect(w.acts()).toEqual([...acts, "service-daemon"]);
};

describe("B1 a command line that cannot be read is never 'dead'", () => {
  const breakTr = (body: string) => w.stub("tr", body);
  test.each(["exit 1", "exit 0", "cat >/dev/null; exit 2"])("live runsvdir, tr: %s", (body) => {
    w.addService("site-a");
    w.addProc(21738, { args: ["runsvdir", w.svdir] });
    breakTr(body);
    refused("cannot read the command line of 21738");
  });
  test("tr missing", () => {
    w.addService("site-a");
    w.addProc(21738, { args: ["runsvdir", w.svdir] });
    unlinkSync(join(w.prefix, "bin/tr"));
    refused("cannot read the command line of 21738");
  });
  test("live runsv, tr fails: not counted as dead", () => {
    w.addService("site-a");
    w.addProc(600, { args: ["runsv", "site-a"], cwd: w.dir("site-a") });
    breakTr("exit 1");
    refused("cannot read the command line of 600");
  });
  test("an unrecorded panel that tr cannot read counts as one", () => {
    w.addService("panel");
    w.addProc(12025, { args: ["./panel"], cwd: join(w.home, "panel") });
    breakTr("exit 1");
    refused("panel: unrecorded orphan 12025");
  });
  test("a process that ends while tr reads it is simply gone", () => {
    w.addService("site-a");
    w.addProc(21738, { args: ["runsvdir", w.svdir] });
    breakTr(`[ -d "$PROC_ROOT/21738" ] || exec '${Bun.which("tr")}' "$@"; /bin/rm -rf "$PROC_ROOT/21738"; exit 1`);
    started();
  });
});

describe("B2 leftovers of dead processes do not block", () => {
  const sup = (f: string) => join(w.dir("panel"), f);
  beforeEach(() => w.addService("panel", 12025));
  test.each<[string, string, string | Buffer]>([
    ["empty status", "supervise/status", ""],
    ["short status", "supervise/status", Buffer.alloc(3, 64)],
    ["pid other than status", "supervise/pid", "12026\n"],
    ["letters as pid", "supervise/pid", "abc\n"],
    ["old proc", "proc", "900 5\n"],
    ["empty proc", "proc", ""],
  ])("%s, nothing alive: started", (_, f, content) => {
    w.write(sup(f), content);
    started();
  });
  test("empty status and empty pid: started", () => {
    w.write(sup("supervise/status"), "");
    w.write(sup("supervise/pid"), "");
    started();
  });
  test("live panel with a proc file of a dead earlier run: the status decides", () => {
    w.panel();
    w.write(sup("proc"), "900 5\n");
    started("kill 12025");
  });
  test("live panel with a proc file of a recycled earlier pid: the status decides", () => {
    w.panel();
    w.addProc(900, { args: ["bash"], ppid: 5, start: 4_000_000 });
    w.write(sup("proc"), "900 5\n");
    started("kill 12025");
  });
  test("a proc file that names another process that is alive: refused", () => {
    w.panel();
    w.addProc(900, { args: ["x"], start: 5 });
    w.write(sup("proc"), "900 5\n");
    refused("panel: supervise or proc files are malformed");
  });
  test("malformed, the named pid now belongs to somebody's child: not ours", () => {
    w.write(sup("supervise/status"), "");
    w.addProc(12025, { args: ["bash"], ppid: 5 });
    started();
  });
  test("malformed, but the named pid is an orphan: refused", () => {
    w.write(sup("supervise/status"), "");
    w.addProc(12025, { args: ["x"] });
    refused("panel: supervise or proc files are malformed, process 12025");
  });
});

describe("B3 preflight before anything is stopped", () => {
  const bins = [
    "sh",
    "kill",
    "setsid",
    "sleep",
    "tr",
    "service-daemon",
    "start-stop-daemon",
    "runsvdir",
    "runsv",
    "pg_ctl",
  ];
  // without sh and tr nothing gets as far as the preflight
  test.each(bins.filter((b) => !["sh", "tr"].includes(b)))("%s missing or not executable", (b) => {
    incident(w, "site");
    const f = join(w.prefix, "bin", b);
    rmSync(f);
    refused(`${f} cannot be run`);
    rmSync(state("log"));
    writeFileSync(f, "");
    refused(`${f} cannot be run`);
    rmSync(state("log"));
    unlinkSync(f);
    mkdirSync(f);
    refused(`${f} cannot be run`);
  });
  test("pg_ctl is not needed when there is no postgres to stop", () => {
    w.panel();
    unlinkSync(join(w.prefix, "bin/pg_ctl"));
    started("kill 12025");
  });
  test("var/run is not a folder", () => {
    w.panel();
    w.write(join(w.prefix, "var/run"), "");
    refused("var/run is not writable");
  });
  test.skipIf(process.getuid?.() === 0)("var/run, var or the pid file cannot be written", () => {
    w.panel();
    const run = join(w.prefix, "var/run");
    chmodSync(join(w.prefix, "var"), 0o555);
    refused("var is not writable");
    chmodSync(join(w.prefix, "var"), 0o755);
    mkdirSync(run, { mode: 0o555 });
    rmSync(state("log"));
    refused("var/run is not writable");
    chmodSync(run, 0o755);
    writeFileSync(join(run, "service-daemon.pid"), "1", { mode: 0o444 });
    rmSync(state("log"));
    refused("service-daemon.pid is not writable");
  });
  test("the dry run reports it too", () => {
    w.panel();
    unlinkSync(join(w.prefix, "bin/kill"));
    const r = w.run(["--dry-run"]);
    expect(r.code).toBe(1);
    expect(r.out).toContain("bin/kill cannot be run");
  });
});

describe("B4 only runsvdir died", () => {
  const all = () => {
    for (const [i, n] of ["panel", "site-a", "sshd"].entries()) {
      w.addService(n, 12000 + i);
      w.addProc(12000 + i, { args: ["x"], ppid: 600 + i });
      w.addProc(600 + i, { args: ["runsv", n], cwd: w.dir(n) });
    }
  };
  test("every service has its runsv: degraded, nothing started, logged once, stamp", () => {
    all();
    idle("degraded: runsvdir is dead");
    expect(existsSync(state("degraded"))).toBe(true);
    idle("degraded: runsvdir is dead"); // still one line
  });
  test("a service with down does not count", () => {
    all();
    w.addService("other");
    w.write(join(w.dir("other"), "down"), "");
    idle("degraded");
  });
  test.each(["sshd", "site-a"])("runsv of %s is dead: runsvdir is started", (n) => {
    all();
    rmSync(join(w.proc, n === "sshd" ? "602" : "601"), { recursive: true });
    started();
  });
  test("the stamp goes when runsvdir is back", () => {
    all();
    w.run();
    w.addProc(9000, { args: ["runsvdir", w.svdir] });
    w.run();
    expect(existsSync(state("degraded"))).toBe(false);
  });
});

test("B5 nothing is stopped after a refusal, and cloudflared is always first", () => {
  incident(w, "site");
  started("kill 2387", "kill 12025", "pg_ctl");
  expect(w.log()[0]).toContain("stopped orphans: cloudflared 2387 panel 12025 postgres 12471");
  expect(w.log()[0]).not.toContain("degraded");
});

describe("B6 inherited paths", () => {
  test.each([undefined, "", "0", "true", "1 "])("PANEL_WATCHDOG_TEST=%p: ignored", (flag) => {
    incident(w, "site");
    const { PANEL_WATCHDOG_TEST: _, ...env } = w.env();
    const before = w.tree();
    // --dry-run: should the paths ever come from the environment, this still changes nothing
    const r = Bun.spawnSync(w.cmd(["--dry-run"]), {
      env: flag === undefined ? env : { ...env, PANEL_WATCHDOG_TEST: flag },
    });
    expect(r.exitCode).toBe(1);
    expect(r.stdout.toString()).not.toContain("orphan");
    expect(w.tree()).toEqual(before);
  });
  test("with it, every path must be given", () => {
    for (const k of ["PREFIX", "HOME", "PROC_ROOT", "SVDIR", "LOGDIR"]) {
      const r = Bun.spawnSync(w.cmd(["--dry-run"]), { env: { ...w.env(), [k]: "" } });
      expect(r.exitCode).not.toBe(0);
      expect(r.stderr.toString()).toContain(k);
    }
  });
  test("the flag does not reach the services", () => {
    w.addService("site-a");
    w.stub("service-daemon", `echo "flag=[$PANEL_WATCHDOG_TEST]" >> "$PREFIX/../calls"\n${w.runsvdirUp}`);
    w.run();
    expect(w.calls()).toEqual(["flag=[]"]);
  });
});

describe("B7 is_num", () => {
  const text = readFileSync(SCRIPT, "utf8");
  const line = text.split("\n").find((l) => l.startsWith("is_num() {")) as string;
  test.each([
    ["is_num() { :; }", "accepts"],
    ["is_num() { return 1; }", "rejects"],
    [line.replace("| 0?*", ""), "accepts 01"],
    [line.replace(/\[ "\$[^\]]*\]/, ":"), "accepts 1234567890123456"],
  ])("%s: stops before anything", (body, why) => {
    incident(w, "site");
    const f = join(w.root, "mutant");
    writeFileSync(
      f,
      text.replace(line, () => body),
    );
    const before = w.tree();
    const r = w.run([], f);
    expect(r.code).toBe(1);
    expect(r.err).toContain(`is_num is broken: ${why}`);
    expect(w.tree()).toEqual(before);
  });
});

describe("B8 somebody is starting runsvdir", () => {
  test.each([
    ["service-daemon by sh", ["/x/sh", "/x/usr/bin/service-daemon", "start"]],
    ["service-daemon", ["service-daemon", "start"]],
    ["start-stop-daemon", ["/x/start-stop-daemon", "-S", "-b"]],
  ])("%s: skipped, logged once", (_, args) => {
    incident(w, "site");
    w.addProc(800, { args, ppid: 5 });
    idle("skipped: service-daemon or start-stop-daemon is running (800)");
    idle("skipped");
    rmSync(join(w.proc, "800"), { recursive: true });
    started("kill 2387", "kill 12025", "pg_ctl");
    expect(existsSync(state("busy"))).toBe(false); // the next one is news again
  });
  test("also when `read` only delivers the first argument", () => {
    incident(w, "site");
    w.addProc(800, { args: ["/x/sh", "/x/usr/bin/service-daemon", "start"], ppid: 5 });
    const f = join(w.root, "mutant");
    const text = readFileSync(SCRIPT, "utf8");
    const line = '    case "$c" in\n';
    expect(text.split(line)).toHaveLength(2);
    writeFileSync(
      f,
      text.replace(line, () => `    case "$p" in 800) c=/x/sh ;; esac\n${line}`),
    );
    w.run([], f);
    expect(w.acts()).toEqual([]);
    expect(w.log()[0]).toContain("skipped");
  });
  test("a zombie, or a command that only mentions it: not skipped", () => {
    w.addService("site-a");
    w.addProc(800, { args: ["service-daemon", "start"], state: "Z" });
    w.addProc(801, { args: ["vi", "/x/service-daemon"], ppid: 5 });
    started();
  });
  test("one that appears while we stop: waited for, no second start", () => {
    w.cloudflared();
    w.addProc(800, { args: ["service-daemon", "start"], ppid: 5 });
    const next = join(w.root, "next");
    Bun.spawnSync(["mv", join(w.proc, "800"), next]);
    w.stub("kill", `${w.rec("kill")}\n${w.bye("2387")}; /bin/mv '${next}' "$PROC_ROOT/800"`);
    w.stub("sleep", w.runsvdirUp);
    expect(w.run().code).toBe(0);
    expect(w.acts()).toEqual(["kill 2387"]);
  });
});

describe("B9 wake lock and sshd/down", () => {
  const wakes = () => (existsSync(join(w.root, "wakes")) ? readFileSync(join(w.root, "wakes"), "utf8") : "");
  test("every run takes the wake lock, with a timeout; a dry run does not", () => {
    w.addService("site-a");
    w.run(["--dry-run"]);
    expect(wakes()).toBe("");
    w.run();
    w.run(); // runsvdir alive
    expect(wakes()).toBe("timeout -k 2 10 termux-wake-lock\nlock\n".repeat(2));
  });
  test("no wake lock tool, or a failing one: the repair goes on", () => {
    w.addService("site-a");
    unlinkSync(join(w.prefix, "bin/termux-wake-lock"));
    started();
  });
  test.each(["dead", "alive"])("sshd/down, runsvdir %s: kept, logged once", (s) => {
    w.addService("site-a");
    w.addService("sshd");
    const down = join(w.dir("sshd"), "down");
    w.write(down, "");
    if (s === "alive") w.addProc(9000, { args: ["runsvdir", w.svdir] });
    w.run();
    w.run();
    expect(existsSync(down)).toBe(true);
    expect(w.log().filter((l) => l.includes("sshd has a down file"))).toHaveLength(1);
    rmSync(down);
    w.run();
    w.write(down, "");
    w.run();
    expect(w.log().filter((l) => l.includes("sshd has a down file"))).toHaveLength(2); // a new one is news
  });
});
