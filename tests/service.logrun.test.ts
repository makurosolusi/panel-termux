// deploy/sv/log/run and deploy/sv/panel/finish, run by real shells. The test processes are real: a stub svlogd that
// holds the log lock as an orphan would, a writer, and a loop that plays runsv (it keeps the pipe between two runs).
import { afterAll, afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FLOCK, PERL, SHELLS } from "./watchdog.harness";

setDefaultTimeout(60_000);
const root = mkdtempSync(join(tmpdir(), "panel-logrun-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));
const read = (f: string) => (existsSync(f) ? readFileSync(f, "utf8") : "");
const file = (n: string) => readFileSync(join(import.meta.dir, "../deploy/sv", n), "utf8");
const exe = (path: string, body: string) => {
  writeFileSync(path, body);
  chmodSync(path, 0o755);
};
const bin = join(root, "bin");
mkdirSync(bin);
for (const t of ["mkdir", "sleep", "true", "cat", "rm", "date"]) symlinkSync(Bun.which(t) as string, join(bin, t));
exe(join(bin, "flock"), `${PERL}\n${FLOCK}`);
// svlogd: exits 111 when the lock is held, else appends until the end of input
exe(
  join(bin, "svlogd"),
  `${PERL}
use Fcntl ':flock'; use IO::Handle; my $d = $ARGV[-1];
open(my $l, '>>', "$d/lock") or exit 111; flock($l, LOCK_EX | LOCK_NB) or exit 111;
open(my $c, '>>', "$d/current") or exit 111; $c->autoflush(1);
open(my $s, '>>', "$d/started"); print $s "@ARGV\\n"; close $s;
while (sysread(STDIN, my $b, 65536)) { print $c $b }`,
);
let n = 0;
/** A panel/log folder with log/run, whose 60 s are `wait` s here. */
function world(wait = 60, text = file("log/run")) {
  expect(text.match(/60/g)?.length).toBe(2); // comment and loop
  const dir = join(root, String(n++));
  const cwd = join(dir, "panel/log");
  const logs = join(dir, "logs/sv/panel");
  for (const d of [cwd, logs]) mkdirSync(d, { recursive: true });
  exe(join(cwd, "run"), text.replace("-lt 60", `-lt ${wait}`));
  const spawn = (cmd: string[], stdin: "pipe" | "ignore" | ReadableStream = "pipe") =>
    Bun.spawn(cmd, { cwd, env: { PATH: bin, LOGDIR: join(dir, "logs") }, stdin: stdin as "pipe", stdout: "pipe" });
  return {
    logs,
    current: () => read(join(logs, "current")),
    started: () => read(join(logs, "started")).split("\n").filter(Boolean),
    svlogd: () => spawn([join(bin, "svlogd"), "-tt", logs]),
    /** log/run once. */
    run: () => spawn(["/bin/bash", "./run"]),
    /** log/run again and again, as runsv does; ends with the writer. A writer of numbered lines every 5 ms feeds it. */
    async supervised(sec: number) {
      const writer = `use Time::HiRes qw(time sleep); $| = 1; my ($i, $max, $end) = (0, 0, time + ${sec});
while (time < $end) { my $t = time; syswrite(STDOUT, "line " . $i++ . " " . ("x" x 2000) . "\\n"); my $d = time - $t; $max = $d if $d > $max; sleep 0.005 }
open(my $f, '>', "done"); print $f "$i $max"; close $f;`;
      writeFileSync(join(cwd, "writer.pl"), writer);
      const sh = `${PERL.slice(2)} writer.pl | while :; do /bin/bash ./run; [ -e done ] && break; sleep 0.1; done`;
      expect(await spawn(["/bin/sh", "-c", sh], "ignore").exited).toBe(0);
      const [lines, max] = read(join(cwd, "done")).split(" ").map(Number);
      return { lines: lines as number, max: max as number };
    },
  };
}
const until = async (f: () => boolean) => {
  for (let i = 0; i < 400 && !f(); i++) await Bun.sleep(25);
  expect(f()).toBe(true);
};
const kids: { stdin: import("bun").FileSink; exited: Promise<number> }[] = [];
afterEach(async () => {
  for (const k of kids.splice(0)) {
    k.stdin.end();
    await k.exited;
  }
});
/** An orphan svlogd that holds the lock until its stdin ends. */
async function orphan(w: ReturnType<typeof world>) {
  const p = w.svlogd();
  kids.push(p);
  await until(() => w.started().length === 1);
  return p;
}

describe("log/run", () => {
  test("lock free: svlogd -tt in the place svlogger uses, every line kept", async () => {
    const w = world();
    const r = await w.supervised(1);
    expect(w.started()).toEqual([`-tt ${w.logs}`]);
    expect(w.current().split("\n").length - 1).toBe(r.lines);
  });

  test("lock held: it drains, the writer never blocks, and after the take-over no line is lost", async () => {
    const w = world(1);
    const o = await orphan(w);
    const freed = setTimeout(() => o.stdin.end(), 3000);
    const r = await w.supervised(7);
    clearTimeout(freed);
    expect(r.max).toBeLessThan(1);
    expect(r.lines * 2000).toBeGreaterThan(5 * 65_536); // more than a pipe holds
    expect(w.started()).toHaveLength(2);
    const got = w
      .current()
      .trim()
      .split("\n")
      .map((l) => Number(/^line (\d+) x{2000}$/.exec(l)?.[1]));
    expect(got[0]).toBeGreaterThan(0); // drained ones are gone
    expect(got).toEqual(Array.from({ length: got.length }, (_, i) => (got[0] as number) + i)); // whole and without gap
    expect(got.at(-1)).toBe(r.lines - 1);
  });

  test("without the fallback the same writer blocks, so the test above can fail", async () => {
    const w = world(1, file("log/run").replace('flock -n -E 75 "$dir/lock" true', ":"));
    const o = await orphan(w);
    const freed = setTimeout(() => o.stdin.end(), 3000);
    const r = await w.supervised(5);
    clearTimeout(freed);
    expect(r.max).toBeGreaterThan(1);
  });

  test("while the lock is held it does not spin, and it has no children", async () => {
    const w = world(60);
    await orphan(w);
    const p = w.run();
    kids.push(p);
    for (let i = 0; i < 5; i++) {
      p.stdin.write("x\n");
      p.stdin.flush();
      await Bun.sleep(300);
    }
    expect(p.exitCode).toBe(null);
    const ps = Bun.spawnSync(["/bin/ps", "-A", "-o", "ppid="]).stdout.toString();
    expect(ps.length).toBeGreaterThan(0);
    expect(ps.split("\n").map(Number)).not.toContain(p.pid);
  });

  test("the end of input ends it, with the lock held and with the lock free", async () => {
    for (const held of [true, false]) {
      const w = world();
      if (held) await orphan(w);
      const p = w.run();
      p.stdin.write("a\nno newline at the end");
      p.stdin.end();
      expect(await p.exited).toBe(0);
    }
  });

  test("a negative clock does not make it drain without end", async () => {
    const w = world(60, file("log/run").replace("SECONDS=0", "SECONDS=-100000"));
    await orphan(w);
    const p = w.run();
    kids.push(p);
    expect(await Promise.race([p.exited, Bun.sleep(3000)])).toBe(0);
  });

  test("another flock error is left to svlogd, never drained", async () => {
    const w = world(60, file("log/run").replace('"$dir/lock" true', '"$dir/no/lock" true'));
    const p = w.run();
    p.stdin.write("kept\n");
    p.stdin.end();
    await p.exited;
    expect(w.current()).toBe("kept\n");
  });
});

describe.each(SHELLS)("panel finish under %s", (shell) => {
  const setup = () => {
    const dir = join(root, String(n++));
    const b = join(dir, "bin");
    mkdirSync(join(dir, "supervise"), { recursive: true });
    mkdirSync(b);
    for (const t of ["cat", "rm", "date"]) symlinkSync(Bun.which(t) as string, join(b, t));
    exe(join(b, "sleep"), "#!/bin/sh\necho s >> slept\n[ -e stop ] && echo 'finish, want down' > supervise/stat\n:");
    const stat = (s: string) => writeFileSync(join(dir, "supervise/stat"), s);
    stat("finish\n");
    writeFileSync(join(dir, "finish"), file("panel/finish"));
    const run = (code: string, sig = "0") => {
      rmSync(join(dir, "slept"), { force: true });
      const r = Bun.spawnSync([shell, "./finish", code, sig], { cwd: dir, env: { PATH: b } });
      expect(r.exitCode).toBe(0);
      return read(join(dir, "slept")).length / 2;
    };
    return { dir, stat, run };
  };
  test("1 2 4 8 16 30 30 s", () => {
    const t = setup();
    expect([1, 2, 3, 4, 5, 6, 7].map(() => t.run("1"))).toEqual([1, 2, 4, 8, 16, 30, 30]);
  });
  test("no wait after exit 0, TERM, a requested stop or exit", () => {
    for (const [code, sig, stat] of [
      ["0", "0", "finish\n"],
      ["-1", "15", "finish\n"],
      ["-1", "9", "finish, want down\n"],
      ["1", "0", "finish, want exit\n"],
    ] as const) {
      const t = setup();
      writeFileSync(join(t.dir, "backoff"), "9999999999 5\n");
      t.stat(stat);
      expect(t.run(code, sig)).toBe(0);
      expect(existsSync(join(t.dir, "backoff"))).toBe(false);
    }
  });
  test("a stop during the wait ends it at the next second", () => {
    const t = setup();
    writeFileSync(join(t.dir, "backoff"), "9999999999 6\n");
    writeFileSync(join(t.dir, "stop"), "");
    expect(t.run("1")).toBe(1);
  });
  test("a run over 60 s resets it; a malformed file counts as none", () => {
    const now = Math.floor(Date.now() / 1000);
    for (const s of [`${now - 61} 6\n`, "", "x 3\n", "1\n", `${now} 99999999\n`, `${now} 1 2\n`, "-5 2\n"]) {
      const t = setup();
      writeFileSync(join(t.dir, "backoff"), s);
      expect(t.run("1")).toBe(1);
    }
  });
});
