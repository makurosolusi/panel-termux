// Failures, malformed input, concurrency and the last check before a signal (PLAN/11 §3.5) of panel-watchdog.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { chmodSync, existsSync, readFileSync, renameSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { incident, type Proc, SCRIPT, type World, world } from "./watchdog.harness.test";

setDefaultTimeout(30_000);
let w: World;
beforeEach(() => {
  w = world("safety");
  w.addService("site-need"); // something that lacks its runsv, or there is nothing to repair
});
afterEach(() => w.cleanup());

const source = readFileSync(SCRIPT, "utf8");
/** A copy of the script with `from` replaced; fails when it does not match exactly once (a stale mutation). */
function mutant(...edits: [from: string, to: string][]): string {
  let text = source;
  for (const [from, to] of edits) {
    expect(text.split(from)).toHaveLength(2);
    text = text.replace(from, () => to);
  }
  const f = join(w.root, "mutant");
  writeFileSync(f, text);
  return f;
}
const sshd = () => {
  w.addService("sshd", 31002);
  w.addProc(31002, { args: ["sshd", "-D", "-e"], cwd: w.dir("sshd") });
};

describe("the last check before the signal", () => {
  const CALL = 'if ! signal_term "$1" "$2" "$3"; then';
  const CHECK = '  proven "$1" "$2" "$3" || exit 1\n  exec "$PREFIX/bin/kill"';
  const clobber: [string, string] = [CALL, 'if ! signal_term "$1" 31002 "$3"; then'];

  test("mutation: a target clobbered after planning (the sshd incident) is blocked", () => {
    w.panel();
    sshd();
    const r = w.run([], mutant(clobber));
    expect(r.code).toBe(1);
    expect(w.calls()).toEqual([]);
    expect(w.log()[0]).toContain("panel: did not signal 12025");
  });
  test("mutation: without that check the same clobber does hit sshd, so the test above can fail", () => {
    w.panel();
    sshd();
    const f = mutant(clobber, [CHECK, '  exec "$PREFIX/bin/kill"']);
    w.stub("sleep", w.bye("12025"));
    w.run([], f);
    expect(w.acts()[0]).toBe("kill 31002");
  });
  test.each(["0", "1", "-1", "-12025", "12025 31002", "", "012025", "*"])("mutation: target %p is blocked", (t) => {
    w.panel();
    expect(w.run([], mutant([CALL, `if ! signal_term "$1" '${t}' "$3"; then`])).code).toBe(1);
    expect(w.calls()).toEqual([]);
  });
  test("mutation: another service name is blocked", () => {
    sshd();
    w.panel();
    expect(w.run([], mutant([CALL, "if ! signal_term sshd 31002 1000000; then"])).code).toBe(1);
    expect(w.calls()).toEqual([]);
  });
  test("mutation: a fully proven postgres is still never signalled", () => {
    w.panel();
    w.postgres();
    expect(w.run([], mutant([CALL, "if ! signal_term postgres 12471 1000000; then"])).code).toBe(1);
    expect(w.calls()).toEqual([]);
  });
  test("mutation: a helper cannot change the signal function's caller, and the other way round", () => {
    w.panel();
    sshd();
    const f = mutant(["proven() ( running", "proven() ( p=31002; pid=31002; rec_pid=31002; running"]);
    w.run([], f);
    expect(w.acts()).toEqual(["kill 12025", "service-daemon"]);
  });
  // Real races: the kill stub that ends cloudflared changes the panel between the plan and its signal.
  test.each<[string, Partial<Proc>]>([
    ["recycled as sshd", { args: ["sshd", "-D"], start: 4_000_000, cwd: "/" }],
    ["same start, now sshd", { args: ["sshd", "-D"] }],
    ["same command, other start", { start: 4_000_000 }],
    ["adopted by a new runsv", { ppid: 55 }],
  ])("panel %s between plan and signal: not signalled", (_, o) => {
    w.cloudflared();
    w.panel();
    w.addProc(777, { args: ["./panel"], cwd: join(w.home, "panel"), pgrp: 7209, ...o });
    const next = join(w.root, "next");
    renameSync(join(w.proc, "777"), next);
    w.stub("kill", `${w.rec("kill")}\n${w.bye("2387")}; ${w.bye("12025")}; /bin/mv '${next}' '${w.proc}/12025'`);
    w.run();
    expect(w.acts()).toEqual(["kill 2387", "service-daemon"]); // and started, because cloudflared was stopped
  });
  test("postmaster.pid changed between plan and stop: pg_ctl is not run, runsvdir is started, degraded", () => {
    w.panel();
    w.postgres();
    w.stub("kill", `echo 999 > '${w.pgdata}/postmaster.pid'; ${w.bye("12025")}`);
    expect(w.run().code).toBe(1);
    expect(w.calls()).toEqual(["service-daemon [start]"]);
    expect(w.log()[0]).toContain("(stopped orphans: panel 12025), degraded: postgres: 12471 changed, not stopped");
  });
  test("only signal_term signals", () => {
    const code = source.split("\n").filter((l) => !/^\s*#/.test(l));
    expect(code.filter((l) => /\b(kill|pkill|killall|timeout)\b/.test(l) && !l.includes("for t in sh kill"))).toEqual([
      '  exec "$PREFIX/bin/kill" -s TERM "$2"',
      "if [ $DRY = 0 ]; then timeout -k 2 10 termux-wake-lock </dev/null >/dev/null 2>&1; fi", // its own child
    ]);
    expect(source).toMatch(/signal_term\(\) \(\n[^}]*?exec "\$PREFIX\/bin\/kill" -s TERM "\$2"\n\)/);
    expect(code.some((l) => /\beval\b|\bKILL\b|\bsv\b/.test(l))).toBe(false);
  });
});

describe("failures", () => {
  const notStarted = (why: string) => {
    expect(w.run().code).toBe(1);
    expect(w.acts()).not.toContain("service-daemon");
    expect(w.log()).toHaveLength(1);
    expect(w.log()[0]).toContain(why);
  };
  const degraded = (why: string, ...acts: string[]) => {
    expect(w.run().code).toBe(1);
    expect(w.acts()).toEqual([...acts, "service-daemon"]);
    expect(w.log()).toHaveLength(1);
    expect(w.log()[0]).toContain("now running as 9000");
    expect(w.log()[0]).toContain(`degraded: ${why}`);
  };
  test("cloudflared ignores TERM: one TERM, no KILL, nothing else touched, not started", () => {
    incident(w, "site");
    w.stub("kill", w.rec("kill"));
    notStarted("cloudflared: 2387 ignored TERM");
    expect(w.calls()).toEqual(["kill [-s] [TERM] [2387]"]);
  });
  test("panel ignores TERM after cloudflared ended: postgres stopped, runsvdir started, degraded", () => {
    incident(w, "site");
    w.stub("kill", `${w.rec("kill")}\n[ "$3" = 12025 ] || ${w.bye('"$3"')}`);
    degraded("panel: 12025 ignored TERM", "kill 2387", "kill 12025", "pg_ctl");
  });
  test("pg_ctl fails after the others ended: never KILL, runsvdir started, degraded", () => {
    incident(w, "site");
    w.stub("pg_ctl", "exit 1");
    degraded("postgres: pg_ctl stop failed for 12471", "kill 2387", "kill 12025");
    expect(existsSync(join(w.proc, "12471"))).toBe(true);
  });
  test("postgres still runs after pg_ctl said ok, others ended: runsvdir started, degraded", () => {
    incident(w, "site");
    w.stub("pg_ctl", "exit 0");
    degraded("postgres: 12471 is still running", "kill 2387", "kill 12025");
  });
  test("C4 /proc stays unreadable after a stop: fail closed, the log says what was stopped", () => {
    w.cloudflared();
    w.stub("kill", `${w.rec("kill")}\n${w.bye("2387")}; echo x > "$PROC_ROOT/1/stat"`);
    notStarted("/1 (stopped orphans: cloudflared 2387)");
    expect(w.acts()).toEqual(["kill 2387"]);
  });
  test("C4 /proc is unreadable for a moment after a stop: looked at again, then started", () => {
    w.cloudflared();
    const ok = readFileSync(join(w.proc, "1/stat"), "utf8").trim();
    w.stub("kill", `${w.rec("kill")}\n${w.bye("2387")}; echo x > "$PROC_ROOT/1/stat"`);
    w.stub("sleep", `echo '${ok}' > "$PROC_ROOT/1/stat"`);
    expect(w.run().code).toBe(0);
    expect(w.acts()).toEqual(["kill 2387", "service-daemon"]);
  });
  test("TERM to the watchdog itself after a stop: runsvdir is started all the same, with default signals", () => {
    w.cloudflared();
    // $PPID of the stub is the watchdog that this test started
    w.stub("kill", `${w.rec("kill")}\n${w.bye("2387")}; /bin/kill -s TERM "$PPID"`);
    w.stub(
      "service-daemon",
      `${w.rec("service-daemon")}\n${w.runsvdirUp}; /bin/kill -s TERM $$; echo ignored >> "$PREFIX/../calls"`,
    );
    expect(w.run().code).toBe(0);
    expect(w.acts()).toEqual(["kill 2387", "service-daemon"]);
  });
  test("cloudflared ends by itself just before its signal, then the panel fails: gone counts as stopped", () => {
    w.cloudflared();
    w.panel();
    w.stub("kill", `${w.bye("2387")}; exit 1`);
    degraded("panel: did not signal 12025");
  });
  test("postgres ends while cloudflared drains: started", () => {
    w.cloudflared();
    w.postgres();
    w.stub("kill", `${w.rec("kill")}\n${w.bye("2387")}; ${w.bye("12471")}`);
    expect(w.run().code).toBe(0);
    expect(w.log()[0]).toContain("cloudflared 2387 postgres 12471");
  });
  test("cloudflared already gone when its turn comes, then the panel fails: gone counts as stopped", () => {
    w.cloudflared();
    w.panel();
    // the preflight is over once the trap is set; the shell builtin cannot be stubbed, so end it in the text
    const f = mutant(["trap : HUP INT TERM PIPE", `trap : HUP INT TERM PIPE; ${w.bye("2387")}`]);
    w.stub("kill", "exit 1");
    expect(w.run([], f).code).toBe(1);
    expect(w.acts()).toEqual(["service-daemon"]);
  });
  test("pg_ctl fails and nothing was stopped: not started", () => {
    w.postgres();
    w.stub("pg_ctl", "exit 1");
    notStarted("postgres: pg_ctl stop failed for 12471");
  });
  test("pg_ctl says ok but postgres still runs, nothing stopped: not started", () => {
    w.postgres();
    w.stub("pg_ctl", "exit 0");
    notStarted("postgres: 12471 is still running");
  });
  test("kill fails: not started", () => {
    w.cloudflared();
    w.stub("kill", "exit 1");
    notStarted("cloudflared: did not signal 2387");
  });
  test("panel ends by itself before the signal: goes on", () => {
    w.panel();
    w.stub("kill", `${w.bye("12025")}; exit 1`);
    expect(w.run().code).toBe(0);
    expect(w.acts()).toEqual(["service-daemon"]);
  });
  test("service-daemon exit code is ignored, the process counts", () => {
    w.stub("service-daemon", `${w.runsvdirUp}; exit 1`);
    expect(w.run().code).toBe(0);
  });
  test("service-daemon starts nothing: failed", () => {
    w.stub("service-daemon", "exit 0");
    expect(w.run().code).toBe(1);
    expect(w.log()[0]).toContain("did not bring it up");
  });
  test("next run after a failure finishes the job", () => {
    incident(w, "site");
    w.stub("kill", "exit 1");
    w.run();
    w.stub("kill", `${w.rec("kill")}\n${w.bye('"$3"')}`);
    expect(w.run().code).toBe(0);
    expect(w.acts()).toEqual(["kill 2387", "kill 12025", "pg_ctl", "service-daemon"]);
  });
  test("log is rotated once", () => {
    w.run();
    const f = join(w.logdir, "panel-watchdog/log");
    w.write(f, "x".repeat(100_001));
    rmSync(join(w.proc, "9000"), { recursive: true });
    w.run();
    expect(w.log()).toHaveLength(1);
    expect(readFileSync(`${f}.1`, "utf8")).toHaveLength(100_001);
  });
  test("the command line of cloudflared (token) is never logged", () => {
    w.cloudflared(2387, { args: ["cloudflared", "tunnel", "run", "--token", "fake-token"] }); // test-only
    w.run();
    expect(w.log().join()).not.toContain("fake-token");
    expect(w.run(["--dry-run"]).out).not.toContain("fake-token");
  });
});

describe("malformed and unreadable", () => {
  const refuses = (why: string) => {
    const r = w.run();
    expect(r.err).toBe("");
    expect(r.code).toBe(1);
    expect(w.calls()).toEqual([]);
    expect(w.log()[0]).toContain(why);
  };
  const sup = (f: string) => join(w.dir("panel"), f);
  test.each<[string, string, string | Buffer]>([
    ["empty status", "supervise/status", ""],
    ["short status", "supervise/status", Buffer.alloc(19, 64)],
    ["long status", "supervise/status", Buffer.alloc(40, 64)],
    ["zero status", "supervise/status", Buffer.alloc(20)],
    ["huge pid in status", "supervise/status", Buffer.concat([Buffer.from([64]), Buffer.alloc(19, 255)])],
    ["letters as pid", "supervise/pid", "abc\n"],
    ["negative pid", "supervise/pid", "-12025\n"],
    ["two pids", "supervise/pid", "12025 31002\n"],
    ["other pid", "supervise/pid", "31002\n"],
    ["leading zero", "supervise/pid", "012025\n"],
    ["init", "supervise/pid", "1\n"],
    ["shell syntax", "supervise/pid", "$(touch pwned)\n"],
    ["glob", "supervise/pid", "*\n"],
    ["empty proc", "proc", ""],
    ["proc without start", "proc", "12025\n"],
    ["proc with a third field", "proc", "12025 1000000 1\n"],
    ["letters in proc", "proc", "12025 abc\n"],
  ])("%s: refused", (_, file, content) => {
    w.panel();
    w.write(sup(file), content);
    refuses("panel: supervise or proc files are malformed");
  });
  test("proc with another start tick: refused", () => {
    w.panel();
    w.write(sup("proc"), "12025 1000001\n");
    refuses("panel: process 12025 has another start time");
  });
  test("status missing while pid is there: refused", () => {
    w.panel();
    unlinkSync(sup("supervise/status"));
    refuses("malformed");
  });
  test("/proc missing: refused", () => {
    rmSync(w.proc, { recursive: true });
    refuses("cannot read");
  });
  test("/proc without any process: refused", () => {
    rmSync(join(w.proc, "1"), { recursive: true });
    refuses("no process visible");
  });
  test.each(["stat", "cmdline"])("a process whose %s cannot be read: refused (it could be runsvdir)", (f) => {
    w.addProc(70, { args: ["x"] });
    if (process.getuid?.() === 0) unlinkSync(join(w.proc, "70", f));
    else chmodSync(join(w.proc, "70", f), 0);
    refuses("cannot read");
  });
  test.each(["", "garbage", "70 (x) S", "70 (x) S 1 a 0"])("stat %p: refused", (s) => {
    w.addProc(70, { args: ["x"] });
    w.write(join(w.proc, "70/stat"), s);
    refuses("cannot read");
  });
  test("self/stat malformed: refused", () => {
    w.write(join(w.proc, "self/stat"), "x");
    refuses("self/stat");
  });
  test("no SVDIR: refused", () => {
    rmSync(w.svdir, { recursive: true });
    refuses("no folder");
  });
});

describe("dry run and lock", () => {
  test("the incident: prints every decision, changes nothing at all", () => {
    incident(w, "site");
    const before = w.tree();
    const r = w.run(["--dry-run"]);
    expect(r.code).toBe(0);
    expect(r.out.trim().split("\n")).toEqual([
      "cloudflared: TERM orphan 2387",
      "panel: TERM orphan 12025",
      "pm2: skip, has down",
      "postgres: pg_ctl stop -m fast orphan 12471",
      "site-adminneo: none, its run script reaps",
      "site-makuro-solusi: none, its run script reaps",
      "site-need: none, its run script reaps",
      "ssh-agent: skip, has down",
      "sshd: none, never touched",
      "would start runsvdir",
    ]);
    expect(w.tree()).toEqual(before);
  });
  test("a refusal and a live runsvdir: printed, nothing changed", () => {
    incident(w, "up");
    let before = w.tree();
    const r = w.run(["--dry-run"]);
    expect(r.code).toBe(1);
    expect(r.out).toContain("refused: pm2: orphan app");
    expect(w.tree()).toEqual(before);
    w.addProc(21738, { args: ["runsvdir", w.svdir] });
    before = w.tree();
    expect(w.run(["--dry-run"]).out).toBe("runsvdir 21738 is alive: nothing to do\n");
    expect(w.tree()).toEqual(before);
  });
  test("unknown arguments: usage, nothing done", () => {
    for (const a of [["-n"], ["--dry-run", "x"], [""]]) expect(w.run(a).code).toBe(2);
    expect(w.calls()).toEqual([]);
    expect(w.stamp()).toBe(false);
  });
  test("five at once: one acts, and a started daemon does not hold the lock", async () => {
    incident(w, "site");
    // the daemon stays alive after the watchdog ended, with whatever descriptors it inherited
    w.stub(
      "service-daemon",
      `echo service-daemon >> '${w.root}/calls'; /bin/sleep 2 >/dev/null 2>&1 & ${w.runsvdirUp}`,
    );
    w.stub("pg_ctl", `/bin/sleep 0.3\n${w.pgBody("")}`);
    const runs = Array.from({ length: 5 }, () =>
      Bun.spawn(w.cmd(), { env: w.env(), stdout: "ignore", stderr: "ignore" }),
    );
    expect(await Promise.all(runs.map((r) => r.exited))).toEqual([0, 0, 0, 0, 0]);
    expect(w.acts()).toEqual(["kill 2387", "kill 12025", "pg_ctl", "service-daemon"]);
    expect(w.log()).toHaveLength(1);
    rmSync(join(w.logdir, "panel-watchdog/last-run"));
    expect(w.run().code).toBe(0);
    expect(w.stamp()).toBe(true); // got the lock although the "daemon" still runs
  });
});
