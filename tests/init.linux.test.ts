import { describe, expect, test } from "bun:test";
import { createFakeHost } from "@/cli/cli.host.fake";
import { asRoot, LINUX_INIT_STEPS, rootCommand } from "@/cli/init.linux";

describe("init.linux", () => {
  test("step ids in order; unimplemented ones throw", async () => {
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
    const packages = LINUX_INIT_STEPS.find((s) => s.id === "packages");
    await expect(packages?.detect({} as never)).rejects.toThrow("not implemented");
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
