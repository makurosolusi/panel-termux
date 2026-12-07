// Plain-Linux mode of the server adapters: dirs under ~/panel/var, scripts from /usr, no battery, no Android, ELF rules.
import { describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { childProcessStatus } from "@/server/android/restriction.service";
import { openDb } from "@/server/db/client";
import { runMigrations } from "@/server/db/migrate";
import { BinaryError, detectRuntimeBuffer } from "@/server/deploy/elf.runtime";
import { runScriptText } from "@/server/deploy/run.script";
import { createTermuxDevice } from "@/server/system/device.termux";
import { serviceFiles } from "@/server/system/service.script";
import { createTermuxSystem } from "@/server/system/system.select";
import { fakeElf, GLIBC_LINKER } from "./deploy.fixture";

const EM_X86_64 = 62;
const X86_GLIBC = "/lib64/ld-linux-x86-64.so.2";

describe("createTermuxSystem on linux", () => {
  const home = mkdtempSync(join(tmpdir(), "panel-linux-home-"));
  const saved = process.env.HOME;
  process.env.HOME = home;
  const sys = createTermuxSystem({ platform: "linux" });
  process.env.HOME = saved;

  test("mode, prefix and runit var dir", () => {
    expect(sys.mode).toBe("linux");
    expect(sys.prefix).toBe("/usr");
    expect(sys.varDir).toBe(join(home, "panel", "var"));
  });

  test("android restriction is not_applicable", async () => {
    const db = openDb(mkdtempSync(join(tmpdir(), "panel-linux-db-")));
    runMigrations(db);
    const st = await childProcessStatus({ system: sys, db } as never, { fresh: true });
    expect(st.state).toBe("not_applicable");
  });

  // /proc/meminfo is read by the device adapter; macOS has none
  test.skipIf(!existsSync("/proc/meminfo"))("device reports no battery", async () => {
    expect((await createTermuxDevice(home, false).read()).battery).toBeNull();
  });
  test("cleanup", () => rmSync(home, { recursive: true, force: true }));
});

describe("generated scripts take the prefix", () => {
  test("run script and service files use /usr/bin", () => {
    expect(runScriptText("native", "/usr").startsWith("#!/usr/bin/sh\n")).toBe(true);
    const files = serviceFiles(
      { name: "site-a", cwd: "/home/u/sites/a", script: "./run", args: [], env: {} },
      { prefix: "/usr", home: "/home/u", svdir: "/svc", logDir: "/log", argv: ["/home/u/sites/a/run"] },
    );
    const text = (p: string) => (files.find((f) => f.path === p) as { data: string }).data;
    expect(text("run")).toContain("#!/usr/bin/sh");
    expect(text("run")).toContain("/usr/bin/flock");
    expect(text("run")).toContain("/usr/bin/setsid");
    expect(text("reap")).toContain("#!/usr/bin/sh");
    expect(text("finish")).toContain("#!/usr/bin/sh");
  });
});

describe("detectRuntimeBuffer on linux", () => {
  test("x86_64 and aarch64 glibc, musl and static are native", () => {
    expect(detectRuntimeBuffer(fakeElf({ machine: EM_X86_64, interp: X86_GLIBC }), "linux", "x64")).toBe("native");
    expect(detectRuntimeBuffer(fakeElf({ interp: GLIBC_LINKER }), "linux", "arm64")).toBe("native");
    expect(detectRuntimeBuffer(fakeElf({ interp: "/lib/ld-musl-aarch64.so.1" }), "linux", "arm64")).toBe("native");
    expect(detectRuntimeBuffer(fakeElf({ machine: EM_X86_64, interp: null }), "linux", "x64")).toBe("native");
  });

  test("the Android linker is refused with a build hint for the host arch", () => {
    const run = () => detectRuntimeBuffer(fakeElf({ machine: EM_X86_64 }), "linux", "x64");
    expect(run).toThrow(BinaryError);
    expect(run).toThrow(/bun-linux-x64/);
    expect(() => detectRuntimeBuffer(fakeElf(), "linux", "arm64")).toThrow(/bun-linux-arm64/);
  });

  test("a binary of the other CPU is refused with the build target for this host", () => {
    const x64OnArm = () => detectRuntimeBuffer(fakeElf({ machine: EM_X86_64, interp: X86_GLIBC }), "linux", "arm64");
    expect(x64OnArm).toThrow(BinaryError);
    expect(x64OnArm).toThrow(/does not match this aarch64 host.*bun-linux-arm64/);
    expect(() => detectRuntimeBuffer(fakeElf({ interp: GLIBC_LINKER }), "linux", "x64")).toThrow(
      /does not match this x86_64 host.*bun-linux-x64/,
    );
  });

  test("termux still rejects x86_64", () => {
    expect(() => detectRuntimeBuffer(fakeElf({ machine: EM_X86_64 }), "termux")).toThrow(/not aarch64/);
  });
});
