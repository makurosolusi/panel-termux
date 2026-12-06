import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildDomains, siteApps } from "@/server/panel/domain.health";
import { portFromArgs } from "@/server/system/app.port";
import { parseIngress } from "@/server/system/cloudflared.termux";
import { parseBattery, parseMeminfo } from "@/server/system/device.termux";
import { tailFile } from "@/server/system/file.tail";
import { parsePsqlDatabases } from "@/server/system/postgres.termux";
import { parseSuperviseStat, parseSvStatus } from "@/server/system/runit.termux";
import { type AppProc, toApp } from "@/server/system/system.types";

const proc = (name: string, port: number | null): AppProc => ({
  name,
  status: "online",
  pid: 1,
  memoryMb: 1,
  cpu: null,
  restarts: 0,
  uptimeSec: 1,
  port,
  cwd: "/s",
  execPath: "/s/run",
  args: [],
  startedAtMs: 1,
});
const dir = mkdtempSync(join(tmpdir(), "panel-parse-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe("parseSvStatus", () => {
  test("run/down/finish/fail lines", () => {
    const out = [
      "run: sshd: (pid 1234) 102345s; run: log: (pid 1200) 102346s",
      "run: postgres: (pid 2222) 50s, normally down",
      "down: crond: 12s, normally up; run: log: (pid 9) 99s",
      "down: old: 5s, normally up, want up",
      "run: pm2: (pid 77) 3s, want down",
      "finish: flappy: (pid 88) 1s",
      "down: ssh-agent: 128024s; run: log: (pid 10604) 128024s",
      "fail: ghost: unable to change to service directory: file does not exist",
      "warning: half: unable to open supervise/ok: file does not exist",
      "",
    ].join("\n");
    expect(parseSvStatus(out)).toEqual([
      { name: "sshd", state: "run", pid: 1234, uptimeSec: 102345, downSec: null, wantUp: true },
      { name: "postgres", state: "run", pid: 2222, uptimeSec: 50, downSec: null, wantUp: true },
      { name: "crond", state: "down", pid: null, uptimeSec: null, downSec: 12, wantUp: false },
      { name: "old", state: "down", pid: null, uptimeSec: null, downSec: 5, wantUp: true },
      { name: "pm2", state: "run", pid: 77, uptimeSec: 3, downSec: null, wantUp: false },
      { name: "flappy", state: "finish", pid: 88, uptimeSec: null, downSec: null, wantUp: true },
      { name: "ssh-agent", state: "down", pid: null, uptimeSec: null, downSec: 128024, wantUp: false },
      { name: "ghost", state: "unknown", pid: null, uptimeSec: null, downSec: null, wantUp: false },
      { name: "half", state: "unknown", pid: null, uptimeSec: null, downSec: null, wantUp: false },
    ]);
  });

  test("absolute service path prints basename", () => {
    expect(parseSvStatus("run: /x/var/service/sshd: (pid 1) 2s")[0]?.name).toBe("sshd");
  });
});

test("parseSuperviseStat (runsv supervise/stat, captured on POCO)", () => {
  expect(parseSuperviseStat("run\n")).toBe("run");
  expect(parseSuperviseStat("down\n")).toBe("down");
  expect(parseSuperviseStat("run, want down\n")).toBe("run");
  expect(parseSuperviseStat("finish, paused")).toBe("finish");
  expect(parseSuperviseStat("")).toBe("unknown");
});

test("portFromArgs", () => {
  expect(portFromArgs(["-d", "x=y", "-S", "127.0.0.1:8080", "/docroot"])).toBe(8080);
  expect(portFromArgs(["--port", "3000"])).toBe(3000);
  expect(portFromArgs(["--port=3001"])).toBe(3001);
  expect(portFromArgs(["-p", "3002"])).toBe(3002);
  expect(portFromArgs(["[::1]:3003"])).toBe(3003);
  expect(portFromArgs(["./server", "C:/x", "-p", "abc"])).toBeNull();
});

describe("toApp", () => {
  test("toApp drops internal fields", () => {
    const a = proc("blog", 3000);
    expect(Object.keys(toApp({ ...a, args: ["hunter2"] })).sort()).toEqual(
      ["cpu", "memoryMb", "name", "pid", "port", "restarts", "status", "uptimeSec"].sort(),
    );
  });
});

test("parseIngress", () => {
  const yml = `tunnel: 00000000-0000-0000-0000-000000000000
credentials-file: /h/.cloudflared/x.json
ingress:
  - hostname: solusi.example.com
    service: http://localhost:3005
  - hostname: ssh.example.com
    service: ssh://localhost:22
  - hostname: plain.example.com
    service: https://127.0.0.1
  - hostname: gone.example.com
    service: http_status:404
  - service: http_status:404
`;
  expect(parseIngress(yml)).toEqual([
    { hostname: "solusi.example.com", service: "http://localhost:3005", port: 3005 },
    { hostname: "ssh.example.com", service: "ssh://localhost:22", port: 22 },
    { hostname: "plain.example.com", service: "https://127.0.0.1", port: 443 },
    { hostname: "gone.example.com", service: "http_status:404", port: null },
  ]);
  expect(parseIngress("tunnel: x\n")).toEqual([]);
  expect(() => parseIngress("ingress: [\n")).toThrow("invalid YAML");
});

test("parsePsqlDatabases", () => {
  expect(parsePsqlDatabases("adminneo\tpostgres\t8123456\nsolusi\tsolusi\t9000000\n")).toEqual([
    { name: "adminneo", owner: "postgres", sizeBytes: 8123456 },
    { name: "solusi", owner: "solusi", sizeBytes: 9000000 },
  ]);
  expect(parsePsqlDatabases("")).toEqual([]);
  expect(() => parsePsqlDatabases("broken\n")).toThrow("unexpected");
});

test("siteApps: site joined, a panel site's app takes the site port so its domain links (QA N8)", () => {
  const procs = [proc("toko-kopi", null), proc("solusi", 3005)];
  const apps = siteApps(procs, [
    { name: "toko-kopi", app: null, port: 3010 },
    { name: "web", app: "solusi", port: 3999 },
  ]);
  expect(apps.map((a) => [a.name, a.port, a.site])).toEqual([
    ["toko-kopi", 3010, "toko-kopi"],
    ["solusi", 3005, "web"], // its own port wins
  ]);
  const [d] = buildDomains([{ hostname: "kopi.x.co", service: "http://localhost:3010", port: 3010 }], apps, [], 3200);
  expect(d).toMatchObject({ app: "toko-kopi", site: "toko-kopi", target: "app" });
});

describe("device parsers", () => {
  test("termux-battery-status", () => {
    const out = `{
  "present": true,
  "health": "GOOD",
  "percentage": 56,
  "plugged": "UNPLUGGED",
  "status": "DISCHARGING",
  "temperature": 30.100000381469727,
  "current": -312000
}`;
    expect(parseBattery(out)).toEqual({
      percent: 56,
      charging: false,
      status: "discharging",
      plugged: "unplugged",
      temperatureC: 30.1,
      health: "GOOD",
      currentMa: -312,
    });
    expect(parseBattery('{"percentage":100,"status":"FULL","plugged":"PLUGGED_AC","temperature":28}')).toMatchObject({
      charging: true,
      status: "full",
      plugged: "ac",
    });
    expect(parseBattery('{"percentage":40,"status":"NOT_CHARGING","plugged":"PLUGGED_USB"}')).toMatchObject({
      charging: false,
      status: "not_charging",
      plugged: "usb",
      temperatureC: null,
      health: null,
    });
    expect(parseBattery('{"percentage":40,"status":"WEIRD","plugged":"PLUGGED_DOCK"}')).toMatchObject({
      status: "unknown",
      plugged: "unknown",
    });
    expect(parseBattery("not json")).toBeNull();
    expect(parseBattery("{}")).toBeNull();
  });

  test("battery current: direction from status/plugged, magnitude from |current| (POCO 0.9.0, µA, + while draining)", () => {
    // real termux-battery-status values from POCO on 2026-12-06: DISCHARGING with a positive µA current_now and a
    // current_average in mA of the opposite sign
    const poco = (current: number) =>
      `{"present":true,"health":"GOOD","percentage":71,"plugged":"UNPLUGGED","status":"DISCHARGING","temperature":31.2,"current":${current},"current_average":-1800}`;
    expect(parseBattery(poco(1515000))?.currentMa).toBe(-1515);
    expect(parseBattery(poco(1430000))?.currentMa).toBe(-1430);
    expect(parseBattery(poco(1243000))?.currentMa).toBe(-1243);
    // a phone that reports a negative current while charging (the other sign convention), and mA units
    const charging = '{"percentage":40,"status":"CHARGING","plugged":"PLUGGED_AC","current":-850000}';
    expect(parseBattery(charging)?.currentMa).toBe(850);
    expect(
      parseBattery('{"percentage":40,"status":"CHARGING","plugged":"PLUGGED_USB","current":-900}')?.currentMa,
    ).toBe(900);
    // unplugged FULL/NOT_CHARGING still drains; current_average only when current is missing
    expect(parseBattery('{"percentage":99,"status":"FULL","plugged":"UNPLUGGED","current":20000}')?.currentMa).toBe(
      -20,
    );
    expect(parseBattery('{"percentage":71,"status":"DISCHARGING","current_average":-1800}')?.currentMa).toBe(-1800);
    expect(parseBattery('{"percentage":71,"status":"DISCHARGING"}')?.currentMa).toBeNull();
  });

  test("/proc/meminfo", () => {
    const mem = "MemTotal:       12058624 kB\nMemFree:          512000 kB\nMemAvailable:    3879731 kB\n";
    expect(parseMeminfo(mem)).toEqual({ totalMb: 11776, availableMb: 3789 });
    expect(() => parseMeminfo("MemTotal: 1 kB\n")).toThrow("missing fields");
  });
});

describe("tailFile", () => {
  test("last n lines, missing file → null", async () => {
    const p = join(dir, "current");
    writeFileSync(p, `${Array.from({ length: 10 }, (_, i) => `line${i + 1}`).join("\n")}\n`);
    expect(await tailFile(p, 3)).toEqual(["line8", "line9", "line10"]);
    expect(await tailFile(p, 100)).toHaveLength(10);
    expect(await tailFile(join(dir, "nope"), 3)).toBeNull();
  });

  test("large file drops the partial first line of the window", async () => {
    const p = join(dir, "big");
    const line = "x".repeat(99);
    writeFileSync(p, `${`${line}\n`.repeat(20_000)}last\n`);
    const lines = (await tailFile(p, 5000)) ?? [];
    expect(lines.at(-1)).toBe("last");
    expect(lines.every((l) => l === line || l === "last")).toBe(true);
  });
});
