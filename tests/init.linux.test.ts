import { describe, expect, test } from "bun:test";
import { createFakeHost } from "@/cli/cli.host.fake";
import { asRoot, LINUX_INIT_STEPS, rootCommand } from "@/cli/init.linux";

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
