// Backup API: access, runs, failures, busy, download; secrets and restore in backup.api.secrets.test.ts.
import { beforeAll, describe, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { auditLog, backupRun } from "@/server/db/schema";
import type { BackupManifest, BackupStatus, BackupVerify } from "@/shared/backup.types";
import {
  admin,
  adminId,
  BUCKET,
  backup,
  backupApiHarness,
  body,
  call,
  configureS3,
  db,
  dir,
  errOf,
  firstGood,
  GB,
  home,
  item,
  json,
  PREFIX,
  plain,
  realDump,
  root,
  runOnce,
  S3_SECRET,
  s3,
  set,
  setFree,
  system,
  tarEntries,
  text,
  tmpEmpty,
} from "./backup.api.harness";

backupApiHarness();

test("non-admin is rejected; verify is super_admin only", async () => {
  expect((await call("GET", "/status", plain)).status).toBe(403);
  expect((await call("POST", "/run", "")).status).toBe(401);
  expect((await call("POST", "/dev/backup/verify", admin)).status).toBe(403);
});

test("new install: Google Drive is the default target and is missing until connected (PLAN/10 N11)", async () => {
  const st = await json<BackupStatus>(await call("GET", "/status"));
  expect(st).toMatchObject({ target: "gdrive", configured: false, missing: ["backup.gdrive"], nextRunAt: null });
  expect(st.drive).toMatchObject({ connected: false, error: null, publishedAck: false });
  const res = await json<{ error: string; missing: string[] }>(await call("POST", "/run"), 400);
  expect(res).toMatchObject({ error: "not_configured", missing: ["backup.gdrive"] });
});

test("not configured: status lists missing keys, run is 400 with them, verify says not_configured", async () => {
  set("backup.target", "s3");
  const st = await json<BackupStatus>(await call("GET", "/status"));
  const missing = ["backup.s3_endpoint", "backup.s3_bucket", "backup.s3_access_key_id", "backup.s3_secret_access_key"];
  expect(st).toMatchObject({ configured: false, missing, keyMismatch: false, nextRunAt: null, retentionDays: 14 });
  expect(st).toMatchObject({ keepMinRuns: 3, maxItemMb: 2048, includeSecrets: false, restoring: false });
  expect(st.excluded).toEqual(["site_binaries", "cloudflared_cert", "secrets_off"]);
  const res = await json<{ error: string; missing: string[] }>(await call("POST", "/run"), 400);
  expect(res).toMatchObject({ error: "not_configured", missing });
  const v = await json<BackupVerify>(await call("POST", "/dev/backup/verify", root));
  expect(v).toMatchObject({ ok: false, code: "not_configured", failedStep: null });
});

describe("configured", () => {
  beforeAll(configureS3);

  test("full run: every item in order, checked, hashed, sizes match; checksums + manifest last; no listing", async () => {
    s3.objects.set(`${PREFIX}unrecorded.dump`, { body: new Uint8Array([1]), lastModified: new Date(0) });
    const run = await runOnce();
    expect(run).toMatchObject({ trigger: "manual", status: "succeeded", error: null, includesSecrets: false });
    expect(run.items.map((i) => `${i.kind}:${i.name}`)).toEqual([
      "globals:globals",
      "database:adminneo",
      "database:solusi",
      "sites:sites",
      "cloudflared:cloudflared",
      "panel:panel",
      "checksums:checksums",
      "manifest:manifest",
    ]);
    const stem = run.items[0]?.key.replace(/globals\.sql$/, "") as string;
    expect(stem).toMatch(/^pt\/\d{4}-\d{2}-\d{2}\/\d{6}-$/);
    for (const i of run.items) {
      expect(i).toMatchObject({ ok: true, checked: true, pruned: false, errorCode: null });
      expect(body(i.key).length).toBe(i.sizeBytes as number);
      expect(i.sha256).toBe(new Bun.CryptoHasher("sha256").update(body(i.key)).digest("hex"));
    }
    expect(text(`${stem}panel.db`).slice(0, 15)).toBe("SQLite format 3");
    const sums = text(`${stem}SHA256SUMS`).trim().split("\n");
    expect(sums).toHaveLength(6);
    expect(sums).toContain(`${item(run, "database", "solusi").sha256}  ${stem.split("/").pop()}solusi.dump`);

    const m = JSON.parse(text(`${stem}manifest.json`)) as BackupManifest;
    expect(m).toMatchObject({ format: 1, runId: run.id, postgresVersion: "18.7", includesSecrets: false });
    expect(m.paths).toMatchObject({
      dataDir: dir,
      sitesDir: join(home, "sites"),
      cloudflaredDir: join(home, ".cloudflared"),
    });
    expect(m.tunnel?.ref).toBe("00000000-0000-4000-8000-000000000000");
    expect(m.items.map((i) => i.kind)).toContain("checksums");
    expect(m.restoreOrder[0]).toBe("sites");
    expect(JSON.stringify(m)).not.toContain(S3_SECRET);

    const sites = await tarEntries(item(run, "sites").key);
    expect(sites).toContain("apps.json");
    expect(sites).toContain("apps.json");
    expect(sites.filter((e) => e.startsWith("shop/")).sort()).toEqual(
      ["shop/.env", "shop/data", "shop/data/app", "shop/data/app/keep.txt"]
        .concat(["shop/web", "shop/web/node_modules", "shop/web/node_modules/k.js"])
        .sort(),
    );
    expect((await tarEntries(item(run, "cloudflared").key)).sort()).toEqual(["config.yml", "config.yml.bak1"]);
    expect(item(run, "database", "adminneo").restoreHint).toMatch(
      /^pg_restore -U postgres --create .* \d{6}-adminneo\.dump$/,
    );
    expect(item(run, "sites").restoreHint).toContain(join(home, "sites"));
    expect(item(run, "panel").restoreHint).toContain(join(dir, "panel.db"));
    expect(tmpEmpty()).toBe(true);

    expect(s3.requests.some((r) => r.key === "")).toBe(false); // never lists the bucket
    expect(s3.objects.has(`${PREFIX}unrecorded.dump`)).toBe(true); // unrecorded objects are never deleted
    const audit = db.select().from(auditLog).where(eq(auditLog.action, "backup.run")).all();
    expect(audit.at(-1)).toMatchObject({ actorId: adminId, target: run.id });
    const st = await json<BackupStatus>(await call("GET", "/status"));
    expect(st).toMatchObject({ configured: true, running: false, lastRun: { id: run.id } });
    expect(st.lastGood?.map((g) => `${g.kind}:${g.name}`)).toHaveLength(6);
    const good = st.lastGood?.find((g) => g.kind === "database" && g.name === "solusi");
    expect(good).toMatchObject({ runId: run.id, itemIndex: 2, checked: true });
    expect(good?.restoreHint).toBe(item(run, "database", "solusi").restoreHint);
    // perf: lastGood is reused between ticks, and a finished run refreshes it
    expect(backup().status().lastGood).toBe(backup().status().lastGood);
    const before = backup().status().lastGood;
    const next = await runOnce();
    expect(backup().status().lastGood).not.toBe(before);
    expect(
      backup()
        .status()
        .lastGood?.find((g) => g.name === "solusi")?.runId,
    ).toBe(next.id);
  });

  test("failures per item: produce, check, size cap, space, upload, stat mismatch; all failing = failed", async () => {
    system.postgres.dump = async (name, file) => {
      if (name === "solusi") throw new Error("pg_dump solusi exited 1: boom");
      if (name === "adminneo") return writeFileSync(file, "not a dump");
      return realDump(name, file);
    };
    s3.setFaults({ truncatePut: (k) => k.endsWith("cloudflared.tar.gz"), failPut: (k) => k.endsWith("globals.sql") });
    try {
      const run = await runOnce();
      expect(run.status).toBe("partial");
      expect(item(run, "globals").errorCode).toBe("upload_failed");
      expect(item(run, "globals").error).toContain("InternalError");
      const solusi = item(run, "database", "solusi");
      expect(solusi).toMatchObject({ ok: false, errorCode: "produce_failed", sizeBytes: null });
      expect(item(run, "database", "adminneo")).toMatchObject({ ok: false, errorCode: "check_failed", checked: false });
      expect(item(run, "cloudflared").errorCode).toBe("upload_mismatch");
      expect(s3.objects.has(item(run, "cloudflared").key)).toBe(false);
      expect(text(item(run, "checksums").key)).not.toContain("solusi");
      expect(tmpEmpty()).toBe(true);

      set("backup.max_item_mb", "1");
      system.postgres.dump = async (_n, file) => writeFileSync(file, `PGDMP${"x".repeat(1024 * 1024)}`);
      s3.setFaults({});
      // 270 MB: enough for adminneo (8 MB estimate + 256 MB margin), not for solusi (24.5 MB + 256 MB).
      setFree(270 * 1024 * 1024);
      const r2 = await runOnce();
      expect(item(r2, "database", "adminneo").errorCode).toBe("too_large");
      expect(item(r2, "database", "solusi").errorCode).toBe("insufficient_space");

      // Every upload failing = failed, and a failed run never prunes.
      s3.setFaults({ failPut: () => true });
      const deletes = s3.requests.filter((r) => r.method === "DELETE").length;
      const r3 = await runOnce();
      expect(r3.status).toBe("failed");
      expect(s3.requests.filter((r) => r.method === "DELETE").length).toBe(deletes);
    } finally {
      system.postgres.dump = realDump;
      s3.setFaults({});
      set("backup.max_item_mb", null);
      setFree(10 * GB);
    }
  });

  test("a second run or a restore while one is in progress is 409 busy; busy() covers both", async () => {
    let release = () => {};
    const gate = new Promise<void>((r) => {
      release = r;
    });
    system.postgres.dump = async (name, file) => {
      await gate;
      return realDump(name, file);
    };
    try {
      await json(await call("POST", "/run"), 202);
      expect(backup().busy()).toBe(true);
      expect((await json<BackupStatus>(await call("GET", "/status"))).running).toBe(true);
      expect(await errOf(await call("POST", "/run"), 409)).toBe("busy");
      expect(await errOf(await call("POST", `/${firstGood().id}/items/1/restore`), 409)).toBe("busy");
    } finally {
      release();
      system.postgres.dump = realDump;
      await backup().idle();
    }
    expect(backup().busy()).toBe(false);
  });

  test("download: presigned 15 min, audited; 404s; pruned = 410", async () => {
    const run = await runOnce();
    const i = item(run, "database", "adminneo");
    const res = await call("GET", `/${run.id}/items/1/download`);
    expect(res.status).toBe(302);
    const loc = res.headers.get("location") ?? "";
    expect(loc.startsWith(`${s3.endpoint}/${BUCKET}/${i.key}?`)).toBe(true);
    expect(new URL(loc).searchParams.get("X-Amz-Expires")).toBe("900");
    expect(await (await fetch(loc)).text()).toBe("PGDMP fake dump of adminneo\n");
    const a = db.select().from(auditLog).where(eq(auditLog.action, "backup.download")).all();
    expect(a.at(-1)).toMatchObject({ actorId: adminId, target: i.key });
    expect((await call("GET", `/${run.id}/items/99/download`)).status).toBe(404);
    expect((await call("GET", `/${run.id}/items/x/download`)).status).toBe(404);
    expect((await call("GET", "/nope/items/0/download")).status).toBe(404);

    const items = run.items.map(({ restoreHint: _, ...x }, idx) => (idx === 1 ? { ...x, pruned: true } : x));
    db.update(backupRun).set({ items }).where(eq(backupRun.id, run.id)).run();
    expect(await errOf(await call("GET", `/${run.id}/items/1/download`), 410)).toBe("pruned");
  });
});
