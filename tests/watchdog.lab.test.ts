// The phone lab's only signalling function (scripts/phone-lab/watchdog-lab.sh, PLAN/11 §3.5), run against a fake /proc
// with a stub kill. The rest of that script needs a phone.
import { afterAll, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { type Proc, world } from "./watchdog.harness.test";

setDefaultTimeout(30_000);
const source = await Bun.file(join(import.meta.dir, "../scripts/phone-lab/watchdog-lab.sh")).text();
const HOME = "/data/data/com.termux/files/home";
const w = world("lab");
const lab = join(w.home, "sites-lab3");
const svc = join(lab, "usr/var/service/x");
Bun.spawnSync(["mkdir", "-p", svc, `${lab}evil`]);
const cut = (from: string, to: string) => source.slice(source.indexOf(from), source.indexOf(to, source.indexOf(from)));
// Every path of the phone is moved into the temp world, so nothing real can be reached.
const fn = [
  cut("is_num() {", "\nfor t in 0"),
  cut("tick() (", "cmdline() ("),
  cut("cmdline() (", "name_of() ("),
  cut("lab_kill() (", "\n# --- helpers"),
]
  .join("\n")
  .replaceAll(HOME, w.home)
  .replaceAll("/data/data/com.termux/files/usr", w.prefix)
  .replaceAll("/proc/", `${w.proc}/`);
w.write(join(w.root, "fn.sh"), `${fn}\nlab_kill "$@"\n`);

const target: Proc = { args: ["runsv", "x"], cwd: svc, start: 777 };
beforeEach(() => {
  rmSync(join(w.root, "calls"), { force: true });
  w.write(join(lab, "real.pids"), "31002 1000 sshd\n26501 1000 runsv sshd\n");
  w.addProc(500, target);
});
afterAll(() => w.cleanup());

function kill(...args: string[]) {
  const env = { ...w.env(), PATH: `${w.prefix}/bin:/usr/bin:/bin` };
  const r = Bun.spawnSync(w.cmd(args, join(w.root, "fn.sh")), { env });
  return { code: r.exitCode, out: r.stdout.toString(), calls: w.calls() };
}

test("a proven lab process is signalled, alone", () => {
  expect(fn).not.toContain("/data/data");
  const r = kill("500", "777", "runsv x ");
  expect(r.calls).toEqual(["kill [-s] [KILL] [500]"]);
  expect(r.code).toBe(0);
});
test.each<[string, string[], Partial<Proc>]>([
  ["no arguments", [], {}],
  ["two arguments", ["500", "777"], {}],
  ["empty pid", ["", "777", "runsv x"], {}],
  ["zero", ["0", "777", "runsv x"], {}],
  ["init", ["1", "777", "init"], {}],
  ["group", ["-500", "777", "runsv x"], {}],
  ["two pids", ["500 31002", "777", "runsv x"], {}],
  ["leading zero", ["0500", "777", "runsv x"], {}],
  ["empty tick", ["500", "", "runsv x"], {}],
  ["other tick", ["500", "778", "runsv x"], {}],
  ["empty command line", ["500", "777", ""], {}],
  ["other command line", ["500", "777", "runsv y"], {}],
  ["no such process", ["501", "777", "runsv x"], {}],
  ["folder outside the lab", ["500", "777", "runsv x"], { cwd: w.svdir }],
  ["folder with the lab as a prefix", ["500", "777", "runsv x"], { cwd: `${lab}evil` }],
  ["runsvdir of the real SVDIR", ["500", "777", "runsvdir"], { args: ["runsvdir", w.svdir], cwd: lab }],
  ["sshd started in the lab folder", ["500", "777", "sshd"], { args: ["sshd", "-D", "-e"] }],
  ["postgres", ["500", "777", "postgres"], { args: ["postgres", "-D", lab] }],
])("%s: refused", (_, args, proc) => {
  w.addProc(500, { ...target, ...proc });
  const r = kill(...args);
  expect(r.calls).toEqual([]);
  expect(r.code).toBe(9);
  expect(r.out).toContain("REFUSED");
});
test("a real pid is refused even when everything else matches", () => {
  w.addProc(31002, target);
  const r = kill("31002", "777", "runsv x ");
  expect(r.calls).toEqual([]);
  expect(r.out).toContain("is real");
});
test("no baseline: refused", () => {
  rmSync(join(lab, "real.pids"));
  expect(kill("500", "777", "runsv x ").calls).toEqual([]);
});
test("nothing else in the lab script signals, and every path of it is literal", () => {
  const code = source.split("\n").filter((l) => !/^\s*#/.test(l));
  const hits = code.filter((l) => /(^|[\s;|/"])(kill|pkill|killall|sv|service-daemon)\s+-?\w/.test(l));
  expect(hits.filter((l) => !l.includes("[ -x") && !/^ {2}(for t in awk| {2}service-daemon setsid)/.test(l))).toEqual([
    '  exec /data/data/com.termux/files/usr/bin/kill -s KILL "$1"',
  ]);
  expect(cut("lab_kill() (", "\n# --- helpers")).not.toMatch(/\$(LAB|REAL|SV|PG)\b/);
});
