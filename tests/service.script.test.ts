// Generated run and the strict apps.json codec (PLAN/11 §3, §9), run with real shells in temp folders.
import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { SITE_NAME_RE as CHECKS_NAME_RE } from "@/server/sites/site.checks";
import { parseSiteEntries, SERVICE_HEADER, SITE_NAME_RE, serviceFiles } from "@/server/system/service.script";
import { cleanAll, cleanShared, exe, SHELLS, victim, type World, world } from "./service.scripts.harness";

afterEach(cleanAll);
afterAll(cleanShared);

const SECRET = "s3cr3t-value"; // test-only
/** Strings that would do something if they were not quoted (the `touch pwned` ones create a file). */
const CORPUS = ["plain", "", " ", "two  words", "'", "''", "'\\''", '"', '"; touch pwned; "', "'; touch pwned; '"];
CORPUS.push("$(touch pwned)", "`touch pwned`", "$HOME $\u007bPATH} $$ $1 $@", "a\nb", "\n", "x\n", "\ntouch pwned\n");
CORPUS.push("; touch pwned", "& touch pwned &", "| touch pwned", "> pwned", "-n", "--", "-e", "-rf nowhere", "*", "~");
CORPUS.push("?[a]{b,c}", "\\", "\\\\", "\\n", "a\\", "\t\r\x01\x7f", "#x", "!x", "%s%n", "é ü 日本 🦊", "‮");
CORPUS.push("﻿", "EOF", "a".repeat(5000));

const thrown = (f: () => unknown): Error => {
  try {
    f();
  } catch (e) {
    return e as Error;
  }
  throw new Error("did not throw");
};

describe.each(SHELLS)("run under %s", (shell) => {
  /** An app that writes its argv, env, cwd and pid to out.json. */
  const dump = (w: World): string[] => {
    const js = join(w.root, "dump.js");
    const out = JSON.stringify(join(w.root, "out.json"));
    writeFileSync(
      js,
      `require("fs").writeFileSync(${out}, JSON.stringify({ args: process.argv.slice(2), env: process.env, cwd: process.cwd(), pid: process.pid }));`,
    );
    return [process.execPath, js];
  };
  const got = (w: World) => JSON.parse(readFileSync(join(w.root, "out.json"), "utf8"));
  const pwned = (w: World, cwd = w.site) => existsSync(join(w.dir, "pwned")) || existsSync(join(cwd, "pwned"));

  test("args and env arrive byte-identical; the pid is kept; proc holds pid and start time", async () => {
    const w = world(shell);
    const env = Object.fromEntries(CORPUS.map((v, i) => [`V${i}`, v]));
    w.install({ env }, [...dump(w), "start", ...CORPUS]);
    const p = w.start("run");
    const out = await new Response(p.stdout).text();
    expect([await p.exited, out]).toEqual([0, ""]);
    const r = got(w);
    expect(r.args).toEqual(["start", ...CORPUS]);
    for (const [k, v] of Object.entries(env)) expect([k, r.env[k]]).toEqual([k, v]);
    expect([r.cwd, r.pid, r.env.HOME, r.env.PATH]).toEqual([w.site, p.pid, w.root, w.bin]);
    expect(readFileSync(join(w.dir, "proc"), "utf8")).toBe(`${p.pid} 4242\n\n`);
    expect(pwned(w)).toBe(false);
  });

  test("a hostile cwd is entered as is", async () => {
    const w = world(shell);
    const out = join(w.root, "cwd");
    const perl = 'use Cwd; open(my $h, ">", $ARGV[0]); print $h getcwd(); print $h "|";';
    for (const name of ["'; touch pwned; '", "$(touch pwned)", "`touch pwned`", "\ntouch pwned\n", " -> *", "é🦊\\"]) {
      const cwd = join(w.root, "sites", `x${name}`);
      mkdirSync(cwd);
      w.install({ cwd }, [Bun.which("perl") as string, "-e", perl, out]);
      expect([name, await w.run("run")]).toEqual([name, { code: 0, out: "", err: "" }]);
      expect(readFileSync(out, "utf8").normalize()).toBe(`${cwd}|`.normalize());
      expect(pwned(w, cwd)).toBe(false);
    }
  }, 60_000);

  test.each([
    ["absent", true],
    ["up", false],
    ["down", true],
    ["file", true],
  ])("guard: pm2 %s", async (pm2, starts) => {
    const w = world(shell);
    w.install({}, dump(w));
    const dir = join(w.svdir, "pm2");
    if (pm2 === "file") writeFileSync(dir, "");
    else if (pm2 !== "absent") mkdirSync(dir);
    if (pm2 === "down") writeFileSync(join(dir, "down"), "");
    const v = await victim(w, { cwd: w.site });
    writeFileSync(join(w.dir, "proc"), `${v.pid} 1000\n`);
    const r = await w.run("run");
    expect(r.code).toBe(starts ? 0 : 1);
    expect(existsSync(join(w.root, "out.json"))).toBe(starts);
    expect(v.signals()).toBe(starts ? "TERM" : "");
    expect(r.out.includes("pm2 is still installed here")).toBe(!starts);
  });

  test("a survivor of reap or a missing site folder: the app is not started", async () => {
    const w = world(shell);
    w.install({}, dump(w));
    rmSync(w.site, { recursive: true });
    expect((await w.run("run")).code).toBe(1);
    exe(join(w.dir, "reap"), "exit 1\n");
    mkdirSync(w.site);
    expect((await w.run("run")).code).toBe(1);
    expect([existsSync(join(w.root, "out.json")), existsSync(join(w.dir, "proc"))]).toEqual([false, false]);
  });

  test("two overlapping runs: the later reaps the earlier, so one app is left (H1)", async () => {
    const w = world(shell);
    const app = [
      Bun.which("perl") as string,
      "-e",
      'open(my $h, ">>", $ARGV[0]); print $h "$$ "; close $h; sleep 60;',
      join(w.root, "up"),
    ];
    // both are past reap before either wrote proc, unless a lock keeps the second out
    const real = w.install({}, app).reap as string;
    writeFileSync(join(w.dir, "reap.real"), real);
    writeFileSync(join(w.dir, "reap"), `(. ./reap.real); rc=$?; sleep 1; exit $rc\n`);
    const runs = [w.spawn("run"), w.spawn("run")];
    const up = () => (existsSync(join(w.root, "up")) ? readFileSync(join(w.root, "up"), "utf8").split(" ") : []);
    const left = () => runs.filter((p) => p.running());
    // over when one run ended and the app of the other is up (the loser may end before its app starts), or both are up
    for (const end = Date.now() + 30_000; Date.now() < end; await Bun.sleep(20))
      if (left().every((p) => up().includes(String(p.pid))) && (left().length === 1 || up().length > 2)) break;
    expect([left().length, readFileSync(join(w.dir, "proc"), "utf8")]).toEqual([1, `${left()[0]?.pid} 4242\n\n`]);
  });

  test("the lock: a run that cannot get it in time starts nothing; the app does not inherit it (H1)", async () => {
    const w = world(shell);
    const perl = 'open(my $h, ">", $ARGV[0]); print $h (open(my $l, ">&=", 9) ? "inherited" : "closed");';
    const out = join(w.root, "fd9");
    const run = w.install({}, [Bun.which("perl") as string, "-e", perl, out]).run as string;
    expect((await w.run("run")).code).toBe(0);
    expect(readFileSync(out, "utf8")).toBe("closed");
    rmSync(out);
    writeFileSync(join(w.dir, "run"), run.replace("-w 20 -E 75 9", "-w 1 -E 75 9"));
    expect(run).toContain("-w 20 -E 75 9");
    const holder = Bun.spawn(
      [join(w.bin, "flock"), "-w", "5", join(w.dir, "lock"), "/bin/sh", "-c", "echo up; sleep 2"],
      {
        stdout: "pipe",
      },
    );
    await holder.stdout.getReader().read();
    expect((await w.run("run")).code).toBe(1);
    expect(existsSync(out)).toBe(false);
    await holder.exited;
  });

  test("a lock file that cannot be opened: the app is not started, nothing is reaped (fail closed)", async () => {
    const w = world(shell);
    w.install({}, dump(w));
    mkdirSync(join(w.dir, "lock"));
    const v = await victim(w, { cwd: w.site });
    writeFileSync(join(w.dir, "proc"), `${v.pid} 1000\n`);
    expect((await w.run("run")).code).not.toBe(0);
    expect([existsSync(join(w.root, "out.json")), v.signals()]).toEqual([false, ""]);
  });

  test("a run whose runsv died meanwhile (another parent now) starts nothing and records nothing (H1)", async () => {
    const w = world(shell);
    w.install({}, dump(w));
    expect((await w.run("run", [], { FAKE_PPID: "1" })).code).toBe(1);
    expect([existsSync(join(w.root, "out.json")), existsSync(join(w.dir, "proc"))]).toEqual([false, false]);
  });

  test("a run that was an orphan from the start (parent 1) starts nothing", async () => {
    const w = world(shell);
    w.install({}, dump(w));
    writeFileSync(join(w.dir, "reap"), `echo "$(ps -o ppid= -p "$PPID")" > '${w.root}/ppid'; exit 0\n`);
    symlinkSync("/bin/ps", join(w.bin, "ps"));
    // run's shell starts after its parent has ended, so $PPID and the kernel agree on 1
    const stat = `printf '%s (sh) S 1 7 7 0 -1 0 0 0 0 0 0 0 0 0 20 0 1 0 4242 0 0\\n' $$ > '${w.proc}'/$$/stat`;
    const later = `sleep 0.3; mkdir '${w.proc}'/$$; ${stat}; trap : HUP; exec '${w.bin}/sh' ./run`;
    const env = { PATH: "/bin:/usr/bin" };
    const stdio = { stdin: "ignore", stdout: "ignore", stderr: "ignore" } as const;
    await Bun.spawn(["/bin/sh", "-c", '( /bin/sh -c "$0" & )', later], { cwd: w.dir, env, ...stdio }).exited;
    for (const end = Date.now() + 10_000; Date.now() < end && !existsSync(join(w.root, "ppid")); ) await Bun.sleep(20);
    await Bun.sleep(700); // an app that starts is up by then
    expect(readFileSync(join(w.root, "ppid"), "utf8").trim()).toBe("1");
    expect([existsSync(join(w.root, "out.json")), existsSync(join(w.dir, "proc"))]).toEqual([false, false]);
  });

  test("proc's second line is the boot id where /proc has one (L1)", async () => {
    const w = world(shell);
    w.install({}, dump(w));
    mkdirSync(join(w.proc, "sys/kernel/random"), { recursive: true });
    writeFileSync(join(w.proc, "sys/kernel/random/boot_id"), "aaaa-bbbb\n");
    await w.run("run");
    expect(readFileSync(join(w.dir, "proc"), "utf8")).toBe(`${got(w).pid} 4242\naaaa-bbbb\n`);
  });

  test("log/run execs svlogd with the log folder as one argument", async () => {
    const w = world(shell);
    w.install();
    expect((await w.run("log/run")).out).toBe(`[-tt][${join(w.root, "log")}]`);
  });
});

describe("serviceFiles", () => {
  const ctx = {
    prefix: "/p/usr",
    home: "/p/home",
    svdir: "/p/usr/var/service",
    logDir: "/p/log",
    argv: ["/p/usr/bin/x"],
  };
  const e = { name: "blog", cwd: "/p/site", script: "./run", args: [], env: {} as Record<string, string> };
  const run = (x: Partial<typeof e> = {}, c: Partial<typeof ctx> = {}) =>
    (serviceFiles({ ...e, ...x }, { ...ctx, ...c }).find((f) => f.path === "run") as { data: string }).data;

  test("setsid, never chpst; the header is line 2; every file is 700; real /proc by default", () => {
    const files = serviceFiles(e, ctx);
    const modes = files.map((f) => [f.path, "mode" in f && f.mode]);
    expect(modes).toEqual([["cwd", 0o600], ...["reap", "finish", "log/run", "run"].map((p) => [p, 0o700])]);
    for (const f of files) expect("data" in f && f.data.includes("chpst")).toBe(false);
    const lines = run().trimEnd().split("\n");
    expect(lines[1]).toBe(SERVICE_HEADER);
    expect(lines.at(-1)).toBe("exec '/p/usr/bin/setsid' '/p/usr/bin/x'");
    expect(run()).toContain("read -r s < '/proc'/$$/stat;");
  });

  test("NUL, lone surrogates, relative paths and odd prefixes are refused; no value in the error", () => {
    const bad = [
      () => run({ env: { K: `${SECRET}\0` } }),
      () => run({ env: { K: `${SECRET}\ud800` } }),
      () => run({ cwd: "/p/\0" }),
      () => run({ cwd: "p" }),
      () => run({}, { argv: ["/x", "\0"] }),
      () => run({}, { argv: ["x"] }),
      () => run({}, { argv: [] }),
      () => run({}, { prefix: "/p q" }),
    ];
    for (const f of bad) expect(thrown(f).message).not.toContain(SECRET);
  });

  test.each(["", "1A", "A-B", "A B", "A;touch x", "A=", "A\n", "$(x)", "é", "a".repeat(129), "OPTIND"])(
    "env key %j is refused",
    (k) => {
      expect(thrown(() => run({ env: { [k]: SECRET } })).message).not.toContain(SECRET);
      expect(() => parseSiteEntries(JSON.stringify([{ ...e, env: { [k]: SECRET } }]))).toThrow(
        JSON.stringify(`env.${k}`),
      );
    },
  );
});

describe("parseSiteEntries (D1)", () => {
  test("the name rule is the one of site.checks", () => {
    expect(SITE_NAME_RE.source).toBe(CHECKS_NAME_RE.source);
  });

  const ok = { name: "blog", cwd: "/s/blog", script: "./run" };
  const parse = (...e: unknown[]) => parseSiteEntries(JSON.stringify(e));

  test("accepts today's entries; pm2 leftovers are ignored", () => {
    const panel = { ...ok, interpreter: "none", exp_backoff_restart_delay: 1000 };
    expect(parse(panel)).toEqual([{ ...ok, args: [], env: {} }]);
    expect(parse({ ...ok, args: ["-S", "127.0.0.1:1"], env: { A: "b" } })[0]).toMatchObject({ env: { A: "b" } });
    expect([parseSiteEntries(null), parseSiteEntries(" \n"), parseSiteEntries("[]")]).toEqual([[], [], []]);
  });

  test.each([
    ["cron_restart", { cron_restart: SECRET }],
    ["instances", { instances: 2 }],
    ["args", { args: SECRET }],
    ["args", { args: [1] }],
    ["args", { args: ["\0"] }],
    ["env", { env: [SECRET] }],
    ["env.A", { env: { A: 1 } }],
    ["env.A", { env: { A: `${SECRET}\0` } }],
    ["interpreter", { interpreter: "node" }],
    ["name", { name: "../x" }],
    ["name", { name: "Blog" }],
    ["name", { name: 1 }],
    ["cwd", { cwd: "rel" }],
    ["cwd", { cwd: undefined }],
    ["script", { script: "" }],
    ["constructor", { constructor: SECRET }],
    ["exp_backoff_restart_delay", { exp_backoff_restart_delay: "1" }],
  ])("refuses key %s in %j and names it, never the value", (key, extra) => {
    const err = thrown(() => parse({ ...ok, ...extra }));
    expect(err.message).toContain(`"${key}"`);
    expect(err.message).not.toContain(SECRET);
    expect(err.cause).toBeUndefined();
  });

  test("duplicates, other shapes and broken JSON (whose parser message would quote the text)", () => {
    expect(thrown(() => parse(ok, ok)).message).toContain("used twice");
    expect(thrown(() => parseSiteEntries("{}")).message).toContain("not an array");
    expect(thrown(() => parse([])).message).toContain("not an object");
    const broken = thrown(() => parseSiteEntries(`[{"env":{"A": ${SECRET}`));
    expect([broken.message, broken.cause]).toEqual(["apps.json is not valid JSON (SyntaxError)", undefined]);
    const proto = '[{"name":"a1","cwd":"/","script":"x","__proto__":{}}]';
    expect(thrown(() => parseSiteEntries(proto)).message).toContain("__proto__");
  });
});
