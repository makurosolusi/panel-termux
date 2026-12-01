// Harness of the site service tests (no tests of its own): a temp PREFIX with the few real tools the generated scripts
// use, a perl `setsid`, and a fake /proc that lists only processes the test started itself, so the generated reap
// (real `kill`) can reach nothing else.

import { setDefaultTimeout } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type SiteEntry, serviceFiles } from "@/server/system/service.script";

/** Shells the generated scripts run under: dash (Termux's sh), the host's sh only where dash is missing. */
export const SHELLS = [["/bin/dash", "/usr/bin/dash"].find((s) => existsSync(s)) ?? "/bin/sh"];
// a loaded machine is slow, and a timed-out test would go on running beside the next one
setDefaultTimeout(60_000);
const TOOLS = ["cat", "date", "ls", "mv", "readlink", "rm", "sleep"];
const PERL = Bun.which("perl") as string;

const cleanups: (() => unknown)[] = [];
let generation = 0;
/** afterEach: ends the test's processes, waits for its operations, then removes its folders. */
export async function cleanAll(): Promise<void> {
  generation++;
  for (const c of cleanups.splice(0).reverse()) await c();
}
/** `p`, but never settling once its test was cleaned up: no error then lands between tests. */
export function live<T>(p: Promise<T>): Promise<T> {
  const mine = generation;
  const settled = p.then(
    () => {},
    () => {},
  );
  cleanups.push(() => Promise.race([settled, Bun.sleep(5000)]));
  return new Promise((ok, fail) => {
    p.then(
      (v) => mine === generation && ok(v),
      (e) => mine === generation && fail(e),
    );
  });
}

/**
 * `sv -w <s> <action> <name>`: logs argv and whether `down` exists, then puts the service in the state of
 * <root>/tpl/<action> as <root>/sv.conf says: `rc`, `delay` (s), `works`, `after` (a shell command).
 */
const SV_STUB = `#!/bin/sh
r=\${0%/usr/bin/sv}; . "$r/sv.conf"
[ -e "$SVDIR/$4/down" ] && d=y || d=n
echo "$* down=$d" >> "$r/calls"
apply() { [ "$delay" = 0 ] || sleep "$delay"; cp "$r/tpl/$3"/* "$SVDIR/$4/supervise/"; }
if [ "$3" != exit ] && [ "$works" = true ]; then
  if [ "$delay" = 0 ]; then apply "$@"; else ( apply "$@" ) >/dev/null 2>&1 & fi
fi
eval "$after"
exit "$rc"
`;

/** A temp folder by its physical path: reap compares /proc/<pid>/cwd with `pwd -P`. */
export function tempDir(name: string): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), `panel-${name}-`)));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** Writes an executable file. */
export function exe(path: string, text: string): string {
  writeFileSync(path, text);
  chmodSync(path, 0o755);
  return path;
}

// One copy of each stub for all worlds: macOS scans every new executable, about 0.3 s each.
let shared: string | null = null;
const STUBS: Record<string, string> = {
  setsid: `#!${PERL}\nuse POSIX (); POSIX::setsid(); exec { $ARGV[0] } @ARGV; exit 127;\n`,
  // flock(1): -w <s> [-E <rc>] <fd>, or -w <s> [-E <rc>] <file> <command...>
  flock: `#!${PERL}
use Fcntl ':flock'; shift; my $s = shift; my $e = 1; if ($ARGV[0] eq '-E') { shift; $e = shift; } my ($t, @cmd) = @ARGV; my $end = time + $s; my $h;
if (@cmd) { open($h, '>>', $t) or exit 66; } else { open($h, '>&=', $t) or exit 65; }
until (flock($h, LOCK_EX | LOCK_NB)) { exit $e if time >= $end; select(undef, undef, undef, 0.02); }
exit 0 unless @cmd; my $rc = system { $cmd[0] } @cmd; exit($rc >> 8 || $rc);\n`,
  // records each call; with a file stop-on-sleep, runsv is told to stop meanwhile
  sleep: `#!/bin/sh\nr=\${0%/usr/bin/sleep}\necho s >> "$r/slept"\n[ -e "$r/stop-on-sleep" ] && echo "finish, want down" > supervise/stat\n:\n`,
  svlogd: `#!/bin/sh\nprintf '[%s]' "$@"\n`,
  sv: SV_STUB,
};
/** The shared copy of stub `name`. */
export function stub(name: string): string {
  shared ??= mkdtempSync(join(tmpdir(), "panel-svc-shared-"));
  const path = join(shared, name);
  return existsSync(path) ? path : exe(path, STUBS[name] as string);
}
/** afterAll of every test file using the harness. */
export function cleanShared(): void {
  if (shared !== null) rmSync(shared, { recursive: true, force: true });
  shared = null;
}

/** A temp Termux: `<root>/usr/bin` with `sh` = `shell`, `svdir`, an empty fake `/proc`, `site` and the service folder. */
export function world(shell = SHELLS[0] as string) {
  const root = tempDir("svc");
  const prefix = join(root, "usr");
  const bin = join(prefix, "bin");
  const svdir = join(prefix, "var/service");
  const proc = join(root, "proc");
  const site = join(root, "sites", "blog");
  const dir = join(svdir, "site-blog");
  for (const d of [bin, proc, site, join(dir, "log"), join(dir, "supervise")]) mkdirSync(d, { recursive: true });
  symlinkSync(shell, join(bin, "sh"));
  for (const t of TOOLS) symlinkSync(Bun.which(t, { PATH: "/bin:/usr/bin" }) as string, join(bin, t));
  for (const t of ["setsid", "flock", "svlogd"]) symlinkSync(stub(t), join(bin, t));
  /** Writes the service's scripts and returns them by path. */
  const install = (e: Partial<SiteEntry> = {}, argv = [join(bin, "sleep"), "60"]) => {
    const entry: SiteEntry = { name: "blog", cwd: site, script: "./run", args: [], env: {}, ...e };
    const files = serviceFiles(entry, { prefix, home: root, svdir, logDir: join(root, "log"), argv, proc });
    for (const f of files) if ("data" in f) exe(join(dir, f.path), f.data);
    return Object.fromEntries(files.map((f) => [f.path, "data" in f ? f.data : ""]));
  };
  // The generated shebang is not used: Bun.spawn starts the shell itself, its pid entered in the fake /proc first.
  const launcher =
    '[ -n "$FAKE_PPID" ] || FAKE_PPID=$PPID; mkdir -p "$1/$$" && printf "%s (sh) S %s 7 7 0 -1 0 0 0 0 0 0 0 0 0 20 0 1 0 4242 0 0\\n" "$$" "$FAKE_PPID" > "$1/$$/stat"; shift; exec "$@"';
  /** Starts a generated script as runsv would: cwd = the service folder. Its own pid is in the fake /proc. */
  const start = (script: string, args: string[] = [], env: Record<string, string> = {}) =>
    Bun.spawn(["/bin/sh", "-c", launcher, "sh", proc, join(bin, "sh"), `./${script}`, ...args], {
      cwd: dir,
      env: { PATH: "/bin:/usr/bin", ...env },
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
    });
  const runNow = async (script: string, args: string[], env: Record<string, string>) => {
    const p = start(script, args, env);
    cleanups.push(async () => {
      if (p.exitCode === null && p.signalCode === null) p.kill("SIGKILL"); // Bun's handle: only this child
      await p.exited;
    });
    const [out, err, code] = await Promise.all([
      new Response(p.stdout).text(),
      new Response(p.stderr).text(),
      p.exited,
    ]);
    rmSync(join(proc, String(p.pid)), { recursive: true, force: true }); // its pid may be reused: never a kill target
    return { out, err, code };
  };
  const run = (script: string, args: string[] = [], env: Record<string, string> = {}) =>
    live(runNow(script, args, env));
  /** A script left running; it leaves the fake /proc when it ends, and the test ends it. */
  const spawn = (script: string) => {
    const p = start(script);
    const running = () => p.exitCode === null && p.signalCode === null;
    const exited = p.exited.then((code) => {
      rmSync(join(proc, String(p.pid)), { recursive: true, force: true });
      return code;
    });
    cleanups.push(async () => {
      if (running()) p.kill("SIGKILL"); // Bun's handle: only this child
      await exited;
    });
    return { pid: p.pid, running };
  };
  return { spawn, root, prefix, bin, svdir, proc, site, dir, install, start, run };
}
export type World = ReturnType<typeof world>;

export type FakeProc = { pgrp?: number; start?: number; state?: string; cwd?: string; comm?: string };
/** Puts `pid` into the fake /proc (field 22 = `start`). */
export function putProc(w: World, pid: number, p: FakeProc): void {
  const d = join(w.proc, String(pid));
  mkdirSync(d, { recursive: true });
  const group = p.pgrp ?? pid;
  const fields = [p.state ?? "S", 1, group, group, ...Array(15).fill(0), p.start ?? 1000, 0, 0];
  writeFileSync(join(d, "stat"), `${pid} (${p.comm ?? "app"}) ${fields.join(" ")}\n`);
  rmSync(join(d, "cwd"), { force: true });
  symlinkSync(p.cwd ?? "/", join(d, "cwd"));
}
export const dropProc = (w: World, pid: number) => rmSync(join(w.proc, String(pid)), { recursive: true, force: true });

const VICTIM = `use POSIX (); my ($log, $ignore, $group) = @ARGV; $| = 1;
if ($group) { setpgrp(0, $group) or die "setpgrp: $!"; } else { setpgrp(0, 0) or die; }
$SIG{TERM} = sub { open(my $h, '>>', $log); print $h "TERM"; close $h; exit 0 unless $ignore; };
print "up\\n"; my $end = time + 60; while (time < $end) { select(undef, undef, undef, 0.05); }`;

/**
 * A real process of this test, in a group of its own or in the group of an earlier victim (`group`). It leaves the
 * fake /proc when it ends. `ignore` = it ignores TERM. `signals()` = the TERMs it got.
 */
export async function victim(w: World, p: FakeProc & { ignore?: boolean; group?: number } = {}) {
  const log = join(tempDir("sig"), "log");
  const c = Bun.spawn([PERL, "-e", VICTIM, log, p.ignore ? "1" : "", p.group ? String(p.group) : ""], {
    stdin: "ignore",
    stdout: "pipe",
    stderr: "inherit",
  });
  const r = c.stdout.getReader();
  await r.read(); // "up": the group is set and the handler installed
  r.releaseLock();
  putProc(w, c.pid, { pgrp: p.group, ...p });
  const running = () => c.exitCode === null && c.signalCode === null;
  c.exited.then(() => dropProc(w, c.pid));
  cleanups.push(async () => {
    if (running()) c.kill("SIGKILL"); // Bun's handle: only this child
    await c.exited;
  });
  return { pid: c.pid, running, signals: () => (existsSync(log) ? readFileSync(log, "utf8") : "") };
}
