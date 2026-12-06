// panel doctor: read-only guarantee, --json and Indonesian output (split from cli.doctor.test.ts for file size).
import { describe, expect, test } from "bun:test";
import { existsSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type CliHost, probePaths } from "@/cli/cli.host";
import type { FakeHost } from "@/cli/cli.host.fake";
import { runCli } from "@/cli/cli.main";
import { createCliOut } from "@/cli/cli.output";
import { openDoctorDb } from "@/cli/doctor.command";
import { openDb } from "@/server/db/client";
import { runMigrations } from "@/server/db/migrate";
import { setting } from "@/server/db/schema";
import type { DoctorReport } from "@/shared/doctor.types";
import { doctorHarness } from "./cli.doctor.harness";

const { tmp, host, root, doctor, get, run, snapshot, withExec } = doctorHarness();

describe("read-only (K12, lab L6)", () => {
  test("doctor creates or changes no file in the sandbox", async () => {
    for (const scenario of ["fresh", "ready", "poco", "nosv"] as const) {
      const h = host(scenario);
      h.system(); // the fake system seeds its sandbox on creation; doctor itself must add nothing
      const before = snapshot(root(h));
      await run(h);
      await run(h, true);
      expect(snapshot(root(h))).toEqual(before);
      expect(existsSync(join(root(h), "panel", "data", "panel.db"))).toBe(false);
    }
  });

  /** A real panel.db in WAL mode under the fake's data dir, sites.dir set so the read is visible. */
  const withDb = (h: FakeHost, dropShm: boolean) => {
    const data = probePaths(h.paths).dataDir;
    const db = openDb(data);
    runMigrations(db);
    db.insert(setting)
      .values({ key: "sites.dir", value: join(root(h), "elsewhere") })
      .run();
    db.$client.run("PRAGMA wal_checkpoint(PASSIVE)");
    db.$client.close();
    writeFileSync(join(data, "panel.db-wal"), "", { flag: "a" });
    if (dropShm) rmSync(join(data, "panel.db-shm"), { force: true });
    else writeFileSync(join(data, "panel.db-shm"), "", { flag: "a" });
  };

  test("panel.db with -shm: opened read-only, settings are the panel's, no file added", async () => {
    const h = host("ready");
    withDb(h, false);
    h.system();
    const before = snapshot(root(h));
    const c = get(await doctor(h), "sites_dir");
    expect(c?.params.path).toBe(join(root(h), "elsewhere"));
    expect(snapshot(root(h))).toEqual(before);
  });

  test("panel.db with -wal but no -shm: not opened (:memory:), plain note, no -shm created", async () => {
    const h = host("ready");
    withDb(h, true);
    h.system();
    const before = snapshot(root(h));
    const r = await run(h, true);
    expect(snapshot(root(h))).toEqual(before);
    expect(r.stderr).toContain("panel.db not opened");
    expect(get(JSON.parse(r.stdout), "sites_dir")?.params.path).toBe(join(root(h), "sites"));
  });

  test("openDoctorDb without panel.db gives a migrated in-memory DB", () => {
    const { db, note } = openDoctorDb(join(tmp, "nothing-here"));
    expect(note).toBeNull();
    expect(db.$client.filename).toBe(":memory:");
    db.$client.close();
    expect(existsSync(join(tmp, "nothing-here"))).toBe(false);
  });
});

describe("--json (§3.2, D15)", () => {
  test("whole stdout parses as a DoctorReport even when a module logs to console.log", async () => {
    const noisy = withExec(host("fresh"), () => {
      // fresh: missing packages, so ok is false
      console.log("[panel] noise that must not reach stdout");
      return null;
    });
    const r = await run(noisy, true);
    const report = JSON.parse(r.stdout) as DoctorReport;
    expect(report.schema).toBe(1);
    expect(report.mode).toBe("fake");
    expect(report.ok).toBe(false);
    expect(r.code).toBe(1);
    const sum = report.summary;
    expect(sum.ok + sum.warning + sum.error + sum.info).toBe(report.checks.length);
    for (const c of report.checks) {
      expect(Object.keys(c).sort()).toEqual(["action", "group", "hint", "key", "label", "params", "state"]);
      expect(["ok", "warning", "error", "info"]).toContain(c.state);
      expect([null, "init", "ui", "manual", "docs"]).toContain(c.action);
      if (c.state === "error" || c.state === "warning") expect(c.hint).toBeTruthy();
    }
    expect(new Set(report.checks.map((c) => c.key)).size).toBe(report.checks.length);
  });

  test("no secret from .env and no nano/ssh instruction in any output", async () => {
    for (const json of [false, true]) {
      const r = await run(host("ready"), json);
      const all = r.stdout + r.stderr;
      expect(all).not.toContain("fake-client-secret");
      expect(all).not.toMatch(/\bnano\b|\bssh\b/);
    }
  });
});

describe("Indonesian (--lang id, PANEL_LANG=id)", () => {
  async function cli(argv: string[], h: CliHost, env: Record<string, string> = {}) {
    let stdout = "";
    const out = createCliOut({ stdout: (t) => (stdout += t), stderr: () => {} });
    const code = await runCli(argv, { out, host: async () => h, env });
    return { code, stdout };
  }

  test("labels, hints, groups and the summary follow the locale; ids and actions stay the same", async () => {
    const r = await cli(["doctor", "--lang", "id"], host("fresh"));
    expect(r.code).toBe(1);
    expect(r.stdout).toContain("pemeriksaan HP (tidak ada yang diubah)");
    expect(r.stdout).toContain("❌ cloudflared belum terpasang\n     → jalankan: pkg install cloudflared");
    expect(r.stdout).toMatch(/^Paket$/m);
    expect(r.stdout).toMatch(/Hasil: \d+ error, \d+ peringatan\./);
    const json = await cli(["doctor", "--json"], host("fresh"), { PANEL_LANG: "id" });
    const c = get(JSON.parse(json.stdout) as DoctorReport, "binary_installed");
    expect(c).toMatchObject({ group: "panel", key: "binary_installed", action: "init" });
    expect(c?.hint).toStartWith("jalankan: panel init");
  });

  test("Setup card checks use the Indonesian card copy (idSiteSetup)", async () => {
    const r = await cli(["doctor", "--json", "--lang", "id"], host("poco"));
    const c = get(JSON.parse(r.stdout) as DoctorReport, "cloudflare_token");
    expect(c?.label).toStartWith("Token API Cloudflare belum diisi (opsional).");
    expect(c?.hint).toStartWith("Isi token di Pengaturan");
    expect(c?.group).toBe("situs");
  });
});
