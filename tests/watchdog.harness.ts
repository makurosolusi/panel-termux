// Harness of the watchdog tests (no tests of its own): a temp PREFIX with stub tools that record their calls, a fake
// /proc and a fake SVDIR. PREFIX/bin is the whole PATH, so nothing here can reach a real process.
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
/** Termux's sh is dash; the host's sh (bash on macOS, dash on Debian) is the second opinion. */
export const SHELLS = [["/bin/dash", "/usr/bin/dash"].find((s) => existsSync(s)), "/bin/sh"].filter(
  (s): s is string => s !== undefined,
);
const REAL_TOOLS = ["date", "mkdir", "tail", "tr", "true"];

function exe(file: string, body: string, shebang = "#!/bin/sh") {
  writeFileSync(file, `${shebang}\n${body}\n`);
  chmodSync(file, 0o755);
}
/** Shell: records a call. */
const rec = (tool: string) => `echo "${tool} $*" >> "$PREFIX/../calls"`;
/** Shell: a runsvdir of $SVDIR appears. */
export const UP = `/bin/mkdir -p "$PROC/9000" && printf 'runsvdir\\0%s\\0' "$SVDIR" > "$PROC/9000/cmdline"`;
/** flock(1): [-n] [-o] [-E rc] <file> <command...>; -o closes the lock in the command, as perl does on exec. */
export const FLOCK = `use Fcntl ':flock'; my ($o, $e) = (0, 1);
while ($ARGV[0] =~ /^-/) { my $a = shift; $o = 1 if $a eq '-o'; $e = shift if $a eq '-E'; }
if (!$o && $^F < 1000) { $^F = 1000 } # without -o the command inherits the lock
my $f = shift; open(my $h, '+>>', $f) or exit 66; flock($h, LOCK_EX | LOCK_NB) or exit $e;
my $rc = system { $ARGV[0] } @ARGV; exit($rc == -1 ? 69 : $rc >> 8);`;
export const PERL = `#!${Bun.which("perl")}`;

// One copy for all worlds: macOS scans every new executable, about 0.3 s each.
const shared = mkdtempSync(join(tmpdir(), "panel-watchdog-stubs-"));
process.on("exit", () => rmSync(shared, { recursive: true, force: true }));
const STUBS: Record<string, string> = {
  "service-daemon": `${rec("service-daemon")}\nenv > "$PREFIX/../env"\n${UP}`,
  setsid: `${rec("setsid")}\nexec "$@"`,
  timeout: `${rec("timeout")}`,
  sleep: rec("sleep"),
};
for (const [n, body] of Object.entries(STUBS)) exe(join(shared, n), body);
exe(join(shared, "flock"), FLOCK, PERL);

export function world(shell: string, text = readFileSync(SCRIPT, "utf8")) {
  const root = mkdtempSync(join(tmpdir(), "panel-watchdog-"));
  const prefix = join(root, "usr");
  const bin = join(prefix, "bin");
  const proc = join(root, "proc");
  const svdir = join(prefix, "var/service");
  const logdir = join(prefix, "var/log");
  const script = join(root, "wd");
  for (const d of [bin, proc, svdir]) mkdirSync(d, { recursive: true });
  symlinkSync(shell, join(bin, "sh"));
  for (const t of REAL_TOOLS) symlinkSync(Bun.which(t) as string, join(bin, t));
  for (const t of [...Object.keys(STUBS), "flock"]) symlinkSync(join(shared, t), join(bin, t));
  symlinkSync("/usr/bin/env", join(bin, "env"));
  writeFileSync(script, text);
  const locks: Bun.Subprocess[] = [];
  const read = (f: string) => (existsSync(join(root, f)) ? readFileSync(join(root, f), "utf8") : "");
  const w = {
    root,
    bin,
    proc,
    svdir,
    logdir,
    read,
    stub(tool: string, body: string) {
      rmSync(join(bin, tool), { force: true });
      exe(join(bin, tool), body);
    },
    /** A process of the fake /proc; `args` null = cmdline that cannot be read, [] = empty cmdline. */
    addProc(pid: number, args: string[] | null, state = "S") {
      const d = join(proc, String(pid));
      mkdirSync(d, { recursive: true });
      if (args === null) mkdirSync(join(d, "cmdline"));
      else writeFileSync(join(d, "cmdline"), args.map((a) => `${a}\0`).join(""));
      writeFileSync(join(d, "stat"), `${pid} (a) S) ${state} 1 1 1\n`);
    },
    runsvdir: (pid = 7209, ...args: string[]) => w.addProc(pid, args.length ? args : ["/x/bin/runsvdir", svdir]),
    /** A service folder; `live` = a process holds its supervise/lock, as runsv does. */
    async service(name: string, live: boolean, down = false) {
      const sup = join(svdir, name, "supervise");
      mkdirSync(sup, { recursive: true });
      writeFileSync(join(sup, "lock"), "");
      if (down) writeFileSync(join(svdir, name, "down"), "");
      if (live) await w.hold(join(sup, "lock"));
    },
    /** A process of the test holds `file` until cleanup. */
    async hold(file: string) {
      const code = "use Fcntl ':flock'; open(my $h,'+>>',$ARGV[0]); flock($h,LOCK_EX); $|=1; print 1; <STDIN>;";
      const p = Bun.spawn([PERL.slice(2), "-e", code, file], { stdin: "pipe", stdout: "pipe" });
      locks.push(p);
      await (p.stdout as ReadableStream<Uint8Array>).getReader().read();
      return p;
    },
    spawn(env: Record<string, string> = {}) {
      return Bun.spawn([shell, script], {
        env: {
          PANEL_WATCHDOG_TEST: "1",
          PREFIX: prefix,
          HOME: join(root, "home"),
          SVDIR: svdir,
          LOGDIR: logdir,
          PROC: proc,
          PATH: "/nonexistent",
          ...env,
        },
        stdin: "ignore",
        stdout: "ignore",
        stderr: "pipe",
      });
    },
    async run(env: Record<string, string> = {}) {
      return await w.spawn(env).exited;
    },
    log: () => read("usr/var/log/panel-watchdog/log").trim().split("\n").filter(Boolean),
    starts: () =>
      read("calls")
        .split("\n")
        .filter((l) => l.startsWith("service-daemon")),
    /** Every path of SVDIR and the lock and pid files, to prove that nothing was removed or added. */
    files: () => readdirSync(svdir, { recursive: true }).map(String).sort(),
    async cleanup() {
      for (const p of locks) {
        (p.stdin as import("bun").FileSink).end();
        await p.exited;
      }
      rmSync(root, { recursive: true, force: true });
    },
  };
  return w;
}
export type World = ReturnType<typeof world>;
