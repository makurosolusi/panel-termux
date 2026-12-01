// Findings C1-C4 (panel-watchdog) and A1, A2 + the real reaper step (phone lab) of the review after lab 03.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type Proc, type World, world } from "./watchdog.harness.test";

setDefaultTimeout(30_000);
const labDir = join(import.meta.dir, "../scripts/phone-lab");
const source = readFileSync(join(labDir, "watchdog-lab.sh"), "utf8");
const reaper = readFileSync(join(labDir, "watchdog-lab.reaper.sh"), "utf8");
const results = join(import.meta.dir, "../PLAN/debate/11-runit-lab2-results.md");
const PREFIX = "/data/data/com.termux/files/usr";
const cut = (from: string, to: string) => {
  const i = source.indexOf(from);
  const j = source.indexOf(to, i + 1);
  if (i < 0 || j < 0) throw new Error(`watchdog-lab.sh has no ${from} .. ${to}`);
  return source.slice(i, j);
};
let w: World;
beforeEach(() => {
  w = world("lab3");
  for (const t of ["awk", "cat", "chmod", "cp", "dash", "dirname", "grep", "mkfifo"])
    symlinkSync(Bun.which(t) ?? "/bin/sh", join(w.prefix, "bin", t));
});
afterEach(() => w.cleanup());

function refused(why: string) {
  expect(w.run().code).toBe(1);
  expect(w.acts()).toEqual([]);
  expect(w.log()[0]).toContain(why);
}
function started() {
  expect(w.run().code).toBe(0);
  expect(w.acts()).toEqual(["service-daemon"]);
}

describe("C1 an unknown service with another start time", () => {
  const add = (n: string, o: Partial<Proc>) => {
    w.addService(n, 900);
    w.addProc(900, { args: ["node", "x"], cwd: "/", start: 1_002_000, ...o }); // 20 s off
  };
  test.each(["mine", "pm2", "ssh-agent"])("%s: an orphan anywhere is refused", (n) => {
    add(n, {});
    refused(`${n}: process 900 has another start time`);
  });
  test("with a proc file of another tick too", () => {
    add("mine", {});
    w.write(join(w.dir("mine"), "proc"), "900 1000000\n");
    refused("mine: process 900 has another start time");
  });
  test("somebody's child is not it", () => {
    add("mine", { ppid: 5 });
    started();
  });
  test.each(["panel", "cloudflared", "postgres"])(
    "%s: an orphan that is nothing like it is still a recycled pid",
    (n) => {
      add(n, {});
      started();
    },
  );
});

describe("C2 pm2 ends every orphan below ~/sites", () => {
  const orphan = (cwd: string, o: Partial<Proc> = {}) => {
    w.addService("pm2");
    w.addProc(900, { args: ["x"], cwd, ...o });
  };
  test.each(["a", "a/b/c", ".hidden", "a b/c", "gone (deleted)"])("cwd ~/sites/%s: refused", (d) => {
    orphan(join(w.home, "sites", d));
    refused("pm2: orphan app 900");
  });
  test("cwd unreadable: refused", () => {
    orphan("/");
    rmSync(join(w.proc, "900/cwd"));
    refused("pm2: orphan app 900");
  });
  test("readlink missing: refused", () => {
    orphan("/");
    rmSync(join(w.prefix, "bin/readlink"));
    refused("pm2: orphan app");
  });
  test.each(["sites", "sites2/a", "x/sites/a", ""])("cwd ~/%s is not below it", (d) => {
    orphan(join(w.home, d));
    started();
  });
  test("somebody's child below it, or pm2 with down: started", () => {
    orphan(join(w.home, "sites/a/b"), { ppid: 5 });
    started();
    rmSync(join(w.proc, "9000"), { recursive: true });
    w.write(join(w.dir("pm2"), "down"), "");
    w.addProc(901, { args: ["x"], cwd: join(w.home, "sites/a/b") });
    expect(w.run().code).toBe(0);
  });
});

describe("C4 the scan right before the start", () => {
  test("sees a runsvdir that appeared while orphans were stopped", () => {
    w.cloudflared();
    w.stub("kill", `${w.rec("kill")}\n${w.bye("2387")}; ${w.runsvdirUp}`);
    expect(w.run().code).toBe(0);
    expect(w.acts()).toEqual(["kill 2387"]);
  });
  test("nothing had to be stopped: /proc unreadable by then is fail closed as well", () => {
    w.addService("site-a");
    // od is not needed for a site, so the first scan is over when tr is asked about a shell: break /proc there
    w.addProc(70, { args: ["sh", "x"], ppid: 5 });
    w.stub("tr", `echo x > "$PROC_ROOT/1/stat"; echo sh; echo x`);
    expect(w.run().code).toBe(1);
    expect(w.acts()).toEqual([]);
  });
});

/** Runs a part of the lab with every phone path moved into the temp world. */
function sh(text: string, ...args: string[]) {
  const moved = text.replaceAll("/data/data/com.termux/files/home", w.home).replaceAll(PREFIX, w.prefix);
  expect(moved).not.toContain("/data/data");
  w.write(join(w.root, "part.sh"), `${moved}\n`);
  const env = { PATH: join(w.prefix, "bin"), PREFIX: w.prefix, PROC_ROOT: w.proc };
  const r = Bun.spawnSync(w.cmd(args, join(w.root, "part.sh")), { env, cwd: w.root, timeout: 20_000 });
  return { code: r.exitCode, out: r.stdout.toString(), err: r.stderr.toString() };
}

describe("lab A1 pg_ctl status is retried for 10 s", () => {
  const run = (okAfter: number) => {
    w.stub("pg_ctl", `echo x >> n; [ "$(wc -l < n)" -gt ${okAfter} ]`);
    return sh(
      `REAL=${PREFIX} PG=x\nsleep() { echo "slept $1"; }\n${cut("pg_answers() (", "# Each named")}\npg_answers; echo "rc $?"`,
    ).out;
  };
  test("starting for 3 s: ok", () => expect(run(3)).toMatch(/^(slept 1\n){3}rc 0\n$/));
  test("never: fails after 10 s", () => expect(run(99)).toMatch(/^(slept 1\n){10}rc 1\n$/));
  test("step 6 uses it", () => expect(source).toContain('ok "postgres answers" pg_answers'));
});

describe("lab A2 a failing ps is a failure", () => {
  const fns = () =>
    [
      cut("is_num() {", "\nfor t in 0"),
      cut("procs() (", "# --- the real"),
      cut("one_runsvdir() (", "pg_answers()"),
      cut("kill_each() (", "PM="),
    ].join("\n");
  const run = (body: string) =>
    sh(`LAB=$PWD SV=$PWD/sv\nsleep() { :; }; tick() { echo 5; }; lab_kill() { :; }\n${fns()}\n${body}`);
  test.each(["exit 1", "exit 0", "echo '1 0 init'; exit 1"])("ps: %s", (body) => {
    w.stub("ps", body);
    for (const f of ["no_runsvdir", "one_runsvdir", "lab_runsvdir", "lab_runsv x", "lab_apps", "fell"])
      expect([f, run(`${f}; echo "rc $?"`).out.trim()]).toEqual([f, "rc 1"]);
  });
  test.each(["lab_runsvdir", "lab_runsv"])("fell fails when only %s does", (f) => {
    w.stub("ps", 'echo "1 0 init"');
    expect(run('fell x; echo "rc $?"').out).toContain("rc 0");
    expect(run(`${f}() { return 1; }; fell x; echo "rc $?"`).out).toContain("rc 1");
  });
  test("ps works: none, one, two", () => {
    const rows = (n: number) =>
      Array.from({ length: n }, (_, i) => `echo "${i + 5} 1 $PWD/usr/bin/runsvdir $PWD/sv"`).join("\n");
    const rc = (n: number, f: string) => {
      w.stub("ps", `echo "1 0 init"\n${rows(n)}`);
      return run(`${f}; echo "rc $?"`).out.trim();
    };
    expect([rc(0, "no_runsvdir"), rc(1, "no_runsvdir")]).toEqual(["rc 0", "rc 1"]);
    expect([rc(0, "one_runsvdir"), rc(1, "one_runsvdir"), rc(2, "one_runsvdir")]).toEqual(["rc 1", "rc 0", "rc 1"]);
  });
  test.each(["baseline", "cleanup"])("%s stops", (mode) => {
    w.stub("ps", "exit 1");
    const part =
      mode === "baseline"
        ? `${cut("baseline_pids() (", "check_real() {")}\nhealthy() { :; }\nbaseline`
        : `MODE=cleanup\nclean_lab() { echo cleaned; }\n${cut("baseline_pids() (", "baseline() {")}\n${cut("if [ $MODE = cleanup ]", "trap interrupted INT")}`;
    const r = sh(`LAB=$PWD\n${cut("procs() (", "# Lab processes")}\n${part}\necho on`);
    expect([r.code, r.out]).toEqual([2, ""]);
  });
  test("no other place calls ps for a decision", () => {
    expect(source.match(/\bps -/g)).toHaveLength(2); // procs, and the count printed at the start
  });
});

describe("step 9, the real reaper", () => {
  const lab = () => join(w.root, "lab");
  const head = () => `LAB=$PWD/lab SV=$PWD/lab/sv REAL=${PREFIX} REAPER='${results}' PASS=0 SERVICES=panel\n`;
  test("run, finish and reap are the blocks of the lab 02 results, verbatim", () => {
    mkdirSync(join(lab(), "sv"), { recursive: true });
    mkdirSync(join(lab(), "bin"));
    const r = sh(`${head()}${reaper}\nreal_site`);
    expect([r.code, r.err]).toEqual([0, ""]);
    const md = readFileSync(results, "utf8");
    for (const [f, h] of [
      ["run", "run.tpl"],
      ["finish", "finish.tpl"],
      ["reap", "reap"],
    ] as const) {
      const block = (md.split(`\n## ${h}\n`)[1] as string).split("```sh\n")[1]?.split("```")[0] as string;
      expect(block.length).toBeGreaterThan(300);
      const site = readFileSync(join(lab(), "sv/site-real", f), "utf8");
      const real = (p: string) => site.split(`${p}/lab/`)[0] as string;
      const cwd = (/(\S+)\/lab\/home\/sites\/real/.exec(site)?.[1] ?? "") as string;
      expect(site).toBe(
        block.replaceAll("@SITE@", `${cwd}/lab/home/sites/real`).replaceAll("@ARGV@", `${cwd}/lab/bin/site-real app`),
      );
      expect(real("nowhere")).toBe(site);
    }
  });
  test("a results file without the blocks: stops, and runsvdir never sees the folder", () => {
    mkdirSync(join(lab(), "sv"), { recursive: true });
    mkdirSync(join(lab(), "bin"));
    w.write(join(w.root, "empty.md"), "# nothing\n");
    const r = sh(`${head()}REAPER=$PWD/empty.md\n${reaper}\nreal_site`);
    expect(r.code).toBe(1);
    expect(existsSync(join(lab(), "sv/site-real"))).toBe(false);
  });
  const step = (copies: string, alive = true, reaped = true) =>
    sh(`${head()}${reaper}
step() { :; }; check_real() { :; }; up() { :; }; one_runsvdir() { :; }; sleep() { :; }; wd() { echo wd; }; pid_of() { echo 5; }
tick() { echo 6; }; real_site() { :; }; fell() { echo "fell $*"; }; finish() { echo "finish $1"; exit "$1"; }
same() { ${alive}; }; gone() { ${reaped}; }; lab_apps() { ${copies}; }
${cut("ok() {", "one_runsvdir()")}
reaper_step; echo end`);
  const copy = 'echo "7 $LAB/bin/site-real"';
  const other = 'echo "8 $LAB/bin/site-lab"';
  test("exactly one copy, twice, with other lab processes around: passes", () => {
    const r = step(`${copy}; ${other}`);
    expect(r.out).toContain("end");
    expect(r.out.match(/^fell panel site-real$/gm)).toHaveLength(2);
    expect(r.out.match(/^wd$/gm)).toHaveLength(2);
  });
  test.each<[string, string, boolean, boolean]>([
    ["two copies", `${copy}; ${copy}`, true, true],
    ["no copy", other, true, true],
    ["ps failed", "return 1", true, true],
    ["ps failed half way", `${copy}; return 1`, true, true],
    ["the orphan died with the tree, so nothing is proven", copy, false, true],
    ["the old orphan is still there", copy, true, false],
  ])("%s: fails", (_, copies, alive, reaped) => {
    const r = step(copies, alive, reaped);
    expect([r.code, r.out.includes("end")]).toEqual([1, false]);
  });
  test("off by default: the file is not even read without --reaper", () => {
    expect(source.match(/reaper_step|watchdog-lab\.reaper\.sh"/g)).toHaveLength(2);
    const stub = (...args: string[]) => {
      w.stub("getprop", "echo true"); // the Android check ends the script right after the arguments were read
      writeFileSync(join(w.root, "watchdog-lab.reaper.sh"), "echo sourced\n");
      return sh(source.replaceAll("/system/bin/getprop", join(w.prefix, "bin/getprop")), ...args);
    };
    expect(stub("--run", results).out).not.toContain("sourced");
    expect(stub("--run", results, "--reaper", results).out).toContain("sourced");
    expect(stub("--run", results, "--reaper", "/nonexistent").err).toContain("usage:");
  });
  test("it signals nothing itself", () => {
    expect(reaper.split("\n").filter((l) => !l.startsWith("#") && /\b(kill|pkill|pg_ctl|sv)\s/.test(l))).toEqual([]);
  });
});
