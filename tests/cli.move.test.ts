import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { MOVE_STEPS, type MoveStep } from "@/cli/move.command";
import { ECOSYSTEM, move, type Phone, phone, SECRET } from "./cli.move.harness";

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
      for (const flags of [{}, { apply: true }]) {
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
        cwd: "/h/sites/makuro-solusi",
        script: "/u/bin/grun",
        interpreter: "none",
        args: ["./app"],
        env: { PORT: "3005", SECRET_TOKEN: SECRET },
      },
      {
        name: "adminneo",
        cwd: "/h/sites/adminneo",
        script: "/u/bin/php",
        interpreter: "none",
        args: ["-S", "127.0.0.1:3006"],
      },
    ]);
    expect(mode(join(p.sites, "apps.json"))).toBe(0o600);
    expect(existsSync(join(p.paths.svdir, "pm2", "down"))).toBe(true);
    // order: stop pm2 (and prove it), only then write apps.json and start the sites
    expect(p.st.events).toEqual(["sv force-stop pm2", "load makuro-solusi", "load adminneo"]);
    expect(p.st.execs.filter((e) => /pm2/.test(e.split(" ")[0] ?? ""))).toEqual([]);
    expect(p.st.execs).toContain("sv -w 10 force-stop pm2");
    // the backup: private, complete, original bytes
    expect(mode(p.backup)).toBe(0o700);
    expect(read(join(p.backup, "apps.json"))).toBe(original.apps as string);
    expect(read(join(p.backup, "ecosystem.config.js"))).toBe(ECOSYSTEM);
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
