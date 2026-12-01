// Generated finish (PLAN/11 §3.3): crash count, back-off and requested stops, run with a real shell in temp folders.
import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { existsSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { cleanAll, cleanShared, dropProc, SHELLS, stub, victim, world } from "./service.scripts.harness";

afterEach(cleanAll);
afterAll(cleanShared);

describe.each(SHELLS)("finish under %s", (shell) => {
  const setup = (stat = "finish\n") => {
    const w = world(shell);
    w.install();
    rmSync(join(w.bin, "sleep"));
    symlinkSync(stub("sleep"), join(w.bin, "sleep"));
    const log = join(w.root, "slept");
    writeFileSync(join(w.dir, "supervise", "stat"), stat);
    const read = (f: string) => (existsSync(join(w.dir, f)) ? readFileSync(join(w.dir, f), "utf8") : null);
    const slept = () => {
      const n = existsSync(log) ? readFileSync(log, "utf8").length / 2 : 0;
      rmSync(log, { force: true });
      return n;
    };
    return { w, read, slept };
  };

  test("crashes are counted and wait 1 2 4 8 16 30 30 s", async () => {
    const t = setup();
    const waits: number[] = [];
    for (let i = 0; i < 7; i++) {
      expect((await t.w.run("finish", ["1", "0"])).code).toBe(0);
      waits.push(t.slept());
    }
    expect(waits).toEqual([1, 2, 4, 8, 16, 30, 30]);
    expect(t.read("exits")).toBe("7\n");
  }, 30_000);

  test("a run over 60 s resets the back-off", async () => {
    const t = setup();
    writeFileSync(join(t.w.dir, "backoff"), `${Math.floor(Date.now() / 1000) - 61} 6\n`);
    await t.w.run("finish", ["-1", "11"]);
    expect(t.slept()).toBe(1);
  });

  test.each([
    ["finish, want down\n", "-1", "15"],
    ["finish, want down\n", "-1", "9"],
    ["finish, want down\n", "0", "0"],
    ["finish, want exit\n", "1", "0"],
  ])("a requested stop is no crash (%j, exit %s, signal %s)", async (stat, code, signal) => {
    const t = setup(stat);
    writeFileSync(join(t.w.dir, "exits"), "3\n");
    writeFileSync(join(t.w.dir, "backoff"), "1 4\n");
    expect((await t.w.run("finish", [code, signal])).code).toBe(0);
    expect([t.read("exits"), t.read("backoff"), t.slept()]).toEqual(["3\n", null, 0]);
  });

  test("an app that TERMs itself crashed: exits and back-off count it (M5)", async () => {
    const t = setup();
    writeFileSync(join(t.w.dir, "exits"), "3\n");
    await t.w.run("finish", ["-1", "15"]);
    expect([t.read("exits"), t.slept()]).toEqual(["4\n", 1]);
  });

  test("KILL without want down (Android, OOM) is a crash; a stop during the back-off ends the wait", async () => {
    const t = setup();
    writeFileSync(join(t.w.dir, "backoff"), `${Math.floor(Date.now() / 1000)} 5\n`);
    writeFileSync(join(t.w.root, "stop-on-sleep"), "");
    await t.w.run("finish", ["-1", "9"]);
    expect([t.read("exits"), t.slept()]).toEqual(["1\n", 1]);
  });

  test("dead app: only members in the site folder are signalled, whatever files an earlier run left", async () => {
    const t = setup("finish, want down\n");
    rmSync(join(t.w.bin, "sleep")); // reap needs the real one
    symlinkSync("/bin/sleep", join(t.w.bin, "sleep"));
    const app = await victim(t.w); // runsv has reaped it: its process here only keeps the group alive
    const member = await victim(t.w, { group: app.pid, cwd: t.w.site });
    const foreign = await victim(t.w, { group: app.pid, cwd: "/" });
    dropProc(t.w, app.pid);
    for (const file of ["proc", "ended"]) writeFileSync(join(t.w.dir, file), `${app.pid} 1000\n`);
    expect((await t.w.run("finish", ["-1", "15"])).code).toBe(0);
    expect([member.signals(), foreign.signals(), app.signals()]).toEqual(["TERM", "", ""]);
  });

  test("an orphaned finish that finds a newer copy recorded signals nothing", async () => {
    const t = setup("run\n");
    const app = await victim(t.w, { cwd: t.w.site });
    writeFileSync(join(t.w.dir, "proc"), `${app.pid} 1000\n`);
    await t.w.run("finish", ["-1", "9"]);
    expect([app.signals(), app.running()]).toEqual(["", true]);
  });

  test("corrupt exits/backoff are read as zero; a leftover group is reaped first", async () => {
    const t = setup();
    writeFileSync(join(t.w.dir, "exits"), "$(touch pwned)\n");
    writeFileSync(join(t.w.dir, "backoff"), "x y\n");
    rmSync(join(t.w.bin, "sleep")); // reap needs the real one
    symlinkSync("/bin/sleep", join(t.w.bin, "sleep"));
    const app = await victim(t.w);
    const member = await victim(t.w, { group: app.pid, cwd: t.w.site });
    dropProc(t.w, app.pid); // runsv has reaped it; its process here only keeps the group alive
    writeFileSync(join(t.w.dir, "proc"), `${app.pid} 1000\n`);
    await t.w.run("finish", ["1", "0"]);
    expect([t.read("exits"), member.signals(), t.read("pwned")]).toEqual(["1\n", "TERM", null]);
  });
});
