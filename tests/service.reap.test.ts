// Generated reap (PLAN/11 §3.3, §9): kills only what pid + start time prove. Signals go to processes this test spawned;
// the fake /proc lists nothing else.
import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { cleanAll, cleanShared, dropProc, putProc, SHELLS, victim, type World, world } from "./service.scripts.harness";

afterEach(cleanAll);
afterAll(cleanShared);
const reap = (w: World) => w.run("reap", [w.site]);
const record = (w: World, text: string) => writeFileSync(join(w.dir, "proc"), text);

describe.each(SHELLS)("reap under %s", (shell) => {
  const setup = () => {
    const w = world(shell);
    w.install();
    return w;
  };
  /** The same with a TERM wait of 1 s instead of 5. */
  const quick = () => {
    const w = setup();
    writeFileSync(join(w.dir, "reap"), w.install().reap?.replace("sleep 0.5", "sleep 0.1") as string);
    return w;
  };

  test("proven leader: its whole group ends, another process in the site folder does not", async () => {
    const w = setup();
    const app = await victim(w, { cwd: w.site });
    const child = await victim(w, { group: app.pid, cwd: "/" });
    const other = await victim(w, { cwd: w.site });
    record(w, `${app.pid} 1000\n`);
    expect(await reap(w)).toMatchObject({ code: 0, out: `killing orphan ${app.pid}\n` });
    expect([app.signals(), child.signals(), other.signals()]).toEqual(["TERM", "TERM", ""]);
  });

  test("inherited group (pgrp != pid): only that pid, never the group", async () => {
    const w = setup();
    const lead = await victim(w); // stands in for runsvdir's group
    const app = await victim(w, { group: lead.pid, cwd: w.site });
    const sibling = await victim(w, { group: lead.pid, cwd: w.site });
    record(w, `${app.pid} 1000\n`);
    expect((await reap(w)).code).toBe(0);
    expect([app.signals(), sibling.signals(), lead.signals()]).toEqual(["TERM", "", ""]);
  });

  test("leader gone: members with the site cwd only", async () => {
    const w = setup();
    const lead = await victim(w);
    const inSite = await victim(w, { group: lead.pid, cwd: w.site });
    const elsewhere = await victim(w, { group: lead.pid, cwd: "/" });
    const forged = await victim(w, { group: lead.pid, cwd: `/x -> ${w.site}` });
    const otherGroup = await victim(w, { cwd: w.site });
    dropProc(w, lead.pid); // out of /proc; the process itself only keeps the group alive
    record(w, `${lead.pid} 1000\n`);
    expect((await reap(w)).code).toBe(0);
    expect([inSite, elsewhere, forged, otherGroup, lead].map((v) => v.signals())).toEqual(["TERM", "", "", "", ""]);
  });

  test("recycled pid, zombie, the group of the script itself: nothing is signalled", async () => {
    const w = setup();
    const v = await victim(w, { cwd: w.site });
    const member = await victim(w, { group: v.pid, cwd: w.site });
    record(w, `${v.pid} 999\n`);
    expect(await reap(w)).toMatchObject({ code: 0, out: "" });
    dropProc(w, member.pid);
    putProc(w, v.pid, { state: "Z", cwd: w.site });
    record(w, `${v.pid} 1000\n`);
    expect(await reap(w)).toMatchObject({ code: 0, out: "" });
    expect([v.signals(), member.signals()]).toEqual(["", ""]);
    // the script's own fake group, renumbered to the victim's: refused before any signal, and no second copy starts
    const w2 = setup();
    const app = await victim(w2, { cwd: w2.site });
    record(w2, `${app.pid} 1000\n`);
    const line = `x (sh) S 1 ${app.pid} ${"0 ".repeat(16)}4242 0`;
    writeFileSync(join(w2.dir, "reap2"), `echo '${line}' > '${w2.proc}'/$$/stat\n. ./reap\n`);
    expect((await w2.run("reap2", [w2.site])).code).toBe(1);
    expect(app.signals()).toBe("");
  });

  test("corrupt records signal nothing", async () => {
    const w = setup();
    const v = await victim(w, { cwd: w.site });
    const p = v.pid;
    const bad = ["", "\n", "abc 1000", `${p}`, `${p} `, `${p} 1000 x`, `0${p} 1000`, "0 1000", "1 1000", `-${p} 1000`];
    bad.push(`${p} -1000`, `${p} 10 00`, `${p} 1000x`, `${p}\n1000`, `${p} $(echo 1000)`, "* *", "\u0001\u0002ÿ");
    bad.push(`+${p} 1000`, "-1 1000", `${p} 01000`, `${p} 999999999999999999999`);
    for (const text of bad) {
      record(w, `${text}\n`);
      expect([text, (await reap(w)).code]).toEqual([text, 0]);
    }
    record(w, ""); // and a file cut before the newline
    expect((await reap(w)).code).toBe(0);
    record(w, `${p} 1000`);
    expect((await reap(w)).code).toBe(0);
    rmSync(join(w.dir, "proc"));
    expect((await reap(w)).code).toBe(0);
    expect(v.signals()).toBe("");
  }, 20_000);

  test("odd /proc entries: a truncated stat proves nothing; a comm with spaces and parens is parsed", async () => {
    const w = setup();
    const v = await victim(w, { cwd: w.site });
    record(w, `${v.pid} 1000\n`);
    for (const stat of ["", `${v.pid} (app) S 1 ${v.pid}\n`, "garbage\n"]) {
      writeFileSync(join(w.proc, String(v.pid), "stat"), stat);
      expect((await reap(w)).code).toBe(0);
    }
    expect(v.signals()).toBe("");
    putProc(w, v.pid, { comm: "a) S 1 2 (b", cwd: w.site });
    expect((await reap(w)).code).toBe(0);
    expect(v.signals()).toBe("TERM");
  });

  test("missing site folder: exit 1, nothing signalled", async () => {
    const w = setup();
    const v = await victim(w);
    record(w, `${v.pid} 1000\n`);
    expect((await w.run("reap", [join(w.root, "nowhere")])).code).toBe(1);
    expect(v.signals()).toBe("");
  });

  test("TERM ignored: KILL after 5 s, rc 0; a process that stays visible: rc 1, so no second copy starts", async () => {
    const w1 = setup();
    const w2 = setup();
    const stubborn = await victim(w1, { ignore: true, cwd: w1.site });
    record(w1, `${stubborn.pid} 1000\n`);
    const ghost = await victim(w2, { cwd: w2.site }); // nothing ends it: kill is a no-op in this copy
    writeFileSync(join(w2.dir, "reap"), w2.install().reap?.replace("\n", "\nkill() { :; }\n") as string);
    record(w2, `${ghost.pid} 1000\n`);
    const [a, b] = await Promise.all([reap(w1), reap(w2)]);
    expect(a.code).toBe(0);
    expect(a.out).toContain("ignored TERM, KILL");
    expect([stubborn.signals(), stubborn.running()]).toEqual(["TERM", false]);
    expect(b.code).toBe(1);
  }, 20_000);

  test("leader gone and the member ignores TERM: KILL", async () => {
    const w = quick();
    const lead = await victim(w);
    const m = await victim(w, { group: lead.pid, ignore: true, cwd: w.site });
    dropProc(w, lead.pid);
    record(w, `${lead.pid} 1000\n`);
    expect((await reap(w)).code).toBe(0);
    expect([m.signals(), m.running(), lead.running()]).toEqual(["TERM", false, true]);
  }, 20_000);

  test("leader proven, then gone: a child that left the folder and ignores TERM is killed through the group (M3)", async () => {
    const w = quick();
    const app = await victim(w, { cwd: w.site });
    const child = await victim(w, { group: app.pid, ignore: true, cwd: "/" });
    const other = await victim(w, { cwd: w.site });
    record(w, `${app.pid} 1000\n`);
    expect((await reap(w)).code).toBe(0);
    expect([app.running(), child.signals(), child.running(), other.signals()]).toEqual([false, "TERM", false, ""]);
  });

  test("the trusted group is dropped once its pid is recycled (M3)", async () => {
    const w = quick();
    const app = await victim(w, { cwd: w.site });
    const child = await victim(w, { group: app.pid, ignore: true, cwd: "/" });
    record(w, `${app.pid} 1000\n`);
    const p = w.run("reap", [w.site]);
    while (app.running() || !child.signals()) await Bun.sleep(20);
    putProc(w, app.pid, { start: 2000 });
    expect((await p).code).toBe(0);
    expect([child.signals(), child.running()]).toEqual(["TERM", true]);
  });

  test("a site folder with /proc/ in its path: its members are found (M4)", async () => {
    const w = setup();
    const site = join(w.proc, "deep");
    mkdirSync(site);
    const lead = await victim(w);
    const m = await victim(w, { group: lead.pid, cwd: site });
    dropProc(w, lead.pid);
    record(w, `${lead.pid} 1000\n`);
    expect((await w.run("reap", [site])).code).toBe(0);
    expect(m.signals()).toBe("TERM");
  });

  test("the record of another boot signals nothing; unknown on either side is not compared (L1)", async () => {
    const w = setup();
    const v = await victim(w, { cwd: w.site });
    const boot = join(w.proc, "sys/kernel/random");
    mkdirSync(boot, { recursive: true });
    writeFileSync(join(boot, "boot_id"), "bbbb\n");
    record(w, `${v.pid} 1000\naaaa\n`);
    expect(await reap(w)).toMatchObject({ code: 0, out: "" });
    expect(v.signals()).toBe("");
    record(w, `${v.pid} 1000\nbbbb\n`);
    expect((await reap(w)).code).toBe(0);
    expect(v.signals()).toBe("TERM");
    for (const [text, known] of [
      ["1000\n\n", true],
      ["1000\n", true],
      ["1000\naaaa\n", false],
    ] as const) {
      if (!known) rmSync(join(boot, "boot_id"));
      const x = await victim(w, { cwd: w.site });
      record(w, `${x.pid} ${text}`);
      expect((await reap(w)).code).toBe(0);
      expect([text, x.signals()]).toEqual([text, "TERM"]);
    }
  });

  test("a wall clock that jumps does not shorten the wait for TERM (L2)", async () => {
    const w = quick();
    // every call is an hour later (each is a subshell, so a file remembers)
    const jump = "date() { read -r T < t; echo $((T + 3600)) > t; echo $T; }";
    writeFileSync(join(w.dir, "t"), "1000000\n");
    writeFileSync(
      join(w.dir, "reap"),
      w.install().reap?.replace("sleep 0.5", "sleep 0.1").replace("\n", `\n${jump}\n`) as string,
    );
    const v = await victim(w, { cwd: w.site, ignore: true });
    record(w, `${v.pid} 1000\n`);
    const t0 = Date.now();
    await reap(w);
    expect(Date.now() - t0).toBeGreaterThan(950);
  });

  test("pid recycled between TERM and KILL: the new process gets no KILL", async () => {
    const w = quick();
    const app = await victim(w, { ignore: true, cwd: w.site });
    record(w, `${app.pid} 1000\n`);
    const p = w.start("reap", [w.site]);
    const end = Date.now() + 5000;
    while (!app.signals() && Date.now() < end) await Bun.sleep(20);
    // replaced by rename: reap never reads a half-written stat
    writeFileSync(join(w.proc, "stat.new"), `${app.pid} (x) S 1 ${app.pid} ${"0 ".repeat(16)}2000 0\n`);
    renameSync(join(w.proc, "stat.new"), join(w.proc, String(app.pid), "stat"));
    await p.exited;
    expect([app.signals(), app.running()]).toEqual(["TERM", true]);
  }, 20_000);

  test("a site folder reached through a symlink is compared by its real path", async () => {
    const w = setup();
    mkdirSync(join(w.root, "real"));
    rmSync(w.site, { recursive: true });
    symlinkSync(join(w.root, "real"), w.site);
    const lead = await victim(w);
    const m = await victim(w, { group: lead.pid, cwd: join(w.root, "real") });
    dropProc(w, lead.pid);
    record(w, `${lead.pid} 1000\n`);
    expect((await reap(w)).code).toBe(0);
    expect(m.signals()).toBe("TERM");
  });
});

test("reap has one signalling function and every other function that sets variables is a subshell", () => {
  const text = world().install().reap as string;
  const lines = text.split("\n");
  const kills = lines.flatMap((l, i) => (/\bkill (?!-s 0)-/.test(l) ? [i] : []));
  expect(kills.length).toBe(3);
  for (const i of kills) {
    expect(i).toBeGreaterThan(lines.indexOf("signal_all() ("));
    expect(i).toBeLessThan(lines.indexOf(") 2>/dev/null"));
  }
  expect(text.match(/\bkill -s 0 /g)?.length).toBe(1);
  // `stat` sets variables for the subshell that called it, the others set none
  expect([...text.matchAll(/^(\w+)\(\) \{/gm)].map((m) => m[1])).toEqual(["stat", "group", "alive"]);
  expect(text).toContain("readonly PROC SITE pid start");
});
