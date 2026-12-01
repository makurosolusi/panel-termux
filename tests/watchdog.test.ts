// deploy/watchdog/panel-watchdog (PLAN/11 §7): it starts runsvdir or does nothing, and never signals anything.
import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { SCRIPT, SHELLS, UP, type World, world } from "./watchdog.harness";

setDefaultTimeout(30_000);
const source = readFileSync(SCRIPT, "utf8");
let open: World[] = [];
afterEach(async () => {
  for (const w of open) await w.cleanup();
  open = [];
});
/** A world where nothing of ours runs and one service waits for its runsv: the watchdog starts runsvdir. */
async function dead(shell = SHELLS[0] as string, text = source): Promise<World> {
  const w = world(shell, text);
  open.push(w);
  w.addProc(1, ["init"]);
  await w.service("panel", false);
  return w;
}
const DOUBT = /doubt: .*; nothing started$/;
type Case = {
  rc: number;
  log: RegExp | null;
  started: boolean;
  arrange: (w: World) => unknown;
  unprivileged?: true;
  /** bash 3.2 (macOS sh) reads a command line up to the first NUL only; Termux's sh is dash. */
  dash?: true;
};
const refuse = (log: RegExp, arrange: Case["arrange"]): Case => ({ rc: 1, log, started: false, arrange });
const start = (arrange: Case["arrange"]): Case => ({
  rc: 0,
  log: /runsvdir was dead, started$/,
  started: true,
  arrange,
});
const quiet = (arrange: Case["arrange"]): Case => ({ rc: 0, log: null, started: false, arrange });
const replaceService = (w: World) => rmSync(join(w.svdir, "panel"), { recursive: true });

const TABLE: Record<string, Case> = {
  "cold start": start((w) => rmSync(join(w.svdir, "panel/supervise"), { recursive: true })),
  "full wave: every lock free": start((w) => w.service("sshd", false)),
  "one runsv of two is gone": start((w) => w.service("sshd", true)),
  "alive, by full path": quiet((w) => w.runsvdir()),
  "alive, by name and with -P": quiet((w) => w.runsvdir(7209, "runsvdir", "-P", w.svdir)),
  "alive, with a trailing slash": quiet((w) => w.runsvdir(7209, "runsvdir", `${w.svdir}/`)),
  "alive, through a symlink": quiet((w) => {
    symlinkSync(w.svdir, join(w.root, "link"));
    w.runsvdir(7209, "runsvdir", join(w.root, "link"));
  }),
  "alive although another process is unreadable": quiet((w) => {
    w.addProc(5, null);
    w.runsvdir();
  }),
  "runsvdir of another folder": start((w) => w.runsvdir(7209, "runsvdir", w.root)),
  "runsvdir of a folder that is not there": refuse(DOUBT, (w) => w.runsvdir(7209, "runsvdir", "/elsewhere")),
  "runsvdir through the linker": {
    ...refuse(DOUBT, (w) => w.addProc(9, ["/system/bin/linker64", "/x/runsvdir", w.svdir])),
    dash: true,
  },
  "service-daemon is running": {
    ...refuse(DOUBT, (w) => w.addProc(9, ["sh", "/x/bin/service-daemon", "start"])),
    dash: true,
  },
  "runsvdir appears while the services are looked at": refuse(/doubt: runsvdir changed/, (w) => {
    renameSync(join(w.bin, "flock"), join(w.bin, "flock.real"));
    w.stub("flock", `case "$*" in *--locked) ;; *) ${UP} ;; esac; exec flock.real "$@"`);
  }),
  "a command that only mentions runsvdir": start((w) => w.addProc(9, ["grep", "runsvdir", w.svdir])),
  "a zombie": start((w) => w.addProc(9, [], "Z")),
  "runsvdir with a relative folder": refuse(DOUBT, (w) => w.runsvdir(7209, "runsvdir", "service")),
  "runsvdir without folder": refuse(DOUBT, (w) => w.runsvdir(7209, "runsvdir")),
  "somebody is starting it": refuse(DOUBT, (w) => w.addProc(9, ["start-stop-daemon", "-S", "-x", "/x/runsvdir"])),
  "a process without command line": refuse(/doubt: cannot tell/, (w) => w.addProc(9, [])),
  "an unreadable command line": refuse(DOUBT, (w) => w.addProc(9, null)),
  "an unreadable command line, stat gone": refuse(DOUBT, (w) => {
    w.addProc(9, null);
    rmSync(join(w.proc, "9/stat"));
  }),
  "no /proc": refuse(DOUBT, (w) => rmSync(w.proc, { recursive: true })),
  "an empty /proc": refuse(DOUBT, (w) => rmSync(join(w.proc, "1"), { recursive: true })),
  "tr fails": refuse(DOUBT, (w) => {
    w.runsvdir();
    w.stub("tr", "exit 1");
  }),
  "no SVDIR": refuse(DOUBT, (w) => rmSync(w.svdir, { recursive: true })),
  "an empty SVDIR": refuse(DOUBT, replaceService),
  "flock on the service cannot run": refuse(DOUBT, (w) => {
    const real = join(w.bin, "flock");
    renameSync(real, join(w.bin, "flock.real"));
    w.stub("flock", 'case "$*" in *--locked) exec flock.real "$@" ;; esac; exit 66');
  }),
  "the lock of a service is a folder": refuse(DOUBT, (w) => {
    rmSync(join(w.svdir, "panel/supervise/lock"));
    mkdirSync(join(w.svdir, "panel/supervise/lock"));
  }),
  degraded: {
    rc: 0,
    log: /degraded: /,
    started: false,
    arrange: async (w) => {
      replaceService(w);
      await w.service("panel", true);
      await w.service("down-one", false, true);
    },
  },
  "only services with down": {
    rc: 0,
    log: /degraded: /,
    started: false,
    arrange: async (w) => {
      replaceService(w);
      await w.service("panel", false, true);
    },
  },
  "SVDIR cannot be listed": { ...refuse(DOUBT, (w) => chmodSync(w.svdir, 0o100)), unprivileged: true },
  "SVDIR cannot be searched": { ...refuse(DOUBT, (w) => chmodSync(w.svdir, 0o400)), unprivileged: true },
  "a service folder cannot be searched": {
    ...refuse(DOUBT, (w) => chmodSync(join(w.svdir, "panel"), 0o400)),
    unprivileged: true,
  },
  "a supervise folder cannot be searched": {
    ...refuse(DOUBT, (w) => chmodSync(join(w.svdir, "panel/supervise"), 0o400)),
    unprivileged: true,
  },
  "the start does not bring it up": {
    rc: 1,
    log: /FAILED: /,
    started: true,
    arrange: (w) => w.stub("service-daemon", 'echo "service-daemon $*" >> "$PREFIX/../calls"'),
  },
};
/** Runs one row and returns what differs from the expectation ("" = nothing). */
async function row(c: Case, shell: string, text = source): Promise<string> {
  const w = await dead(shell, text);
  await c.arrange(w);
  const rc = await w.run();
  const log = w.log();
  const started = w.starts();
  for (const d of ["", "panel", "panel/supervise"])
    if (existsSync(join(w.svdir, d))) chmodSync(join(w.svdir, d), 0o700);
  const bad: string[] = [];
  if (rc !== c.rc) bad.push(`rc ${rc}`);
  if (c.log === null ? log.length !== 0 : log.length !== 1 || !c.log.test(log[0] as string)) bad.push(`log ${log}`);
  if (started.join() !== (c.started ? "service-daemon start" : "")) bad.push(`started ${started}`);
  return bad.join("; ");
}
const ROWS = Object.entries(TABLE).filter(([, c]) => !c.unprivileged || process.getuid?.() !== 0);

describe.each(SHELLS)("decisions under %s", (shell) => {
  test.each(ROWS.filter(([, c]) => !c.dash || shell.endsWith("dash")))("%s", async (_, c) => {
    expect(await row(c, shell)).toBe("");
  });

  test("starts through setsid, with SVDIR and LOGDIR exported and without the test switch", async () => {
    const w = await dead(shell);
    const before = w.files();
    expect(await w.run()).toBe(0);
    expect(w.read("calls").trim().split("\n")).toEqual([
      "timeout -k 2 10 termux-wake-lock",
      "setsid service-daemon start",
      "service-daemon start",
    ]);
    const env = w.read("env").split("\n");
    expect(env).toContain(`SVDIR=${w.svdir}`);
    expect(env).toContain(`LOGDIR=${w.logdir}`);
    expect(env.some((l) => l.startsWith("PANEL_WATCHDOG_TEST"))).toBe(false);
    expect(w.files()).toEqual(before);
  });

  test("a hung or missing wake lock tool changes nothing", async () => {
    const w = await dead(shell);
    rmSync(join(w.bin, "timeout"));
    expect(await w.run()).toBe(0);
    expect(w.starts()).toHaveLength(1);
  });

  test("the pid file stays as it is, stale or not", async () => {
    const w = await dead(shell);
    mkdirSync(join(w.root, "usr/var/run"));
    writeFileSync(join(w.root, "usr/var/run/service-daemon.pid"), "1\n");
    await w.run();
    expect(w.read("usr/var/run/service-daemon.pid")).toBe("1\n");
  });

  test("the same line is logged once in a row", async () => {
    const w = await dead(shell);
    w.addProc(9, []);
    await w.run();
    await w.run();
    expect(w.log()).toHaveLength(1);
  });

  test("eight at once start one runsvdir", async () => {
    const w = await dead(shell);
    w.stub("service-daemon", `echo "service-daemon $*" >> "$PREFIX/../calls"; /bin/sleep 0.5; ${UP}`);
    const all = Array.from({ length: 8 }, () => w.spawn());
    expect(await Promise.all(all.map((p) => p.exited))).toEqual(Array(8).fill(0));
    expect(w.starts()).toHaveLength(1);
  });

  test("a run that finds the lock taken does nothing and does not wait", async () => {
    const w = await dead(shell);
    mkdirSync(join(w.logdir, "panel-watchdog"), { recursive: true });
    await w.hold(join(w.logdir, "panel-watchdog/lock"));
    expect(await w.run()).toBe(0);
    expect(w.read("calls")).toBe("");
  });

  test("what it started does not hold the lock", async () => {
    const w = await dead(shell);
    const lock = join(w.logdir, "panel-watchdog/lock");
    w.stub("service-daemon", `( exec /bin/sleep 3 ) & ${UP}`);
    expect(await w.run()).toBe(0);
    const r = Bun.spawnSync([join(w.bin, "flock"), "-n", "-o", "-E", "75", lock, "/usr/bin/true"]);
    expect(r.exitCode).toBe(0);
  });

  test("without PANEL_WATCHDOG_TEST=1 the inherited paths are ignored", async () => {
    for (const v of ["", "0", "yes"]) {
      const w = await dead(shell);
      // the real Termux paths do not exist here: it cannot even make its state folder
      expect(await w.run({ PANEL_WATCHDOG_TEST: v })).toBe(1);
      expect(w.read("calls")).toBe("");
      expect(existsSync(w.logdir)).toBe(false);
    }
  });
});

describe("the script itself", () => {
  const code = source.replace(/^\s*#.*$/gm, "").replace(/ # .*$/gm, "");
  test("has no command that signals, stops or removes anything", () => {
    // the word `runsv` in a message is fine, `sv` as a command is not
    for (const word of ["kill", "pkill", "killall", "pg_ctl", "sv", "rm", "unlink", "mv", "trap", "start-stop-daemon"])
      expect({ word, found: new RegExp(`(^|[\\s;&|({"'/])${word}\\s+["'$\\w-]`, "m").test(code) }).toEqual({
        word,
        found: false,
      });
    expect(code).not.toMatch(/\b(eval|xargs|nohup|fuser|truncate|rmdir|perl|python)\b|>\s*"?\$SVDIR/);
    expect(code.match(/timeout .*/g)).toEqual(["timeout -k 2 10 termux-wake-lock </dev/null >/dev/null 2>&1"]);
    expect(code.match(/service-daemon .*/g)?.filter((l) => !l.startsWith("service-daemon start did"))).toEqual([
      "service-daemon start </dev/null >/dev/null 2>&1",
    ]);
  });
  test("is at most 62 lines", () => expect(source.trimEnd().split("\n").length).toBeLessThanOrEqual(62));
});

// Each guard removed: a row of the table (or the named check) must notice.
const MUTANTS: [row: keyof typeof TABLE, from: string, to: string][] = [
  ["runsvdir of a folder that is not there", "exit 1; exit 2; }", "exit 1; exit 1; }"],
  ["runsvdir through the linker", " | linker*", ""],
  ["service-daemon is running", "*service-daemon*) unclear=1", "*service-daemon*) "],
  ["runsvdir appears while the services are looked at", "alive; [ $? = 1 ] ||", "true ||"],
  ["alive, by full path", "0) exit 0 ;; 1) ;;", "0) ;; 1) ;;"],
  ["a process without command line", '*) doubt "cannot tell', '9) doubt "cannot tell'],
  ["a process without command line", '*) if [ -e "$p" ]', '*) if [ -z "$p" ]'],
  ["a zombie", "' Z '*) ;;", "' Q '*) ;;"],
  ["an unreadable command line", "unclear=1; fi ;; esac ;;", ":; fi ;; esac ;;"],
  ["an empty /proc", "seen == 0 || ", ""],
  ["runsvdir without folder", " || unclear == 1", ""],
  ["runsvdir without folder", "2) unclear=1", "3) unclear=1"],
  ["runsvdir with a relative folder", "*) exit 2 ;; esac\n)", "*) exit 1 ;; esac\n)"],
  ["somebody is starting it", "'' | start-stop-daemon |", "'' |"],
  ["somebody is starting it", "*runsvdir* | *start-stop-daemon*) ours", "*runsvdir-*) ours"],
  ["tr fails", "'' | start-stop-daemon |", "start-stop-daemon |"],
  ["runsvdir of another folder", '[ "$2" -ef "$SVDIR" ] || {', "true || {"],
  ["a command that only mentions runsvdir", "*) exit 1 ;; esac\n  [", "*) ;; esac\n  ["],
  ["alive, with a trailing slash", "-ef", "="],
  ["alive, by name and with -P", '[ "$2" = -P ] && shift', ""],
  ["no SVDIR", '[ -x "$d" ] ||', "true ||"],
  ["SVDIR cannot be listed", '[ -x "$d" ] ||', "true ||"],
  ["an empty SVDIR", '[ -x "$d" ] ||', "true ||"],
  ["a service folder cannot be searched", '[ -x "$d" ]', "true"],
  ["a supervise folder cannot be searched", '[ ! -x "$d/supervise" ]', "false"],
  ["flock on the service cannot run", '*) doubt "cannot test', '9) doubt "cannot test'],
  ["the lock of a service is a folder", '*) doubt "cannot test', "*) need=1 #"],
  ["degraded", '[ -n "$need" ] ||', "true ||"],
  ["degraded", 'if [ -e "$d/down" ]; then continue; fi', ""],
  ["cold start", "need=1; continue", "continue"],
  ["full wave: every lock free", "0) need=1", "0)"],
  ["degraded", "-E 75 ", ""],
  ["the start does not bring it up", "if alive; then log", "if :; then log"],
];
describe("mutations are noticed", () => {
  test.each(MUTANTS.filter(([r]) => ROWS.some(([n]) => n === r)))("%s without %p", async (name, from, to) => {
    expect(source.split(from)).toHaveLength(2);
    let text = source.replace(from, () => to);
    if (to.endsWith("#")) text = text.replace(/(need=1 #.*)$/m, "$1\n  esac");
    expect(await row(TABLE[name] as Case, SHELLS[0] as string, text)).not.toBe("");
  });
  test("no own lock, a blocking lock, an inherited lock, kept test switch, trusted environment", async () => {
    const many = async (from: string, to: string) => {
      expect(source.split(from)).toHaveLength(2);
      const w = await dead(
        SHELLS[0],
        source.replace(from, () => to),
      );
      w.stub(
        "service-daemon",
        `echo "service-daemon $*" >> "$PREFIX/../calls"; /bin/sleep 2; env > "$PREFIX/../env"; ${UP}`,
      );
      const first = w.spawn();
      await Bun.sleep(700); // in lockstep one would see the other's test of the service lock
      await Promise.all([first.exited, w.spawn().exited]);
      return w;
    };
    expect((await many('exec flock -n -o -E 0 "$STATE/lock" ', "exec ")).starts().length).toBeGreaterThan(1);
    expect((await many("unset PANEL_WATCHDOG_TEST", ":")).read("env")).toContain("PANEL_WATCHDOG_TEST=1");
    const trusting = await dead(SHELLS[0], source.replace(/^if .* != 1 \]/m, "if [ 0 = 1 ]"));
    await trusting.run({ PANEL_WATCHDOG_TEST: "0" });
    expect(trusting.starts()).toHaveLength(1);
    const leaky = await dead(SHELLS[0], source.replace("flock -n -o -E 0", "flock -n -E 0"));
    leaky.stub("service-daemon", `( exec /bin/sleep 3 ) & ${UP}`);
    await leaky.run();
    const lock = join(leaky.logdir, "panel-watchdog/lock");
    expect(Bun.spawnSync([join(leaky.bin, "flock"), "-n", "-o", "-E", "75", lock, "/usr/bin/true"]).exitCode).toBe(75);
  });
});
