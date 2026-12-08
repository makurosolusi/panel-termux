import { describe, expect, test } from "bun:test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type { CliHost } from "@/cli/cli.host";
import { createFakeHost, type FakeHost } from "@/cli/cli.host.fake";
import type { ExecResult } from "@/server/exec/termux.exec";
import type { DoctorKey } from "@/shared/doctor.types";
import { doctorHarness } from "./cli.doctor.harness";

const { tmp, doctor, get } = doctorHarness();
const ok = (stdout = ""): ExecResult => ({ code: 0, stdout, stderr: "" });
const fail = (stdout = ""): ExecResult => ({ code: stdout ? 3 : 1, stdout, stderr: "" });
const DPKG_RUNIT = "Package: runit\nStatus: install ok installed\n";
type Answers = {
  unit?: "enabled" | "disabled" | "missing" | "nobus";
  active?: boolean;
  runit?: boolean;
  cloudflared?: boolean;
};

let n = 0;
/** Linux-layout fake host with systemd/dpkg answers; `unit` defaults to enabled and active. */
function linuxHost(a: Answers = {}, container = false): FakeHost {
  const root = join(tmp, `linux-${n++}`);
  mkdirSync(root, { recursive: true });
  const unit = a.unit ?? "enabled";
  return createFakeHost("ready", {
    root,
    platform: "linux",
    ...(container ? { container } : {}),
    execAnswers: (tool, args) => {
      if (tool === "dpkg" && args[1] === "cloudflared" && a.cloudflared === false) return fail();
      if (tool === "dpkg" && args[1] === "runit") return a.runit === false ? fail() : ok(DPKG_RUNIT);
      if (tool !== "systemctl") return undefined;
      if (unit === "nobus")
        return { code: 1, stdout: "", stderr: "Failed to connect to bus: No such file or directory" };
      if (args[0] === "is-enabled")
        return unit === "enabled" ? ok("enabled\n") : fail(unit === "disabled" ? "disabled\n" : "");
      return a.active === false ? fail("inactive\n") : ok("active\n");
    },
  });
}
const asRoot = (h: CliHost): CliHost => ({ ...h, proc: { ...h.proc, uid: 0 } });
const state = async (h: CliHost, key: DoctorKey) => get(await doctor(h), key)?.state;

describe("linux doctor", () => {
  test("report has no Termux, boot or Android checks", async () => {
    const r = await doctor(linuxHost());
    const keys = r.checks.map((c) => c.key);
    for (const k of [
      "termux_prefix",
      "termux_source",
      "pkg_manager_apt",
      "app_termux_boot",
      "pkg_termux_services",
      "termux_boot_script",
      "termux_boot_ran",
      "android_settings",
      "arch_arm64",
    ])
      expect(keys).not.toContain(k as DoctorKey);
    expect(r.checks.some((c) => c.group === "termux" || c.group === "boot")).toBe(false);
    expect(keys).toEqual(
      expect.arrayContaining([
        "pkg_runit",
        "systemd_unit",
        "systemd_active",
        "svc_panel",
        "binary_installed",
        "cloudflare_access",
      ]),
    );
    expect(await state(linuxHost(), "systemd_active")).toBe("ok");
    expect(await state(linuxHost(), "running_as_root")).toBe("ok");
  });

  test("running as root is a warning with a normal-user hint, not an error", async () => {
    const c = get(await doctor(asRoot(linuxHost())), "running_as_root");
    expect(c?.state).toBe("warning");
    expect(c?.hint).toContain("normal user");
  });

  test("unit inactive is an error that says how to start it", async () => {
    const c = get(await doctor(linuxHost({ active: false })), "systemd_active");
    expect(c?.state).toBe("error");
    expect(c?.hint).toBe("run: sudo systemctl start panel-termux");
  });

  test("unit not installed or not enabled is an error", async () => {
    expect(get(await doctor(linuxHost({ unit: "missing" })), "systemd_unit")?.hint).toBe("run: panel init");
    const c = get(await doctor(linuxHost({ unit: "disabled" })), "systemd_unit");
    expect(c?.state).toBe("error");
    expect(c?.hint).toBe("run: sudo systemctl enable panel-termux");
  });

  test("systemctl without a system bus is a dbus hint, not a missing or inactive unit", async () => {
    const r = await doctor(linuxHost({ unit: "nobus" }));
    const unit = get(r, "systemd_unit");
    expect(unit?.state).toBe("warning");
    expect(unit?.hint).toContain("sudo apt-get install -y dbus");
    expect(get(r, "systemd_active")?.state).toBe("info");
  });

  test("inside the container there are no systemd rows", async () => {
    const keys = (await doctor(linuxHost({}, true))).checks.map((c) => c.key);
    expect(keys).not.toContain("systemd_unit");
    expect(keys).not.toContain("systemd_active");
    expect(keys).toContain("pkg_runit");
  });

  test("missing package is an error with the apt command", async () => {
    const c = get(await doctor(linuxHost({ runit: false })), "pkg_runit");
    expect(c?.state).toBe("error");
    expect(c?.hint).toBe("run: sudo apt-get install -y runit");
  });

  test("the sites group runs on linux (it is not gated on a Termux prefix)", async () => {
    const r = await doctor(linuxHost());
    expect(r.checks.some((c) => c.group === "situs")).toBe(true);
  });

  test("a missing cloudflared is an error, exactly as on Termux", async () => {
    const r = await doctor(linuxHost({ cloudflared: false }));
    expect(get(r, "pkg_cloudflared")?.state).toBe("error");
  });
});
