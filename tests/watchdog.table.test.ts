// PLAN/11 §7 decision table of deploy/watchdog/panel-watchdog, off-phone: fake /proc, stub kill/pg_ctl/service-daemon.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { incident, type World, world } from "./watchdog.harness.test";

setDefaultTimeout(30_000);
let w: World;
beforeEach(() => {
  w = world();
  w.addService("site-need"); // something that lacks its runsv, or there is nothing to repair
});
afterEach(() => w.cleanup());

const STARTED = ["service-daemon"];
/** Refused: exit 1, not one tool called, exactly one log line. */
function refused(reason: string | RegExp) {
  const r = w.run();
  expect(r.err).toBe("");
  expect(r.code).toBe(1);
  expect(w.calls()).toEqual([]);
  expect(w.log()).toHaveLength(1);
  expect(w.log()[0]).toMatch(reason);
  expect(w.log()[0]).toContain("runsvdir NOT started");
}
function acted(...acts: string[]) {
  const r = w.run();
  expect(r.err).toBe("");
  expect(w.acts()).toEqual(acts);
  expect(r.code).toBe(0);
  expect(w.log()).toHaveLength(1);
  expect(w.log()[0]).toContain("now running as 9000");
}

describe("live runsvdir", () => {
  const alive = (args: string[]) => {
    w.panel();
    w.addProc(21738, { args, ppid: 1 });
    expect(w.run()).toEqual({ code: 0, out: "", err: "" });
    expect(w.calls()).toEqual([]);
    expect(w.log()).toEqual([]);
    expect(w.stamp()).toBe(true);
  };
  test("by name", () => alive(["runsvdir", w.svdir]));
  test("by path, -P and log argument", () => alive([join(w.prefix, "bin/runsvdir"), "-P", w.svdir, "log: ....."]));
  test("other spelling of the same folder", () => alive(["runsvdir", `${w.svdir}/../service`]));
  test("a relative folder counts as ours", () => alive(["runsvdir", "service"]));

  test("another SVDIR, a zombie, and other commands that mention runsvdir are not it", () => {
    mkdirSync(join(w.root, "other"));
    w.addProc(50, { args: ["runsvdir", join(w.root, "other")] });
    w.addProc(51, { args: ["sh", "-c", `runsvdir ${w.svdir}`] });
    w.addProc(52, { args: ["grep", "runsvdir", w.svdir] });
    w.addProc(53, { args: ["runsvdir", w.svdir], state: "Z" });
    acted(...STARTED);
  });
  test("the pid file is never trusted: a live pid in it does not stop the repair", () => {
    mkdirSync(join(w.prefix, "var/run"));
    w.write(join(w.prefix, "var/run/service-daemon.pid"), "1\n");
    acted(...STARTED);
  });
  test("one started by a login shell meanwhile: no second start", () => {
    w.panel();
    w.stub("kill", `${w.bye("12025")}; ${w.runsvdirUp}`);
    expect(w.run().code).toBe(0);
    expect(w.calls()).toEqual([]);
    expect(w.log()[0]).toContain("now running as 9000");
  });
});

describe("table rows", () => {
  test("a service that is not running: start", () => acted(...STARTED));
  test("site-* orphan: none", () => {
    w.addService("site-a", 300);
    w.addProc(300, { args: ["./app"] });
    acted(...STARTED);
  });
  test("panel orphan: TERM to the pid only, although it leads a group", () => {
    w.panel(12025, { pgrp: 12025 });
    acted("kill 12025", ...STARTED);
    expect(w.calls()[0]).toBe("kill [-s] [TERM] [12025]");
  });
  test("panel orphan with a proc file: exact start tick", () => {
    w.panel();
    w.write(join(w.dir("panel"), "proc"), "12025 1000000\n");
    w.write(join(w.dir("panel"), "supervise/status"), w.status(12025, 1000, 1)); // the clock was stepped
    acted("kill 12025", ...STARTED);
  });
  test("cloudflared orphan: TERM", () => {
    w.cloudflared();
    acted("kill 2387", ...STARTED);
  });
  test("an already dead main process: just start", () => {
    for (const n of ["panel", "postgres", "cloudflared", "pm2", "sshd", "mine"]) w.addService(n, 777);
    acted(...STARTED);
  });
  test("postgres orphan: pg_ctl stop -m fast, with exact arguments, never a signal of ours", () => {
    w.postgres();
    acted("pg_ctl", ...STARTED);
    expect(w.calls()[0]).toBe(`pg_ctl [-D] [${w.pgdata}] [stop] [-m] [fast] [-w] [-t] [60]`);
  });
  test("spaces in the data folder, in another process and in its name", () => {
    const data = join(w.root, "pg data dir");
    w.postgres(12471, {}, data);
    w.addProc(60, { args: ["a b", "c d) S 1", ""], comm: "x) S 1 (\ny" });
    acted("pg_ctl", ...STARTED);
    expect(w.calls()[0]).toContain(`[-D] [${data}]`);
  });
  for (const n of ["sshd", "site-x", "other", "postgres", "panel", "cloudflared", "pm2"])
    test(`${n} with down: skipped`, () => {
      w.addService(n, 400);
      w.addProc(400, { args: [n], cwd: w.dir(n) });
      w.write(join(w.dir(n), "down"), "");
      const r = w.run();
      expect([r.code, r.err, w.acts()]).toEqual([0, "", STARTED]);
    });
  test("sshd orphan: never signalled", () => {
    w.addService("sshd", 31002);
    w.addProc(31002, { args: ["sshd", "-D", "-e"], cwd: w.dir("sshd") });
    acted(...STARTED);
  });
  for (const n of ["pm2", "mine"])
    test(`${n} orphan: not started`, () => {
      w.addService(n, 26154);
      w.addProc(26154, { args: ["node", "x"], cwd: w.dir(n) });
      refused(`${n}: orphan 26154`);
    });
  test("unknown orphan blocks before anything is stopped", () => {
    w.panel();
    w.postgres();
    w.cloudflared();
    w.addService("zzz", 5000);
    w.addProc(5000, { args: ["zzz"] });
    refused("zzz: orphan 5000");
  });
  test("live runsv (only runsvdir died): its service is left alone", () => {
    w.panel(12025, { ppid: 600 });
    w.addProc(600, { args: ["runsv", "panel"], cwd: w.dir("panel") });
    acted(...STARTED);
  });
  test("runsv of the same name elsewhere does not count", () => {
    w.panel();
    w.addProc(600, { args: ["runsv", "panel"], cwd: join(w.root, "home") });
    acted("kill 12025", ...STARTED);
  });
});

describe("2026-12-01 incident", () => {
  test("after the move (sites under runit): cloudflared, panel, postgres stopped, sshd and sites untouched", () => {
    incident(w, "site");
    acted("kill 2387", "kill 12025", "pg_ctl", ...STARTED);
    expect(w.log()[0]).toContain("(stopped orphans: cloudflared 2387 panel 12025 postgres 12471)");
  });
  test("pm2 parked with down, no site services: repaired", () => {
    incident(w, "down");
    acted("kill 2387", "kill 12025", "pg_ctl", ...STARTED);
  });
  test("exactly as it was, pm2 active: its run script would kill the apps, so nothing is touched", () => {
    incident(w, "up");
    refused(/pm2: orphan app 2622[89]/);
  });
  test("second run after a repair does nothing", () => {
    incident(w, "site");
    w.run();
    const before = w.calls();
    expect(w.run().code).toBe(0);
    expect(w.calls()).toEqual(before);
    expect(w.log()).toHaveLength(1);
  });
  test("first wave only: runsvdir and runsv postgres dead, the rest supervised", () => {
    incident(w, "site");
    for (const [i, n] of ["panel", "cloudflared", "sshd", "site-adminneo"].entries())
      w.addProc(700 + i, { args: ["runsv", n], cwd: w.dir(n) });
    w.panel(12025, { ppid: 700 });
    w.cloudflared(2387, { ppid: 701 });
    acted("pg_ctl", ...STARTED);
  });
});

describe("identity", () => {
  test("recycled pid (other start, other process): ignored", () => {
    for (const n of ["panel", "cloudflared", "postgres", "mine"]) w.addService(n, 900, 1_000_000);
    w.addProc(900, { args: ["bash"], start: 4_000_000 });
    acted(...STARTED);
  });
  test("recycled pid that is now the sshd listener: not signalled", () => {
    w.addService("panel", 31002);
    w.addProc(31002, { args: ["sshd", "-D", "-e"], start: 3_000_000 });
    acted(...STARTED);
  });
  test("same start but the pid is sshd: refused, not signalled", () => {
    w.addService("panel", 31002);
    w.addProc(31002, { args: ["sshd", "-D", "-e"], cwd: join(w.home, "panel") });
    refused("panel: orphan 31002 is not proven");
  });
  test.each(["panel", "cloudflared", "postgres"] as const)("%s whose recorded start is off: refused", (n) => {
    w[n]();
    const pid = { panel: 12025, cloudflared: 2387, postgres: 12471 }[n];
    w.write(join(w.dir(n), "supervise/status"), w.status(pid, w.epochOf(1_000_000) - 60, 1));
    refused(`${n}: process ${pid} has another start time`);
  });
  test.each([
    ["extra argument", { args: ["./panel", "init"] }],
    ["argument with a newline", { args: ["./panel\nx"] }],
    ["one argument with a space", { args: ["./panel x"] }],
    ["another name", { args: ["./panel2"] }],
    ["another folder", { cwd: "/" }],
    ["not adopted by init", { ppid: 55 }],
  ])("panel: %s is not proven", (_, o) => {
    w.panel(12025, o);
    refused("panel: orphan 12025 is not proven");
  });
  test("cloudflared that is no tunnel is not proven", () => {
    w.cloudflared(2387, { args: ["cloudflared", "access"] });
    refused("cloudflared: orphan 2387 is not proven");
  });
  test("cloudflared in another folder is not proven", () => {
    w.cloudflared(2387, { cwd: "/" });
    refused("cloudflared: orphan 2387 is not proven");
  });
  test("a finish script of the panel still running: refused", () => {
    w.panel();
    w.addService("panel", 12025, 1_000_000, 2);
    refused("finish script");
  });
  test("a panel that runsv did not record (older generation): refused", () => {
    w.addService("panel");
    w.addProc(12025, { args: ["./panel"], cwd: join(w.home, "panel") });
    refused("panel: unrecorded orphan 12025");
  });
  test("a second cloudflared in the service folder: refused, also when the recorded one is proven", () => {
    w.cloudflared();
    w.addProc(2400, { args: ["cloudflared", "tunnel"], cwd: w.dir("cloudflared") });
    refused("cloudflared: unrecorded orphan 2400");
  });
  test("zombie main process: dead", () => {
    w.panel(12025, { state: "Z" });
    acted(...STARTED);
  });
});

describe("postgres proof", () => {
  const pid = () => join(w.pgdata, "postmaster.pid");
  test.each<[string, () => void]>([
    ["no postmaster.pid", () => rmSync(pid())],
    ["another pid", () => w.addPostmaster(999)],
    ["empty", () => w.write(pid(), "")],
    ["one line", () => w.write(pid(), "12471\n")],
    ["negative pid", () => w.write(pid(), `-12471\n${w.pgdata}\n1\n`)],
    ["another folder", () => w.write(pid(), `12471\n/tmp\n${w.epochOf(1_000_000)}\n`)],
    ["another start", () => w.addPostmaster(12471, w.pgdata, 900_000)],
    ["letters as start", () => w.write(pid(), `12471\n${w.pgdata}\nabc\n`)],
    ["extra arguments", () => w.postgres(12471, { args: ["postgres", "-D", w.pgdata, "-p", "1"] })],
  ])("%s: refused", (_, change) => {
    w.postgres();
    change();
    refused("postgres: orphan 12471 is not proven");
  });
});
