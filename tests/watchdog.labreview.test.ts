// Findings A1-A4 and the MED/LOW ones of the review of scripts/phone-lab/watchdog-lab.sh. Parts of the script run with
// stubs; `--cleanup` runs whole, with every phone path moved into a temp world whose ps, kill and pg_ctl are stubs.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { type World, world } from "./watchdog.harness.test";

setDefaultTimeout(30_000);
const source = await Bun.file(join(import.meta.dir, "../scripts/phone-lab/watchdog-lab.sh")).text();
const ROOT = "/data/data/com.termux/files";
const cut = (from: string, to: string) => {
  const i = source.indexOf(from);
  const j = source.indexOf(to, i + 1);
  if (i < 0 || j < 0) throw new Error(`watchdog-lab.sh has no ${from} .. ${to}`);
  return source.slice(i, j);
};
let w: World;
let lab: string;
beforeEach(() => {
  w = world("labreview");
  lab = join(w.home, "sites-lab3");
  for (const t of ["awk", "cat", "cut", "dd", "grep", "readlink", "tail", "tee"])
    symlinkSync(Bun.which(t) as string, join(w.prefix, "bin", t));
});
afterEach(() => w.cleanup());

const move = (text: string) =>
  text
    .replaceAll(`${ROOT}/home`, w.home)
    .replaceAll(`${ROOT}/usr`, w.prefix)
    .replaceAll("/proc/", `${w.proc}/`)
    .replaceAll("/system/bin/getprop", join(w.prefix, "bin/getprop"));
function sh(text: string, ...args: string[]) {
  expect(move(text)).not.toContain("/data/data");
  w.write(join(w.root, "part.sh"), `${move(text)}\n`);
  const env = { PATH: join(w.prefix, "bin"), PREFIX: w.prefix, PROC_ROOT: w.proc };
  const r = Bun.spawnSync(w.cmd(args, join(w.root, "part.sh")), { env, cwd: w.root, timeout: 20_000 });
  return { code: r.exitCode, out: r.stdout.toString(), err: r.stderr.toString() };
}
const isNum = cut("is_num() {", "\nfor t in 0");
const readers = () => [isNum, cut("tick() (", "cmdline() ("), cut("cmdline() (", "# Lab processes")].join("\n");

describe("A1 no variable crosses a function", () => {
  const stubs = `NAMES="a"; PASS=0; SERVICES="panel sshd site-lab"; SV="$PWD/sv"; LAB="$PWD"
check_real() { echo "check $1"; }; step() { echo "step $1"; }; stand_in() { mkdir -p "$SV/$1"; }; sleep() { :; }
up() { :; }; no_runsvdir() { :; }; one_runsvdir() { :; }; same() { :; }; log_has() { echo "log_has $1"; }
pid_of() { echo 5; }; tick() { echo 6; }; wd() { echo wd; }; finish() { echo "finish $1"; exit "$1"; }
fell() { echo "fell $*"; }`;
  const parts = () =>
    [cut("ok() {", "one_runsvdir()"), cut("\neach() (", "kept()"), cut("kept() (", "ended()")].join("\n");
  test("step 7 really runs for mine and for pm2", () => {
    mkdirSync(join(w.root, "sv/site-lab"), { recursive: true });
    const r = sh(`${stubs}\n${parts()}\n${cut('step "7', 'step "8')}\necho end`);
    expect(r.err).toBe("");
    const lines = r.out.split("\n");
    for (const n of ["mine", "pm2"]) {
      expect(lines).toContain(`  ok   ${n} up`);
      expect(lines).toContain(`fell panel sshd site-lab ${n}`);
      expect(lines).toContain(`log_has ${n}: orphan`);
      expect(lines).toContain(`check after ${n}`);
      expect(existsSync(join(w.root, "sv", n, "down"))).toBe(true);
    }
    expect(existsSync(join(w.root, "sv/site-lab/down"))).toBe(false);
    expect(lines).toContain("end");
  });
  test("remember, each, fell and the others change no variable of their caller", () => {
    const real = cut("kill_each() (", "PM=");
    const fake = "lab_runsvdir() { echo 5; }; lab_runsv() { echo 5; }; lab_kill() { p=x; n=x; }";
    const set = "n=1 p=1 t=1 rc=1 e_n=1 r_n=1 arg=1 old=1 new=1 s=1";
    const r = sh(`${stubs}\n${fake}\n${parts()}\n${real}\n${set}
remember; each kept; fell a b; kill_each x < /dev/null
echo "$n$p$t$rc$e_n$r_n$arg$old$new$s"`);
    expect(r.out.trim().split("\n").at(-1)).toBe("1111111111");
  });
  test("a main-level loop never uses a variable that a { } function writes", () => {
    const braces = [...source.matchAll(/^(\w+)\(\) \{([\s\S]*?)(?:\n\}|\}$)/gm)].map((m) => m[2] as string).join("\n");
    for (const [, v] of source.matchAll(/^for (\w+) in/gm))
      expect(braces).not.toMatch(new RegExp(`\\b${v}=|\\bfor ${v}\\b|read[^;\n]* ${v}\\b`));
  });
});

describe("A2 pg_ctl only for the throwaway postgres", () => {
  let pg: string;
  beforeEach(() => {
    pg = join(lab, "usr/var/lib/postgresql");
    mkdirSync(pg, { recursive: true });
    w.write(join(lab, "real.pids"), "31002 1000 sshd\n");
    w.postgres(500, {}, pg);
  });
  const stop = () => sh(`${readers()}\n${cut("lab_pg_stop() (", "# --- helpers")}\nlab_pg_stop`);
  test("proven: pg_ctl with exact arguments", () => {
    expect(stop().code).toBe(0);
    expect(w.calls()).toEqual([`pg_ctl [-D] [${pg}] [stop] [-m] [fast] [-w] [-t] [60]`]);
  });
  const pm = (pid: string | number, dir = pg, start: string | number = w.epochOf(1_000_000)) =>
    w.write(join(pg, "postmaster.pid"), `${pid}\n${dir}\n${start}\n`);
  test.each<[string, () => void]>([
    ["stale file, pid reused by a foreign process", () => w.addProc(500, { args: ["node", "app"], cwd: "/" })],
    ["pid reused in the lab folder", () => w.addProc(500, { args: ["vi"], cwd: pg })],
    ["pid reused by another postgres", () => w.addProc(500, { args: ["postgres", "-D", w.pgdata], cwd: w.pgdata })],
    ["another postgres that sits in our folder", () => w.addProc(500, { args: ["postgres", "-D", w.pgdata], cwd: pg })],
    ["a prefix of the command line", () => w.addProc(500, { args: ["postgres", "-D", pg, "-x"], cwd: pg })],
    ["one argument instead of three", () => w.addProc(500, { args: [`postgres -D ${pg}`], cwd: pg })],
    ["another folder", () => w.addProc(500, { args: ["postgres", "-D", pg], cwd: "/" })],
    ["started 20 s later", () => w.addProc(500, { args: ["postgres", "-D", pg], cwd: pg, start: 1_002_000 })],
    ["started 20 s earlier", () => w.addProc(500, { args: ["postgres", "-D", pg], cwd: pg, start: 998_000 })],
    ["pid is real", () => w.write(join(lab, "real.pids"), "500 1000000 postgres\n")],
    ["no baseline", () => rmSync(join(lab, "real.pids"))],
    ["empty baseline", () => w.write(join(lab, "real.pids"), "")],
    ["no process", () => rmSync(join(w.proc, "500"), { recursive: true })],
    ["no postmaster.pid", () => rmSync(join(pg, "postmaster.pid"))],
    ["negative pid", () => pm(-500)],
    ["pid 1", () => pm(1)],
    ["pid 0", () => pm(0)],
    ["letters as start", () => pm(500, pg, "abc")],
    ["folder of another cluster", () => pm(500, w.pgdata)],
  ])("%s: refused", (_, change) => {
    change();
    const r = stop();
    expect(w.calls()).toEqual([]);
    expect(r.out).toContain("REFUSED");
    expect(r.code).toBe(9);
  });
  test("it is the only call of pg_ctl stop", () => {
    expect(source.match(/\bpg_ctl\S* -D \S+ stop/g)).toHaveLength(1);
  });
});

describe("A3 Android setting", () => {
  test.each(["true", "", "0", "FALSE", "false x"])("getprop says %p: exit 2 before anything is made", (v) => {
    w.stub("getprop", `[ "$1" = persist.sys.fflag.override.settings_enable_monitor_phantom_procs ] && echo "${v}"`);
    const r = sh(source, "--run", join(w.root, "part.sh"));
    expect(r.code).toBe(2);
    expect(r.err).toContain("child process restrictions are not disabled");
    expect(existsSync(lab)).toBe(false);
  });
  test("no getprop: exit 2", () => {
    const r = sh(source, "--run", join(w.root, "part.sh"));
    expect([r.code, r.err.includes("got 'unreadable'")]).toEqual([2, true]);
  });
  test("false: goes on to the next check", () => {
    w.stub("getprop", "echo false");
    expect(sh(source, "--run", join(w.root, "part.sh")).err).toContain("missing tool");
  });
  test("the process count is printed", () => {
    w.stub("ps", "echo 1; echo 2; echo 3");
    const line = source.split("\n").find((l) => l.includes("processes now")) as string;
    expect(sh(line).out).toMatch(/^processes now: +3$|^processes now: 3$/m);
    expect(source.indexOf(line)).toBeLessThan(source.indexOf("# --- readers"));
  });
});

describe("A4 cleanup", () => {
  const svc = () => join(lab, "usr/var/service");
  function labWorld() {
    const pg = join(lab, "usr/var/lib/postgresql");
    for (const d of [
      pg,
      join(lab, "bin"),
      join(lab, "home/panel"),
      ...["panel", "sshd", "mine"].map((n) => join(svc(), n)),
    ])
      mkdirSync(d, { recursive: true });
    w.write(join(lab, "real.pids"), "26501 1000000 runsv sshd\n");
    const rows: string[] = [];
    const add = (pid: number, ppid: number, args: string[], cwd: string) => {
      w.addProc(pid, { args, ppid, cwd });
      rows.push(`${pid} ${ppid} ${args.join(" ")}`);
    };
    // real
    add(26495, 1, ["runsvdir", w.svdir], w.prefix);
    add(26501, 26495, ["runsv", "sshd"], w.svdir);
    add(12392, 26501, ["sshd", "-D", "-e"], w.svdir);
    add(12025, 12026, ["./panel"], join(w.home, "panel"));
    add(12026, 26495, ["runsv", "mine"], w.svdir);
    // lab: two runsvdir and two runsv of one service, as after a race
    add(101, 1, [join(lab, "usr/bin/runsvdir"), svc()], `${lab}/usr`);
    add(102, 1, [join(lab, "usr/bin/runsvdir"), svc()], `${lab}/usr`);
    add(103, 101, ["runsv", "panel"], join(svc(), "panel"));
    add(104, 1, ["runsv", "panel"], join(svc(), "panel"));
    add(105, 101, ["runsv", "mine"], join(svc(), "mine"));
    add(106, 103, ["./panel"], join(lab, "home/panel"));
    add(107, 1, [join(lab, "bin/sshd"), "listen"], join(svc(), "sshd"));
    add(108, 1, ["postgres", "-D", pg], pg);
    w.write(join(pg, "postmaster.pid"), `108\n${pg}\n${w.epochOf(1_000_000)}\n`);
    w.write(join(w.root, "ps3"), `${rows.join("\n")}\n`);
    // `ps -ww -eo pid=,ppid=,args=` and `ps -ww -eo pid=,args=`
    w.stub(
      "ps",
      `case "$3" in *ppid*) exec cat "$PREFIX/../ps3" ;; *) exec awk '{$2=""; print}' "$PREFIX/../ps3" ;; esac`,
    );
    return pg;
  }
  test("ends every lab process, each once, and no real one, also without a healthy server", () => {
    const pg = labWorld();
    const r = sh(source, "--cleanup");
    expect(r.code).toBe(0);
    expect(r.out).not.toContain("12025"); // the real ./panel is not even tried
    const kills = w.calls().filter((c) => c.startsWith("kill"));
    expect(kills.map((c) => Number(/\[(\d+)\]$/.exec(c)?.[1])).sort()).toEqual([101, 102, 103, 104, 105, 106, 107]);
    expect(w.calls().filter((c) => c.startsWith("pg_ctl"))).toEqual([
      `pg_ctl [-D] [${pg}] [stop] [-m] [fast] [-w] [-t] [60]`,
    ]);
  });
  test("a real process with a new pid since the start is refused, even in the lab's folder", () => {
    labWorld();
    sh(source, "--cleanup");
    const pids = readFileSync(join(lab, "real.pids"), "utf8");
    for (const p of ["12392", "12025", "26495", "12026"]) expect(pids).toMatch(new RegExp(`^${p} `, "m"));
    expect(pids).not.toMatch(/^10\d /m);
  });
  test("a stale postmaster.pid is left alone", () => {
    const pg = labWorld();
    w.write(join(pg, "postmaster.pid"), `12392\n${pg}\n${w.epochOf(1_000_000)}\n`);
    sh(source, "--cleanup");
    expect(w.calls().some((c) => c.startsWith("pg_ctl"))).toBe(false);
  });
  test("without a lab: exit 2", () => expect(sh(source, "--cleanup").code).toBe(2));
  test.each([[[]], [["--cleanup", "x"]], [["--run"]], [["--run", "/nonexistent"]]])("usage: %p", (args) => {
    const r = sh(source, ...args);
    expect([r.code, r.err.startsWith("usage:")]).toEqual([2, true]);
  });
  test("the panel's, sshd's and postgres' children are not in the baseline, pm2's apps are", () => {
    w.write(
      join(w.root, "in"),
      "10 1 /x/runsvdir /s\n11 10 runsv panel\n12 11 ./panel\n13 12 cloudflared tunnel list\n14 10 runsv sshd\n15 14 sshd -D\n16 15 sshd-session\n17 10 runsv pm2\n18 17 node pm2\n19 18 php\n20 10 runsv postgres\n21 20 postgres\n22 21 postgres: x\n23 1 bash\n",
    );
    const r = sh(`${cut("baseline_pids() (", "healthy()")}\nbaseline_pids < in`);
    expect(r.out.trim().split("\n").sort()).toEqual(["10", "11", "12", "14", "15", "17", "18", "19", "20", "21"]);
  });
  test("a lost terminal or pipe: traps set, output goes to a file, then cleanup", () => {
    expect(source).toMatch(/^trap interrupted INT TERM HUP PIPE$/m);
    const r = sh(
      `LAB=$PWD; finish() { echo "finish $1"; exit 1; }\n${cut("interrupted() {", "\nstep()")}\ntrap interrupted PIPE\n/bin/kill -s PIPE $$\necho no`,
    );
    expect([r.code, r.out]).toEqual([1, ""]);
    expect(readFileSync(join(w.root, "interrupted.out"), "utf8")).toBe("interrupted\nfinish 1\n");
  });
  test("a mismatch stops at once, says how to clean up, and documents the detached run", () => {
    const r = sh(
      `LAB=$PWD\n${readers()}\n${cut("check_real() {", "# --- the ONLY")}\necho "500 1 sshd" > real.pids\ncheck_real x\necho no`,
    );
    expect(r.code).toBe(3);
    expect(r.out).toContain("sh watchdog-lab.sh --cleanup");
    expect(source).toContain("setsid nohup sh watchdog-lab.sh --run");
    expect(w.calls()).toEqual([]);
  });
});

describe("MED and LOW", () => {
  const check = (pids: string | null) => {
    if (pids !== null) w.write(join(w.root, "real.pids"), pids);
    return sh(`LAB=$PWD\n${readers()}\n${cut("check_real() {", "# --- the ONLY")}\ncheck_real x\necho passed`);
  };
  test.each([[null], [""]])("real.pids %p: stop", (pids) => {
    const r = check(pids);
    expect([r.code, r.out.includes("passed")]).toEqual([3, false]);
  });
  test("real.pids with live processes: passes", () => {
    w.addProc(500, { args: ["x"], start: 7 });
    expect(check("500 7 x\n").out).toContain("passed");
  });
  test.each<[string, number]>([
    ["1 2 runsvdir\n3 4 runsv sshd\n", 1],
    ["1 2 /x/runsvdir\n3 4 sshd\n", 0],
    ["1 2 runsvdir\n3 4 /x/sshd\n", 0],
    ["1 2 runsv runsvdir\n3 4 sshd\n", 1],
    ["1 2 runsvdir\n3 4 xsshd\n", 1],
    ["", 1],
  ])("healthy %p: %d", (pids, code) => {
    w.write(join(w.root, "b"), pids);
    expect(sh(`${cut("healthy() (", "baseline() {")}\nhealthy b`).code).toBe(code);
  });
  test("fell signals every pid of a list, and reports a refusal", () => {
    const r = (refuse: string) =>
      sh(`LAB=$PWD SV=$PWD/sv\nlab_runsvdir() { echo 1; echo 2; }\nlab_runsv() { echo "3\n4"; }\ntick() { echo 9; }
lab_kill() { echo "lab_kill $1 $2 $3"; [ "$1" != "${refuse}" ]; }\n${cut("kill_each() (", "PM=")}\nfell x; echo "rc $?"`);
    expect(r("").out.match(/lab_kill \d/g)).toEqual(["lab_kill 1", "lab_kill 2", "lab_kill 3", "lab_kill 4"]);
    expect(r("").out).toContain("rc 0");
    expect(r("1").out).toContain("rc 1");
    expect(r("1").out).toContain("lab_kill 4");
  });
  describe("postmaster.pid in step 5", () => {
    const orig = "500\n/d\n1764500000\n5432\n  ready\n";
    const run = (body: string) => sh(`LAB=$PWD PM=$PWD/pm\n${cut("put_pm() (", "# Ends everything")}\n${body}`);
    beforeEach(() => w.write(join(w.root, "pm"), orig));
    const pm = () => readFileSync(join(w.root, "pm"), "utf8");
    test("only the start line changes, same length; restore brings it back", () => {
      expect(run("spoil_pm").code).toBe(0);
      expect(pm()).toBe(orig.replace("1764500000", "1000000000"));
      expect(run("restore_pm").code).toBe(0);
      expect(pm()).toBe(orig);
    });
    test("never removed, never truncated", () => {
      expect(cut("put_pm() (", "# Ends everything")).not.toMatch(/(>|mv|rm)\s*"\$PM"|mv "\$PM"/);
      expect(cut("put_pm() (", "spoil_pm")).toContain("conv=notrunc");
    });
    test("a newer postgres is not overwritten", () => {
      run("spoil_pm");
      w.write(join(w.root, "pm"), "501\n/d\n1764500099\n");
      run("restore_pm");
      expect(pm()).toBe("501\n/d\n1764500099\n");
    });
    test("cleanup restores it before anything else", () => {
      const body = cut("clean_lab() (", "\n)");
      expect(body.split("\n")[1]?.trim()).toBe("restore_pm");
    });
  });
  test("B6, B7: the lab sets the test flag for the watchdog and tests its own is_num", () => {
    expect(source.match(/PANEL_WATCHDOG_TEST=1/g)).toHaveLength(2);
    const r = sh(
      source.replace(isNum, () => "is_num() { :; }"),
      "--cleanup",
    );
    expect([r.code, r.err.startsWith("is_num is broken")]).toEqual([2, true]);
  });
  const survive = (after: string) =>
    sh(`PASS=0; step() { :; }; check_real() { :; }; up() { :; }; one_runsvdir() { :; }; finish() { exit "$1"; }; SERVICES=
lab_runsvdir() { echo 101; }; tick() { cat t; }; same() ( [ "$(tick)" = "$2" ] ); echo 5 > t
sleep() { echo "slept $1"; ${after}; }\n${cut("ok() {", "one_runsvdir()")}\n${cut('step "6b', 'step "7')}`);
  test("launcher survival: the same runsvdir 60 s later", () => {
    expect(survive(":").code).toBe(0);
    expect(survive(":").out).toContain("slept 60");
    expect(survive("echo 6 > t").code).toBe(1); // another process now
    expect(cut('step "6 the', 'step "6b')).toContain("setsid -w");
  });
  test("B4: step 3 expects degraded and no runsvdir", () => {
    const part = cut('step "3', 'step "4');
    expect(part).toContain('ok "no runsvdir" no_runsvdir');
    expect(part).toContain("degraded: runsvdir is dead");
  });
});
