import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createFakeHost } from "@/cli/cli.host.fake";
import { downloadPath } from "@/cli/init.binary.paths";
import { asRoot, LINUX_INIT_STEPS, rootCommand } from "@/cli/init.linux";
import { daemonAlive } from "@/cli/init.runit";

describe("init.linux", () => {
  test("step ids in order, every step is a real one", async () => {
    expect(LINUX_INIT_STEPS.map((s) => s.id)).toEqual([
      "binary",
      "env",
      "packages",
      "runit",
      "postgres",
      "panel-sv",
      "sites",
      "docs",
      "tunnel",
      "start",
    ]);
    for (const s of LINUX_INIT_STEPS) {
      expect(typeof s.detect).toBe("function");
      expect(typeof s.plan).toBe("function");
      expect(typeof s.apply).toBe("function");
    }
  });

  test("rootCommand: direct as root, sudo -n otherwise", () => {
    const h = createFakeHost("fresh", { platform: "linux" });
    h.proc.uid = 0;
    expect(rootCommand(h, "apt-get", ["update"])).toEqual({ tool: "apt-get", args: ["update"] });
    h.proc.uid = 1000;
    expect(rootCommand(h, "apt-get", ["update"])).toEqual({ tool: "sudo", args: ["-n", "apt-get", "update"] });
  });

  test("asRoot goes through host.exec", async () => {
    const h = createFakeHost("fresh", {
      platform: "linux",
      execAnswers: (tool) => (tool === "sudo" ? { code: 0, stdout: "", stderr: "" } : undefined),
    });
    h.proc.uid = 1000;
    await asRoot(h, "true");
    expect(h.records.at(-1)?.argv.slice(0, 2)).toEqual(["sudo", "-n"]);
  });
});

describe("daemonAlive on linux", () => {
  const withPidFile = (comm: string | null) => {
    const h = createFakeHost("fresh", { platform: "linux" });
    mkdirSync(join(h.paths.varDir, "run"), { recursive: true });
    writeFileSync(join(h.paths.varDir, "run", "service-daemon.pid"), "900\n");
    h.proc.comm = () => comm;
    return h;
  };

  test("a live pid that is runsvdir counts", () => expect(daemonAlive(withPidFile("runsvdir"))).toBe(true));

  test("a stale pidfile whose pid was reused by another process does not", () =>
    expect(daemonAlive(withPidFile("sshd"))).toBe(false));
});

describe("downloadPath", () => {
  test("the Linux release asset names count as our download", () => {
    const root = mkdtempSync(join(tmpdir(), "panel-dl-test-"));
    try {
      for (const name of ["panel-linux-x64", "panel-linux-arm64"]) {
        const h = createFakeHost("fresh", { root: join(root, name), platform: "linux" });
        const self = join(h.paths.home, name);
        writeFileSync(self, "x");
        h.selfPath = self;
        expect(downloadPath(h)).toBe(self);
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
