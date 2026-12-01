// Harness of the watchdog tests (no tests of its own): a temp PREFIX with stub tools that only record their calls, a
// fake /proc and a fake SVDIR. Nothing here can signal a real process: PREFIX/bin is the whole PATH and `kill` in it
// is a stub that deletes a folder of the fake /proc.
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export const SCRIPT = join(import.meta.dir, "../deploy/watchdog/panel-watchdog");
const SH = existsSync("/bin/dash") ? "/bin/dash" : existsSync("/usr/bin/dash") ? "/usr/bin/dash" : "/bin/sh";
/** Start tick of /proc/self, so "now" in the fake /proc. */
const SELF_TICK = 5_000_000;
/** Real tools the script may use; everything else must be a stub. */
const REAL_TOOLS = ["date", "mkdir", "mv", "od", "readlink", "rm", "tr", "wc"];

export type Proc = {
  args: string[];
  ppid?: number;
  pgrp?: number;
  start?: number;
  state?: string;
  cwd?: string;
  comm?: string;
};
export type Run = { code: number; out: string; err: string };

const rec = (tool: string) => `for a in "$@"; do l="$l [$a]"; done; echo "${tool}$l" >> "$PREFIX/../calls"`;
/** Shell: process `pid` of the fake /proc ends. */
const bye = (pid: string) => `/bin/rm -rf "$PROC_ROOT"/${pid}`;
/** Shell: a working `pg_ctl -D <dir> stop ...`; `after` runs before postgres ends. */
const pgBody = (after: string) =>
  `${rec("pg_ctl")}\nread -r p < "$2/postmaster.pid"\n${after}\n${bye('"$p"')}; /bin/rm -f "$2/postmaster.pid"`;
/** Shell: a runsvdir of $SVDIR appears. */
const runsvdirUp = `/bin/mkdir -p "$PROC_ROOT/9000" && printf 'runsvdir\\0%s\\0' "$SVDIR" > "$PROC_ROOT/9000/cmdline" && echo '9000 (runsvdir) S 1 9000 9000 ${"0 ".repeat(15)}${SELF_TICK}' > "$PROC_ROOT/9000/stat"`;
function writeStub(file: string, body: string, shebang = `#!${SH}`) {
  writeFileSync(file, `${shebang}\n${body}\n`);
  chmodSync(file, 0o755);
}
const STUBS = ["kill", "pg_ctl", "service-daemon", "setsid", "sleep", "flock", "timeout", "termux-wake-lock"];
/** Only checked for being there: the service-daemon stub plays their part. */
const IDLE_STUBS = ["start-stop-daemon", "runsvdir", "runsv"];
// One copy for all worlds: macOS scans every new executable, about 0.3 s each.
const shared = mkdtempSync(join(tmpdir(), "panel-watchdog-stubs-"));
process.on("exit", () => rmSync(shared, { recursive: true, force: true }));
writeStub(join(shared, "kill"), `${rec("kill")}\nfor p in "$@"; do :; done\n${bye('"$p"')}`);
writeStub(join(shared, "pg_ctl"), pgBody(""));
writeStub(join(shared, "service-daemon"), `${rec("service-daemon")}\n${runsvdirUp}`);
writeStub(join(shared, "setsid"), 'exec "$@"');
writeStub(join(shared, "sleep"), "exit 0");
writeStub(join(shared, "timeout"), 'echo "timeout $*" >> "$PREFIX/../wakes"; shift 3; exec "$@"');
writeStub(join(shared, "termux-wake-lock"), 'echo lock >> "$PREFIX/../wakes"');
for (const t of IDLE_STUBS) writeStub(join(shared, t), "exit 0");
// flock(1) with -n -o -E 0: perl closes the lock fd on exec, as -o does.
writeStub(
  join(shared, "flock"),
  `use Fcntl ':flock'; shift; shift; shift; shift; my $f = shift; open(my $h, '>>', $f) or exit 66;
flock($h, LOCK_EX | LOCK_NB) or exit 0; my $rc = system { $ARGV[0] } @ARGV; exit($rc >> 8);`,
  `#!${Bun.which("perl")}`,
);

export function world(name = "w") {
  const root = mkdtempSync(join(tmpdir(), `panel-watchdog-${name}-`));
  const prefix = join(root, "usr");
  const home = join(root, "home");
  const proc = join(root, "proc");
  const svdir = join(prefix, "var/service");
  const logdir = join(prefix, "var/log");
  const pgdata = join(prefix, "var/lib/postgresql");
  const callsFile = join(root, "calls");
  for (const d of [join(prefix, "bin"), join(prefix, "tmp"), join(home, "panel"), proc, svdir, logdir, pgdata])
    mkdirSync(d, { recursive: true });
  symlinkSync(SH, join(prefix, "bin/sh"));
  for (const t of REAL_TOOLS) symlinkSync(Bun.which(t) as string, join(prefix, "bin", t));
  for (const t of [...STUBS, ...IDLE_STUBS]) symlinkSync(join(shared, t), join(prefix, "bin", t));
  /** Replaces one stub for this world. */
  const stub = (tool: string, body: string) => {
    rmSync(join(prefix, "bin", tool), { force: true });
    writeStub(join(prefix, "bin", tool), body);
  };

  const addProc = (pid: number | string, p: Proc) => {
    const d = join(proc, String(pid));
    mkdirSync(d, { recursive: true });
    writeFileSync(join(d, "cmdline"), p.args.map((a) => `${a}\0`).join(""));
    const f = [p.state ?? "S", p.ppid ?? 1, p.pgrp ?? pid, ...Array(16).fill(0), p.start ?? 1_000_000, 0, 0];
    writeFileSync(join(d, "stat"), `${pid} (${p.comm ?? "x"}) ${f.join(" ")}\n`);
    rmSync(join(d, "cwd"), { force: true });
    symlinkSync(p.cwd ?? root, join(d, "cwd"));
  };
  addProc("self", { args: ["sh"], ppid: 5, pgrp: 5, start: SELF_TICK });
  addProc(1, { args: ["init"], ppid: 0, start: 1 });

  const epochOf = (tick: number) => Math.floor(Date.now() / 1000) - Math.floor((SELF_TICK - tick) / 100);
  const status = (pid: number, epoch: number, state: number) => {
    const b = Buffer.alloc(20);
    b.writeBigUInt64BE(BigInt(epoch) + 2n ** 62n + 10n, 0);
    b.writeUInt32LE(pid, 12);
    b[17] = 117; // "u"
    b[19] = state;
    return b;
  };
  const dir = (n: string) => join(svdir, n);
  /** A service folder as runsv leaves it, for main process `pid` started at `start` (0 = not running). */
  const addService = (n: string, pid = 0, start = 1_000_000, state = pid ? 1 : 0) => {
    const sup = join(dir(n), "supervise");
    mkdirSync(sup, { recursive: true });
    writeFileSync(join(sup, "pid"), pid ? `${pid}\n` : "");
    writeFileSync(join(sup, "status"), status(pid, epochOf(start), state));
  };
  const addPostmaster = (pid: number, data = pgdata, start = 1_000_000) =>
    writeFileSync(join(data, "postmaster.pid"), `${pid}\n${data}\n${epochOf(start)}\n5432\n`);

  const w = {
    root,
    prefix,
    home,
    proc,
    svdir,
    logdir,
    pgdata,
    stub,
    addProc,
    addService,
    addPostmaster,
    epochOf,
    status,
    dir,
    runsvdirUp,
    bye,
    rec,
    pgBody,
    write: (p: string, s: string | Buffer) => writeFileSync(p, s),
    panel: (pid = 12025, o: Partial<Proc> = {}) => {
      addService("panel", pid, o.start);
      addProc(pid, { args: ["./panel"], cwd: join(home, "panel"), pgrp: 7209, ...o });
    },
    cloudflared: (pid = 2387, o: Partial<Proc> = {}) => {
      addService("cloudflared", pid, o.start);
      const args = ["cloudflared", "tunnel", "--no-autoupdate", "run", "a97bf566"];
      addProc(pid, { args, cwd: dir("cloudflared"), pgrp: 7209, ...o });
    },
    postgres: (pid = 12471, o: Partial<Proc> = {}, data = pgdata) => {
      addService("postgres", pid, o.start);
      mkdirSync(data, { recursive: true });
      addPostmaster(pid, data, o.start);
      addProc(pid, { args: ["postgres", "-D", data], cwd: data, pgrp: 7209, ...o });
    },
    env: (): Record<string, string> => ({
      PANEL_WATCHDOG_TEST: "1",
      PROC_ROOT: proc,
      SVDIR: svdir,
      LOGDIR: logdir,
      PREFIX: prefix,
      HOME: home,
      PATH: "/nonexistent",
    }),
    cmd: (args: string[] = [], script = SCRIPT) => [SH, script, ...args],
    run(args: string[] = [], script = SCRIPT): Run {
      const r = Bun.spawnSync(w.cmd(args, script), { env: w.env(), cwd: root, timeout: 20_000 });
      return { code: r.exitCode, out: r.stdout.toString(), err: r.stderr.toString() };
    },
    calls: () => (existsSync(callsFile) ? readFileSync(callsFile, "utf8").trim().split("\n") : []),
    /** The calls without their arguments' noise: "kill 12025", "pg_ctl", "service-daemon". */
    acts: () =>
      w
        .calls()
        .map((c) =>
          c.replace(/^kill \[-s\] \[TERM\] \[(\d+)\]$/, "kill $1").replace(/^(pg_ctl|service-daemon) .*/, "$1"),
        ),
    log: () => {
      const f = join(logdir, "panel-watchdog/log");
      return existsSync(f) ? readFileSync(f, "utf8").trim().split("\n") : [];
    },
    stamp: () => existsSync(join(logdir, "panel-watchdog/last-run")),
    /** Every file with its content, to prove that nothing changed. */
    tree(d = root): string[] {
      return readdirSync(d, { withFileTypes: true }).flatMap((e) => {
        const p = join(d, e.name);
        return e.isDirectory()
          ? [p, ...w.tree(p)]
          : [e.isFile() && !p.includes("/bin/") ? `${p}=${readFileSync(p, "hex")}` : p];
      });
    },
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  };
  return w;
}
export type World = ReturnType<typeof world>;

/** POCO, 2026-12-01 08:02 (lab final.txt): runsvdir and every runsv dead, sshd's listener and pm2-runtime too. */
export function incident(w: World, pm2: "up" | "down" | "site") {
  w.addService("ssh-agent");
  w.write(join(w.dir("ssh-agent"), "down"), "");
  w.addService("sshd", 31002);
  w.addService("pm2", 26154);
  if (pm2 !== "up") w.write(join(w.dir("pm2"), "down"), "");
  w.panel();
  w.cloudflared();
  w.postgres();
  for (const [i, n] of ["panel", "postgres", "cloudflared", "sshd", "pm2"].entries()) {
    mkdirSync(join(w.dir(n), "log"), { recursive: true });
    const args = ["svlogd", "-tt", join(w.logdir, "sv", n)];
    w.addProc([12024, 12033, 12463, 24873, 2379][i] as number, { args, cwd: join(w.dir(n), "log") });
  }
  for (const [i, n] of ["io worker 0", "checkpointer ", "walwriter "].entries())
    w.addProc(12475 + i, { args: [`postgres: ${n}`], ppid: 12471, cwd: w.pgdata });
  for (const [pid, n, args] of [
    [26228, "makuro-solusi", ["ld.so", "./app"]],
    [26229, "adminneo", [join(w.prefix, "bin/php"), "-S", "127.0.0.1:8080", "index.php"]],
  ] as const) {
    const cwd = join(w.home, "sites", n);
    mkdirSync(cwd, { recursive: true });
    w.addProc(pid, { args: [...args], cwd });
    if (pm2 === "site") w.addService(`site-${n}`, pid);
  }
  w.addProc(27017, { args: [join(w.prefix, "libexec/sshd-session"), "-D", "-e", "-R"], cwd: "/" });
  w.addProc(27019, { args: [join(w.prefix, "libexec/sshd-session"), "-D", "-e", "-R"], ppid: 27017, cwd: "/" });
}
