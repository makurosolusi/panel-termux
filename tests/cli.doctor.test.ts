// panel doctor: scenarios and bootstrap checks; output, read-only and --json in cli.doctor.output.test.ts.
import { describe, expect, test } from "bun:test";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type CliHost, type ProcInfo, probePaths } from "@/cli/cli.host";
import { FAKE_PANEL_PID } from "@/cli/cli.host.fake";
import { reinstall } from "@/cli/doctor.checks.base";
import { TermuxExecError } from "@/server/exec/termux.exec";
import { doctorHarness } from "./cli.doctor.harness";

const { host, root, doctor, get, stateOf, run, withExec } = doctorHarness();

describe("scenarios (PLAN/07 §3.1, §9)", () => {
  test("fresh: missing packages and binary are errors, exit 1", async () => {
    const r = await run(host("fresh"));
    expect(r.code).toBe(1);
    const report = await doctor(host("fresh"));
    for (const k of [
      "pkg_termux_services",
      "pkg_cloudflared",
      "pkg_util_linux",
      "binary_installed",
      "env_complete",
    ] as const)
      expect(get(report, k)?.state).toBe("error");
    expect(get(report, "pkg_cloudflared")?.hint).toBe("run: pkg install cloudflared");
    expect(get(report, "pkg_cloudflared")?.action).toBe("manual");
    expect(r.stdout).toContain("❌ cloudflared is not installed\n     → run: pkg install cloudflared");
    // 0.5.1: missing install pieces point at `panel init`, never at the removed install.sh
    expect(get(report, "binary_installed")?.hint).toBe(reinstall());
    expect(get(report, "binary_installed")?.action).toBe("init");
    expect(reinstall()).toStartWith("run: panel init");
    expect(r.stdout).not.toContain("install.sh");
  });

  test("ready: no error, exit 0, panel healthy line", async () => {
    const r = await run(host("ready"));
    expect(r.stdout).not.toContain("❌");
    expect(r.code).toBe(0);
    expect(r.stdout).toContain("Panel Termux");
    expect(r.stdout).toContain("— phone check (nothing is changed)");
    expect(r.stdout).toContain("The setup checklist is in Administration → Set up Panel Termux");
    expect(r.stdout).toMatch(/Result: 0 errors, \d+ warnings?\./);
  });

  test("nosv: termux-services missing is an error and no service reads as running (D1)", async () => {
    const report = await doctor(host("nosv"));
    expect(get(report, "pkg_termux_services")?.state).toBe("error");
    for (const k of ["service_daemon", "svc_panel", "svc_cloudflared"] as const)
      expect(get(report, k)?.state).toBe("error");
    expect(get(report, "svc_postgres")?.state).toBe("warning");
    expect(report.ok).toBe(false);
  });

  test("pm2 still supervises (service without down): pm2_present is an error that names move-sites; holds are ok", async () => {
    const h = host("poco");
    h.system(); // the fake system seeds its sandbox on creation
    mkdirSync(join(h.paths.svdir, "pm2"), { recursive: true });
    writeFileSync(join(h.paths.svdir, "pm2", "run"), "#!/bin/sh\n");
    const c = get(await doctor(h), "pm2_present");
    expect(c?.state).toBe("error");
    expect(c?.hint).toStartWith("run: panel move-sites");
    writeFileSync(join(h.paths.svdir, "pm2", "down"), ""); // moved: pm2 is stopped for good
    const after = await doctor(h);
    expect(get(after, "pm2_present")?.state).toBe("ok");
    expect(get(after, "pkg_held")?.state).toBe("ok");
  });

  test("sites_supervised: a site-* service without runsv is an error, one with down is not", async () => {
    const h = host("ready");
    h.system();
    for (const name of ["site-blog", "site-shop"]) {
      mkdirSync(join(h.paths.svdir, name), { recursive: true });
      writeFileSync(join(h.paths.svdir, name, "run"), "#!/bin/sh\n");
    }
    writeFileSync(join(h.paths.svdir, "site-shop", "down"), "");
    const withBlog = {
      ...h,
      system: () => {
        const sys = h.system();
        return {
          ...sys,
          runit: {
            ...sys.runit,
            supervise: async (n: string) =>
              n.startsWith("site-") ? { state: "unsupervised" as const, pid: null } : sys.runit.supervise(n),
          },
        };
      },
    } as CliHost;
    const c = get(await doctor(withBlog), "sites_supervised");
    expect(c?.state).toBe("error");
    expect(c?.label).toContain("site-blog");
    expect(c?.label).not.toContain("site-shop");
  });
});

describe("bootstrap checks", () => {
  test("0.4.0 .env.example counts as empty: env_complete names all four (D7)", async () => {
    const h = host("ready", (r) => {
      mkdirSync(join(r, "panel"), { recursive: true });
      writeFileSync(
        join(r, "panel", ".env"),
        "APP_BASE_URL=https://panel.example.com\nGOOGLE_CLIENT_ID=\nGOOGLE_CLIENT_SECRET=\nSUPER_ADMIN_EMAILS=you@example.com\nPORT=3200\n",
      );
    });
    const c = get(await doctor(h), "env_complete");
    expect(c?.state).toBe("error");
    expect(c?.label).toBe(
      ".env is incomplete: APP_BASE_URL, GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, SUPER_ADMIN_EMAILS",
    );
  });

  test("invalid .env names the variable, never the value", async () => {
    const h = host("ready", (r) => {
      mkdirSync(join(r, "panel"), { recursive: true });
      const bad = "GOOGLE_CLIENT_ID=x\nGOOGLE_CLIENT_SECRET=s3cr3t-sentinel\nSUPER_ADMIN_EMAILS=a@b.co\n"; // test-only
      writeFileSync(join(r, "panel", ".env"), `APP_BASE_URL=ftp://s3cr3t-sentinel\n${bad}`);
    });
    const r = await run(h, true);
    const c = get(JSON.parse(r.stdout), "env_valid");
    expect(c?.state).toBe("error");
    expect(c?.label).toContain("APP_BASE_URL");
    expect(r.stdout + r.stderr).not.toContain("s3cr3t-sentinel");
  });

  test("pkg_held: installed but not held → warning naming the packages", async () => {
    const h = withExec(host("ready"), (t) =>
      t === "apt-mark" ? { code: 0, stdout: "postgresql\n", stderr: "" } : null,
    );
    const c = get(await doctor(h), "pkg_held");
    expect(c?.state).toBe("warning");
    expect(c?.params).toEqual({ packages: "cloudflared" });
    expect(c?.hint).toContain("panel docs packages");
  });

  test("held packages (dpkg `hold ok installed`) count as installed, pkg_held ok", async () => {
    const h = host("poco");
    expect((await h.exec("dpkg", ["-s", "cloudflared"])).stdout).toContain("Status: hold ok installed");
    const r = await doctor(h);
    for (const k of ["pkg_cloudflared", "pkg_postgresql", "pkg_held"] as const) expect(get(r, k)?.state).toBe("ok");
    expect(r.checks.filter((c) => c.group === "paket" && c.state !== "ok")).toEqual([]);
  });

  test("half-installed package → broken install, no pkg command (C15)", async () => {
    const h = withExec(host("ready"), (t, a) =>
      t === "dpkg" && a[1] === "cloudflared"
        ? { code: 0, stdout: "Package: cloudflared\nStatus: hold ok half-installed\n", stderr: "" }
        : null,
    );
    const c = get(await doctor(h), "pkg_cloudflared");
    expect(c?.state).toBe("error");
    expect(c?.label).toBe("cloudflared is installed incompletely");
    expect(c?.hint).toContain("panel docs packages");
    expect(c?.hint).not.toContain("pkg install");
    expect(c?.action).toBe("docs");
  });

  test("postgres_major: PG_VERSION major differs from postgres --version (D11)", async () => {
    const h = host("ready", (r) => {
      const f = probePaths({
        home: r,
        prefix: join(r, "usr"),
        varDir: join(r, "usr/var"),
        tmpDir: "",
        binDir: "",
        svdir: "",
        logdir: "",
        panelDir: "",
      }).pgVersion;
      mkdirSync(join(f, ".."), { recursive: true });
      writeFileSync(f, "16\n");
    });
    const c = get(await doctor(h), "postgres_major");
    expect(c?.state).toBe("error");
    expect(c?.params).toEqual({ data: "16", program: "17" });
  });

  test("cloudflared_down_file: error with config.yml, warning without (D5)", async () => {
    const down = (r: string) => writeFileSync(join(r, "usr", "var", "service", "cloudflared", "down"), "");
    const h = host("ready");
    down(root(h));
    expect(await stateOf(h, "cloudflared_down_file")).toBe("error");
    rmSync(join(root(h), ".cloudflared", "config.yml"));
    expect(await stateOf(h, "cloudflared_down_file")).toBe("warning");
    expect(await stateOf(host("ready"), "cloudflared_down_file")).toBe("ok");
  });

  test("sshd_boot: ok under runit, warning with a down file or a manual sshd, no check when sshd is not in use", async () => {
    const ready = host("ready");
    expect(get(await doctor(ready), "sshd_boot")?.state).toBe("ok");
    const sshd = join(root(ready), "usr", "var", "service", "sshd");
    mkdirSync(sshd, { recursive: true });
    writeFileSync(join(sshd, "down"), "");
    const down = get(await doctor(ready), "sshd_boot");
    expect(down).toMatchObject({ state: "warning", action: "init" });
    expect(down?.label).toContain("down file");
    expect(down?.hint).toContain("panel init --ssh-key");

    const fresh = host("fresh");
    expect(get(await doctor(fresh), "sshd_boot")).toBeUndefined(); // openssh unused: its default down file is no warning
    fresh.proc.list = () => [{ pid: 4242, uid: fresh.proc.uid, exe: "/x/usr/bin/sshd", cmdline: ["sshd"] }];
    expect(get(await doctor(fresh), "sshd_boot")?.label).toContain("runs by hand");
  });

  test("cloudflared_run_script: the package template (--token-file) is a warning", async () => {
    const h = host("ready");
    const run = join(root(h), "usr", "var", "service", "cloudflared", "run");
    writeFileSync(run, "#!/bin/sh\nexec cloudflared tunnel run --token-file $HOME/.cloudflared/token\n");
    expect(await stateOf(h, "cloudflared_run_script")).toBe("warning");
  });

  test("env_extra_files: .env.local in ~/panel → warning, content not read (D8)", async () => {
    const h = host("ready", (r) => {
      mkdirSync(join(r, "panel"), { recursive: true });
      writeFileSync(join(r, "panel", ".env.local"), "GOOGLE_CLIENT_SECRET=s3cr3t-sentinel\n"); // test-only
      writeFileSync(join(r, "panel", ".env.prod.local"), "");
    });
    const r = await run(h, true);
    const c = get(JSON.parse(r.stdout), "env_extra_files");
    expect(c?.state).toBe("warning");
    expect(c?.params).toEqual({ files: ".env.local, .env.prod.local" });
    expect(r.stdout).not.toContain("s3cr3t-sentinel");
  });

  test("app_termux_boot/api: missing → warning, cmd timeout → info (m2)", async () => {
    const missing = withExec(host("ready"), (t) => (t.endsWith("cmd") ? { code: 0, stdout: "", stderr: "" } : null));
    expect(await stateOf(missing, "app_termux_boot")).toBe("warning");
    const timeout = withExec(host("ready"), (t) =>
      t.endsWith("cmd") ? new TermuxExecError("exec cmd timed out") : null,
    );
    const report = await doctor(timeout);
    expect(get(report, "app_termux_boot")?.state).toBe("info");
    expect(get(report, "app_termux_api")?.state).toBe("info");
  });

  test("termux_source: Play Store → error, unset → info (m3)", async () => {
    const play = { ...host("ready"), termuxEnv: { TERMUX_APK_RELEASE: "GOOGLE_PLAY_STORE" } };
    expect(await stateOf(play, "termux_source")).toBe("error");
    expect(await stateOf({ ...host("ready"), termuxEnv: {} }, "termux_source")).toBe("info");
  });

  test("pkg_manager_apt from files, pacman only with env + binary (m1)", async () => {
    const h = host("ready");
    const p = probePaths(h.paths);
    rmSync(p.apt);
    expect(get(await doctor(h), "pkg_manager_apt")?.label).toBe("apt was not found in Termux");
    writeFileSync(p.pacman, "");
    const pac = { ...h, termuxEnv: { ...h.termuxEnv, TERMUX_APP_PACKAGE_MANAGER: "pacman" } };
    expect(get(await doctor(pac), "pkg_manager_apt")?.label).toContain("pacman");
  });

  test("panel_instances: two serve processes → error; one outside runit → warning; CLI runs ignored", async () => {
    const h = host("ready");
    const proc = (pid: number, cmdline: string[], exe = probePaths(h.paths).binary): ProcInfo => ({
      pid,
      uid: h.proc.uid,
      exe,
      cmdline,
    });
    const procs = (list: ProcInfo[]): CliHost => ({ ...h, proc: { ...h.proc, list: () => list } });
    const two = [proc(FAKE_PANEL_PID, ["./panel"]), proc(4242, ["./panel.prev", "serve"], "/x/panel.prev")];
    const c = get(await doctor(procs(two)), "panel_instances");
    expect(c?.state).toBe("error");
    expect(c?.params).toEqual({ count: 2 });
    expect(await stateOf(procs([proc(4242, ["./panel"])]), "panel_instances")).toBe("warning");
    const cli = [proc(FAKE_PANEL_PID, ["./panel"]), proc(4243, ["./panel", "doctor"]), proc(4244, ["node"], "/x/node")];
    expect(await stateOf(procs(cli), "panel_instances")).toBe("ok");
  });
});
