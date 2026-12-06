// Backup API: secrets item, key mismatch, restore routes (split from backup.api.test.ts for file size).
import { beforeAll, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { encryptSecret } from "@/server/crypto.service";
import { auditLog, backupRun, session, setting } from "@/server/db/schema";
import { readLogs } from "@/server/log.service";
import type { BackupStatus, BackupVerify } from "@/shared/backup.types";
import type { Page } from "@/shared/dev.types";
import {
  admin,
  backup,
  backupApiHarness,
  call,
  configureS3,
  db,
  errOf,
  firstGood,
  item,
  json,
  root,
  rootId,
  runOnce,
  S3_SECRET,
  SECRET,
  s3,
  set,
  tarEntries,
  texts,
} from "./backup.api.harness";

backupApiHarness();

describe("configured", () => {
  beforeAll(configureS3);

  test("include_secrets: secrets item; download needs super_admin + fresh session; off again = pruned", async () => {
    set("backup.include_secrets", "on");
    const run = await runOnce();
    expect(run.includesSecrets).toBe(true);
    const sec = item(run, "secrets");
    expect(sec.ok).toBe(true);
    expect(await tarEntries(sec.key)).toContain("secret");
    const idx = run.items.indexOf(sec);
    const dl = (cookie: string) => call("GET", `/${run.id}/items/${idx}/download`, cookie);
    const signedInAt = (at: Date) => db.update(session).set({ createdAt: at }).where(eq(session.userId, rootId)).run();
    expect(await errOf(await dl(admin), 403)).toBe("forbidden");
    expect((await dl(root)).status).toBe(302);
    signedInAt(new Date(Date.now() - 60 * 60_000));
    expect(await errOf(await dl(root), 403)).toBe("reauth_required");
    signedInAt(new Date());

    set("backup.include_secrets", "off");
    const next = await runOnce();
    expect(next.items.some((i) => i.kind === "secrets")).toBe(false);
    expect(s3.objects.has(sec.key)).toBe(false); // secrets go once the switch is off, regardless of age
    const pruned = db.select().from(backupRun).where(eq(backupRun.id, run.id)).get();
    expect(pruned?.items[idx]?.pruned).toBe(true);
  });

  test("key mismatch: status reports it (no 500), run and download are 409, verify says unreadable", async () => {
    const row = db.select().from(setting).where(eq(setting.key, "backup.s3_secret_access_key")).get();
    const foreign = encryptSecret("f".repeat(64), "other-key-value"); // as if data/secret was replaced
    db.update(setting).set({ value: foreign }).where(eq(setting.key, "backup.s3_secret_access_key")).run();
    try {
      const st = await json<BackupStatus>(await call("GET", "/status"));
      expect(st).toMatchObject({ keyMismatch: true, configured: true, nextRunAt: null });
      expect(await errOf(await call("POST", "/run"), 409)).toBe("key_mismatch");
      expect(await errOf(await call("GET", `/${firstGood().id}/items/1/download`), 409)).toBe("key_mismatch");
      const v = await json<BackupVerify>(await call("POST", "/dev/backup/verify", root));
      expect(v).toMatchObject({ ok: false, code: "unreadable" });
    } finally {
      if (row) db.update(setting).set({ value: row.value }).where(eq(setting.key, row.key)).run();
    }
  });

  test("restore routes: start 202 + list page; delete needs the typed name; 404 for unknown", async () => {
    const res = await call("POST", `/${firstGood().id}/items/1/restore`);
    const started = await json<{ restoreId: string; targetDb: string }>(res, 202);
    await backup().idle();
    const page = await json<Page<{ id: string; status: string }>>(await call("GET", "/restores"));
    expect(page.items.find((r) => r.id === started.restoreId)?.status).toBe("succeeded");
    const del = (id: string, confirm: string) => call("DELETE", `/restores/${id}/database`, admin, { confirm });
    expect(await errOf(await del(started.restoreId, "x"), 400)).toBe("confirm_mismatch");
    expect((await del(started.restoreId, started.targetDb)).status).toBe(204);
    expect((await del("nope", "x")).status).toBe(404);
  });

  test("secrets never appear in responses, logs or audit", () => {
    const audit = JSON.stringify(db.select().from(auditLog).all());
    const logs = JSON.stringify(readLogs({ limit: 2000 }));
    for (const blob of [texts.join("\n"), logs, audit]) expect(blob).not.toContain(S3_SECRET);
    expect(texts.join("\n") + logs + audit).not.toContain(SECRET);
  });
});
