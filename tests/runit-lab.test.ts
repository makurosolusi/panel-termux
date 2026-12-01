// scripts/phone-lab: what runs without a phone. The lab itself is not run here.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { LAB, labFiles } from "../scripts/phone-lab/runit-lab.emit";
import { SHELLS } from "./watchdog.harness";

const lab = (f: string) => readFileSync(join(import.meta.dir, "../scripts/phone-lab", f), "utf8");
const main = lab("runit-lab.sh");
const steps = lab("runit-lab.steps.sh");
const code = (s: string) => s.replace(/^\s*#.*$/gm, "");

describe("emitted files", () => {
  const files = labFiles();
  test("are the scripts under test, none naming the real server", () => {
    expect(Object.keys(files).sort()).toEqual([
      "cloudflared/log/run",
      "panel-watchdog",
      "panel/finish",
      "panel/log/run",
      "site-lab/cwd",
      "site-lab/finish",
      "site-lab/log/run",
      "site-lab/reap",
      "site-lab/run",
    ]);
    for (const text of Object.values(files)) expect(text).not.toMatch(/files\/usr\/var\/(service|log)|home\/sites\//);
    expect(files["panel-watchdog"]).toContain(`TERMUX=${LAB}\n`);
  });
});

describe("the lab script", () => {
  test("signals at one place only", () => {
    expect(code(main).match(/\bkill\b.*-s .*/g)).toEqual(['kill -s KILL "$1"']);
    expect(code(main).match(/pg_ctl -D.* stop /g)).toEqual(['pg_ctl -D "$dir" stop ']);
    expect(code(steps)).not.toMatch(/\bkill\s+-|\bpg_ctl\b.*stop|bin\/sv\b|service-daemon (stop|restart)/);
    expect(code(main + steps)).not.toMatch(/\b(pkill|killall|fuser)\b/);
  });
  test("every path of the lab is below ~/sites-lab4", () => {
    const paths = (main + steps).match(/\/data\/data\/com\.termux\/files\/home[\w./-]*/g) ?? [];
    expect(paths.length).toBeGreaterThan(5);
    for (const p of paths) expect(p.startsWith(LAB)).toBe(true);
  });
  test.each(SHELLS)("parses under %s and refuses to run without arguments", (shell) => {
    for (const f of ["runit-lab.sh", "runit-lab.steps.sh"])
      expect(Bun.spawnSync([shell, "-n", join(import.meta.dir, "../scripts/phone-lab", f)]).exitCode).toBe(0);
    expect(Bun.spawnSync([shell, join(import.meta.dir, "../scripts/phone-lab/runit-lab.sh")]).exitCode).toBe(2);
  });
  const from = (name: string) =>
    main.slice(main.indexOf(`${name}() (`), main.indexOf("\n)\n", main.indexOf(`${name}() (`)) + 3);
  const line = (name: string) => main.split("\n").find((l) => l.startsWith(`${name}() `)) as string;
  test.each(SHELLS)("lab_sv and lab_kill refuse everything else (%s)", (shell) => {
    // nothing of the lab exists on this machine, so no call can get past the checks; `exec` is an echo here
    const run = (call: string) =>
      Bun.spawnSync([
        shell,
        "-c",
        `cd() { :; }\n${line("is_num")}\n${from("lab_sv").replace("  exec ", "  echo EXEC ")}\n${from("lab_kill").replace("  exec ", "  echo EXEC ")}\n${call}`,
      ]);
    for (const c of [
      "lab_sv down panel",
      "lab_sv down site-lab/../panel",
      "lab_sv exit ''",
      "lab_kill 1 1 x",
      "lab_kill -1 1 x",
      "lab_kill '' 1 x",
      "lab_kill 12 1 ''",
      "lab_kill 12 1",
      "lab_kill 12 1 x",
    ]) {
      const r = run(c);
      expect({ c, code: r.exitCode, refused: r.stdout.toString().startsWith("REFUSED") }).toEqual({
        c,
        code: 9,
        refused: true,
      });
    }
    expect(run("lab_sv down site-lab").stdout.toString()).toBe(
      `EXEC /data/data/com.termux/files/usr/bin/sv -w 15 down ${LAB}/usr/var/service/site-lab\n`,
    );
  });

  const sh = (script: string) => {
    const r = Bun.spawnSync(["/bin/sh", "-c", script]);
    return { code: r.exitCode, out: r.stdout.toString() };
  };
  const stepLine = (start: string) => steps.split("\n").find((l) => l.startsWith(start)) as string;
  test("the site's log folder is made: plain svlogd does not", () =>
    expect(stepLine("mkdir -p")).toContain('"$LOGS/sv/site-lab"'));
  test("STOP names this lab's cleanup", () => {
    expect(main).toContain("then run: sh runit-lab.sh --cleanup");
    expect(main + steps).not.toContain("watchdog-lab");
  });
  test("a postgres stop that fails goes on, a refused one does not", () => {
    for (const [rc, want] of [
      [0, 0],
      [1, 0],
      [3, 0],
      [9, 1],
    ])
      expect(sh(`lab_pg_stop() ( exit ${rc} )\n${stepLine("end_pg()")}\nend_pg`).code).toBe(want as number);
    expect(steps.match(/lab_pg_stop/g)).toHaveLength(1); // only through end_pg
    expect(steps.match(/end_pg \|\| finish 1/g)).toHaveLength(2);
  });
  test("run 2 must be another process than run 1", () => {
    const f = `pid_of() ( echo 12 )\ncmdline() ( echo "sh ./run " )\n${stepLine("running_run()")}\n`;
    expect(sh(`${f}running_run 12`).code).not.toBe(0);
    expect(sh(`${f}running_run 11`).code).toBe(0);
    expect(sh(`${f}running_run`).code).toBe(0);
    expect(steps).toContain('"run 2 waits too" within 8 running_run "$run1"');
  });
  test("a take-over is a running service, not its finish script, and not the old process", () => {
    const at = steps.indexOf("newer() (");
    const f = `${line("is_num")}\n${line("main_up").replace('-d "/proc/$p/fd"', "1 = 1")}\n${steps.slice(at, steps.indexOf(" )\n", at) + 3)}`;
    const newer = (stat: string, pid: number) =>
      sh(`cat() ( echo "${stat}" )\npid_of() ( echo ${pid} )\nLAB=$(mktemp -d); SV=$LAB\necho "11 5" > "$LAB/was.panel"
${f}newer panel; rc=$?; rm -r "$LAB"; exit $rc`).code;
    expect(newer("run", 12)).toBe(0);
    for (const stat of ["finish", "finish, want down", "down", ""]) expect(newer(stat, 12)).toBe(1);
    expect(newer("run", 11)).toBe(1);
    expect(steps).toContain('45 newer panel; ok "one copy" within 45 count');
  });
  test("a process that ends during the baseline is no error", () => {
    const f =
      "procs() ( echo x )\nbaseline_pids() ( printf '11\\n12\\n' )\nreadlink() ( echo / )\nname_of() ( echo n )\n";
    const r = sh(`${f}tick() ( [ "$1" = 11 ] && echo 5 )\n${from("real_now")}\nreal_now`);
    expect(r).toEqual({ code: 0, out: "11 5 n\n" });
  });
});
