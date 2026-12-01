// Run by tests/service.dir.test.ts with `bun test ./<this>`: installs a service folder and SIGKILLs itself right
// before its n-th file system change (CRASH_AT), so the caller sees what a crash at that point leaves behind.
import { mock, test } from "bun:test";
import * as fs from "node:fs";

const real = { ...fs };
const at = Number(process.env.CRASH_AT);
let n = 0;
const step =
  <A extends unknown[], R>(f: (...a: A) => R) =>
  (...a: A): R => {
    if (++n === at) process.kill(process.pid, "SIGKILL");
    return f(...a);
  };
const names = ["rmSync", "mkdirSync", "chmodSync", "openSync", "writeSync", "fsyncSync", "symlinkSync", "renameSync"];
const wrapped = Object.fromEntries(names.map((k) => [k, step(real[k as "rmSync"])]));
mock.module("node:fs", () => ({ ...real, ...wrapped, default: { ...real, ...wrapped } }));

test("install", async () => {
  const { installServiceDir } = await import("@/server/system/service.dir");
  const files = ["reap", "finish", "log/run", "run"].map((path) => ({ path, mode: 0o700, data: `data of ${path}\n` }));
  installServiceDir(process.env.CRASH_SVDIR as string, "site-blog", files, { down: true, mode: 0o700 });
  real.writeFileSync(`${process.env.CRASH_SVDIR}/steps`, String(n));
});
