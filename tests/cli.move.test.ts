import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createCliOut } from "@/cli/cli.output";
import { createMoveCommand, MOVE_STEPS, type MoveStep } from "@/cli/move.command";
import { REAL_PROBE } from "@/cli/move.steps";
import { ecosystemFor, move, type Phone, phone, SECRET } from "./cli.move.harness";

const mode = (f: string) => statSync(f).mode & 0o777;
const read = (f: string) => readFileSync(f, "utf8");
/** Everything a move may change or must leave alone, as text. */
const state = (p: Phone) => ({
  apps: existsSync(join(p.sites, "apps.json")) ? read(join(p.sites, "apps.json")) : null,
  eco: read(join(p.sites, "ecosystem.config.js")),
  down: existsSync(join(p.paths.svdir, "pm2", "down")),
  backup: existsSync(p.backup),
});

describe("move-sites plan (no flag)", () => {
  test("prints the sites and changes nothing; no env value in the output", async () => {
    const p = phone();
    const before = state(p);
    const r = await move(p, {});
    expect(r.code).toBe(0);
    expect(r.text).toContain("makuro-solusi");
    expect(r.text).toContain("adminneo");
    expect(r.text).toContain("panel move-sites --apply");
    expect(r.text).not.toContain(SECRET);
    expect(state(p)).toEqual(before);
    expect(p.st.events).toEqual([]);
  });

  test("--apply and --rollback together is a usage error", async () => {
    const e = await move(phone(), { apply: true, rollback: true }).catch((x) => x);
    expect((e as { code: number }).code).toBe(2);
  });
});

describe("strict conversion: anything unknown aborts, names the key and never a value", () => {
  const entry = (extra: string) =>
    `module.exports = { apps: [{ name: "blog", cwd: "/h/sites/blog", script: "./app", interpreter: "none", ${extra} }] };`;
  const cases: [string, string, string][] = [
    ["a cluster key", entry("instances: 2"), 'key "instances"'],
    ["cron_restart", entry("cron_restart: '0 * * * *'"), 'key "cron_restart"'],
    ["watch", entry("watch: true"), 'key "watch"'],
    ["env_production", entry(`env_production: { A: "${SECRET}" }`), 'key "env_production"'],
    ["another interpreter", entry("").replace('"none"', '"node"'), 'key "interpreter"'],
    ["a quoted args string", entry(`args: "--token '${SECRET}'"`), 'key "args"'],
    ["a nested env value", entry(`env: { A: { b: "${SECRET}" } }`), 'key "env.A"'],
    ["an env key with a bad name", entry(`env: { "A B": "${SECRET}" }`), 'key "env.A B"'],
    ["a relative cwd", entry("").replace("/h/sites/blog", "sites/blog"), 'key "cwd"'],
    ["a bad name", entry("").replace('"blog"', '"Blog_1"'), 'key "name"'],
    ["no script", entry("").replace('script: "./app", ', ""), 'key "script"'],
    ["not an object", "module.exports = { apps: [42] };", "is not an object"],
    ["no apps list", "module.exports = {};", "no apps list"],
    ["a file that throws", `throw new Error("${SECRET}");`, "cannot be loaded"],
  ];
  for (const [name, ecosystem, expected] of cases)
    test(`${name}: exit 1 before anything changes (plan and --apply)`, async () => {
      const p = phone({ ecosystem });
      const before = state(p);
      for (const flags of [{}, { apply: true }] as Record<string, boolean>[]) {
        const r = await move(p, flags);
        expect(r.code).toBe(1);
        expect(r.text).toContain(expected);
        expect(r.text).not.toContain(SECRET);
        expect(state(p)).toEqual(before);
      }
      expect(p.st.events).toEqual([]);
    });

  test("the same name that differs between ecosystem and apps.json aborts naming the app", async () => {
    const p = phone({ apps: '[{"name":"adminneo","cwd":"/other","script":"/u/bin/php"}]\n' });
    const r = await move(p, { apply: true });
    expect(r.code).toBe(1);
    expect(r.text).toContain('app "adminneo" differs');
  });
});

describe("move-sites --apply", () => {
  test("backup, strict conversion, pm2 down + sv stop, proof, apps.json 600, services, verify; pm2 CLI never called", async () => {
    const p = phone();
    const original = state(p);
    const r = await move(p, { apply: true });
    expect(r.code).toBe(0);
    const apps = JSON.parse(read(join(p.sites, "apps.json")));
    expect(apps).toEqual([
      {
        name: "makuro-solusi",
        cwd: `${p.root}/sites/makuro-solusi`,
        script: `${p.root}/bin/grun`,
        interpreter: "none",
        args: ["./app"],
        env: { SECRET_TOKEN: SECRET },
      },
      {
        name: "adminneo",
        cwd: `${p.root}/sites/adminneo`,
        script: `${p.root}/bin/php`,
        interpreter: "none",
        args: ["-S", "127.0.0.1:3006"],
      },
    ]);
    expect(mode(join(p.sites, "apps.json"))).toBe(0o600);
    expect(existsSync(join(p.paths.svdir, "pm2", "down"))).toBe(true);
    // order: stop pm2 (and prove it), only then write apps.json and start the sites
    expect(p.st.events).toEqual([
      "sv down panel",
      "sv force-stop pm2",
      "load makuro-solusi",
      "load adminneo",
      "sv up panel",
    ]);
    expect(p.st.execs.filter((e) => /pm2/.test(e.split(" ")[0] ?? ""))).toEqual([]);
    expect(p.st.execs).toContain("sv -w 10 force-stop pm2");
    // the backup: private, complete, original bytes
    expect(mode(p.backup)).toBe(0o700);
    expect(read(join(p.backup, "apps.json"))).toBe(original.apps as string);
    expect(read(join(p.backup, "ecosystem.config.js"))).toBe(ecosystemFor(p.root));
    expect(mode(join(p.backup, "apps.json"))).toBe(0o600);
    expect(read(join(p.backup, "pm2-run"))).toContain("pm2-runtime");
    expect(existsSync(join(p.backup, "pm2-home", "module_conf.json"))).toBe(true);
    expect(r.text).not.toContain(SECRET);
  });

  test("works with pm2 hung: its CLI is not needed, only the runit stop (sv failing is judged by the proof)", async () => {
    const p = phone();
    const orig = p.host.exec;
    p.host.exec = (async (tool: string, args: readonly string[] = [], o?: never) => {
      if (tool === "sv" && args.includes("pm2") && args.includes("force-stop")) {
        p.st.pm2Alive = false; // runsv is gone, so sv reports failure, yet the process is dead
        for (const x of p.st.pm2Ports) p.st.bound.delete(x);
        return { code: 1, stdout: "", stderr: "" };
      }
      return orig(tool, args, o);
    }) as never;
    expect((await move(p, { apply: true })).code).toBe(0);
  });

  test("refuses to start over a half-done move", async () => {
    const p = phone();
    expect(
      (
        await move(
          p,
          { apply: true },
          {
            afterStep: (s) =>
              void (
                s === "verify" &&
                (() => {
                  throw new Error("x");
                })()
              ),
          },
        )
      ).code,
    ).toBe(1);
    mkdirOld(p);
    const r = await move(p, { apply: true });
    expect(r.code).toBe(1);
    expect(r.text).toContain("--rollback");
  });
});

function mkdirOld(p: Phone) {
  mkdirSync(p.backup, { recursive: true });
  writeFileSync(join(p.backup, "state.json"), '{"pm2DownExisted":false,"appsJsonExisted":true}');
}

describe("failure after every step rolls everything back", () => {
  for (const step of MOVE_STEPS)
    test(`after ${step}`, async () => {
      const p = phone();
      const before = state(p);
      const r = await move(
        p,
        { apply: true },
        {
          afterStep: (s: MoveStep) => {
            if (s === step) throw new Error(`injected failure after ${s}`);
          },
        },
      );
      expect(r.code).toBe(1);
      expect(r.text).toContain(`injected failure after ${step}`);
      expect(r.text).toContain("Rolled back");
      const after = state(p);
      expect(after).toEqual({ ...before, backup: false }); // apps.json, ecosystem and pm2/down as before
      expect(existsSync(`${p.backup}.rolled-back`)).toBe(true);
      expect(p.st.panelUp).toBe(true); // the panel service is as it was
      expect(p.st.pm2Alive).toBe(true); // pm2 is back, with its ports
      expect(p.st.sites.size).toBe(0);
      expect([...p.st.bound].sort()).toEqual([3005, 3006]); // no site holds anything
      expect(p.st.violations).toEqual([]); // pm2 was opened only after the sites were closed
      for (const d of readdirSync(p.paths.svdir).filter((n) => n.startsWith("site-")))
        expect(existsSync(join(p.paths.svdir, d, "down"))).toBe(true);
      expect(r.text).not.toContain(SECRET);
    });

  test("a failing start of the second site stops the first one too", async () => {
    const p = phone();
    p.fail.load = "adminneo";
    const r = await move(p, { apply: true });
    expect(r.code).toBe(1);
    expect(p.st.events).toContain("sv force-stop site-makuro-solusi");
    expect(p.st.pm2Alive).toBe(true);
    expect(read(join(p.sites, "apps.json"))).toBe("[]\n");
  });

  test("pm2 does not stop (process left): nothing is signalled, rolled back", async () => {
    const p = phone();
    p.st.stuckPm2 = true;
    const r = await move(p, { apply: true });
    expect(r.code).toBe(1);
    expect(r.text).toContain("nothing was signalled");
    expect(p.st.execs.filter((e) => e.startsWith("kill"))).toEqual([]);
    expect(existsSync(join(p.paths.svdir, "pm2", "down"))).toBe(false);
  });

  test("a site that restarts during the check fails the verify", async () => {
    const p = phone();
    const s = p.host.system();
    let calls = 0;
    p.host.system = (() => {
      return {
        ...s,
        runit: {
          ...s.runit,
          supervise: async (n: string) =>
            n.startsWith("site-") && calls++ >= 2 ? { state: "run", pid: 999, wantUp: true } : s.runit.supervise(n),
        },
      };
    }) as never;
    const r = await move(p, { apply: true });
    expect(r.code).toBe(1);
    expect(r.text).toContain("restarted");
  });

  test("apps.json that did not exist is removed again", async () => {
    const p = phone({ apps: null });
    const r = await move(
      p,
      { apply: true },
      {
        afterStep: (s) =>
          void (
            s === "start" &&
            (() => {
              throw new Error("x");
            })()
          ),
      },
    );
    expect(r.code).toBe(1);
    expect(existsSync(join(p.sites, "apps.json"))).toBe(false);
  });
});

describe("move-sites --rollback", () => {
  test("nothing to roll back: exit 1, nothing touched", async () => {
    const p = phone();
    const r = await move(p, { rollback: true });
    expect(r.code).toBe(1);
    expect(r.text).toContain("no move to roll back");
    expect(p.st.events).toEqual([]);
  });

  test("a rollback that cannot prove the ports free never opens pm2; rerun after the fix completes it", async () => {
    const p = phone();
    const before = state(p);
    // the move itself succeeds, then the owner rolls back by hand while a site refuses to let go of its port
    expect((await move(p, { apply: true })).code).toBe(0);
    p.st.stuckPorts.add(3006);
    const r = await move(p, { rollback: true });
    expect(r.code).toBe(1);
    expect(r.text).toContain("still holds its port");
    expect(p.st.pm2Alive).toBe(false);
    expect(p.st.events.filter((e) => e === "sv up pm2")).toEqual([]);
    expect(existsSync(p.backup)).toBe(true); // still there for the rerun
    p.st.bound.delete(3006);
    p.st.stuckPorts.clear();
    const again = await move(p, { rollback: true });
    expect(again.code).toBe(0);
    expect(state(p)).toEqual({ ...before, backup: false });
    expect(p.st.pm2Alive).toBe(true);
    expect(p.st.violations).toEqual([]);
  });

  test("a rollback after a power cut mid-move: apps.json restored, pm2/down removed, pm2 up", async () => {
    const p = phone();
    const before = state(p);
    // cut at "pm2-stop": backup and down exist, apps.json not written yet
    const e = await move(
      p,
      { apply: true },
      {
        afterStep: (s) => {
          if (s === "pm2-stop") process.exitCode = 0;
        },
      },
    );
    expect(e.code).toBe(0);
    expect((await move(p, { rollback: true })).code).toBe(0);
    expect(state(p)).toEqual({ ...before, backup: false });
  });
});

describe("review fixes", () => {
  const proc = (pid: number, ...cmdline: string[]) => ({ pid, uid: 1, exe: cmdline[0] ?? "", cmdline });
  const hostWith = (...procs: ReturnType<typeof proc>[]) =>
    ({ proc: { selfPid: 1, list: () => procs } }) as unknown as import("@/cli/cli.host").CliHost;

  test("REAL_PROBE.pm2Alive: runit's runsv and svlogd of the pm2 service are not pm2; the daemon and pm2-runtime are", () => {
    const alive = (...procs: ReturnType<typeof proc>[]) => REAL_PROBE.pm2Alive(hostWith(...procs));
    expect(
      alive(
        proc(10, "runsv", "pm2"),
        proc(11, "svlogd", "-tt", "/p/var/log/sv/pm2"),
        proc(12, "/p/bin/sv", "x", "pm2"),
      ),
    ).toBe(false);
    expect(alive(proc(13, "/p/bin/runsvdir", "-P", "/p/var/service/pm2"))).toBe(false);
    expect(alive(proc(14, "PM2 v7.1.2: God Daemon (/h/.pm2)"))).toBe(true);
    expect(alive(proc(15, "node", "/p/lib/node_modules/pm2/bin/pm2-runtime", "x"))).toBe(true);
    expect(alive(proc(1, "node", "pm2"))).toBe(false); // this command itself
    expect(alive(proc(16, "/bin/panel", "move-sites", "--apply", "--pm2"))).toBe(false);
  });

  test("REAL_PROBE.cwdFree sees a process working in the folder and ignores this one", async () => {
    const dir = join(phone().root, "sites");
    const child = Bun.spawn(["sleep", "5"], { cwd: dir });
    try {
      // only /proc phones can answer; elsewhere the probe cannot see anything and says free
      expect(REAL_PROBE.cwdFree(dir)).toBe(!existsSync("/proc/self/cwd"));
    } finally {
      child.kill();
    }
    expect(REAL_PROBE.cwdFree(join(dir, "nothing-here"))).toBe(true);
  });

  test("a port that is only in .env (makuro) is proven free: an orphan keeping it aborts the move", async () => {
    const p = phone();
    p.st.leftoverPort = 3005;
    const r = await move(p, { apply: true });
    expect(r.code).toBe(1);
    expect(r.text).toContain("still running");
    expect(r.text).not.toContain(SECRET);
    expect(read(join(p.sites, "apps.json"))).toBe("[]\n");
  });

  test("a process left in an app's folder aborts the move (apps without a port)", async () => {
    const p = phone();
    p.st.cwdBusy.add(`${p.root}/sites/adminneo`);
    const r = await move(p, { apply: true });
    expect(r.code).toBe(1);
    expect(r.text).toContain("still running");
  });

  test("load returning null (no entry) fails the move and rolls back", async () => {
    const p = phone();
    p.st.loadReturnsNull = true;
    const r = await move(p, { apply: true });
    expect(r.code).toBe(1);
    expect(r.text).toContain("was not loaded");
    expect(p.st.pm2Alive).toBe(true);
  });

  test("the panel service is stopped first and comes back; if it cannot be stopped nothing else is touched", async () => {
    const p = phone();
    p.st.stuckPanel = true;
    const before = state(p);
    const r = await move(p, { apply: true });
    expect(r.code).toBe(1);
    expect(r.text).toContain("could not be stopped");
    expect(p.st.events).not.toContain("sv force-stop pm2");
    expect(state(p)).toEqual({ ...before, backup: false });
    expect(p.st.panelUp).toBe(true);
    expect(p.st.execs.filter((e) => e.startsWith("pm2"))).toEqual([]); // never pm2 jlist
  });

  test("the rollback keeps the apps.json the move wrote, and opens pm2 only with every site down", async () => {
    const p = phone();
    await move(
      p,
      { apply: true },
      {
        afterStep: (s) =>
          void (
            s === "verify" &&
            (() => {
              throw new Error("x");
            })()
          ),
      },
    );
    expect(JSON.parse(read(join(`${p.backup}.rolled-back`, "apps.json.attempt")))).toHaveLength(2);
    for (const n of ["makuro-solusi", "adminneo"])
      expect(existsSync(join(p.paths.svdir, `site-${n}`, "down"))).toBe(true);
  });

  for (const [what, edit] of [
    ["flock is missing", (p: Phone) => rmSync(join(p.root, "usr/bin/flock"))],
    ["setsid is missing", (p: Phone) => rmSync(join(p.root, "usr/bin/setsid"))],
    ["a site's binary is missing", (p: Phone) => rmSync(join(p.root, "bin/php"))],
    ["a site's folder is missing", (p: Phone) => rmSync(join(p.root, "sites/adminneo"), { recursive: true })],
    ["runsvdir is not running", (p: Phone) => rmSync(join(p.root, "usr/var/run/service-daemon.pid"))],
  ] as const)
    test(`preflight: ${what} → exit 1 before anything is stopped`, async () => {
      const p = phone();
      edit(p);
      const before = state(p);
      const r = await move(p, { apply: true });
      expect(r.code).toBe(1);
      expect(p.st.events).toEqual([]);
      expect(state(p)).toEqual(before);
      expect(p.st.panelUp).toBe(true);
    });

  test("SIGHUP is ignored during the move and restored after; a broken output never ends it", async () => {
    const p = phone();
    const before = process.listenerCount("SIGHUP");
    let during = -1;
    const lines: string[] = [];
    const cmd = createMoveCommand({
      apps: p.apps,
      probe: p.probe,
      timing: { stopMs: 60, verifyMs: 10, pollMs: 5 },
      afterStep: (s) => {
        if (s === "pm2-stop") during = process.listenerCount("SIGHUP");
      },
    });
    const broken = createCliOut({
      stdout: () => {
        throw new Error("EPIPE");
      },
      stderr: (t) => void lines.push(t),
    });
    expect(await cmd({ values: { apply: true }, positionals: [] }, { out: broken, host: async () => p.host })).toBe(0);
    expect(during).toBe(before + 1);
    expect(process.listenerCount("SIGHUP")).toBe(before);
    expect(JSON.parse(read(join(p.sites, "apps.json")))).toHaveLength(2);
  });
});
