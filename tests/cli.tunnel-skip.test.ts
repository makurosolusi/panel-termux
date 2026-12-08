// `panel init --skip tunnel` is remembered so `panel doctor` shows the Cloudflare rows as skipped, not as errors.
import { describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createFakeHost } from "@/cli/cli.host.fake";
import { tunnelSkipFile } from "@/cli/tunnel.skip";
import { doctorHarness } from "./cli.doctor.harness";
import { init, initSandbox, stubs } from "./cli.init.harness";

const { host: doctorHost, root, doctor, get } = doctorHarness();
const sandbox = initSandbox();
const ROWS = ["cf_cert", "cf_config", "svc_cloudflared"] as const;

describe("tunnel skip marker", () => {
  test("init --skip tunnel records it; a later init with the tunnel step clears it", async () => {
    const h = sandbox.host("fresh");
    expect((await init(h, { yes: true, skip: ["tunnel"] })).code).toBe(0);
    expect(existsSync(tunnelSkipFile(h.paths))).toBe(true);
    expect((await init(h, { yes: true }, stubs().steps)).code).toBe(0);
    expect(existsSync(tunnelSkipFile(h.paths))).toBe(false);
  });
});

describe("marker timing", () => {
  test("a repeated --skip that includes tunnel records it", async () => {
    const b = sandbox.host("fresh");
    await init(b, { yes: true, skip: ["postgres", "tunnel"] });
    expect(existsSync(tunnelSkipFile(b.paths))).toBe(true);
  });

  test("a dry run, a cancelled run and a run that needs the user leave it untouched", async () => {
    const h = sandbox.host("fresh");
    await init(h, { yes: true, "dry-run": true, skip: ["tunnel"] });
    expect(existsSync(tunnelSkipFile(h.paths))).toBe(false);
    await init(h, { yes: true, skip: ["tunnel"] });
    await init(h, { yes: true, "dry-run": true }); // would clear it
    expect(existsSync(tunnelSkipFile(h.paths))).toBe(true);
    const noTerminal = await init(h, { yes: false }); // no --yes, no terminal: exit 3 before any change
    expect(noTerminal.code).toBe(3);
    expect(existsSync(tunnelSkipFile(h.paths))).toBe(true);
  });
});

describe("doctor with a skipped tunnel", () => {
  /** A phone with no tunnel at all (no login, no config.yml, no cloudflared service) that init skipped. */
  const skipped = () => doctorHost("fresh");

  test("(a) the Cloudflare rows are info, no error, exit 0", async () => {
    const plain = skipped();
    expect(get(await doctor(plain), "cf_cert")?.state).toBe("error");
    const h = skipped();
    await init(h, { yes: true, skip: ["tunnel"] }, stubs().steps);
    const report = await doctor(h);
    for (const k of ROWS) expect(get(report, k)?.state).toBe("info");
    expect(get(report, "cf_cert")?.label).toContain("Tunnel skipped (--skip tunnel)");
    // a fresh phone has other errors; none of the tunnel ones remain
    const errors = report.checks.filter((c) => c.state === "error").map((c) => c.key);
    expect(errors.some((k) => k.startsWith("cf_") || k === "svc_cloudflared" || k === "tunnel")).toBe(false);
    expect(report.summary.info).toBeGreaterThanOrEqual(ROWS.length);
  });

  test("(b) after a normal init the rows are errors again", async () => {
    const h = skipped();
    await init(h, { yes: true, skip: ["tunnel"] }, stubs().steps);
    await init(h, { yes: true }, stubs().steps);
    expect(get(await doctor(h), "cf_cert")?.state).toBe("error");
  });

  test("no cloudflared package and no tunnel: no tunnel error on Termux and on Linux", async () => {
    const noCf = (tool: string, args: readonly string[]) =>
      tool === "dpkg" && args[1] === "cloudflared" ? { code: 1, stdout: "", stderr: "" } : undefined;
    for (const platform of ["termux", "linux"] as const) {
      const h = createFakeHost("fresh", {
        root: mkdtempSync(join(tmpdir(), "panel-skip-")),
        platform,
        execAnswers: noCf,
      });
      expect(get(await doctor(h), "pkg_cloudflared")?.state).toBe("error");
      await init(h, { yes: true, skip: ["tunnel"] }, stubs().steps);
      const report = await doctor(h);
      expect(get(report, "pkg_cloudflared")?.state).toBe("info");
      const errors = report.checks.filter((c) => c.state === "error").map((c) => c.key);
      expect(errors.filter((k) => /cloudflare|^cf_|^tunnel$/.test(k))).toEqual([]);
    }
  });

  test("(c) a configured tunnel keeps its real rows despite the marker", async () => {
    const h = doctorHost("ready"); // cert.pem, config.yml and a running cloudflared
    await init(h, { yes: true, skip: ["tunnel"] }, stubs().steps);
    const report = await doctor(h);
    for (const k of ROWS) expect(get(report, k)?.state).toBe("ok");
    rmSync(`${root(h)}/.cloudflared/cert.pem`);
    expect(get(await doctor(h), "cf_cert")?.state).toBe("error"); // config.yml still there: not skipped
  });
});
