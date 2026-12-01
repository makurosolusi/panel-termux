// Harness of runit.real.test.ts: real runsvdir/runsv/sv/svlogd (from RUNIT_BIN or PATH) run the generated service
// scripts in a temp dir. Linux uses its real /proc, flock and setsid. macOS has none of them, so a small C program
// (`sh` and `setsid` stand-ins) writes a /proc entry for the process it becomes, and the test prunes entries of dead
// pids. Only processes of the test's own runit tree are signalled, each proven by a pid taken from that tree.
import {
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { installServiceDir } from "@/server/system/service.dir";
import { serviceFiles } from "@/server/system/service.script";
import { exe, SHELLS, stub } from "./service.scripts.harness";

const TOOLS = ["cat", "date", "ls", "mv", "readlink", "rm"];
const PERL = Bun.which("perl") as string;
const REAL_PROC = existsSync("/proc/self/stat");

/** Directory with runsvdir, runsv, sv and svlogd, or null (the test is then skipped). */
export function runitBin(): string | null {
  const dir = process.env.RUNIT_BIN || (Bun.which("runsvdir") ? Bun.which("runsvdir")?.replace(/\/runsvdir$/, "") : "");
  return dir && ["runsvdir", "runsv", "sv", "svlogd"].every((t) => existsSync(join(dir, t))) ? dir : null;
}
export const SKIP_MESSAGE =
  "runit.real: skipped, set RUNIT_BIN to a folder with runsvdir/runsv/sv/svlogd (or apt install runit)";

const PFS_C = `#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>
#include <limits.h>
#include <libgen.h>
#include <sys/stat.h>
#include <sys/sysctl.h>
static long long started(pid_t p) {
  int m[4] = {CTL_KERN, KERN_PROC, KERN_PROC_PID, p}; struct kinfo_proc k; size_t n = sizeof k;
  if (sysctl(m, 4, &k, &n, 0, 0) || !n) return 0;
  return (long long)k.kp_proc.p_un.__p_starttime.tv_sec * 1000000 + k.kp_proc.p_un.__p_starttime.tv_usec;
}
static void reg(void) {
  const char *proc = getenv("PFS_PROC"); if (!proc) return;
  pid_t me = getpid(); char d[PATH_MAX], t[PATH_MAX], f[PATH_MAX], cwd[PATH_MAX]; FILE *h;
  snprintf(d, sizeof d, "%s/%d", proc, me); mkdir(d, 0755);
  snprintf(t, sizeof t, "%s/.stat", d); snprintf(f, sizeof f, "%s/stat", d);
  if (!(h = fopen(t, "w"))) return;
  fprintf(h, "%d (app) S %d %d %d 0 -1 0 0 0 0 0 0 0 0 0 20 0 1 0 %lld 0 0\\n", me, getppid(), getpgrp(), getsid(0), started(me));
  fclose(h); rename(t, f);
  if (!getcwd(cwd, sizeof cwd)) return;
  snprintf(t, sizeof t, "%s/.cwd", d); snprintf(f, sizeof f, "%s/cwd", d);
  unlink(t); if (symlink(cwd, t) == 0) rename(t, f);
}
int main(int argc, char **argv) {
  if (!strcmp(basename(argv[0]), "setsid")) {
    if (argc < 2) return 2;
    if (setsid() < 0) setpgid(0, 0); /* a leader already: same result, no fork */
    reg(); execvp(argv[1], argv + 1); perror("setsid"); return 127;
  }
  reg(); const char *sh = getenv("PFS_SH"); argv[0] = "sh"; execv(sh ? sh : "/bin/dash", argv); perror("sh"); return 127;
}
`;
let pfs: string | null = null;
/** Compiled once per process; `sh` and `setsid` are hard links of it (macOS scans each new executable, so one inode). */
function compilePfs(): string {
  if (pfs) return pfs;
  const d = mkdtempSync(join(tmpdir(), "panel-pfs-"));
  writeFileSync(join(d, "pfs.c"), PFS_C);
  const r = Bun.spawnSync(["cc", "-O1", "-o", join(d, "setsid"), join(d, "pfs.c")]);
  if (r.exitCode !== 0) throw new Error(`cc failed: ${r.stderr}`);
  linkSync(join(d, "setsid"), join(d, "sh"));
  Bun.spawnSync([join(d, "sh"), "-c", "true"], { env: { PFS_SH: SHELLS[0] as string } }); // warms the scan
  pfsDir = d;
  pfs = d;
  return d;
}
let pfsDir: string | null = null;
/** afterAll: removes the compiled stand-ins. */
export function cleanPfs() {
  if (pfsDir) rmSync(pfsDir, { recursive: true, force: true });
  pfsDir = pfs = null;
}

/** sleep <s> that takes s / PFS_SLEEP_DIV: the scripts count seconds with sleep, so this shortens their waits. */
const FAST_SLEEP = `#!${PERL}\nselect(undef, undef, undef, ($ARGV[0] || 0) / ($ENV{PFS_SLEEP_DIV} || 1));\n`;
/** The app: logs its pid, optionally ignores TERM, lives 2 minutes. */
const APP = `#!${PERL}\n$| = 1; open(my $f, '>>', $ENV{APP_LOG}); print $f "$$\\n"; close $f;
$SIG{TERM} = 'IGNORE' if $ENV{APP_IGNORE_TERM}; print "app up $$\\n";
my $end = time + 120; select(undef, undef, undef, 0.05) while time < $end;\n`;

export const until = async (ok: () => boolean | Promise<boolean>, ms = 8000, what = "condition") => {
  for (const end = Date.now() + ms; !(await ok()); await Bun.sleep(25))
    if (Date.now() > end) throw new Error(`timed out after ${ms} ms waiting for ${what}`);
};

type Ps = { pid: number; ppid: number; stat: string; command: string };
const ps = (): Ps[] =>
  Bun.spawnSync(["ps", "-axo", "pid=,ppid=,stat=,command="])
    .stdout.toString()
    .split("\n")
    .flatMap((l) => {
      const m = l.trim().match(/^(\d+)\s+(\d+)\s+(\S+)\s+(.*)$/);
      return m
        ? [{ pid: +(m[1] as string), ppid: +(m[2] as string), stat: m[3] as string, command: m[4] as string }]
        : [];
    });

/** A temp Termux with `site-blog` installed and its own runit tree. `div` shortens the scripts' sleeps. */
export function realWorld({ div = 10, env = {} as Record<string, string> } = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "panel-real-")));
  const prefix = join(root, "usr");
  const bin = join(prefix, "bin");
  const svdir = join(prefix, "var/service");
  const proc = REAL_PROC ? "/proc" : join(root, "proc");
  const site = join(root, "sites", "blog");
  const dir = join(svdir, "site-blog");
  const logDir = join(prefix, "var/log/sv/site-blog");
  const token = `FASTLAB${process.pid}x${Math.floor(Math.random() * 1e9)}`;
  const appLog = join(root, "app.log");
  const runit = runitBin() as string;
  for (const d of [bin, svdir, site, logDir]) mkdirSync(d, { recursive: true });
  if (!REAL_PROC) {
    mkdirSync(join(proc, "sys/kernel/random"), { recursive: true });
    writeFileSync(join(proc, "sys/kernel/random/boot_id"), "fastlab-boot\n");
  }
  for (const t of TOOLS) symlinkSync(Bun.which(t, { PATH: "/bin:/usr/bin" }) as string, join(bin, t));
  for (const t of ["sv", "svlogd"]) symlinkSync(join(runit, t), join(bin, t));
  if (REAL_PROC) {
    symlinkSync(SHELLS[0] as string, join(bin, "sh"));
    for (const t of ["setsid", "flock"]) symlinkSync(Bun.which(t) as string, join(bin, t));
  } else {
    for (const n of ["sh", "setsid"]) linkSync(join(compilePfs(), n), join(bin, n));
    symlinkSync(stub("flock"), join(bin, "flock"));
  }
  exe(join(bin, "sleep"), FAST_SLEEP);
  const app = exe(join(root, "app"), APP);
  const runEnv = { PATH: "/usr/bin:/bin", PFS_PROC: proc, PFS_SH: SHELLS[0] as string, PFS_SLEEP_DIV: String(div) };
  /** The adapter spawns sv and flock from this process: its env must carry this world's (one world at a time). */
  const exportEnv = () => {
    for (const k of ["PFS_PROC", "PFS_SH", "PFS_SLEEP_DIV"] as const) process.env[k] = runEnv[k];
    process.env.PREFIX = prefix; // runTermux resolves sv and flock from it
  };
  /** Writes the service folder (no `down`: runsv starts it at once). */
  const install = (appEnv: Record<string, string> = {}) => {
    const entry = { name: "blog", cwd: site, script: app, args: [token], env: { APP_LOG: appLog, ...appEnv, ...env } };
    const files = serviceFiles(entry, { prefix, home: root, svdir, logDir, argv: [app, token], proc });
    installServiceDir(svdir, "site-blog", files, { down: false });
  };

  // --- the runit tree: every pid we may signal comes from here ---
  const mine = new Set<number>();
  const supers: ReturnType<typeof Bun.spawn>[] = [];
  const note = () => {
    const all = ps();
    const under = new Set(supers.filter((s) => s.exitCode === null).map((s) => s.pid));
    for (let grew = true; grew; ) {
      grew = false;
      for (const p of all)
        if (under.has(p.ppid) && !under.has(p.pid)) {
          under.add(p.pid);
          grew = true;
        }
    }
    for (const p of under) mine.add(p);
    return all;
  };
  /** Live copies of the app (the unique token is in its argv), zombies excluded. */
  const copies = () =>
    note()
      .filter((p) => p.command.includes(token) && !p.stat.startsWith("Z"))
      .map((p) => p.pid);
  let max = 0;
  const sampler = setInterval(() => (max = Math.max(max, copies().length)), 60);
  const pruner = setInterval(() => {
    if (REAL_PROC || !existsSync(proc)) return;
    for (const n of readdirSync(proc))
      if (/^\d+$/.test(n))
        try {
          process.kill(Number(n), 0); // probe, no signal
        } catch {
          rmSync(join(proc, n), { recursive: true, force: true });
        }
  }, 15);
  /** Signals a pid only if it is in our tree (or was seen there). */
  const signal = (pid: number, sig: NodeJS.Signals | 0) => {
    note();
    if (!mine.has(pid)) throw new Error(`refusing to signal ${pid}: not in this test's runit tree`);
    try {
      process.kill(pid, sig);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ESRCH") throw e;
    }
  };
  const alive = (pid: number) => {
    try {
      process.kill(pid, 0);
      return !ps().some((p) => p.pid === pid && p.stat.startsWith("Z"));
    } catch {
      return false;
    }
  };
  const runsvdir = () => {
    const s = Bun.spawn([join(runit, "runsvdir"), svdir], {
      cwd: root,
      env: { ...runEnv, PATH: `${runit}:/usr/bin:/bin` },
      stdin: "ignore",
      stdout: "ignore",
      stderr: "ignore",
    });
    supers.push(s);
    mine.add(s.pid);
    return s;
  };
  /** runsv of `site-blog` (a child of a runsvdir of ours). */
  const runsv = () =>
    note()
      .filter((p) => /runsv site-blog$/.test(p.command) && mine.has(p.pid))
      .map((p) => p.pid);
  /**
   * Kills runsv of `site-blog` and its log chain (runsv log, svlogd), as Android's killer does, but not the app. The
   * app keeps its pipe to a dead svlogd otherwise, and a new run's output would have no log.
   */
  const killRunsv = async () => {
    const all = note();
    const top = runsv();
    const kids = (p: number): number[] => all.filter((x) => x.ppid === p).flatMap((x) => [x.pid, ...kids(x.pid)]);
    const logs = top.flatMap(kids).filter((p) => /runsv log$|svlogd/.test(all.find((x) => x.pid === p)?.command ?? ""));
    for (const p of [...top, ...logs]) signal(p, "SIGKILL");
    await until(() => [...top, ...logs].every((p) => !alive(p)), 3000, "runsv and its log gone");
  };
  /** A process this test spawned itself, so cleanup may kill it. */
  const adopt = (pid: number) => void mine.add(pid);
  const svRun = async (...args: string[]) => {
    const p = Bun.spawn([join(runit, "sv"), ...args], {
      cwd: svdir,
      env: { ...process.env, SVDIR: svdir },
      stdout: "pipe",
      stderr: "pipe",
    });
    const [out, err, code] = await Promise.all([
      new Response(p.stdout).text(),
      new Response(p.stderr).text(),
      p.exited,
    ]);
    return { out: out + err, code };
  };
  const read = (...p: string[]) => (existsSync(join(dir, ...p)) ? readFileSync(join(dir, ...p), "utf8") : "");
  /** pid runsv recorded for the running app (0 = none). */
  const appPid = () => Number(read("supervise", "pid").trim()) || 0;
  const starts = () => (existsSync(appLog) ? readFileSync(appLog, "utf8").trim().split("\n").map(Number) : []);
  const runLog = () => (existsSync(join(logDir, "current")) ? readFileSync(join(logDir, "current"), "utf8") : "");

  const stop = async () => {
    clearInterval(sampler);
    for (let i = 0; i < 3; i++) {
      note();
      for (const s of supers) s.kill("SIGKILL"); // Bun's handle: only our runsvdir
      for (const p of runsv()) signal(p, "SIGKILL"); // runsv first, or it restarts the app
      if (existsSync(proc) && !REAL_PROC) for (const n of readdirSync(proc)) if (/^\d+$/.test(n)) mine.add(Number(n));
      for (const p of mine) if (alive(p)) signal(p, "SIGKILL");
      await Bun.sleep(30);
    }
    clearInterval(pruner);
  };
  const cleanup = async () => {
    await stop();
    rmSync(root, { recursive: true, force: true });
  };
  return {
    root,
    prefix,
    bin,
    svdir,
    dir,
    site,
    logDir,
    proc,
    app,
    token,
    install,
    runsvdir,
    runsv,
    killRunsv,
    adopt,
    exportEnv,
    copies,
    signal,
    alive,
    svRun,
    read,
    appPid,
    starts,
    runLog,
    cleanup,
    maxCopies: () => max,
  };
}
export type RealWorld = ReturnType<typeof realWorld>;
